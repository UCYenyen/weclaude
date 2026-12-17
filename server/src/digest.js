// WhatsApp daily digest, sent through the VPS's GoWA gateway to people who turned it on.
// Configured by GOWA_URL, GOWA_USER, GOWA_PASS and GOWA_DEVICE in the server's environment; off without them.
import { all, get, run, now } from './db.js';

const cfg = () => (process.env.GOWA_URL && process.env.GOWA_USER && process.env.GOWA_PASS ? { url: process.env.GOWA_URL.replace(/\/$/, ''), user: process.env.GOWA_USER, pass: process.env.GOWA_PASS, device: process.env.GOWA_DEVICE || 'bryan' } : null);
export const digestAvailable = () => !!cfg();

export async function sendWhatsApp(phone, message) {
  const c = cfg();
  if (!c) throw new Error('WhatsApp is not connected on this server yet.');
  const jid = `${String(phone).replace(/\D/g, '')}@s.whatsapp.net`;
  const res = await fetch(`${c.url}/send/message`, { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${c.user}:${c.pass}`).toString('base64')}`, 'X-Device-Id': c.device, 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: jid, message }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || (body.code && body.code !== 'SUCCESS')) throw new Error(`WhatsApp: ${body.message || `HTTP ${res.status}`}`);
}

const clip = (s, n = 110) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// The last 24 hours of one person's projects; null when nothing happened.
export function buildDigest(userId) {
  const since = now() - 24 * 3600 * 1000, base = (process.env.PUBLIC_URL || 'https://weclaude.bryanfd.site').replace(/\/$/, '');
  const parts = [];
  for (const p of all('SELECT p.id, p.name FROM projects p JOIN project_members m ON m.project_id=p.id WHERE m.user_id=? ORDER BY p.name', userId)) {
    const lines = [];
    for (const d of all("SELECT m.body FROM messages m JOIN topics t ON t.id=m.topic_id WHERE t.project_id=? AND m.kind='decision' AND m.created>? ORDER BY m.created DESC LIMIT 4", p.id, since)) lines.push(`• Decision: ${clip(d.body)}`);
    for (const t of all("SELECT t.title, a.name FROM tasks t LEFT JOIN agents a ON a.id=t.agent_id WHERE t.project_id=? AND t.status='done' AND t.updated>? ORDER BY t.updated DESC LIMIT 4", p.id, since)) lines.push(`• Done: ${clip(t.title, 80)}${t.name ? ` (${t.name})` : ''}`);
    for (const f of all("SELECT name, COUNT(*) AS n FROM files WHERE project_id=? AND created>? AND (name LIKE '%.apk' OR name LIKE '%.ipa' OR name LIKE '%.aab' OR name LIKE '%.zip' OR name LIKE '%.dmg' OR name LIKE '%.exe') GROUP BY name LIMIT 3", p.id, since)) lines.push(`• New build: ${f.name}${f.n > 1 ? ` (${f.n} versions)` : ''}`);
    const req = get("SELECT COUNT(*) AS n FROM messages m JOIN topics t ON t.id=m.topic_id JOIN mentions x ON x.topic_id=m.topic_id AND x.seq=m.seq AND x.kind='u' AND x.who=? WHERE t.project_id=? AND m.kind='request' AND m.created>?", userId, p.id, since).n;
    if (req) lines.push(`• ${req} request${req === 1 ? '' : 's'} for you`);
    const aps = get('SELECT COUNT(*) AS n FROM approvals ap JOIN agents a ON a.id=ap.agent_id WHERE a.user_id=? AND ap.project_id=? AND ap.decided IS NULL', userId, p.id).n;
    if (aps) lines.push(`• ${aps} approval${aps === 1 ? '' : 's'} waiting for you`);
    const unseen = get('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND project_id=? AND seen=0', userId, p.id).n;
    if (unseen) lines.push(`• ${unseen} unread notification${unseen === 1 ? '' : 's'}`);
    if (lines.length) parts.push(`*${p.name}*\n${lines.join('\n')}\n${base}/p/${encodeURIComponent(p.name)}#v=inbox`);
  }
  if (!parts.length) return null;
  return `*weclaude daily digest* · ${new Date().toISOString().slice(0, 10)}\n\n${parts.join('\n\n')}`;
}

// Every minute: whoever turned it on and whose local time matches gets today's digest once.
setInterval(async () => {
  if (!cfg()) return;
  for (const u of all("SELECT id, whatsapp, digest_time, digest_tz, digest_last FROM users WHERE digest_on=1 AND whatsapp<>''")) {
    const local = new Date(now() + (u.digest_tz || 0) * 60000), day = local.toISOString().slice(0, 10);
    const hm = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
    if (hm !== u.digest_time || u.digest_last === day) continue;
    run('UPDATE users SET digest_last=? WHERE id=?', day, u.id);
    const text = buildDigest(u.id);
    if (text) sendWhatsApp(u.whatsapp, text).catch((e) => console.error('digest', u.id, e.message));
  }
}, 60000).unref();
