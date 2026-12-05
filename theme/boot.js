// translate-area — theme resolver for the side panel, the popup and options.
//
// Loaded with a plain <script src> from <head>, before the stylesheets, so it
// runs while the document is still parsing and before first paint. It has to
// stay synchronous, dependency-free, and a *classic* script:
//
//   - browser.storage.local is async, so resolving the theme from storage after
//     load paints the light palette first and flips a few ms later — a visible
//     flash on every popup open and every side-panel reload with ?doc=.
//   - type="module" scripts are deferred, which reintroduces exactly that flash.
//
// localStorage is the synchronous boot cache: every page of an extension shares
// its moz-extension://<uuid> origin, and options.js writes the chosen mode there
// next to storage.local, which stays the source of truth. A missing or
// unreadable cache (e.g. a temporary add-on reloaded under a fresh UUID) falls
// back to "auto", i.e. the OS setting — never to an unstyled or wrong palette.

// Defined once here; options.js and sidepanel.js reuse it.
var TA_THEME_STORAGE_KEY = "ta-theme";

// The cached mode, or null when absent or when storage is unavailable.
function taStoredTheme() {
  try {
    return localStorage.getItem(TA_THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

// "light" and "dark" force a palette; anything else — "auto", a missing value,
// garbage — follows prefers-color-scheme.
function taApplyTheme(stored) {
  const mode = stored === "light" || stored === "dark" ? stored : "auto";
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = mode === "auto" ? (dark ? "dark" : "light") : mode;
}

taApplyTheme(taStoredTheme());

// The OS can flip while a page is open, which only matters in "auto" mode.
// Re-reading the cache keeps a forced light/dark ignoring the OS.
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  taApplyTheme(taStoredTheme());
});