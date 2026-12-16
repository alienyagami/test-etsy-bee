import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import worker from '../deploy/cloudflare/worker.js';

const require = createRequire(import.meta.url);
const { createTrial, memoryStorageAdapter } = require('../extension/trial.js');

function mockEnv() {
  const map = new Map();
  return {
    TRIAL_SECRET: 'test-secret',
    TRIAL_DAYS: '5',
    TRIALS: {
      get: async (k, type) => {
        const v = map.get(k);
        return v === undefined ? null : (type === 'json' ? JSON.parse(v) : v);
      },
      put: async (k, v) => { map.set(k, v); },
    },
  };
}

test('cloudflare worker: full trial flow through extension module', async () => {
  const env = mockEnv();
  const fetchImpl = (url, opts = {}) => worker.fetch(new Request(url, opts), env);
  const trial = createTrial({
    apiBase: 'https://trial.example.workers.dev',
    storage: memoryStorageAdapter(),
    fetchImpl,
  });
  const s = await trial.ensure();
  assert.equal(s.status, 'active');
  assert.equal(s.daysLeft, 5);
  assert.equal(s.mode, 'server');
  assert.ok(await trial.getAccessToken());

  const health = await (await fetchImpl('https://trial.example.workers.dev/')).json();
  assert.equal(health.ok, true);

  const claimed = await trial.claim('user-token');
  assert.equal(claimed.status, 'claimed');
});

test('cloudflare worker: bad token rejected, missing secret is loud', async () => {
  const env = mockEnv();
  const res = await worker.fetch(new Request('https://x.dev/trial/status', {
    headers: { Authorization: 'Bearer garbage.token' },
  }), env);
  assert.equal(res.status, 401);
  const res2 = await worker.fetch(new Request('https://x.dev/'), { TRIALS: env.TRIALS });
  assert.equal(res2.status, 500);
});
