// Helpers for the server-rendered pages (sign-in, projects, settings): show or hide a password,
// copy a command, and confirm a form that undoes something.
for (const b of document.querySelectorAll('[data-toggle-password]')) {
  b.addEventListener('click', () => {
    const input = document.getElementById(b.dataset.togglePassword);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    const label = show ? 'Hide password' : 'Show password';
    b.setAttribute('aria-pressed', String(show));
    b.setAttribute('aria-label', label);
    b.title = label;
    const end = input.value.length;
    input.focus({ preventScroll: true });
    try { input.setSelectionRange(end, end); } catch {}
  });
}
// Hide passwords again before the form leaves, so a shown password is not kept in the page on Back.
for (const f of document.querySelectorAll('form')) {
  f.addEventListener('submit', (e) => {
    if (f.dataset.confirm && !confirm(f.dataset.confirm)) { e.preventDefault(); return; }
    for (const b of f.querySelectorAll('[data-toggle-password][aria-pressed="true"]')) b.click();
  });
}
for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', async () => {
    const text = document.getElementById(b.dataset.copy).innerText.trim();
    const label = b.querySelector('span');
    try { await navigator.clipboard.writeText(text); label.textContent = 'Copied'; }
    catch { label.textContent = 'Select and copy'; }
    b.classList.add('done');
    setTimeout(() => { label.textContent = 'Copy'; b.classList.remove('done'); }, 1800);
  });
}

