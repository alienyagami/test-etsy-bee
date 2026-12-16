# Deploy via GitHub

GitHub stores the code and runs the deploy, but it can't host the server
itself (GitHub Pages is static-only). So the setup is:
**GitHub repo → push to `main` → auto-deploy to Cloudflare (free)**.
Render is the alternative host, also connected from GitHub.

The folder includes CI tests and a deploy workflow. Initialize git in it
and push it to your account.

> Your first pushes will be green even before Cloudflare is set up: the
> deploy step notices the missing secrets/KV id and skips itself with an
> explanation in the Actions log. It starts deploying for real once
> steps 2 and 3 below are done — no need to reorder anything.

## Step 1 — Push to your GitHub
Create an empty repo on github.com (e.g. `trial-server`, private is fine,
do NOT add a README), then in this folder:

```bash
git init -b main
git add -A
git commit -m "5-day no-signup trial module"
git remote add origin https://github.com/<your-username>/trial-server.git
git push -u origin main
```
Or with the GitHub CLI, one command does both:
```bash
gh repo create trial-server --private --source=. --push
```

## Step 2 — One-time Cloudflare setup (~5 min)
Free account at cloudflare.com, then on your machine:
```bash
npm install -g wrangler
wrangler login
wrangler kv namespace create TRIALS
```
Copy the printed namespace `id` into `wrangler.toml`
(replace `REPLACE_WITH_KV_NAMESPACE_ID`), then:
```bash
openssl rand -hex 32            # copy the output
wrangler secret put TRIAL_SECRET # paste it
git add wrangler.toml && git commit -m "Add KV namespace id" && git push
```

## Step 3 — Let GitHub Actions deploy for you
In Cloudflare: My Profile > API Tokens > Create Token >
"Edit Cloudflare Workers" template. Copy the token and your Account ID
(Workers & Pages overview page).

In GitHub: your repo > Settings > Secrets and variables > Actions >
New repository secret — add both:
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

Now every push to `main` runs the tests and deploys automatically
(`.github/workflows/deploy-cloudflare.yml`). Watch it under the repo's
Actions tab. Your server URL will be:
`https://trial-server.<your-subdomain>.workers.dev`

Verify:
```bash
curl https://trial-server.<your-subdomain>.workers.dev/
# {"ok":true,"service":"trial",...}
```

## Step 4 — Connect your extension
```js
const trial = Trial.createTrial({
  apiBase: 'https://trial-server.<your-subdomain>.workers.dev',
  trialDays: 5,
});
```
Add the origin to `host_permissions` in your extension `manifest.json`.

## Alternative host: Render (also from GitHub)
Render dashboard > New > Blueprint > connect this repo. It reads
`render.yaml`, generates `TRIAL_SECRET`, and attaches a persistent disk.
Use a paid instance — the free plan sleeps and wipes the disk, resetting trials.
If you use Render, delete `.github/workflows/deploy-cloudflare.yml`
so pushes don't also try to deploy to Cloudflare.

## Rules
- Never commit `TRIAL_SECRET` or `.env` (already gitignored).
- Keep the repo private if you add real auth logic in `verifyUserToken()`.
