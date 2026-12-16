const out = document.getElementById('out');
function send(type) {
  return new Promise((resolve) => chrome.runtime.sendMessage({ type }, resolve));
}
function show(state) {
  if (!state) { out.textContent = 'No state yet.'; return; }
  if (state.status === 'active') out.textContent = `✅ Trial active — ${state.daysLeft} day(s) left.\nExpires: ${new Date(state.expiresAt).toLocaleString()}\nMode: ${state.mode}`;
  else if (state.status === 'expired') out.textContent = '🔒 Trial expired.\nShow your sign-up wall here.';
  else if (state.status === 'none') out.textContent = 'Trial not started yet.';
  else out.textContent = JSON.stringify(state, null, 2);
}
document.getElementById('feature').onclick = async () => {
  const r = await send('TRIAL_ENSURE');
  if (!r.ok) { out.textContent = 'Error: ' + r.error; return; }
  show(r.state);
  if (r.state.allowed) out.textContent += '\n\n→ Feature unlocked. Open your menu here.';
};
document.getElementById('check').onclick = async () => show((await send('TRIAL_STATUS')).state);
document.getElementById('reset').onclick = async () => { await send('TRIAL_RESET_DEV'); show((await send('TRIAL_STATUS')).state); };
send('TRIAL_STATUS').then((r) => show(r.state));
