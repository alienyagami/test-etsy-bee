import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createTrialServer } from '../server/server.mjs';

const require = createRequire(import.meta.url);
const { createTrial, memoryStorageAdapter, DAY_MS } = require('../extension/trial.js');

test('local mode: starts on first ensure, 5 days, then expires and never restarts', async () => {
  let t = 1_700_000_000_000;
  const trial = createTrial({ storage: memoryStorageAdapter(), now: () => t, dev: true });
  assert.equal((await trial.status()).status, 'none');
  const s = await trial.ensure();
  assert.equal(s.status, 'active');
  assert.equal(s.daysLeft, 5);
  t += 4 * DAY_MS;
  assert.equal((await trial.ensure()).daysLeft, 1);
  t += 2 * DAY_MS;
  assert.equal((await trial.ensure()).status, 'expired');
  assert.equal((await trial.ensure()).status, 'expired'); // no restart
});

test('local mode: turning the clock back does not extend the trial', async () => {
  let t = 1_700_000_000_000;
  const trial = createTrial({ storage: memoryStorageAdapter(), now: () => t });
  await trial.ensure();
  t += 4 * DAY_MS;
  await trial.status(); // records lastSeenAt
  t -= 10 * DAY_MS;     // clock rollback attack
  assert.equal((await trial.status()).daysLeft, 1);
});

test('authenticated user bypasses trial entirely', async () => {
  const trial = createTrial({ storage: memoryStorageAdapter(), getAuthToken: async () => 'user-token' });
  const s = await trial.ensure();
  assert.equal(s.status, 'authenticated');
  assert.equal(s.allowed, true);
});

async function withServer(fn) {
  let t = 1_700_000_000_000;
  const { server } = createTrialServer({ secret: 'test-secret', now: () => t });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base, (ms) => { t += ms; }); } finally { server.close(); }
}

test('server mode: trial issued, reinstall resumes same expiry, claim works', async () => {
  await withServer(async (base, advance) => {
    const storage = memoryStorageAdapter();
    const trial = createTrial({ apiBase: base, storage });
    const s = await trial.ensure();
    assert.equal(s.status, 'active');
    assert.equal(s.mode, 'server');
    assert.ok(await trial.getAccessToken());

    advance(3 * DAY_MS);
    // Simulate reinstall: wipe trial state, keep install ID.
    const installId = await storage.get('trial_install_id');
    const storage2 = memoryStorageAdapter();
    await storage2.set({ trial_install_id: installId });
    const trial2 = createTrial({ apiBase: base, storage: storage2 });
    const s2 = await trial2.ensure();
    assert.equal(s2.status, 'active');
    assert.equal(s2.expiresAt, s.expiresAt); // same expiry, not extended
    assert.equal(s2.daysLeft, 2);

    const claimed = await trial2.claim('user-auth-token');
    assert.equal(claimed.status, 'claimed');
  });
});

test('server mode: expired trial stays expired after reinstall', async () => {
  await withServer(async (base, advance) => {
    const storage = memoryStorageAdapter();
    const trial = createTrial({ apiBase: base, storage });
    await trial.ensure();
    advance(6 * DAY_MS);
    const installId = await storage.get('trial_install_id');
    const storage2 = memoryStorageAdapter();
    await storage2.set({ trial_install_id: installId });
    const trial2 = createTrial({ apiBase: base, storage: storage2 });
    assert.equal((await trial2.ensure()).status, 'expired');
  });
});

test('server mode: network failure does not silently start a local trial', async () => {
  const trial = createTrial({
    apiBase: 'http://127.0.0.1:9',
    storage: memoryStorageAdapter(),
  });
  await assert.rejects(() => trial.ensure(), (e) => e.code === 'NETWORK');
  assert.equal((await trial.status()).status, 'none');
});
