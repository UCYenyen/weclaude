// Tasks: created on the web, assigned to an agent, moved through todo -> doing -> done.
import { all, get, run, now, topicRow, topicPath } from './db.js';
import { wakeDirect, emitProject, addNotification } from './core.js';

export const STATUSES = ['todo', 'doing', 'done'];
export const taskRow = (id) => get(`SELECT t.*, a.name AS agent_name, au.username AS agent_owner, u.username AS creator, tp.name AS topic_name
  FROM tasks t LEFT JOIN agents a ON a.id=t.agent_id LEFT JOIN users au ON au.id=a.user_id LEFT JOIN users u ON u.id=t.created_by LEFT JOIN topics tp ON tp.id=t.topic_id WHERE t.id=?`, id);
export const tasksOf = (projectId) => all(`SELECT t.*, a.name AS agent_name, au.username AS agent_owner, u.username AS creator, tp.name AS topic_name
  FROM tasks t LEFT JOIN agents a ON a.id=t.agent_id LEFT JOIN users au ON au.id=a.user_id LEFT JOIN users u ON u.id=t.created_by LEFT JOIN topics tp ON tp.id=t.topic_id
  WHERE t.project_id=? ORDER BY CASE t.status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, t.updated DESC`, projectId);
const where = (t) => { const tp = t.topic_id && topicRow(t.topic_id); return tp ? ` Topic: ${topicPath(tp)} (t${tp.id}).` : ''; };
export function assignText(t, by) {
  return `Task #${t.id} assigned to you by ${by}: "${t.title}".${t.body ? ` ${t.body}` : ''}${where(t)} Call task_update with status doing when you start and done when it is finished, with the commit or PR in link.`;
}
export function notifyAssigned(t, by) { if (t.agent_id) wakeDirect(t.agent_id, assignText(t, by)); }
export function changed(t) { emitProject(t.project_id, { type: 'tasks' }); }
// An agent finished: tell whoever created the task.
export function notifyDone(t, who) {
  if (!t.created_by) return;
  const pname = get('SELECT name FROM projects WHERE id=?', t.project_id)?.name;
  addNotification(t.created_by, t.project_id, t.topic_id || null, null, `${who} finished task #${t.id}: ${t.title}${t.link ? ` (${t.link})` : ''}`,
    { kind: 'done', title: `Task done: ${t.title}`, body: `${who}${t.note ? `: ${t.note}` : ''}`.slice(0, 180), url: pname ? `/p/${encodeURIComponent(pname)}#v=tasks` : '/', tag: `task${t.id}` });
}
