// Checkpoint 1 skeleton: show the active tab's URL and trigger select-area.
const tabUrlEl = document.getElementById("tabUrl");
const translateButton = document.getElementById("translateButton");

async function loadActiveTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url) {
    tabUrlEl.textContent = tab.url;
  } else {
    tabUrlEl.textContent = "No active tab";
  }
}

translateButton.addEventListener("click", async () => {
  try {
    // Open the sidebar from this user gesture (Firefox requires it).
    // Call before any await so the gesture is captured.
    await browser.sidebarAction.open();
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      tabUrlEl.textContent = "No active tab";
      return;
    }
    console.log("popup: select-area -> tab", tab.id);
    const response = await browser.runtime.sendMessage({ type: "select-area", tabId: tab.id });
    console.log("popup: response", response);
    if (!response || !response.ok) {
      tabUrlEl.textContent = "Failed to start: " + (response && response.error || "?");
    } else {
      tabUrlEl.textContent = "Select an area on the page...";
    }
  } catch (err) {
    tabUrlEl.textContent = "Failed to start: " + err;
  }
});

loadActiveTab();
