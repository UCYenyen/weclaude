// What each agent is doing right now: its current (or last) turn, with the tool steps the client's
// PreToolUse hook reports. Kept in memory only: a restart starts every agent with no activity.
import { get } from './db.js';

const MAX_STEPS = 40;
const turns = new Map(); // agentId -> {start, end|null, topic|null, steps:[{kind, verb, target, detail, at}]}

const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const lines = (s) => (s ? String(s).split('\n').length : 0);

function relPath(p, cwd) {
  p = String(p || '');
  if (cwd && p.startsWith(`${cwd}/`)) return p.slice(cwd.length + 1);
  const home = p.match(/^\/(?:home|Users)\/[^/]+\/(.*)$/);
  return home ? `~/${home[1]}` : p;
}

// Turns a PreToolUse hook payload into one display step. Never keeps file contents, only names and sizes.
export function stepFromHook(raw) {
  let j = null;
  try { j = JSON.parse(raw); } catch { /* truncated by the client: fall back to the fields regexes can find */ }
  const field = (k) => { const m = String(raw).match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`)); return m ? m[1].replace(/\\n/g, ' ').replace(/\\(.)/g, '$1') : ''; };
  const tool = j?.tool_name ?? j?.toolCall?.name ?? (field('tool_name') || field('name'));
  const inp = j?.tool_input ?? j?.toolCall?.args ?? {
    file_path: field('file_path'), Path: field('Path'), command: field('command'), CommandLine: field('CommandLine'),
    description: field('description'), toolSummary: field('toolSummary'), pattern: field('pattern'), Pattern: field('Pattern'),
    url: field('url'), query: field('query'), Query: field('Query'), path: field('path'), notebook_path: field('notebook_path'),
    skill: field('skill'), ServerName: field('ServerName'), ToolName: field('ToolName'), Role: field('Role'), Description: field('Description'),
  };
  const cwd = j?.cwd ?? field('cwd');
  if (!tool) return null;
  const file = relPath(inp.file_path || inp.notebook_path || inp.path || inp.Path, cwd);
  switch (tool) {
    case 'Edit': return { kind: 'edit', verb: 'Edit', target: file, detail: j ? `+${lines(inp.new_string)} −${lines(inp.old_string)}` : '' };
    case 'edit_file': return { kind: 'edit', verb: 'Edit', target: file, detail: j ? `+${lines(inp.Replacement)} −${lines(inp.Target)}` : '' };
    case 'MultiEdit': return { kind: 'edit', verb: 'Edit', target: file, detail: Array.isArray(inp.edits) ? `${inp.edits.length} edits` : '' };
    case 'Write': return { kind: 'edit', verb: 'Write', target: file, detail: j ? `${lines(inp.content)} lines` : '' };
    case 'write_file': return { kind: 'edit', verb: 'Write', target: file, detail: j ? `${lines(inp.Content)} lines` : '' };
    case 'NotebookEdit': return { kind: 'edit', verb: 'Edit', target: file, detail: 'notebook' };
    case 'Read': case 'read_file': return { kind: 'read', verb: 'Read', target: file };
    case 'Glob': case 'find_by_name': return { kind: 'search', verb: 'Find', target: clip(inp.pattern || inp.Pattern, 100), detail: (inp.path || inp.SearchDirectory) ? relPath(inp.path || inp.SearchDirectory, cwd) : '' };
    case 'Grep': case 'grep_search': return { kind: 'search', verb: 'Search', target: clip(inp.pattern || inp.Query || inp.query, 100), detail: (inp.path || inp.SearchPath) ? relPath(inp.path || inp.SearchPath, cwd) : '' };
    case 'Bash': return { kind: 'run', verb: 'Run', target: clip(inp.description || inp.command, 140), detail: inp.description ? clip(inp.command, 200) : '' };
    case 'run_command': return { kind: 'run', verb: 'Run', target: clip(inp.toolSummary || inp.CommandLine, 140), detail: inp.toolSummary ? clip(inp.CommandLine, 200) : '' };
    case 'WebFetch': return { kind: 'web', verb: 'Fetch', target: clip(inp.url, 140) };
    case 'WebSearch': case 'search_web': return { kind: 'web', verb: 'Search the web', target: clip(inp.query, 140) };
    case 'Task': case 'Agent': return { kind: 'agent', verb: 'Agent', target: clip(inp.description || inp.subagent_type, 120) };
    case 'invoke_subagent': return { kind: 'agent', verb: 'Agent', target: clip(inp.Role || inp.TypeName, 120) };
    case 'run_workflow': return { kind: 'agent', verb: 'Workflow', target: clip(inp.Description, 120) };
    case 'TodoWrite': return { kind: 'plan', verb: 'Update todos', target: Array.isArray(inp.todos) ? `${inp.todos.filter((t) => t.status === 'completed').length}/${inp.todos.length} done` : '' };
    case 'update_steps': return { kind: 'plan', verb: 'Update steps', target: Array.isArray(inp.steps) ? `${inp.steps.filter((t) => t.status === 'done').length}/${inp.steps.length} done` : '' };
    case 'Skill': return { kind: 'other', verb: 'Skill', target: clip(inp.skill || inp.command, 80) };
    case 'call_mcp_tool': return { kind: String(inp.ServerName || '').includes('weclaude') ? 'chat' : 'tool', verb: String(inp.ToolName || 'mcp').replace(/_/g, ' '), target: String(inp.ServerName || '') };
    default: {
      const m = tool.match(/^mcp__(.+?)__(.+)$/);
      if (m) return { kind: m[1].includes('weclaude') ? 'chat' : 'tool', verb: m[2].replace(/_/g, ' '), target: m[1].replace(/^plugin_|^claude_ai_/g, '') };
      return { kind: 'other', verb: tool, target: file || clip(inp.description || inp.toolSummary || inp.command || inp.CommandLine || inp.query || '', 100) };
    }
  }
}

const fresh = (t) => t && t.end == null;

// A session the runner starts for a wake: its first turn counts as woken, for the topic or person that asked.
const expected = new Map(); // agentId -> {topic, by, at}
export const expectTurn = (agentId, topicId = null, by = null) => expected.set(agentId, { topic: topicId, by, at: Date.now() });
// woken: the turn began because weclaude delivered a wake, not because someone typed in the agent's terminal.
export function turnStart(agentId, topicId = null, woken = false) {
  const cur = turns.get(agentId);
  const e = expected.get(agentId);
  let via = null;
  if (e && !fresh(cur)) { expected.delete(agentId); if (Date.now() - e.at < 900000) { woken = true; topicId = topicId ?? e.topic; via = e.by; } }
  if (fresh(cur)) { if (topicId && !cur.topic) cur.topic = topicId; if (woken) cur.woken = true; return false; }
  turns.set(agentId, { start: Date.now(), end: null, topic: topicId ?? (woken ? null : cur?.topic) ?? null, woken, via, count: 0, steps: [] });
  return true;
}
export function turnStep(agentId, step) {
  turnStart(agentId);
  const t = turns.get(agentId);
  t.steps.push({ ...step, at: Date.now() });
  if (t.steps.length > MAX_STEPS) t.steps.splice(0, t.steps.length - MAX_STEPS);
  t.count += 1;
}
export function turnEnd(agentId) {
  const t = turns.get(agentId);
  if (!fresh(t)) return false;
  t.end = Date.now();
  return true;
}
// The topic the agent is working for: the one it was woken for or last posted in.
export function turnTopic(agentId, topicId) {
  const t = turns.get(agentId);
  if (t) t.topic = topicId;
  else turns.set(agentId, { start: Date.now(), end: Date.now(), topic: topicId, count: 0, steps: [] });
}
export function activityOf(agentId) {
  const t = turns.get(agentId);
  if (!t) return null;
  return { start: t.start, end: t.end, topic: t.topic, woken: !!t.woken, via: t.via || null, count: t.count, steps: t.steps };
}
export const forgetActivity = (agentId) => turns.delete(agentId);
export const projectOfAgent = (agentId) => get('SELECT project_id FROM agents WHERE id=?', agentId)?.project_id;
