/**
 * Reference trial server — zero dependencies, Node 18+.
 * Run:  TRIAL_SECRET=<long-random-string> node server.mjs
 *
 * Endpoints:
 *   POST /trial/start   { install_id }                 -> { trial_token, started_at, expires_at, resumed }
 *   GET  /trial/status  Authorization: Bearer <trial>  -> { status, expires_at, days_left }
 *   POST /trial/claim   Authorization: Bearer <user>   { trial_token, install_id } -> { claimed: true }
 *
 * PRODUCTION NOTES
 *  - Replace the in-memory Maps with a real database (trials keyed by install_id).
 *  - Replace verifyUserToken() with your real auth check.
 *  - Serve over HTTPS only. Set a strong TRIAL_SECRET and keep it secret.
 *  - Your feature endpoints should accept the trial token (verifyTrialToken)
 *    and apply trial limits (e.g. actions/day, no paid credits).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const DAY_MS = 24 * 60 * 60 * 1000;

export function createTrialServer(options = {}) {
  const secret = options.secret || process.env.TRIAL_SECRET || 'dev-only-change-me';
  const trialDays = options.trialDays ?? 5;
  const maxStartsPerIp = options.maxStartsPerIp ?? 5;       // per window
  const ipWindowMs = options.ipWindowMs ?? 30 * DAY_MS;
  const now = options.now || (() => Date.now());
  const verifyUserToken = options.verifyUserToken || (async (token) => {
    // TODO: verify against your auth system and return the user id, or null.
    // Demo behaviour: accept any non-empty token and treat it as the user id hash.
    return token ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 16) : null;
  });

  const trials = new Map();      // install_id -> { startedAt, expiresAt, claimedBy }
  const startsByIp = new Map();  // ip -> [timestamps]

  // Optional JSON-file persistence so trials survive restarts (VPS/Docker).
  // For scale, replace with a real database.
  const dataFile = options.dataFile || process.env.TRIAL_DATA_FILE || null;
  if (dataFile && fs.existsSync(dataFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      for (const [k, v] of Object.entries(saved.trials || {})) trials.set(k, v);
    } catch (e) { console.warn('Could not load trial data file:', e.message); }
  }
  function persist() {
    if (!dataFile) return;
    try { fs.writeFileSync(dataFile, JSON.stringify({ trials: Object.fromEntries(trials) })); }
    catch (e) { console.warn('Could not save trial data file:', e.message); }
  }

  const b64 = (buf) => Buffer.from(buf).toString('base64url');
  function sign(payload) {
    const body = b64(JSON.stringify(payload));
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }
  function verifyTrialToken(token) {
    if (!token || typeof token !== 'string') return null;
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    let payload;
    try { payload = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { return null; }
    if (payload.typ !== 'trial') return null;
    const record = trials.get(payload.sub);
    if (!record) return null;
    return { payload, record };
  }

  function send(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end(body);
  }
  function readJson(req) {
    return new Promise((resolve) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
      req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
    });
  }
  const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') return send(res, 204, {});

    if (req.method === 'POST' && url.pathname === '/trial/start') {
      const { install_id } = await readJson(req);
      if (!install_id || typeof install_id !== 'string' || install_id.length < 8 || install_id.length > 128) {
        return send(res, 400, { error: 'install_id required' });
      }
      const existing = trials.get(install_id);
      if (existing) {
        // Resume or report expired — never extend, even after reinstall.
        return send(res, 200, {
          trial_token: sign({ sub: install_id, typ: 'trial', iat: existing.startedAt, exp: existing.expiresAt }),
          started_at: existing.startedAt, expires_at: existing.expiresAt, server_now: now(), resumed: true,
          status: existing.claimedBy ? 'claimed' : (existing.expiresAt > now() ? 'active' : 'expired'),
        });
      }
      const ip = req.socket.remoteAddress || 'unknown';
      const recent = (startsByIp.get(ip) || []).filter((t) => now() - t < ipWindowMs);
      if (recent.length >= maxStartsPerIp) return send(res, 429, { error: 'too many trial starts' });
      recent.push(now()); startsByIp.set(ip, recent);

      const startedAt = now();
      const record = { startedAt, expiresAt: startedAt + trialDays * DAY_MS, claimedBy: null };
      trials.set(install_id, record); persist();
      return send(res, 201, {
        trial_token: sign({ sub: install_id, typ: 'trial', iat: startedAt, exp: record.expiresAt }),
        started_at: startedAt, expires_at: record.expiresAt, server_now: now(), resumed: false, status: 'active',
      });
    }

    if (req.method === 'GET' && url.pathname === '/trial/status') {
      const verified = verifyTrialToken(bearer(req));
      if (!verified) return send(res, 401, { error: 'invalid trial token' });
      const { record } = verified;
      const remaining = record.expiresAt - now();
      return send(res, 200, {
        status: record.claimedBy ? 'claimed' : (remaining > 0 ? 'active' : 'expired'),
        started_at: record.startedAt, expires_at: record.expiresAt, server_now: now(),
        days_left: Math.max(0, Math.ceil(remaining / DAY_MS)),
      });
    }

    if (req.method === 'POST' && url.pathname === '/trial/claim') {
      const userId = await verifyUserToken(bearer(req));
      if (!userId) return send(res, 401, { error: 'sign in required to claim' });
      const { trial_token, install_id } = await readJson(req);
      const verified = verifyTrialToken(trial_token);
      if (!verified || verified.payload.sub !== install_id) return send(res, 400, { error: 'invalid trial' });
      verified.record.claimedBy = userId; persist();
      // TODO: migrate trial data (prompts, settings, usage) to this user here.
      return send(res, 200, { claimed: true });
    }

    return send(res, 404, { error: 'not found' });
  });

  return { server, trials, verifyTrialToken };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.TRIAL_SECRET) console.warn('WARNING: TRIAL_SECRET not set — using a dev secret. Set it in production.');
  const port = process.env.PORT || 8787;
  createTrialServer().server.listen(port, () => console.log(`Trial server listening on http://localhost:${port}`));
}
