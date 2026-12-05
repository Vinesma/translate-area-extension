# translate-area — Firefox WebExtension

Translates any area of a web page using a local `llama-server` (OpenAI-compatible
API). Select an area, stream the translation into the side panel (or a new tab),
while the original page — including its images/video — stays visible in the source tab.

## Surfaces

- **Translate area** — toolbar button, `Alt+T`, or right-click "Translate area".
  Hover highlights a candidate block; click to capture and translate it.
- **Options** — base URL, model, system prompt, temperature, chunk size,
  extraction cap, output surface, theme (auto / light / dark).
- **Output** — shared `sidepanel/index.html` shown in the Firefox side panel
  (default) or a new tab.

Extracted page text is sent only to your configured local llama-server. No
analytics, no remote endpoints, no cookies.

## Layout

```
manifest.json       MV3, Firefox (browser namespace), strict_min_version 128
background.js       event page: settings, doc Map, llama orchestration, output
popup/              toolbar popup (active tab URL + "Translate area")
sidepanel/          shared output page (side panel / new tab)
options/            settings page (storage.local)
content/select.js   ISOLATED world: hover-highlight, capture, extraction
lib/llama.js        streaming SSE client
lib/store.js        settings + cache
theme/theme.css     shared light/dark palette (CSS variables)
theme/boot.js       sets data-theme before first paint (no white flash)
```

## Install (temporary add-on)

1. Open Firefox, go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` in this folder.

## Build package

```bash
./build.sh          # produces ../translate-area-firefox.xpi
```

## Development checkpoints

1. **Skeleton** — manifest, pages, popup shows active tab URL, side panel + tab
   open the output page. (Verify `sidebarPanel.open` + event-page background.)
2. **Select mode + extraction** — highlight/capture; verify on two sites.
3. **Llama client** — streaming call; render chunks; Stop button.
4. **Cache + options** — storage.local settings, translation cache.
5. **Error handling + QA** — §6 of the plan, run the §8 checklist.

## Compatibility notes

- Firefox MV3 uses an event page (`background.scripts`, `persistent: false`),
  not a service worker. State lives in module-scope variables; persist what must
  survive in `storage.local`.
- Per-tab side panel uses `browser.sidebarPanel` (Firefox 128+), not Chrome's
  `browser.sidePanel`. See the plan §3/§9.
