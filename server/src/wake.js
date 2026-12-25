// Waking offline agents: a request goes to the runner (weclaude runner) on the machine the agent's session
// lives on, which resumes the session in tmux. Only Claude Code sessions can be resumed this way.
import { EventEmitter } from 'node:events';
import { get, run, all, now } from './db.js';
import { expectTurn, turnEnd } from './activity.js';
const bus = new EventEmitter(); bus.setMaxListeners(0);
export const RUNNER_FRESH_MS = 90 * 1000;
export const runnerOnline = (deviceId) => { const d = deviceId && get('SELECT runner_seen FROM devices WHERE id=?', deviceId); return !!(d?.runner_seen && now() - d.runner_seen < RUNNER_FRESH_MS); };
export function wakeProblem(a) {
  if (a.platform && !RESUMABLE.includes(a.platform)) return 'Only Claude Code and Antigravity agents can be woken from here.';
  if (!a.session || !a.cwd || !a.device_id) return 'This agent joined with an older plugin. Start its session by hand once; after that it can be woken from here.';
  if (!runnerOnline(a.device_id)) return 'The machine this agent runs on has no runner. Run "weclaude runner install" there once.';
  return null;
}
// Launch settings the owner picks on the web; the runner starts the session with them.
export const MODELS = [['', 'Default'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'], ['claude-fable-5-2', 'Fable 5.2']];
export const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
// Antigravity names a model and its effort together ("gemini-4-neon-high"), and each family has its own levels
// (from `agy models`). The owner picks a family and a level; the runner passes "<family>-<level>".
export const AGY_MODELS = [['', 'Default', []],
  ['gemini-4-neon', 'Gemini Neon', ['low', 'medium', 'high', 'xhigh']], ['gemini-4-carbon', 'Gemini Carbon', ['low', 'medium', 'high']],
  ['gemini-helium', 'Gemini Helium', ['low', 'medium', 'high', 'xhigh']], ['gemini-4-hydrogen', 'Gemini Hydrogen', ['low', 'medium', 'high', 'xhigh']],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', []], ['gemini-pro-orchestrator', 'Orchestrator (Carbon)', []],
  ['claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high']], ['claude-sonnet-5-5', 'Claude Sonnet 5.5', ['low', 'medium', 'high']]];
export const RESUMABLE = ['CLAUDE_CODE', 'ANTIGRAVITY'];
// Checks a model and effort for the agent's platform; returns an error, or null.
export function launchError(platform, model, effort) {
  if (platform === 'ANTIGRAVITY') {
    const f = AGY_MODELS.find(([id]) => id === model);
    if (!f) return 'Unknown Antigravity model';
    if (effort && !f[2].includes(effort)) return `${f[1]} has no ${effort} effort`;
    return null;
  }
  if (!MODELS.some(([id]) => id === model)) return 'Unknown model';
  if (!EFFORTS.includes(effort)) return 'Unknown effort level';
  return null;
}
// What the runner passes as --model (and --effort, Claude Code only).
export function launchArgs(a) {
  if (a.platform !== 'ANTIGRAVITY') return { model: a.launch_model || '', effort: a.launch_effort || '' };
  const f = AGY_MODELS.find(([id]) => id === a.launch_model);
  if (!f || !f[0]) return { model: '', effort: '' };
  const level = f[2].length ? (f[2].includes(a.launch_effort) ? a.launch_effort : f[2].includes('medium') ? 'medium' : f[2][0]) : '';
  return { model: level ? `${f[0]}-${level}` : f[0], effort: level }; // agy also takes the level as --effort
}
export const SLEEP_AFTER = [0, 15, 30, 60, 120, 240];
// An interrupt the runner has not picked up within a minute is dropped: by then the turn may be long over.
const INTERRUPT_MS = 60 * 1000;
// kind: 'wake' resumes the session, 'sleep' stops an idle one, 'restart' does both so new settings apply,
// 'interrupt' ends the running turn now (Esc in its terminal) and keeps the session. Interrupts jump the queue.
// An agent on vacation is never woken or restarted; only its owner ends the vacation (POST /agents/:id/vacation).
export function requestWake(a, byUser, reason, kind = 'wake', topicId = null) {
  const interrupt = kind === 'interrupt';
  if (a.vacation && kind !== 'sleep' && !interrupt) return null;
  if (kind === 'wake' || kind === 'restart') expectTurn(a.id, topicId, byUser ? 'person' : null);
  const open = get(`SELECT id FROM wakes WHERE agent_id=? AND done IS NULL AND created>? AND (kind='interrupt')=?`, a.id, now() - (interrupt ? INTERRUPT_MS : 10 * 60 * 1000), interrupt ? 1 : 0);
  if (open) return open.id;
  const id = Number(run('INSERT INTO wakes(agent_id, device_id, by_user, reason, created, kind) VALUES(?,?,?,?,?,?)', a.id, a.device_id, byUser, String(reason || '').slice(0, 200), now(), kind).lastInsertRowid);
  bus.emit(`d${a.device_id}`);
  return id;
}
// The runner's long poll: the next request for this device, or null after waitMs.
// Interrupts go only to runners that say they handle them (?kinds=interrupt, plugin 0.4.48+): an older runner
// would treat one as a wake.
export function nextWake(deviceId, waitMs, interrupts = false) {
  run('UPDATE devices SET runner_seen=?, runner_interrupts=? WHERE id=?', now(), interrupts ? 1 : 0, deviceId);
  const pick = () => {
    const w = get(`SELECT w.id, w.kind, a.id AS agent_id, a.name, a.session, a.cwd, a.platform, a.launch_model, a.launch_effort, a.launch_name, a.launch_mcps, u.username AS owner FROM wakes w JOIN agents a ON a.id=w.agent_id JOIN users u ON u.id=a.user_id
      WHERE w.device_id=? AND w.picked IS NULL AND w.created>? AND (w.kind<>'interrupt' OR (? AND w.created>?)) ORDER BY w.kind='interrupt' DESC, w.id LIMIT 1`, deviceId, now() - 10 * 60 * 1000, interrupts ? 1 : 0, now() - INTERRUPT_MS);
    if (w) run('UPDATE wakes SET picked=? WHERE id=?', now(), w.id);
    return w || null;
  };
  const first = pick();
  if (first) return Promise.resolve(first);
  return new Promise((res) => { const t = setTimeout(() => { bus.off(`d${deviceId}`, on); res(null); }, waitMs); const on = () => { const w = pick(); if (w) { clearTimeout(t); bus.off(`d${deviceId}`, on); res(w); } }; bus.on(`d${deviceId}`, on); });
}
export function finishWake(id, deviceId, ok, error) {
  run('UPDATE wakes SET done=?, ok=?, error=? WHERE id=? AND device_id=?', now(), ok ? 1 : 0, ok ? null : String(error || '').slice(0, 300), id, deviceId);
  const w = get('SELECT agent_id, kind FROM wakes WHERE id=? AND device_id=?', id, deviceId);
  // Esc reached the session: its turn is over, and Claude Code runs no Stop hook for an interrupted turn.
  if (w?.kind === 'interrupt') {
    if (ok) { run(`UPDATE agents SET state='idle', state_at=?, stop_at=NULL WHERE id=?`, now(), w.agent_id); turnEnd(w.agent_id); }
    return w;
  }
  // A woken session counts as active from now, so it is not put back to sleep before it reads why it was woken.
  if (w && ok) run('UPDATE agents SET asleep=?, state_at=? WHERE id=?', w.kind === 'sleep' ? 1 : 0, now(), w.agent_id);
  return w;
}
// Context window size for a model id: the 1M variants, else 200k.
export const contextMax = (model) => (/1m|\[1m\]/i.test(String(model || '')) ? 1000000 : 200000);
