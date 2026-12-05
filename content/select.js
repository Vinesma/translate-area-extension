// translate-area — ISOLATED world content script.
// Hover-highlight candidate containers, capture on click, extract text.

const CANDIDATE_TAGS = new Set([
  "article", "section", "main", "aside", "div", "li",
  "blockquote", "table", "td", "figure"
]);
const MIN_CHARS = 200;
const LABEL_MIN_CHARS = 100;

let active = false;
let highlightEl = null;
let labelEl = null
let rafId = null;

function ensureLabel() {
  if (!labelEl) {
    labelEl = document.createElement("div");
    labelEl.className = "ta-label";
    labelEl.setAttribute("style", [
      "position:fixed;z-index:2147483647;pointer-events:none;",
      "background:#0060df;color:#fff;font-size:12px;padding:2px 8px;border-radius:3px;",
      "font-family:sans-serif;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.3)"
    ].join(""));
    document.body.appendChild(labelEl);
  }
  return labelEl;
}

function clearHighlight() {
  if (highlightEl) {
    highlightEl.style.outline = "";
    highlightEl = null;
  }
  if (labelEl) {
    labelEl.remove();
    labelEl = null;
  }
}

function findCandidate(from) {
  let el = from;
  const root = document.body || document.documentElement;
  while (el && el !== root && el.nodeType === 1) {
    if (CANDIDATE_TAGS.has(el.tagName.toLowerCase()) &&
        el.innerText && el.innerText.trim().length >= MIN_CHARS) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

function positionLabel(el) {
  const r = el.getBoundingClientRect();
  ensureLabel().style.left = r.left + "px";
  ensureLabel().style.top = r.top + "px";
}

function onMouseOver(e) {
  if (!active || !e.target || e.target.nodeType !== 1) return;
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    const candidate = findCandidate(e.target);
    if (candidate === highlightEl) {
      if (labelEl) positionLabel(highlightEl);
      return;
    }
    clearHighlight();
    highlightEl = candidate;
    if (highlightEl) {
      highlightEl.style.outline = "2px solid #4a90d9";
      highlightEl.style.outlineOffset = "-2px";
      const count = highlightEl.innerText.trim().length;
      ensureLabel().textContent = count >= LABEL_MIN_CHARS ? count + " chars" : "";
      positionLabel(highlightEl);
    }
  });
}

function cleanupText(text) {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function extract(el, sourceUrl, sourceTitle, maxChars) {
  const raw = cleanupText(el.innerText || "");
  let truncated = false;
  if (raw.length > maxChars) {
    let cut = raw.lastIndexOf("\n\n", maxChars);
    if (cut === -1) cut = Math.max(0, maxChars);
    return { text: raw.slice(0, cut).trim(), charCount: cut, truncated: true };
  }
  return { text: raw, charCount: raw.length, truncated: false };
}

async function onDocClick(e) {
  if (!active) return;
  const candidate = findCandidate(e.target);
  if (!candidate) return;
  exitMode();
  const { maxChars } = await browser.storage.local.get(["maxChars"]);
  const { text, charCount, truncated } = extract(
    candidate, location.href, document.title, maxChars || 20000
  );
  if (text.length < 100) {
    window.postMessage({ source: "translate-area", level: "small", count: text.length }, "*");
  }
  browser.runtime.sendMessage({
    type: "extracted",
    text, charCount, truncated,
    sourceUrl: location.href, sourceTitle: document.title
  });
}

function onKeydown(e) {
  // Escape cancels the selection (otherwise a click on a non-target leaves the
  // crosshair stuck, since onDocClick returns early without exiting).
  if (e.key === "Escape") exitMode();
}

function enterMode() {
  active = true;
  document.body.classList.add("ta-select-mode");
  document.body.style.cursor = "crosshair";
  document.addEventListener("mouseover", onMouseOver, true);
  document.addEventListener("click", onDocClick, true);
  document.addEventListener("keydown", onKeydown, true);
  ensureLabel();
}

function exitMode() {
  active = false;
  document.body.classList.remove("ta-select-mode");
  document.body.style.cursor = "";
  document.removeEventListener("mouseover", onMouseOver, true);
  document.removeEventListener("click", onDocClick, true);
  document.removeEventListener("keydown", onKeydown, true);
  clearHighlight();
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
}

browser.runtime.onMessage.addListener((message) => {
  if (message.type === "select-mode") {
    console.log("content: select-mode ->", message.on);
    message.on ? enterMode() : exitMode();
  }
});
