/**
 * Trial server as a Cloudflare Worker (recommended deploy target).
 * Free tier is plenty for a trial endpoint, HTTPS is automatic, and KV
 * gives persistent storage so trials survive and reinstalls don't restart.
 *
 * Bindings/secrets (see DEPLOY.md):
 *   env.TRIALS        KV namespace
 *   env.TRIAL_SECRET  secret string (wrangler secret put TRIAL_SECRET)
 *   env.TRIAL_DAYS    optional, default "5"
 *
 * Endpoints match server/server.mjs exactly, so extension/trial.js works
 * unchanged — just set apiBase to the Worker URL.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    },
  });
}
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (text) => b64url(new TextEncoder().encode(text));

async function hmac(secret, body) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
}
async function sign(secret, payload) {
  const body = b64urlText(JSON.stringify(payload));
  return `${body}.${await hmac(secret, body)}`;
}
async function verify(secret, token, env) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  if ((await hmac(secret, body)) !== sig) return null;
  let payload;
  try { payload = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; }
  if (payload.typ !== 'trial') return null;
  const record = await env.TRIALS.get(`trial:${payload.sub}`, 'json');
  return record ? { payload, record } : null;
}
const bearer = (req) => (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') || null;

async function verifyUserToken(token) {
  // TODO: verify against your auth system and return the user id, or null.
  // Demo behaviour: accept any non-empty token, store only its hash.
  if (!token) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return b64url(digest).slice(0, 16);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const trialDays = parseInt(env.TRIAL_DAYS || '5', 10);
    const maxStartsPerIp = parseInt(env.MAX_STARTS_PER_IP || '5', 10);
    const now = Date.now();
    if (req.method === 'OPTIONS') return json(204, {});
    if (!env.TRIAL_SECRET) return json(500, { error: 'TRIAL_SECRET not configured' });

    if (req.method === 'GET' && url.pathname === '/') {
      return json(200, { ok: true, service: 'trial', server_now: now });
    }

    if (req.method === 'POST' && url.pathname === '/trial/start') {
      const { install_id } = await req.json().catch(() => ({}));
      if (!install_id || typeof install_id !== 'string' || install_id.length < 8 || install_id.length > 128) {
        return json(400, { error: 'install_id required' });
      }
      const existing = await env.TRIALS.get(`trial:${install_id}`, 'json');
      if (existing) {
        return json(200, {
          trial_token: await sign(env.TRIAL_SECRET, { sub: install_id, typ: 'trial', iat: existing.startedAt, exp: existing.expiresAt }),
          started_at: existing.startedAt, expires_at: existing.expiresAt, server_now: now, resumed: true,
          status: existing.claimedBy ? 'claimed' : (existing.expiresAt > now ? 'active' : 'expired'),
        });
      }
      const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
      const recent = ((await env.TRIALS.get(`ip:${ip}`, 'json')) || []).filter((t) => now - t < 30 * DAY_MS);
      if (recent.length >= maxStartsPerIp) return json(429, { error: 'too many trial starts' });
      recent.push(now);
      await env.TRIALS.put(`ip:${ip}`, JSON.stringify(recent), { expirationTtl: 30 * 24 * 3600 });

      const record = { startedAt: now, expiresAt: now + trialDays * DAY_MS, claimedBy: null };
      await env.TRIALS.put(`trial:${install_id}`, JSON.stringify(record));
      return json(201, {
        trial_token: await sign(env.TRIAL_SECRET, { sub: install_id, typ: 'trial', iat: now, exp: record.expiresAt }),
        started_at: now, expires_at: record.expiresAt, server_now: now, resumed: false, status: 'active',
      });
    }

    if (req.method === 'GET' && url.pathname === '/trial/status') {
      const verified = await verify(env.TRIAL_SECRET, bearer(req), env);
      if (!verified) return json(401, { error: 'invalid trial token' });
      const { record } = verified;
      const remaining = record.expiresAt - now;
      return json(200, {
        status: record.claimedBy ? 'claimed' : (remaining > 0 ? 'active' : 'expired'),
        started_at: record.startedAt, expires_at: record.expiresAt, server_now: now,
        days_left: Math.max(0, Math.ceil(remaining / DAY_MS)),
      });
    }

    if (req.method === 'POST' && url.pathname === '/trial/claim') {
      const userId = await verifyUserToken(bearer(req));
      if (!userId) return json(401, { error: 'sign in required to claim' });
      const { trial_token, install_id } = await req.json().catch(() => ({}));
      const verified = await verify(env.TRIAL_SECRET, trial_token, env);
      if (!verified || verified.payload.sub !== install_id) return json(400, { error: 'invalid trial' });
      verified.record.claimedBy = userId;
      await env.TRIALS.put(`trial:${install_id}`, JSON.stringify(verified.record));
      // TODO: migrate trial data (prompts, settings, usage) to this user here.
      return json(200, { claimed: true });
    }

    return json(404, { error: 'not found' });
  },
};
