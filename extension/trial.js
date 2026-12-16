/**
 * trial.js — 5-day free trial without sign-up, for Chrome MV3 extensions.
 *
 * Two modes:
 *  - Server mode (recommended): set `apiBase`. Your backend issues an anonymous
 *    trial token tied to a random install ID and decides expiry on its clock.
 *    Reinstalling does not restart the trial. See ../server/server.mjs.
 *  - Local mode: omit `apiBase`. Trial lives only in chrome.storage.local.
 *    Zero backend, but a user can reset it by clearing storage/reinstalling.
 *    Fine for an MVP; do not gate anything expensive on it alone.
 *
 * Usage (background service worker, popup, or content script):
 *   importScripts('trial.js'); // or <script src="trial.js">
 *   const trial = Trial.createTrial({ apiBase: 'https://api.yourapp.com' });
 *   const state = await trial.ensure();       // starts trial on first call
 *   if (state.status === 'active') openMenu(`Trial: ${state.daysLeft} days left`);
 *   if (state.status === 'expired') showSignupWall();
 *
 * When you add sign-up later:
 *   await trial.claim(userAuthToken);         // links trial data to the account
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.Trial = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const DAY_MS = 24 * 60 * 60 * 1000;

  class TrialError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  function chromeStorageAdapter() {
    const area = (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) || null;
    if (!area) return null;
    return {
      get: (key) => new Promise((res) => area.get([key], (r) => res(r ? r[key] : undefined))),
      set: (obj) => new Promise((res) => area.set(obj, () => res())),
      remove: (keys) => new Promise((res) => area.remove(keys, () => res())),
    };
  }

  function memoryStorageAdapter() {
    const map = new Map();
    return {
      get: async (key) => map.get(key),
      set: async (obj) => { for (const [k, v] of Object.entries(obj)) map.set(k, v); },
      remove: async (keys) => { for (const k of [].concat(keys)) map.delete(k); },
      _map: map,
    };
  }

  function newInstallId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'inst-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }

  function createTrial(config = {}) {
    const trialDays = config.trialDays ?? 5;
    const apiBase = config.apiBase ? String(config.apiBase).replace(/\/$/, '') : null;
    const ns = config.namespace || 'trial';
    const now = config.now || (() => Date.now());
    const fetchImpl = config.fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
    const storage = config.storage || chromeStorageAdapter() || memoryStorageAdapter();
    const getAuthToken = config.getAuthToken || null; // async () => string|null
    const onChange = config.onChange || null;
    const STATE_KEY = `${ns}_state_v1`;
    const INSTALL_KEY = `${ns}_install_id`;
    let startingPromise = null;

    async function loadState() { return (await storage.get(STATE_KEY)) || null; }
    async function saveState(state) {
      await storage.set({ [STATE_KEY]: state });
      if (onChange) { try { onChange(publicState(state)); } catch (_) {} }
      return state;
    }
    async function installId() {
      let id = await storage.get(INSTALL_KEY);
      if (!id) { id = newInstallId(); await storage.set({ [INSTALL_KEY]: id }); }
      return id;
    }
    // Guard against the user turning their clock back to extend a local trial.
    // In server mode, judge expiry on server time (offset captured at start),
    // so a wrong/skewed client clock cannot shorten or extend the trial.
    function effectiveNow(state) {
      const offset = (state && state.serverOffsetMs) || 0;
      return Math.max(now() + offset, (state && state.lastSeenAt) || 0);
    }
    function publicState(state, authToken) {
      if (authToken) return { status: 'authenticated', allowed: true, daysLeft: null, expiresAt: null };
      if (!state || !state.startedAt) return { status: 'none', allowed: false, daysLeft: trialDays, expiresAt: null };
      const remaining = state.expiresAt - effectiveNow(state);
      if (state.claimedAt) return { status: 'claimed', allowed: true, daysLeft: 0, expiresAt: state.expiresAt };
      if (remaining > 0) {
        return {
          status: 'active', allowed: true,
          daysLeft: Math.ceil(remaining / DAY_MS),
          hoursLeft: Math.ceil(remaining / (60 * 60 * 1000)),
          startedAt: state.startedAt, expiresAt: state.expiresAt,
          mode: state.token ? 'server' : 'local',
        };
      }
      return { status: 'expired', allowed: false, daysLeft: 0, startedAt: state.startedAt, expiresAt: state.expiresAt };
    }

    async function api(path, options = {}) {
      if (!fetchImpl) throw new TrialError('NO_FETCH', 'No fetch implementation available');
      let res;
      try {
        res = await fetchImpl(apiBase + path, {
          method: options.method || 'GET',
          headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
      } catch (e) {
        throw new TrialError('NETWORK', 'Could not reach the trial server. Check your connection and try again.');
      }
      let data = null;
      try { data = await res.json(); } catch (_) {}
      return { status: res.status, ok: res.ok, data };
    }

    async function start() {
      const id = await installId();
      const t = now();
      if (!apiBase) {
        return saveState({ installId: id, startedAt: t, expiresAt: t + trialDays * DAY_MS, token: null, lastSeenAt: t });
      }
      const { status, data } = await api('/trial/start', { method: 'POST', body: { install_id: id } });
      if (status === 429) throw new TrialError('RATE_LIMITED', 'Too many trial starts from this network. Try again later or create an account.');
      if (!data || !data.expires_at) throw new TrialError('SERVER', 'Trial server returned an unexpected response.');
      // Server may return an existing/expired trial for this install (e.g. after reinstall).
      // Persist exactly what it says — never extend it locally.
      const serverOffsetMs = data.server_now ? data.server_now - t : 0;
      return saveState({
        installId: id,
        startedAt: data.started_at || t,
        expiresAt: data.expires_at,
        token: data.trial_token || null,
        serverOffsetMs,
        lastSeenAt: t + serverOffsetMs,
      });
    }

    /** Read-only status. Does not start a trial. */
    async function status() {
      const authToken = getAuthToken ? await getAuthToken() : null;
      const state = await loadState();
      if (state && !authToken) {
        const eff = effectiveNow(state);
        if (eff > (state.lastSeenAt || 0)) { state.lastSeenAt = eff; await storage.set({ [STATE_KEY]: state }); }
      }
      return publicState(state, authToken);
    }

    /**
     * Main entry point, call it when the user clicks your feature icon.
     * Starts the trial on first use; after that returns active/expired.
     * An expired trial is never restarted.
     */
    async function ensure() {
      const authToken = getAuthToken ? await getAuthToken() : null;
      if (authToken) return publicState(null, authToken);
      const state = await loadState();
      if (state && state.startedAt) {
        if (apiBase && state.token && config.refreshOnEnsure) {
          try {
            const { ok, data } = await api('/trial/status', { headers: { Authorization: `Bearer ${state.token}` } });
            if (ok && data && data.expires_at) {
              state.expiresAt = data.expires_at;
              if (data.server_now) state.serverOffsetMs = data.server_now - now();
              if (data.status === 'claimed' && !state.claimedAt) state.claimedAt = now();
              await saveState(state);
            }
          } catch (_) { /* offline: fall back to last known state */ }
        }
        return publicState(state);
      }
      if (!startingPromise) {
        startingPromise = start().finally(() => { startingPromise = null; });
      }
      return publicState(await startingPromise);
    }

    /** Token to send to your API: the user's if signed in, else the trial token. */
    async function getAccessToken() {
      const authToken = getAuthToken ? await getAuthToken() : null;
      if (authToken) return authToken;
      const state = await loadState();
      return state && publicState(state).status === 'active' ? state.token : null;
    }

    /**
     * Call after sign-up/login: links the anonymous trial to the account so
     * prompts/settings/usage carry over, and stops the trial clock mattering.
     */
    async function claim(userAuthToken) {
      const state = await loadState();
      if (!state) return { status: 'none' };
      if (apiBase && state.token) {
        const { ok, data } = await api('/trial/claim', {
          method: 'POST',
          headers: { Authorization: `Bearer ${userAuthToken}` },
          body: { trial_token: state.token, install_id: state.installId },
        });
        if (!ok) throw new TrialError('CLAIM_FAILED', (data && data.error) || 'Could not claim the trial for this account.');
      }
      state.claimedAt = now();
      await saveState(state);
      return publicState(state);
    }

    /** Dev only: wipe trial state so you can test first-run again. */
    async function resetForDev() {
      if (!config.dev) throw new TrialError('NOT_DEV', 'resetForDev requires { dev: true }');
      await storage.remove([STATE_KEY, INSTALL_KEY]);
    }

    return { ensure, status, claim, getAccessToken, resetForDev, installId, TrialError };
  }

  return { createTrial, TrialError, memoryStorageAdapter, DAY_MS };
});
