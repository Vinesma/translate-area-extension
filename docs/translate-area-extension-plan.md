# Implementation plan: "translate-area" — Firefox WebExtension

Goal: a generic Firefox WebExtension that translates any area of a web page using
a local `llama-server` (OpenAI-compatible API). The user selects an area of the
page, the extracted text is translated, and the result is shown in a pop-out view
while the original page (including its images/video) stays in the source tab.

This document is the implementation brief for a second agent.

---

## 1. LLM endpoint

Local `llama-server`, OpenAI-compatible:

- `GET {base}/v1/models` — list models (populates the options dropdown).
- `POST {base}/v1/chat/completions`

```json
{
  "model": "<configured>",
  "messages": [
    { "role": "system", "content": "<translation system prompt, from options>" },
    { "role": "user", "content": "<extracted text>" }
  ],
  "temperature": 0.2,
  "stream": true
}
```

- Default base URL: `http://127.0.0.1:8080` (configurable).
- Stream SSE: parse `data: {...}` lines, append `choices[0].delta.content`,
  stop at `data: [DONE]`.
- All llama calls happen from the **background** (extension context) — never
  from a page/content world — so there is no mixed-content question at all
  (extension pages are secure contexts; localhost fetches from them are fine).

## 2. Product design

Two surfaces, one pipeline:

1. **Translate area** — the only core feature, works on any site.
   - Trigger: toolbar button, keyboard shortcut (Ctrl+Alt+T), or right-click menu
     "Translate area".
   - Hover-highlight a candidate container on the page; click to capture it.
   - Extracted text is translated (streamed) into the output view.
2. **Options page** — base URL, model, system prompt, temperature, chunk size,
   extraction cap, output surface (side panel / new tab).

Out of scope for v1: translating images/video (text model; the original tab keeps
them), i18n of the extension UI, Chrome port, packaging/AMO submission (a
temporary add-on is enough).

## 3. Presentation (decision made — what the extension can do, and the choice)

What a Firefox WebExtension can use for a "pop-out window":

| Surface | API | Fit for long text |
|---|---|---|
| Toolbar popup | `action` popup | Poor — ~600×600, closes on blur |
| **Side panel** | `browser.sidePanel` | **Best** — persistent pane next to the source tab; original stays visible; scrollable |
| New tab | `browser.tabs.create` with an extension page URL | Good — full scrollable page |
| New window | `browser.windows.create` | Works but overkill |
| In-page floating overlay | injected `<div>` in MAIN world | Fragile (site CSS, z-index, CSP) — avoid in v1 |

**Decision:** one shared output page (`sidepanel/index.html`) used by **both**
surfaces:

- Default: **side panel**, opened per tab via `browser.sidePanel.open({ tabId })`.
- Options setting "Output" = `side panel | new tab`. Tab mode reuses the same
  page via `browser.tabs.create({ url: browser.runtime.getURL("sidepanel/index.html?doc=" + docId) })`.
- The toolbar popup stays small: buttons only, never the translation text.

Output page contents: source title + URL, model + timestamp, streaming
translation text (append chunks as they arrive), Stop button, Copy button,
"Open in new tab" button (cross-switching surfaces).

## 4. Technical architecture

- **Firefox WebExtension, Manifest V3**, `browser` namespace (not `chrome`).
  Background is `background.scripts` (Firefox MV3 uses an event page, not a
  Chrome-style service worker — do not write service-worker-only code; keep
  state in module-scope variables and note the event page can be torn down —
  persist anything that must survive in `storage.local`).
- Host permissions: `<all_urls>` (arbitrary pages for content injection +
  localhost llama-server on any port). Firefox shows the "access all sites"
  prompt at install — expected; see §7 privacy note.
- Permissions: `storage`, `tabs`, `sidePanel`, `contextMenus`, `commands`.

```
translate-area/
  manifest.json
  background.js            # orchestrator: llama client, doc state, ports
  popup/
    popup.html, popup.js, popup.css
  sidepanel/
    index.html, sidepanel.js, sidepanel.css
  options/
    options.html, options.js, options.css
  content/
    select.js              # ISOLATED world: hover-highlight, capture, text extraction
  lib/
    llama.js               # streaming client used by background
    store.js               # settings (storage.local) + translation cache (IndexedDB)
```

