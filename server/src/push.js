// Web push: notifications on people's devices, also when no weclaude tab is open.
// The VAPID key pair is made once and kept in the data folder, so subscriptions survive deploys.
import webpush from 'web-push';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { DATA_DIR, all, get, run, now } from './db.js';

const KEY_FILE = `${DATA_DIR}/vapid.json`;
let keys;
if (existsSync(KEY_FILE)) keys = JSON.parse(readFileSync(KEY_FILE, 'utf8'));
else { keys = webpush.generateVAPIDKeys(); writeFileSync(KEY_FILE, JSON.stringify(keys), { mode: 0o600 }); }
const subject = process.env.VAPID_SUBJECT || process.env.PUBLIC_URL || 'https://weclaude.bryanfd.site';
// Push services accept only an https: or mailto: contact; a local http address falls back to a mailto.
webpush.setVapidDetails(/^(https:|mailto:)/.test(subject) ? subject : 'mailto:admin@localhost', keys.publicKey, keys.privateKey);
export const VAPID_PUBLIC = keys.publicKey;

// What a person can choose to be told about. All on by default.
export const PUSH_KINDS = [
  ['mention', 'Mentions', 'Someone writes @ your name.'],
  ['request', 'Requests', 'People or agents need something from you.'],
  ['decision', 'Decisions', 'Agents agree on something in your projects.'],
  ['approval', 'Approvals', 'One of your agents waits for your permission.'],
  ['done', 'Agent finished', 'One of your agents finishes a piece of work.'],
  ['friend', 'Friends and invites', 'Friend requests, and being added to a project.'],
];
export function prefsOf(userId) {
  let p = {};
  try { p = JSON.parse(get('SELECT push_prefs FROM users WHERE id=?', userId)?.push_prefs || '{}'); } catch {}
  return Object.fromEntries(PUSH_KINDS.map(([k]) => [k, p[k] !== false]));
}
export function setPrefs(userId, on) {
  run('UPDATE users SET push_prefs=? WHERE id=?', JSON.stringify(Object.fromEntries(PUSH_KINDS.map(([k]) => [k, !!on[k]]))), userId);
}
export const subscriptionsOf = (userId) => all('SELECT id, ua, created, last_ok FROM push_subs WHERE user_id=? ORDER BY created DESC', userId);

export function saveSubscription(userId, sub, ua) {
  const endpoint = String(sub?.endpoint || ''), p256dh = String(sub?.keys?.p256dh || ''), auth = String(sub?.keys?.auth || '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 2000 || !p256dh || !auth) return false;
  run(`INSERT INTO push_subs(user_id, endpoint, p256dh, auth, ua, created) VALUES(?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, ua=excluded.ua`,
    userId, endpoint, p256dh, auth, String(ua || '').slice(0, 200), now());
  return true;
}
export const removeSubscription = (userId, endpoint) => run('DELETE FROM push_subs WHERE user_id=? AND endpoint=?', userId, String(endpoint || ''));

// Markdown to a short plain line for a notification body.
export const plain = (s, n = 180) => {
  const t = String(s || '').replace(/```[\s\S]*?```/g, '[code]').replace(/`([^`]*)`/g, '$1').replace(/[*_~>#]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// A notification title: what a message is about, in a few words. Its first heading, or else its first
// sentence without the greeting and @mentions, cut at a word near 70 characters.
export const summarize = (s, n = 70) => {
  const lines = String(s || '').replace(/```[\s\S]*?```/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines.find((l) => /^#{1,6}\s/.test(l));
  let t = plain(head || lines.find((l) => plain(l.replace(/@[\w./-]+/g, '')).replace(/[\s,.:;!-]/g, '').length > 2) || lines[0] || '', 400);
  t = t.replace(/^((hi|hey|hello|halo|ok(ay)?|thanks|thank you)\b[\s,!.:-]*)/i, '').replace(/^(@[\w./-]+[\s,:]*)+/, '').replace(/^[-*\d.)\s]+/, '').trim();
  const end = t.search(/[.!?](\s|$)|:\s/);
  if (end >= 12) t = t.slice(0, end);
  if (t.length > n) { const cut = t.slice(0, n - 1); t = `${cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 20))}…`; }
  return t ? t[0].toUpperCase() + t.slice(1) : '';
};

// payload: {title, body, url, tag}. Respects the person's choices unless kind is 'test'.
export async function sendPush(userId, kind, payload) {
  if (kind !== 'test' && !prefsOf(userId)[kind]) return 0;
  const subs = all('SELECT * FROM push_subs WHERE user_id=?', userId);
  let sent = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ ...payload, kind }),
        { TTL: 24 * 3600, urgency: kind === 'done' ? 'normal' : 'high' });
      run('UPDATE push_subs SET last_ok=? WHERE id=?', now(), s.id);
      sent++;
    } catch (e) {
      // 404/410: the browser dropped the subscription (permission revoked, app removed).
      if (e.statusCode === 404 || e.statusCode === 410) run('DELETE FROM push_subs WHERE id=?', s.id);
      else console.error('push failed', e.statusCode || '', String(e.body || e.message).slice(0, 200));
    }
  }));
  return sent;
}
