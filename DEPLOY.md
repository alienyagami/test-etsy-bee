# Deploying the trial server

Pick one. **Cloudflare is the recommended default**: free tier is plenty for a
trial endpoint, HTTPS is automatic, storage persists, nothing to maintain.

## Option A — Cloudflare Worker (recommended, ~10 min)
You need a free Cloudflare account. No domain required to start
(you get a `*.workers.dev` URL; add your own domain later if you want).

```bash
cd deploy/cloudflare
npm install -g wrangler        # or use npx wrangler everywhere below
wrangler login                 # opens browser, log in to YOUR account
wrangler kv namespace create TRIALS
# -> copy the printed id into wrangler.toml (replace REPLACE_WITH_KV_NAMESPACE_ID)
openssl rand -hex 32           # generate a secret, copy it
wrangler secret put TRIAL_SECRET   # paste the secret when prompted
wrangler deploy
```

Wrangler prints your URL, e.g. `https://trial-server.<your-subdomain>.workers.dev`.
Verify it:
```bash
curl https://trial-server.<your-subdomain>.workers.dev/
# {"ok":true,"service":"trial","server_now":...}
curl -X POST https://trial-server.<your-subdomain>.workers.dev/trial/start \
  -H 'Content-Type: application/json' \
  -d '{"install_id":"test-install-1234"}'
# {"trial_token":"...","expires_at":...,"status":"active"}
```

Then wire the extension:
```js
const trial = Trial.createTrial({
  apiBase: 'https://trial-server.<your-subdomain>.workers.dev',
  trialDays: 5,
});
```
And add the origin to your extension manifest so Chrome allows the calls:
```json
"host_permissions": ["https://trial-server.<your-subdomain>.workers.dev/*"]
```

Custom domain later: Cloudflare dashboard > Workers > trial-server >
Settings > Domains & Routes > add e.g. `trial.yourdomain.com`.

## Option B — Your own VPS with Docker + automatic HTTPS
You need a server and a domain pointing at it.
```bash
# on the server, from the trial-module root:
echo "TRIAL_SECRET=$(openssl rand -hex 32)" > .env
# edit deploy/docker/docker-compose.yml: replace trial.yourdomain.com
docker compose -f deploy/docker/docker-compose.yml up -d --build
curl https://trial.yourdomain.com/
```
Trials persist in the `trial-data` volume (`TRIAL_DATA_FILE` JSON store).

## Option C — Render
Push the folder to GitHub, then Render dashboard > New > Blueprint, select the
repo (`deploy/render.yaml`). It generates `TRIAL_SECRET` for you and attaches a
persistent disk. Avoid the free plan: it sleeps and wipes the disk, which would
reset everyone's trial.

## After deploying, whichever option
1. Set `apiBase` in your extension to the deployed URL (HTTPS only).
2. Add that origin to `host_permissions` in `manifest.json`.
3. Test end-to-end: fresh Chrome profile -> install extension -> click feature
   -> trial starts -> reinstall -> same expiry, not extended.
4. Before real users: implement `verifyUserToken()` with your real auth
   (marked TODO in both server versions) and make your feature endpoints
   accept the trial token with trial limits.
5. Keep `TRIAL_SECRET` secret and backed up. Rotating it invalidates
   outstanding trial tokens (users would need a fresh start check).