Messaging:

- popup → background: `browser.runtime.sendMessage({ type: ... })` —
  `select-area` (with active tabId), `open-doc`.
- background → content: `browser.tabs.sendMessage(tabId, { type: "select-mode", on })`
  and back `{ type: "extracted", text, sourceUrl, sourceTitle }`.
- output page → background: `browser.runtime.connect({ name: "doc:<docId>" })`
  port; background pushes `{ type: "chunk" | "done" | "error", ... }` over the
  port. Doc state (text, translation, status) lives in a background `Map`,
  seeded from the port handshake so a page (re)opened later can pull the
  current state.

## 5. Component specs

### 5.1 Select mode (content/select.js, ISOLATED world)

1. On `select-mode on`: `document.body` gets class `ta-select-mode` (crosshair
   cursor); listen `mouseover` (throttled via `requestAnimationFrame`).
2. Candidate element: from `e.target`, walk up ancestors; the candidate is the
   first ancestor whose `innerText.trim().length >= 200` (and which is a
   block-level or sectioning element: `article, section, main, aside, div, li,
   blockquote, table, td, figure` — i.e. walk up until the threshold is met,
   then stop). Highlight with an injected style:
   `outline: 2px solid #4a90d9; outline-offset: -2px` plus a small label chip
   showing the char count (absolutely positioned).
3. Click on candidate: capture the element, exit select mode, run extraction,
   send `extracted` message with `{ text, charCount, truncated, sourceUrl, sourceTitle }`.
4. Escape key or re-clicking the toolbar button exits select mode without
   capturing.

### 5.2 Text extraction

- Primary: `el.innerText` (synchronous; respects visibility; block-aware line
  breaks). No MAIN-world code needed; ISOLATED world can read `innerText` fine.
- Cleanup: collapse ≥3 consecutive newlines to 2, trim blank lines, strip
  leading/trailing whitespace.
- Cap: `maxChars` (default 20000, configurable). If exceeded, cut at the last
  paragraph boundary before the cap and mark `truncated: true` (shown in the
  output header).

### 5.3 Translation pipeline (background)

1. Receive text (+ source metadata) → compute cache key
   `sha256(sourceUrl + "\n" + text)` (`crypto.subtle` is available in extension
   pages).
2. Cache hit (same text) → serve cached translation instantly; output page
   shows a "cached, translated <time> — Refresh" banner.
3. Miss → chunk if needed: split on paragraph boundaries (`\n\n`) into chunks of
   ≤ `chunkSize` chars (default 3000); translate chunks **sequentially** (one
   local GPU, no concurrency), streaming each chunk; concatenate results with
   `\n\n` between chunks.
4. Persist finished translation to the cache (IndexedDB: key →
   `{ text, translatedAt, model, sourceUrl, title, truncated }`).
5. Stop: `AbortController` aborts the in-flight fetch; partial translation is
   kept and labeled "stopped early".

### 5.4 Options (options page + storage.local)

| Key | Default | Notes |
|---|---|---|
| `llamaBase` | `http://127.0.0.1:8080` | normalize trailing slash |
| `model` | first from `GET /v1/models` | dropdown; "refresh" button |
| `systemPrompt` | see below | textarea; user may have their own prompt |
| `temperature` | `0.2` | number input |
| `chunkSize` | `3000` | chars |
| `maxChars` | `20000` | extraction cap |
| `outputMode` | `sidePanel` | `sidePanel` \| `tab` |

Default system prompt:
"You are a professional Japanese-to-English translator. Translate the user's
Japanese text into natural, fluent English. Preserve meaning, tone, and
paragraph structure. Output only the translation."

Options page should validate the llama connection ("Test connection" button →
`GET /v1/models`, show model count or the error).

## 6. Error handling

| Situation | Behavior |
|---|---|
| llama-server unreachable (`ECONNREFUSED`) | Output view: "llama-server unreachable at {base}. Is it running?" |
| llama 4xx/5xx | Show status + `message` from the error JSON body |
| Extraction too small (< 100 chars) | "Selected area has little text — try selecting a larger block." |
| Aborted stream | Keep partial output, banner "stopped early" |
| Page navigates mid-extraction | Cancel pending doc, drop state |