// Settings › Notifications: turn web push on or off for this device. The browser asks for permission only
// when the person presses Turn on, never on page load.
const pushBox = document.querySelector('.pg-push');
if (pushBox) setupPush(pushBox);
async function setupPush(box) {
  const text = box.querySelector('.pg-push-text'), help = box.querySelector('.pg-push-help');
  const toggle = box.querySelector('[data-push=toggle]'), test = box.querySelector('[data-push=test]');
  const show = (state, msg, hint = '') => { box.dataset.state = state; text.textContent = msg; help.hidden = !hint; help.textContent = hint; };
  const post = async (url, body = {}) => {
    const r = await fetch(`/web/api${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `The server refused (${r.status}).`);
    return r.json();
  };
  const key = (b64) => { const p = '='.repeat((4 - (b64.length % 4)) % 4); const raw = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (ch) => ch.charCodeAt(0)); };
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    show('off', 'Not available here', ios && !installed
      ? 'On iPhone and iPad, tap Share, then Add to Home Screen. Open weclaude from the Home Screen and turn notifications on there.'
      : 'This browser cannot receive web notifications. Try a current Chrome, Edge, Firefox or Safari.');
    return;
  }
  let reg;
  try { reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); await navigator.serviceWorker.ready; }
  catch (e) { show('err', 'Could not set up notifications', e.message); return; }
  async function refresh() {
    const sub = await reg.pushManager.getSubscription();
    toggle.hidden = false;
    if (Notification.permission === 'denied') {
      show('blocked', 'Blocked for this site', 'Notifications are blocked in this browser. Allow them for this site in the browser’s site settings, then reload the page.');
      toggle.hidden = true; test.hidden = true; localStorage.removeItem('weclaude.push'); return;
    }
    if (sub) { show('on', 'On for this device'); toggle.textContent = 'Turn off'; toggle.className = 'pg-quiet'; test.hidden = false; localStorage.setItem('weclaude.push', '1'); }
    else { show('off', 'Off for this device'); toggle.textContent = 'Turn on'; toggle.className = 'pg-primary'; test.hidden = true; localStorage.removeItem('weclaude.push'); }
  }
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    try {
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await post('/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      else if ((await Notification.requestPermission()) === 'granted') {
        const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(box.dataset.vapid) });
        await post('/push/subscribe', { subscription: s.toJSON() });
      }
      await refresh();
    } catch (e) { await refresh(); show('err', 'Could not change notifications', e.message); }
    toggle.disabled = false;
  });
  // The test checks each hop: the server sends, the push service accepts, this browser receives it. If it
  // arrives but nothing shows, the operating system is hiding the browser's notifications.
  const mac = /Mac/.test(navigator.platform), win = /Win/.test(navigator.platform);
  const browser = /Edg\//.test(navigator.userAgent) ? 'Microsoft Edge' : /Firefox\//.test(navigator.userAgent) ? 'Firefox' : /Chrome\//.test(navigator.userAgent) ? 'Google Chrome' : 'your browser';
  const osHelp = mac ? `On your Mac, open System Settings › Notifications › ${browser}, turn on Allow notifications and pick Banners or Alerts. Also check that Focus (Do Not Disturb) is off.`
    : win ? `On Windows, open Settings › System › Notifications, turn notifications on for ${browser}, and check that Do not disturb is off.`
    : `Check that your phone or computer lets ${browser} show notifications, and that Do Not Disturb is off.`;
  test.addEventListener('click', async () => {
    test.disabled = true;
    show('on', 'Sending a test…');
    let arrived = false;
    const onMsg = (ev) => { if (ev.data?.type === 'push-received' && ev.data.tag === 'test') arrived = true; };
    navigator.serviceWorker.addEventListener('message', onMsg);
    try {
      const r = await post('/push/test');
      if (!r.sent) show('err', 'The push service refused the test.', 'Turn notifications off and on again on this device.');
      else {
        for (let i = 0; i < 30 && !arrived; i++) await new Promise((res) => setTimeout(res, 300));
        if (arrived) show('on', 'This browser received the test.', `If no notification appeared, your system is hiding it. ${osHelp}`);
        else show('err', 'The test was sent but has not reached this browser yet.', 'Keep this page open a few seconds more. If it never comes, turn notifications off and on again.');
      }
    } catch (e) { show('err', 'Could not send a test', e.message); }
    navigator.serviceWorker.removeEventListener('message', onMsg);
    test.disabled = false;
  });
  refresh();
}

// Connect an agent: remember which app this person uses (Claude Code or Antigravity).
for (const r of document.querySelectorAll('input[name="agent-app"]')) {
  if (localStorage.getItem('weclaude.agentApp') === r.value) r.checked = true;
  r.addEventListener('change', () => localStorage.setItem('weclaude.agentApp', r.value));
}

// Account menu: close on a click elsewhere or Escape, and return focus to its button.
const acct = document.querySelector('.pg-acct');
if (acct) {
  document.addEventListener('pointerdown', (e) => { if (acct.open && !acct.contains(e.target)) acct.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && acct.open) { acct.open = false; acct.querySelector('summary').focus(); } });
}

// Appearance: System, Light or Dark, saved on this device and applied at once.
function applyTheme(t) {
  if (t === 'light' || t === 'dark') { document.documentElement.dataset.theme = t; localStorage.setItem('weclaude.theme', t); }
  else { delete document.documentElement.dataset.theme; localStorage.removeItem('weclaude.theme'); }
  const cur = localStorage.getItem('weclaude.theme') || 'system';
  for (const b of document.querySelectorAll('[data-theme-set]')) { const on = b.dataset.themeSet === cur; b.setAttribute('aria-pressed', String(on)); if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', String(on)); }
}
for (const b of document.querySelectorAll('[data-theme-set]')) b.addEventListener('click', () => applyTheme(b.dataset.themeSet));
applyTheme(localStorage.getItem('weclaude.theme') || 'system');

// The digest form records this device's time zone, so "Send at" means local time.
for (const i of document.querySelectorAll('[data-tz-now]')) i.value = String(-new Date().getTimezoneOffset());

// New project: when it opens on a phone, bring the form into view.
const newProj = document.querySelector('.pg-disclose');
if (newProj) newProj.addEventListener('toggle', () => { if (newProj.open && matchMedia('(max-width: 600px)').matches) newProj.querySelector('.pg-pop')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
