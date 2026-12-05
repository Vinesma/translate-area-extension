// translate-area — background event page (Firefox MV3)
// State lives in module-scope variables; the event page can be torn down when
// idle, so anything that must survive persistence goes in storage.local.

import { getSettings, getCached, setCached, cacheKey } from "./lib/store.js";
import { streamCompletion, loadModel } from "./lib/llama.js";

// Debug logging toggle, kept in sync from settings so it can be switched off
// without editing code. Guard every console.log below with `if (debugEnabled)`.
let debugEnabled = true;
async function syncDebug() {
  try { debugEnabled = (await getSettings()).debug; }
  catch { debugEnabled = true; }
}

// ---- Doc state (Map) -----------------------------------------------------
// docId -> { id, sourceUrl, sourceTitle, text, charCount, truncated,
//            translated, translatedAt, status }
const docs = new Map();

// Track the originating tab and the in-flight doc so a mid-extraction
// navigation can cancel the stream and drop state (plan §6.5).
let selectTabId = null;
let streamingDocId = null;

function clearStreamingMarker() { streamingDocId = null; }

function makeDocId(sourceUrl, text) {
  const str = JSON.stringify([sourceUrl, text]);
  // btoa only accepts Latin-1; encode UTF-8 bytes so Unicode text works.
  const latin1 = new TextEncoder().encode(str)
    .reduce((acc, byte) => acc + String.fromCharCode(byte), "");
  return btoa(latin1)
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function getOrCreateDoc(sourceUrl, sourceTitle, text, charCount, truncated) {
  const id = makeDocId(sourceUrl, text);
  if (!docs.has(id)) {
    docs.set(id, {
      id, sourceUrl, sourceTitle, text,
      charCount, truncated,
      translated: null, translatedAt: null, status: "idle"
    });
  }
  return docs.get(id);
}

// ---- Output surface ------------------------------------------------------
function outputUrl(docId) {
  return browser.runtime.getURL("sidepanel/index.html") + "?doc=" + encodeURIComponent(docId);
}

// ---- Streaming ports -----------------------------------------------------
// docId -> Set<port>. Output pages connect "doc:<docId>" and receive chunks.
const ports = new Map();

// onPort (Firefox 128+) is a newer alias for the stable onConnect; fall back
// so the listener registers even if onPort isn't exposed in a given build.
const onConnect = browser.runtime.onPort || browser.runtime.onConnect;
onConnect.addListener((port) => {
  const id = port.name.replace(/^doc:/, "");
  if (!id) return;
  if (!ports.has(id)) ports.set(id, new Set());
  ports.get(id).add(port);
  if (debugEnabled) console.log("bg: port added ->", id, "count=", ports.get(id).size);
  // Handshake: seed current state so a (re)opened page can pull it.
  const doc = docs.get(id);
  if (doc) {
    const { controller, ...safeDoc } = doc; // AbortController isn't cloneable
    port.postMessage({ type: "doc-meta", doc: safeDoc });
  }
  port.onMessage.addListener((msg) => {
    if (msg.type === "stop") {
      const doc = docs.get(id);
      if (doc) {
        doc.status = "stopped";
        if (doc.controller) doc.controller.abort();
      }
    }
  });
  port.onDisconnect.addListener(() => {
    const set = ports.get(id);
    if (set) { set.delete(port); if (debugEnabled) console.log("bg: port removed ->", id, "count=", set.size); if (set.size === 0) ports.delete(id); }
  });
});

async function openOutput(tabId, docId) {
  const settings = await getSettings();
  const url = outputUrl(docId);
  if (settings.outputMode === "tab") {
    await browser.tabs.create({ url });
    return;
  }
  // Side panel: the caller (popup click or command) opens the sidebar from a
  // user gesture. The default panel loads without ?doc=; the background then
  // sends a "doc-open" message (in the extracted handler) so the page sets its
  // URL and reconnects the port.
}

async function openSidebar() {
  await browser.sidebarAction.open();
}

// ---- Streaming (checkpoint 3) -------------------------------------------
// Drive lib/llama.js `streamCompletion` in the background and push chunks to
// the output page(s) over their `doc:<docId>` port. The doc keeps the fully
// accumulated translation (for the checkpoint-4 cache) and an AbortController
// so the Stop button can abort the in-flight fetch.
function formatError(err, settings) {
  // Network-level failure: llama-server not running / unreachable (plan §6.1).
  if (err.name === "TypeError") {
    return `llama-server unreachable at ${settings.llamaBase}. Is it running?`;
  }
  // HTTP error already carries "HTTP <status> <detail>" (plan §6.2).
  return String(err);
}

async function startStreaming(docId, options) {
  const doc = docs.get(docId);
  if (!doc || doc.status === "streaming") return;
  const force = options && options.force;
  const settings = await getSettings();
  await syncDebug();
  const push = (message) => {
    if (debugEnabled) console.log("bg: push ->", message.type, message.text ? message.text.slice(0, 20) : "");
    const portSet = ports.get(docId);
    if (portSet) for (const port of portSet) {
      if (debugEnabled) console.log("bg: push port ->", port.name);
      port.postMessage(message);
    }
  };
  // Cache hit: serve the stored translation instantly (plan §5.3).
  if (!force) {
    const cached = await getCached(doc.sourceUrl, doc.text);
    if (cached) {
      doc.translated = cached.text;
      doc.translatedAt = cached.translatedAt;
      doc.cached = true;
      doc.status = "done";
      push({ type: "done", cached: true, translatedAt: cached.translatedAt, text: cached.text });
      return;
    }
  }
  doc.status = "streaming";
  doc.translated = "";
  streamingDocId = docId;
  const controller = new AbortController();
  doc.controller = controller;
  try {
    // Auto-load the selected model before translating so the user doesn't
    // need to pass --model at llama-server startup.
    await loadModel(settings, controller.signal);
    await streamCompletion(
      settings.llamaBase, settings.model, settings.systemPrompt,
      doc.text, settings, (text) => {
        doc.translated += text;
        if (debugEnabled) console.log("bg: chunk ->", text.slice(0, 20));
        push({ type: "chunk", text });
      },
      controller.signal
    );
    if (doc.status === "streaming") {
      doc.status = "done";
      doc.translatedAt = new Date().toISOString();
      doc.cached = false;
      // Persist the finished translation so it survives event-page teardown.
      try {
        await setCached({
          key: await cacheKey(doc.sourceUrl, doc.text),
          text: doc.translated,
          translatedAt: doc.translatedAt,
          model: settings.model,
          sourceUrl: doc.sourceUrl,
          title: doc.sourceTitle,
          truncated: doc.truncated
        });
      } catch (cacheErr) {
        if (debugEnabled) console.log("bg: cache write failed", cacheErr);
      }
    }
    clearStreamingMarker();
    push({ type: "done" });
  } catch (err) {
    if (doc.status === "stopped") {
      // User stopped it; keep partial output and flag it (plan §6.4).
      clearStreamingMarker();
      push({ type: "done", stopped: true });
    } else if (doc.status === "streaming") {
      doc.status = "error";
      clearStreamingMarker();
      push({ type: "error", message: formatError(err, settings) });
    }
  }
}

// ---- Messaging -----------------------------------------------------------
browser.runtime.onMessage.addListener(async (message, sender, sendResponse) => {
  if (message.type === "select-area") {
    const tabId = message.tabId || sender.tab && sender.tab.id;
    if (!tabId) {
      sendResponse({ ok: false, error: "no active tab" });
      return;
    }
    await syncDebug();
    if (debugEnabled) console.log("bg: select-area -> tab", tabId, "sender", sender.tab && sender.tab.id);
    selectTabId = tabId;
    browser.tabs.sendMessage(tabId, { type: "select-mode", on: true })
      .then(() => { if (debugEnabled) console.log("bg: select-mode sent"); return getSettings().then(set => openOutput(tabId, message.docId || null)); })
      .then(() => { if (debugEnabled) console.log("bg: output opened"); sendResponse({ ok: true }); })
      .catch(err => { if (debugEnabled) console.log("bg: error", err); sendResponse({ ok: false, error: String(err) }); });
    return true; // async
  }

  if (message.type === "extracted") {
    const doc = getOrCreateDoc(
      message.sourceUrl, message.sourceTitle, message.text,
      message.charCount, message.truncated
    );
    // Tell every output page (side panel / new tab) to adopt this doc. Strip
    // the AbortController, which is not structured-clonable across the runtime
    // boundary (and would break the 2nd+ extraction of the same text).
    const { controller, ...safeDoc } = doc;
    browser.runtime.sendMessage({ type: "doc-open", doc: safeDoc });
    // Too little text to translate usefully (plan §6.3): mark the doc and skip
    // streaming. The output page reads doc.status from its doc-meta seed.
    if ((message.charCount || 0) < 100) {
      doc.status = "small";
      sendResponse({ ok: true, id: doc.id });
      return;
    }
    startStreaming(doc.id);
    sendResponse({ ok: true, id: doc.id });
    return;
  }

  if (message.type === "open-doc") {
    const doc = docs.get(message.id);
    if (!doc) {
      sendResponse({ ok: false, error: "unknown doc" });
      return;
    }
    openOutput(message.tabId, doc.id).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "stop-doc") {
    const doc = docs.get(message.id);
    if (doc) {
      doc.status = "stopped";
      if (doc.controller) doc.controller.abort();
    }
    sendResponse({ ok: true });
    return;
  }

  if (message.type === "retranslate") {
    // Refresh button: force a fresh translate, bypassing the cache.
    const doc = docs.get(message.id);
    if (!doc) {
      sendResponse({ ok: false, error: "unknown doc" });
      return;
    }
    startStreaming(doc.id, { force: true });
    sendResponse({ ok: true });
    return;
  }

  sendResponse({ ok: false });
  return;
});

// ---- Commands (Alt+T) ----------------------------------------------------
browser.commands.onCommand.addListener(async (command) => {
  if (command === "translate-area") {
    await openSidebar();
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab) browser.runtime.sendMessage({ type: "select-area", tabId: tab.id });
  }
});