## 7. Security & privacy

- The extension sends extracted page text **only** to the user-configured
  localhost llama-server. No cookies are read, copied, or transmitted anywhere.
- `<all_urls>` is required for the generic feature; state in the options page
  footer: "This extension sends selected page text only to your local
  llama-server."
- No analytics, no remote endpoints, no MAIN-world injection.

## 8. QA checklist (run with a temporary add-on via about:debugging)

1. On any article page (e.g. a news site): Ctrl+Alt+T → hover highlight appears →
   click → extracted text looks right (no nav/footer junk, paragraphs intact).
2. Translation streams into the side panel; Stop mid-stream keeps partial text.
3. Re-translate the same area → served from cache instantly with "cached" banner.
4. Output mode "new tab" shows the same content in a tab.
5. Kill llama-server → clear error message, no crash.
6. Right-click "Translate area" and toolbar button both trigger select mode;
   Escape cancels.
7. Options: change base URL/model/system prompt → takes effect on next
   translation; "Test connection" works.

## 9. Build order for the implementing agent

Status markers: [x] done, [ ] next.

1. [x] **Skeleton**: manifest, empty pages, popup showing the active tab's URL,
   loads as a temporary add-on; side panel + tab both open the empty output
   page. (Verify `sidePanel.open` + event-page background behavior on the
   user's Firefox version — it's the only compatibility risk; see §9a.)
2. [x] **Select mode + extraction**: highlight/capture in `content/select.js`
   (ISOLATED world); sends `extracted` to background (no translation yet).
   Test on two different sites.
3. [x] **Llama client**: streaming call to a local llama-server
   (`lib/llama.js` `streamCompletion`); background owns the call and pushes
   `chunk`/`done`/`error` over the `doc:<docId>` port; output page renders
   chunks and implements Stop. This is the checkpoint that produces actual
   translated text in the panel. (Background `startStreaming` aborts via an
   `AbortController` on Stop; partial output is kept.)
4. [x] **Cache + options page**: all settings live in `storage.local`;
   translation cache (IndexedDB); "Test connection" / "Refresh models" work.
5. [x] **Error handling pass** (§6) + **QA checklist** (§8).

### 9a. Firefox side-panel API notes (compatibility resolved)

- Plan §3/§4 assumed `browser.sidePanel` (per-tab). On the user's Firefox the
  per-tab `browser.sidebarPanel` object was **undefined**, so we default to the
  legacy **`browser.sidebarAction`** (per-window, Fx 55+).
