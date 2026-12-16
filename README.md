# Standalone trial module — 5-day free trial, no sign-up

Drop-in trial system for a Chrome MV3 extension. The trial starts on **first use**
(not install), lasts **5 days**, needs **no account**, and can be **claimed** into a
real account later when you add sign-up.

## What's inside
| Path | What |
|---|---|
| `extension/trial.js` | The module. One file, no build step, no dependencies. |
| `extension/` (manifest, background, popup) | Working demo extension — load it unpacked and click. |
| `extension/content-example.js` | How to gate a feature icon in a content script. |
| `server/server.mjs` | Reference backend (Node 18+, zero dependencies). |
| `test/trial.test.mjs` | 6 tests: start/expiry/no-restart/clock-rollback/reinstall/claim/offline. |

## Try the demo (2 minutes, local mode)
1. `chrome://extensions` → enable Developer mode → **Load unpacked** → select `extension/`.
2. Click the extension icon → **Use the feature**. Trial starts, popup shows days left.
3. **Reset trial (dev only)** wipes it so you can test first-run again.

Local mode needs no backend, but a user can reset it by clearing storage or
reinstalling. Use it for an MVP or for gating cheap features only.

## Production setup (server mode, recommended)
1. Run the backend somewhere HTTPS:
   ```bash
   TRIAL_SECRET=<long-random-string> node server/server.mjs   # PORT env optional
   ```
   Before real users: swap the in-memory store for a database, implement
   `verifyUserToken()` with your auth, and make your feature endpoints accept
   the trial token with trial limits (actions/day, no paid credits).
2. In your extension, copy `trial.js` in and add `"storage"` to manifest permissions.
3. Gate your feature:
   ```js
   importScripts('trial.js'); // background worker; or <script> in popup/content
   const trial = Trial.createTrial({
     apiBase: 'https://api.yourapp.com',
     trialDays: 5,
     getAuthToken: async () => (await chrome.storage.local.get('authToken')).authToken || null,
   });

   async function onFeatureIconClick() {
     const state = await trial.ensure();   // starts trial on first click
     if (state.allowed) openMenu(state.status === 'active'
       ? `Free trial — ${state.daysLeft} day(s) left` : undefined);
     else showSignupWall('Your 5-day free trial has ended.');
   }
   ```
4. Send `await trial.getAccessToken()` as the Bearer token to your API — it returns
   the user token when signed in, otherwise the trial token.

## Adding sign-up later (claim flow)
After the user creates an account / logs in, call once:
```js
await trial.claim(userAuthToken);
```
The server links the anonymous trial (prompts, settings, usage) to the account,
and the extension stops depending on the trial clock. Users keep their setup and
don't get a second trial.

## How abuse is handled
- Trial is keyed to a random install ID on the server; **reinstalling resumes the
  same expiry**, it never extends.
- Server clock decides expiry; the client syncs a server-time offset, and clock
  rollback on the client is ignored.
- `/trial/start` is rate-limited per IP (default 5 per 30 days, configurable).
- Network failure never silently falls back to a local trial.
- Perfect prevention without sign-up is impossible — this makes abuse
  uneconomical without invasive fingerprinting (which store policy dislikes).

## API
- `trial.ensure()` → `{status: 'none'|'active'|'expired'|'claimed'|'authenticated', allowed, daysLeft, expiresAt, mode}`
- `trial.status()` → same, read-only (does not start the trial)
- `trial.getAccessToken()` → user token or trial token or `null`
- `trial.claim(userAuthToken)` → link trial to account
- `trial.resetForDev()` → wipe state (requires `{dev: true}`)
- Config: `trialDays`, `apiBase`, `namespace`, `getAuthToken`, `refreshOnEnsure`
  (re-sync expiry from server on each `ensure()`), `onChange`, `dev`.

## Tests
```bash
node --test test/trial.test.mjs
```