// ---- Context menu --------------------------------------------------------
browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "translate-area") {
    browser.runtime.sendMessage({ type: "select-area", tabId: tab.id });
  }
});

browser.contextMenus.create({
  id: "translate-area",
  title: "Translate area",
  contexts: ["page"]
});

// ---- Startup -------------------------------------------------------------
browser.runtime.onInstalled.addListener(async () => {
  // Nothing required at install for v1. Settings use defaults.
});

// ---- Navigation (plan §6.5) ----------------------------------------------
// If the originating tab navigates away while a translation is in flight, the
// selected area is gone: abort the in-flight stream and drop its state.
browser.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url && info.status === "complete" && selectTabId && tabId === selectTabId) {
    cancelStreamingDoc("page navigated");
  }
});
browser.tabs.onRemoved.addListener((tabId) => {
  if (selectTabId && tabId === selectTabId) {
    cancelStreamingDoc("tab closed");
  }
});

function cancelStreamingDoc(reason) {
  const doc = streamingDocId && docs.get(streamingDocId);
  if (doc && doc.status === "streaming") {
    doc.status = "error";
    if (doc.controller) doc.controller.abort();
    clearStreamingMarker();
    selectTabId = null;
    pushError(doc.id, reason);
  }
}

function pushError(docId, message) {
  const portSet = ports.get(docId);
  if (portSet) for (const port of portSet) port.postMessage({ type: "error", message });
}
