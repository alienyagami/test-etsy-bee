// Demo background worker. In your extension, gate your feature the same way:
// when the user clicks your icon/menu, ask the trial first, then open the UI.
importScripts('trial.js');

const trial = Trial.createTrial({
  trialDays: 5,
  // Set this to your backend to enable server mode (recommended).
  // Leave null to try local mode with zero setup.
  apiBase: null, // e.g. 'http://localhost:8787'
  dev: true,
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'TRIAL_ENSURE') sendResponse({ ok: true, state: await trial.ensure() });
      else if (msg.type === 'TRIAL_STATUS') sendResponse({ ok: true, state: await trial.status() });
      else if (msg.type === 'TRIAL_RESET_DEV') { await trial.resetForDev(); sendResponse({ ok: true }); }
      else sendResponse({ ok: false, error: 'unknown message' });
    } catch (e) {
      sendResponse({ ok: false, error: e.message, code: e.code });
    }
  })();
  return true; // async response
});
