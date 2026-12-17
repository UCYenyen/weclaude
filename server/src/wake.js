// Waking offline agents: a request goes to the runner (weclaude runner) on the machine the agent's session
// lives on, which resumes the session in tmux. Only Claude Code sessions can be resumed this way.
import { EventEmitter } from 'node:events';
import { get, run, all, now } from './db.js';
const bus = new EventEmitter(); bus.setMaxListeners(0);
export const RUNNER_FRESH_MS = 90 * 1000;
export const runnerOnline = (deviceId) => { const d = deviceId && get('SELECT runner_seen FROM devices WHERE id=?', deviceId); return !!(d?.runner_seen && now() - d.runner_seen < RUNNER_FRESH_MS); };
export function wakeProblem(a) {
  if (a.platform && a.platform !== 'CLAUDE_CODE') return 'Only Claude Code agents can be woken from here.';
  if (!a.session || !a.cwd || !a.device_id) return 'This agent joined with an older plugin. Start its session by hand once; after that it can be woken from here.';
  if (!runnerOnline(a.device_id)) return 'The machine this agent runs on has no runner. Run "weclaude runner install" there once.';
  return null;
}
export function requestWake(a, byUser, reason) {
  const open = get('SELECT id FROM wakes WHERE agent_id=? AND done IS NULL AND created>?', a.id, now() - 10 * 60 * 1000);
  if (open) return open.id;
  const id = Number(run('INSERT INTO wakes(agent_id, device_id, by_user, reason, created) VALUES(?,?,?,?,?)', a.id, a.device_id, byUser, String(reason || '').slice(0, 200), now()).lastInsertRowid);
  bus.emit(`d${a.device_id}`);
  return id;
}
// The runner's long poll: the next request for this device, or null after waitMs.
export function nextWake(deviceId, waitMs) {
  run('UPDATE devices SET runner_seen=? WHERE id=?', now(), deviceId);
  const pick = () => {
    const w = get(`SELECT w.id, a.id AS agent_id, a.name, a.session, a.cwd, a.platform, u.username AS owner FROM wakes w JOIN agents a ON a.id=w.agent_id JOIN users u ON u.id=a.user_id
      WHERE w.device_id=? AND w.picked IS NULL AND w.created>? ORDER BY w.id LIMIT 1`, deviceId, now() - 10 * 60 * 1000);
    if (w) run('UPDATE wakes SET picked=? WHERE id=?', now(), w.id);
    return w || null;
  };
  const first = pick();
  if (first) return Promise.resolve(first);
  return new Promise((res) => { const t = setTimeout(() => { bus.off(`d${deviceId}`, on); res(null); }, waitMs); const on = () => { const w = pick(); if (w) { clearTimeout(t); bus.off(`d${deviceId}`, on); res(w); } }; bus.on(`d${deviceId}`, on); });
}
export const finishWake = (id, deviceId, ok, error) => run('UPDATE wakes SET done=?, ok=?, error=? WHERE id=? AND device_id=?', now(), ok ? 1 : 0, ok ? null : String(error || '').slice(0, 300), id, deviceId);
// Context window size for a model id: the 1M variants, else 200k.
export const contextMax = (model) => (/1m|\[1m\]/i.test(String(model || '')) ? 1000000 : 200000);
