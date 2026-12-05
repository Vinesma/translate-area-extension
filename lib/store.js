// translate-area — settings + cache (checkpoint 4 expands the cache).

export const DEFAULT_SETTINGS = {
    llamaBase: "http://127.0.0.1:8080",
    model: "",
    systemPrompt:
        "You are a professional Japanese-to-English translator. Translate the user's Japanese text into natural, fluent English. Preserve meaning, tone, and paragraph structure. Output only the translation.",
    temperature: 0.2,
    modelLoadDelay: 1500,
    chunkSize: 3000,
    maxChars: 20000,
    outputMode: "sidePanel",
    apiKey: "",
    apiHeader: "x-api-key",
    debug: true,
    theme: "auto",
};

export async function getSettings() {
    const stored = await browser.storage.local.get(
        Object.keys(DEFAULT_SETTINGS),
    );
    return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(patch) {
    const current = await getSettings();
    await browser.storage.local.set({ ...current, ...patch });
    return getSettings();
}

// ---- Translation cache (IndexedDB) ---------------------------------------
// Persist finished translations so they survive the background event page's
// teardown. Key -> { key, text, translatedAt, model, sourceUrl, title,
// truncated }. The key is sha256(sourceUrl + "\n" + text) so the same selected
// text maps to the same entry (checkpoint 4 / plan §5.3).

const DB_NAME = "translate-area";
const CACHE_STORE = "translations";
let dbPromise = null;

export function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(CACHE_STORE)) {
                db.createObjectStore(CACHE_STORE, { keyPath: "key" });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return dbPromise;
}

export async function cacheKey(sourceUrl, text) {
    const data = new TextEncoder().encode(sourceUrl + "\n" + text);
    const hash = await crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(hash)]
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
}

// Returns the cached entry for (sourceUrl, text) or null.
export async function getCached(sourceUrl, text) {
    const key = await cacheKey(sourceUrl, text);
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const req = db
            .transaction(CACHE_STORE, "readonly")
            .objectStore(CACHE_STORE)
            .get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

// Stores a finished translation. entry must include { key, text, translatedAt,
// model, sourceUrl, title, truncated }.
export async function setCached(entry) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE, "readwrite");
        const req = tx.objectStore(CACHE_STORE).put(entry);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}

// Returns the number of cached translations currently stored (0 if none).
export async function cacheCount() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const req = db
            .transaction(CACHE_STORE, "readonly")
            .objectStore(CACHE_STORE)
            .count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => reject(req.error);
    });
}

// Clears every cached translation. Called from the Options "Clear cache" button.
export async function clearCache() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE, "readwrite");
        const req = tx.objectStore(CACHE_STORE).clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}
