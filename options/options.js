// translate-area options page. Settings live in storage.local.

const keys = [
  "llamaBase", "model", "systemPrompt", "temperature", "modelLoadDelay",
  "chunkSize", "maxChars", "outputMode", "apiKey", "apiHeader", "theme"
];

const els = {};
keys.forEach((k) => { els[k] = document.getElementById(k); });
els.testButton = document.getElementById("testButton");
els.refreshModels = document.getElementById("refreshModels");
els.modelSelect = document.getElementById("modelSelect");
els.debug = document.getElementById("debug");
const testResult = document.getElementById("testResult");
const saveStatus = document.getElementById("saveStatus");
const cacheStatus = document.getElementById("cacheStatus");

async function load() {
  const settings = await browser.storage.local.get([...keys, "debug"]);
  els.llamaBase.value = settings.llamaBase || "";
  els.model.value = settings.model || "";
  els.systemPrompt.value = settings.systemPrompt || "";
  els.temperature.value = settings.temperature ?? 0.2;
  els.modelLoadDelay.value = settings.modelLoadDelay ?? 1500;
  els.chunkSize.value = settings.chunkSize ?? 3000;
  els.maxChars.value = settings.maxChars ?? 20000;
  els.outputMode.value = settings.outputMode || "sidePanel";
  els.apiKey.value = settings.apiKey || "";
  els.apiHeader.value = settings.apiHeader || "x-api-key";
  els.debug.checked = settings.debug !== false;
  els.theme.value = settings.theme === "light" || settings.theme === "dark" ? settings.theme : "auto";
  // Also re-seeds the localStorage copy, which repairs the boot cache after a
  // temporary add-on is reloaded under a fresh UUID (and drops localStorage).
  applyTheme();
}

// Mirror the select into localStorage — the synchronous cache theme/boot.js reads
// before first paint — and repaint this document so the choice is visible where
// it was made. storage.local, written by save(), stays the source of truth.
function applyTheme() {
  const mode = els.theme.value === "light" || els.theme.value === "dark" ? els.theme.value : "auto";
  try {
    localStorage.setItem(TA_THEME_STORAGE_KEY, mode);
  } catch { /* no localStorage: boot.js falls back to "auto" */ }
  taApplyTheme(mode);   // from theme/boot.js
}

async function save() {
  const value = (k) => {
    const el = els[k];
    if (k === "temperature") return parseFloat(el.value);
    if (k === "chunkSize" || k === "maxChars" || k === "modelLoadDelay") return parseInt(el.value, 10);
    return el.value;
  };
  const patch = {};
  keys.forEach((k) => { patch[k] = value(k); });
  patch.debug = els.debug.checked;
  patch.llamaBase = (patch.llamaBase || "").replace(/\/+$/, "");
  await browser.storage.local.set(patch);
  saveStatus.textContent = "Saved.";
  setTimeout(() => { saveStatus.textContent = ""; }, 2000);
}

function normalizeBase(base) {
  return base.replace(/\/+$/, "");
}

function authHeaders() {
  const apiKey = els.apiKey.value.trim();
  const apiHeader = els.apiHeader.value.trim();
  const headers = { Accept: "application/json" };
  if (apiKey) headers[apiHeader || "x-api-key"] = apiKey;
  return headers;
}

async function testConnection() {
  const base = normalizeBase(els.llamaBase.value);
  testResult.textContent = "…";
  try {
    const res = await fetch(base + "/v1/models", { headers: authHeaders() });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const list = data.data || [];
    testResult.textContent = `OK — ${list.length} model(s) available.`;
    if (list.length && !els.model.value) {
      els.model.value = list[0].id;
    }
  } catch (err) {
    testResult.textContent = `Error: ${err.message}`;
  }
}

async function clearCache() {
  const { clearCache: clearCacheDb, cacheCount } = await import("../lib/store.js");
  try {
    const before = await cacheCount();
    await clearCacheDb();
    cacheStatus.textContent = `Cleared ${before} cached translation(s).`;
    setTimeout(() => { cacheStatus.textContent = ""; }, 3000);
  } catch (err) {
    cacheStatus.textContent = `Error: ${err.message}`;
  }
}

async function refreshModels() {
  const base = normalizeBase(els.llamaBase.value);
  try {
    const res = await fetch(base + "/v1/models", { headers: authHeaders() });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const list = (data.data || []).map((m) => m.id).filter(Boolean);
    els.modelSelect.innerHTML = list.map((id) => `<option value="${id}">${id}</option>`).join("") || "";
  } catch (err) {
    els.modelSelect.innerHTML = `<option value="">error: ${err.message}</option>`;
  }
}

els.llamaBase.addEventListener("change", () => {
  els.llamaBase.value = normalizeBase(els.llamaBase.value);
});
els.testButton.addEventListener("click", testConnection);
els.clearCache = document.getElementById("clearCache");
els.clearCache.addEventListener("click", clearCache);
els.refreshModels.addEventListener("click", refreshModels);
document.getElementById("saveButton")?.addEventListener("click", save);
els.outputMode.addEventListener("change", save);
els.debug.addEventListener("change", save);
els.theme.addEventListener("change", async () => {
  await save();
  applyTheme();
});
els.modelSelect.addEventListener("change", () => {
  els.model.value = els.modelSelect.value;
  save();
});

load();
