// translate-area output page. Shared by the side panel and "new tab" modes.
// On load it reads ?doc= from the URL. If empty (opened right when an area is
// selected) it adopts the doc via a runtime "doc-open" message, then reloads so
// it connects its "doc:<docId>" port. Chunks/errors arrive over that port.

let params = new URLSearchParams(location.search);
let docId = params.get("doc") || "";

const els = {
  title: document.getElementById("docTitle"),
  meta: document.getElementById("docMeta"),
  output: document.getElementById("output"),
  stop: document.getElementById("stopButton"),
  copy: document.getElementById("copyButton"),
  openTab: document.getElementById("openTabButton"),
  cachedBanner: document.getElementById("cachedBanner"),
  errorBanner: document.getElementById("errorBanner"),
  debugLogs: document.getElementById("debugLogs"),
  refresh: document.getElementById("refreshButton")
};

let port = null;
let currentDoc = null;
let streaming = false;
let debugEnabled = true;

// The debug checkbox in Options toggles sidebar logging too, so read the
// setting here (the background reads it for its own console logs).
const debugDetails = document.getElementById("debug");
async function syncDebug() {
  try {
    const { debug } = await browser.storage.local.get("debug");
    debugEnabled = debug !== false;
  } catch { debugEnabled = true; }
  if (debugDetails) debugDetails.hidden = !debugEnabled;
}

function log(text) {
  if (!debugEnabled) return;
  const line = document.createElement("span");
  line.textContent = `[${new Date().toLocaleTimeString()}] ${text}\n`;
  els.debugLogs.appendChild(line);
  els.debugLogs.scrollTop = els.debugLogs.scrollHeight;
}

function connectPort() {
  if (!docId) return;
  port = browser.runtime.connect({ name: "doc:" + docId });
  port.onMessage.addListener((msg) => {
    log("port " + port.name + " got message -> " + msg.type);
    if (msg.type === "doc-meta") {
      currentDoc = msg.doc;
      renderMeta(msg.doc);
      if (msg.doc.status === "small") {
        showSmall();
      } else if (msg.doc.cached && msg.doc.translated) {
        showCached(msg.doc.translatedAt, msg.doc.translated);
      }
    } else if (msg.type === "chunk") {
      appendText(msg.text);
    } else if (msg.type === "done") {
      streaming = false;
      els.stop.textContent = "Stop";
      if (msg.stopped) showStopped();
      else if (msg.cached) showCached(msg.translatedAt, msg.text);
    } else if (msg.type === "error") {
      streaming = false;
      els.stop.textContent = "Stop";
      showError(msg.message);
    }
  });
  port.onDisconnect.addListener(() => {});
}

function appendText(text) {
  log("appendText -> " + text.slice(0, 40));
  const p = document.createElement("span");
  p.textContent = text;
  els.output.appendChild(p);
}

function showError(message) {
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove("hidden");
}

// Selection had too little text to translate (plan §6.3).
function showSmall() {
  els.output.innerHTML = "";
  const b = document.createElement("p");
  b.className = "banner";
  b.textContent = "Selected area has little text — try selecting a larger block.";
  els.output.appendChild(b);
}

// User pressed Stop; keep the partial translation already appended and flag it
// (plan §6.4).
function showStopped() {
  const b = document.createElement("p");
  b.className = "banner error";
  b.textContent = "Stopped early. Partial translation kept above.";
  els.output.appendChild(b);
  els.output.scrollTop = els.output.scrollHeight;
}

function showCached(translatedAt, text) {
  if (translatedAt) {
    els.cachedBanner.textContent =
      "Cached — translated " + new Date(translatedAt).toLocaleString() + " — Refresh";
    els.cachedBanner.classList.remove("hidden");
  }
  if (text) appendText(text);
}

function renderMeta(doc) {
  els.title.textContent = doc.sourceTitle || "translate-area";
  els.meta.textContent = doc.sourceUrl;
  els.output.innerHTML = "";
  const hint = els.output.querySelector(".hint");
  if (hint) hint.remove();
}

// Adopt a doc when opened empty (or re-adopt if already shown).
browser.runtime.onMessage.addListener((message) => {
  if (message.type === "doc-open") {
    console.log("output: doc-open ->", message.doc.id);
    if (docId === "" || docId === message.doc.id) {
      docId = message.doc.id;
      location.search = "?doc=" + encodeURIComponent(docId); // reload + reconnect port
    }
  }
});

els.stop.addEventListener("click", async () => {
  if (port) port.postMessage({ type: "stop" });
  else browser.runtime.sendMessage({ type: "stop-doc", id: docId });
});

els.copy.addEventListener("click", async () => {
  await navigator.clipboard.writeText(els.output.textContent || "");
});

els.openTab.addEventListener("click", async () => {
  await browser.tabs.create({ url: location.href });
});

els.refresh.addEventListener("click", async () => {
  els.output.innerHTML = "";
  els.cachedBanner.classList.add("hidden");
  streaming = true;
  els.stop.textContent = "Stop";
  try {
    await browser.runtime.sendMessage({ type: "retranslate", id: docId });
  } catch (_) { /* page will receive done/error over the port */ }
});

// The side panel outlives an Options edit, so repaint when the theme setting
// changes there instead of waiting for the next reload. The popup and the
// new-tab view are short-lived and pick the value up in theme/boot.js.
browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.theme) taApplyTheme(changes.theme.newValue);
});

syncDebug();
connectPort();
