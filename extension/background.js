/* global chrome */
// Rewaa Helper – background service worker.
// Phase 0: the toolbar button opens the app (index.html) in a tab, or focuses
// the tab that already has it open. Phase 5 (upload) runs from the app page itself:
// Zoho calls inside the open Zoho tab (chrome.scripting), platform calls by fetch.

const APP_URL = chrome.runtime.getURL('index.html');

chrome.action.onClicked.addListener(async () => {
  const [open] = await chrome.tabs.query({ url: APP_URL + '*' });
  if (open && open.id != null) {
    await chrome.tabs.update(open.id, { active: true });
    if (open.windowId != null) await chrome.windows.update(open.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: APP_URL });
});