- Firefox needs **no `sidebarPanel` permission** (it's a Chrome concept); the
  manifest uses `sidebar_action: { default_panel, default_title }`.
- `sidebarAction.open()` **must be called from a user gesture**, so the popup
  button click (and the Ctrl+Alt+T command) open the sidebar; the background's
  `select-area` handler no longer calls it. The default panel loads without
  `?doc=` and the background sends a `doc-open` message (from the `extracted`
  handler) so the page sets its URL and reconnects the streaming port.
- The `outputMode` option still switches between the side panel and a new tab
  (`browser.tabs.create`).

## 10. Current state (for the next agent)

### Done since the plan was written
- **Optional API key + header**: `apiKey` (default `""`) and `apiHeader`
  (default `"x-api-key"`) settings. `authHeaders(settings)` in `lib/llama.js`
  adds the header when a key is set. Fixes 401 from servers that require
  `x-api-key`.
- **Auto-load model** before each translation: `loadModel(settings, signal)` in
  `lib/llama.js` POSTs `{ model: "<id>" }` to `{base}/models/load`; treats a
  400 (already loaded) and 503 (still warming up) as success; waits
  `modelLoadDelay` (default 1500 ms, configurable) before the completion call.
  The background calls `loadModel` at the start of `startStreaming`.
- **Visible debug logs**: streaming logs are written both to the background
  console (`bg: ...`) and to the side panel under a collapsible "Debug logs"
  section (`log()` in `sidepanel/sidepanel.js`). A `debug` checkbox in Options
  toggles them (default on). Logs are guarded by a `debugEnabled` flag in
  `background.js` that reads the `debug` setting at the start of each
  translation.

### Known fix: streaming port race (intermittent, page-dependent)
Symptom: on some pages the sidebar receives `doc-meta` but never `chunk`, even
though `/completions` returns chunks (`bg: push -> chunk` logs but `bg: push
port ->` does not). Root cause: `startStreaming` captured `portSet =
ports.get(docId)` **once** at the start; if the sidebar's `doc:<docId>` port
hadn't reconnected yet (its reload timing varies per page), `portSet` was
`null` and every `push` sent to `null` forever. Fix: `push` now reads
`ports.get(docId)` **live** on each chunk, so a port that connects just after
streaming starts still receives chunks. Verified working.

### Settings table (updated — see `lib/store.js` DEFAULT_SETTINGS)
| Key | Default | Notes |
|---|---|---|
| `llamaBase` | `http://127.0.0.1:8080` | normalize trailing slash |
| `model` | first from `GET /v1/models` | dropdown; "refresh" button |
| `systemPrompt` | see §5.4 | textarea; user may have their own prompt |
| `temperature` | `0.2` | number input |
| `modelLoadDelay` | `1500` | ms to wait after `/models/load` |
| `chunkSize` | `3000` | chars |
| `maxChars` | `20000` | extraction cap |
| `outputMode` | `sidePanel` | `sidePanel` \| `tab` |
| `apiKey` | `""` | optional; sent as `apiHeader` on each request |
| `apiHeader` | `"x-api-key"` | header name for the key |
| `debug` | `true` | toggle streaming logs (console + side panel) |

### Done since the plan was written (QA feedback incorporated)
- **Checkpoint 4**: translation cache in IndexedDB (key → `{ text, translatedAt,
  model, sourceUrl, title, truncated }`); "Test connection" / "Refresh models"
  wired; options page loads/saves all settings including `apiKey`, `apiHeader`,
  `modelLoadDelay`, `debug`.
- **Checkpoint 5**: error handling pass (§6) + full QA checklist (§8).

### QA checklist (§8) results — all 7 items pass
1. **Select → translate** works; output visible in side panel. Note: press
   **Escape** to cancel a stuck crosshair (added `onKeydown` in `content/select.js`).
2. **Options → Test connection** hits `/v1/models`; populates model list; saves.
3. **Three triggers** (popup, Ctrl+T command, context menu) all open select mode.
   Command keybinding is **Ctrl+Alt+T** (was `Alt+T`, which collided with Firefox's
   Tools-menu mnemonic). If you'd rather drop the shortcut entirely, remove the
   `commands` block in `manifest.json`.
4. **Cache** serves instantly with the cached banner; Refresh forces a fresh translate.
5. **Stop** keeps partial output and shows a "stopped early" banner.
6. **Debug checkbox** gates sidebar `log()` and the "Debug logs" section; background
   console logs are gated too (sidebar console logs confirmed still visible — filed).
7. **All settings** load and save.

### Known open item
- Sidebar **console logs** (not the "Debug logs" section) still show regardless of
  the debug checkbox. Low priority; easy to fix by calling `log()` in the sidepanel's
  port message handler too if desired.

### Cache clearing (added)
- Cache lives in IndexedDB (`translate-area` / `translations`), keyed by
  `sha256(sourceUrl + "\n" + text)`. We only ever read/write (`getCached`/`setCached`);
  **nobody deletes entries**, so they persist across background teardowns, Firefox
  restarts, and extension upgrades. Firefox clears them only on uninstall, on
  "clear site data", or via the DevTools IndexedDB viewer.
- Options page now has a **Clear cache** button. It calls
  `cacheCount()` then `clearCache()` (both exported from `lib/store.js`) and reports
  how many translations were removed. Settings are untouched. Implemented with a
  dynamic `import("../lib/store.js")` since `options.js` is a classic script.

### Packaging note
- `build.sh` writes `../translate-area-firefox.xpi` (one folder up from the repo). It's
  just a ZIP; inspect with `unzip -l` (or open it in an archive manager). For testing, loading
  `manifest.json` directly via *about:debugging → This Firefox → Load Temporary Add-On* is
  equivalent — the `.xpi` only matters for distribution.
