// Approve from the web: an agent whose owner turned it on asks here before a tool runs; the hook waits for
// the decision. Only the agent's owner decides. A pending request closes by itself when the agent moves on
// (its next tool or the end of its turn means the owner answered in the terminal) or after 10 minutes.
import { EventEmitter } from 'node:events';
import { get, run, all, now } from './db.js';
const bus = new EventEmitter(); bus.setMaxListeners(0);
export const APPROVAL_MS = 10 * 60 * 1000;
export function createApproval(agent, tool, detail) {
  const id = Number(run('INSERT INTO approvals(agent_id, project_id, tool, detail, created) VALUES(?,?,?,?,?)', agent.id, agent.project_id, String(tool || '').slice(0, 100), String(detail || '').slice(0, 1500), now()).lastInsertRowid);
  return id;
}
export function decide(id, decision, by, message = '') {
  const r = run("UPDATE approvals SET decided=?, decision=?, decided_by=?, message=? WHERE id=? AND decided IS NULL", now(), decision, by, String(message || '').slice(0, 500), id);
  if (r.changes) bus.emit(`a${id}`, decision);
  return r.changes > 0;
}
export const closePending = (agentId, why = 'terminal') => all("SELECT id FROM approvals WHERE agent_id=? AND decided IS NULL AND IFNULL(kind,'permission')='permission'", agentId).forEach((r) => decide(r.id, why, null));
export const pendingFor = (agentId) => all("SELECT * FROM approvals WHERE agent_id=? AND decided IS NULL AND created>? AND IFNULL(kind,'permission')='permission' ORDER BY id", agentId, now() - APPROVAL_MS);
export const pendingGuards = () => all("SELECT * FROM approvals WHERE kind='guard' AND decided IS NULL AND created>? ORDER BY id", now() - APPROVAL_MS);
// Resolves with the decision, or null after waitMs.
export function waitDecision(id, waitMs) {
  const r = get('SELECT * FROM approvals WHERE id=?', id);
  if (!r) return Promise.resolve('expired');
  if (r.decided) return Promise.resolve(r.decision);
  if (now() - r.created > APPROVAL_MS) { decide(id, 'expired', null); return Promise.resolve('expired'); }
  return new Promise((res) => {
    const done = (d) => { clearTimeout(t); bus.off(`a${id}`, done); res(d); };
    const t = setTimeout(() => done(null), waitMs);
    bus.on(`a${id}`, done);
  });
}
// A short, readable line for what the tool wants to do.
export function describe(toolName, input) {
  const i = input || {};
  if (i.command) return `${i.description ? `${i.description}\n` : ''}$ ${i.command}`;
  if (i.file_path) return `${i.file_path}${i.old_string ? ' (edit)' : i.content ? ' (write)' : ''}`;
  if (i.url) return i.url;
  if (i.pattern) return i.pattern;
  try { return JSON.stringify(i).slice(0, 600); } catch { return ''; }
}
