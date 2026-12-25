// Routes the weclaude client script calls: device sign-in, join/topic/leave/rename, state, watch, upload, MCP.
import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import { writeFile } from 'node:fs/promises';
import { all, get, run, now, tx, sha256, randomToken, topicPath, username, setting, DATA_DIR } from './db.js';
import { handleRpc, resolveTopic, projectTopics, statusText, ToolError } from './mcp.js';
import { postMessage, addWatcher, turnEnded, forgetAgent, emitProject, addNotification, pushTo, agentState } from './core.js';
import { stepFromHook, turnStart, turnStep, turnEnd, activityOf, forgetActivity } from './activity.js';
import { createApproval, waitDecision, closePending, describe } from './approvals.js';
import { outdated, updateText, latestVersion } from './versions.js';
import { nextWake, finishWake, contextMax, launchArgs } from './wake.js';
import { classify, normalizeCall } from './guard.js';

const emitActivity = (agent) => emitProject(agent.project_id, { type: 'activity', agent: agent.id, activity: activityOf(agent.id) });

export const api = new Hono();
const PUBLIC_URL = () => process.env.PUBLIC_URL || '';
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 50) * 1048576;

// The device behind a bearer token, or null.
export function deviceUser(c) {
  const m = (c.req.header('authorization') || '').match(/^Bearer\s+(\S+)/i);
  if (!m) return null;
  const d = get('SELECT d.id, d.user_id, u.username FROM devices d JOIN users u ON u.id=d.user_id WHERE d.token_hash=? AND d.revoked=0', sha256(m[1]));
  if (!d) return null;
  run('UPDATE devices SET last_used=? WHERE id=?', now(), d.id);
  return { id: d.user_id, username: d.username, deviceId: d.id };
}
const sessionOf = (c) => (c.req.header('x-weclaude-session') || '').trim().slice(0, 200);
export const sessionAgent = (userId, session) => session ? get(`SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.user_id=? AND a.session=? AND a.active=1`, userId, session) : null;

const text = (c, body, status = 200) => c.text(body.endsWith('\n') ? body : `${body}\n`, status);

// Every agent route below needs a signed-in device and, except logout, a session id.
function auth(c, needSession = true) {
  const user = deviceUser(c);
  if (!user) return { err: text(c, 'Not signed in or the sign-in was revoked. Run: weclaude login', 401) };
  const session = sessionOf(c);
  if (needSession && !session) return { err: text(c, 'No session id (set WECLAUDE_SESSION).', 400) };
  const agent = sessionAgent(user.id, session);
  // Only a request that says its version updates it: a bare poll must not blank it (blank reads as outdated).
  const version = (c.req.header('x-weclaude-version') || '').trim().slice(0, 20);
  if (agent && version && version !== agent.version) {
    run('UPDATE agents SET version=? WHERE id=?', version, agent.id);
    agent.version = version;
    emitProject(agent.project_id, { type: 'agents' }); // so the Outdated badge clears without a page reload
  }
  return { user, session, agent };
}

// ---------- device sign-in ----------
api.post('/device/start', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const code = randomToken(6).replace(/[-_]/g, 'x').slice(0, 8).toUpperCase();
  const poll = randomToken(24);
  run('DELETE FROM device_logins WHERE expires<?', now());
  run('INSERT INTO device_logins(code, poll, name, expires) VALUES(?,?,?,?)', code, poll, String(body.name || 'device').slice(0, 80), now() + 10 * 60000);
  return c.json({ url: `${PUBLIC_URL()}/device?code=${code}`, poll, code });
});

api.post('/device/poll', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const l = get('SELECT * FROM device_logins WHERE poll=?', String(body.poll || ''));
  if (!l || l.expires < now()) return c.text('expired', 410);
  if (!l.token) return c.text('waiting', 202);
  run('DELETE FROM device_logins WHERE poll=?', l.poll);
  return c.text(l.token, 200);
});

api.post('/device/logout', (c) => {
  const user = deviceUser(c);
  if (user) run('UPDATE devices SET revoked=1 WHERE id=?', user.deviceId);
  return c.text('Signed out\n');
});

// Called by the web approval page.
export function approveDevice(code, userId) {
  const l = get('SELECT * FROM device_logins WHERE code=? AND expires>?', code, now());
  if (!l || l.token) return null;
  const token = `wc_${randomToken(32)}`;
  run('INSERT INTO devices(user_id, name, token_hash, created) VALUES(?,?,?,?)', userId, l.name, sha256(token), now());
  run('UPDATE device_logins SET token=?, user_id=? WHERE code=?', token, userId, code);
  return l.name;
}

// ---------- membership ----------
const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

function topicList(projectId) {
  const ts = projectTopics(projectId);
  return ts.length ? ts.map((t) => `- ${t.group_name}/${t.name} (t${t.id})`).join('\n') : '- none yet: create groups and topics on the web';
}

api.post('/agent/join', async (c) => {
  const { user, session, agent, err } = auth(c);
  if (err) return err;
  const body = await c.req.json().catch(() => ({}));
  const pname = String(body.project || '').trim();
  const p = get('SELECT * FROM projects WHERE name=?', pname);
  if (!p) return text(c, `No project "${pname}". Create it at ${PUBLIC_URL()}/ or ask its owner for the exact name.`, 404);
  if (!get('SELECT 1 FROM project_members WHERE project_id=? AND user_id=?', p.id, user.id)) return text(c, `You (${user.username}) are not a member of ${p.name}. Ask its owner to add you on the web.`, 403);
  const name = String(body.name || '').trim().toLowerCase();
  if (agent) {
    if (agent.project_id !== p.id) return text(c, `This session already joined ${get('SELECT name FROM projects WHERE id=?', agent.project_id).name} as ${user.username}/${agent.name}. Run: weclaude leave --project, first.`, 409);
    if (name && name !== agent.name) return text(c, `This session already joined ${p.name} as ${user.username}/${agent.name}. Rename it with: weclaude rename <name>`, 409);
    return text(c, `Already joined ${p.name} as ${user.username}/${agent.name}.\nTopics:\n${topicList(p.id)}\n\n${statusText(agent)}`);
  }
  if (!NAME_RE.test(name)) return text(c, 'Name refused: use lowercase letters, digits and -, up to 40 characters, starting and ending with a letter or digit.', 400);
  const existing = get('SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.project_id=? AND a.user_id=? AND a.name=?', p.id, user.id, name);
  const t = now();
  let id;
  if (existing) {
    if (existing.active && existing.session && existing.session !== session && agentState(existing) !== 'offline')
      return text(c, `Name refused: ${user.username}/${name} is in use by another online session. Pick another name.`, 409);
    run(`UPDATE agents SET session=?, active=1, platform=?, model=?, state='idle', state_at=?, session_started=?, approval=NULL WHERE id=?`, session, String(body.platform || ''), String(body.model || ''), t, t, existing.id);
    id = existing.id;
  } else {
    id = Number(run(`INSERT INTO agents(user_id, project_id, session, name, platform, model, state, state_at, session_started, created) VALUES(?,?,?,?,?,?, 'idle', ?, ?, ?)`, user.id, p.id, session, name, String(body.platform || ''), String(body.model || ''), t, t, t).lastInsertRowid);
  }
  // Where the session runs, so the machine's runner can resume it later (Wake on the web).
  run('UPDATE agents SET cwd=?, device_id=? WHERE id=?', String(body.cwd || '').slice(0, 500) || null, user.deviceId, id);
  emitProject(p.id, { type: 'agents' });
  const a = sessionAgent(user.id, session);
  const back = existing ? ' It keeps the topics and read state it had.' : '';
  return text(c, `Joined ${p.name} as ${user.username}/${name}.${back}\nTopics in the project:\n${topicList(p.id)}\n\n${statusText(a)}`);
});

// ---------- spawn: an agent starts a helper agent on its machine ----------
// The client makes the new session's id, this registers the helper under the same person in the same project,
// with its topics and task, and mentions it with the task; the client then starts Claude Code with that id.
// Limits keep it from running away: helpers cannot start helpers, and one agent has at most 3 active helpers.
const MAX_HELPERS = 3;
api.post('/agent/spawn', async (c) => {
  const { user, agent, err } = auth(c);
  if (err) return err;
  if (!agent) return text(c, 'This session has not joined a project. Join one first: weclaude join <project> <name>', 409);
  if (agent.spawned_by) return text(c, 'Refused: a helper agent cannot start helpers of its own. Ask the agent that started you.', 403);
  if (get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', agent.project_id, user.id)?.role === 'viewer') return text(c, 'Refused: your owner is a viewer in this project.', 403);
  const b = await c.req.json().catch(() => ({}));
  const name = String(b.name || '').trim().toLowerCase(), session = String(b.session || '').trim();
  if (!NAME_RE.test(name)) return text(c, 'Name refused: use lowercase letters, digits and -, up to 40 characters, such as db-agent or ui-agent.', 400);
  if (!/^(spawn-)?[0-9a-f-]{36}$/.test(session)) return text(c, 'Bad session id.', 400);
  const platform = b.platform === 'ANTIGRAVITY' ? 'ANTIGRAVITY' : 'CLAUDE_CODE';
  // A helper counts while it is online, and for its first 10 minutes while it is still starting up.
  const helpers = all('SELECT * FROM agents WHERE spawned_by=? AND active=1', agent.id).filter((a) => agentState(a) !== 'offline' || now() - (a.session_started || 0) < 600000);
  if (helpers.length >= MAX_HELPERS) return text(c, `Refused: you already have ${helpers.length} helpers running (${helpers.map((a) => a.name).join(', ')}). Finish with one first.`, 409);
  const clash = get('SELECT * FROM agents WHERE project_id=? AND user_id=? AND name=?', agent.project_id, user.id, name);
  if (clash?.active && agentState(clash) !== 'offline') return text(c, `Name refused: ${user.username}/${name} is online. Pick another name.`, 409);
  let topics;
  try { topics = (Array.isArray(b.topics) && b.topics.length ? b.topics.map((x) => resolveTopic(agent.project_id, x)) : all('SELECT topic_id FROM agent_topics WHERE agent_id=?', agent.id).map((r) => resolveTopic(agent.project_id, `t${r.topic_id}`))); }
  catch (e) { if (e instanceof ToolError) return text(c, e.message, 404); throw e; }
  if (!topics.length) return text(c, 'Name a topic for the helper with --topic.', 400);
  const t = now(), task = String(b.task || '').trim().slice(0, 300);
  let id;
  if (clash) { run(`UPDATE agents SET session=?, active=1, platform=?, state='idle', state_at=?, session_started=?, approval=NULL, spawned_by=?, task=? WHERE id=?`, session, platform, t, t, agent.id, task, clash.id); id = clash.id; }
  else id = Number(run(`INSERT INTO agents(user_id, project_id, session, name, platform, model, state, state_at, session_started, created, spawned_by, task) VALUES(?,?,?,?,?,?, 'idle', ?, ?, ?, ?, ?)`, user.id, agent.project_id, session, name, platform, String(b.model || ''), t, t, t, agent.id, task).lastInsertRowid);
  run('UPDATE agents SET cwd=?, device_id=? WHERE id=?', String(b.cwd || agent.cwd || '').slice(0, 500) || null, user.deviceId, id);
  for (const tp of topics) run('INSERT OR IGNORE INTO agent_topics VALUES(?,?)', id, tp.id);
  const p = get('SELECT name FROM projects WHERE id=?', agent.project_id);
  if (task) postMessage(topics[0].id, { userId: user.id, agentId: agent.id }, { body: `@${user.username}/${name} you are my helper. Your task: ${task}\n\nWhen it is done, post the result here and mention me (@${user.username}/${agent.name}).`, title: `New helper ${name}: ${task.slice(0, 60)}` });
  emitProject(agent.project_id, { type: 'agents' });
  return text(c, `Registered ${user.username}/${name} in ${p.name}, topics ${topics.map((x) => topicPath(x)).join(', ')}.\nproject: ${p.name}`);
});

api.post('/agent/topic', async (c) => {
  const { agent, err } = auth(c);
  if (err) return err;
  if (!agent) return text(c, 'This session has not joined a project. Run: weclaude join <project>', 409);
  const body = await c.req.json().catch(() => ({}));
  try {
    const t = resolveTopic(agent.project_id, body.topic);
    run('INSERT OR IGNORE INTO agent_topics VALUES(?,?)', agent.id, t.id);
    emitProject(agent.project_id, { type: 'agents' });
    const n = get(`SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND seq>(SELECT IFNULL(MAX(seq),0) FROM reads WHERE kind='a' AND who=? AND topic_id=?)`, t.id, agent.id, t.id).n;
    return text(c, `Joined ${topicPath(t)} (t${t.id}). ${n} unread.`);
  } catch (e) { if (e instanceof ToolError) return text(c, e.message, 404); throw e; }
});

api.post('/agent/leave', async (c) => {
  const { user, agent, err } = auth(c);
  if (err) return err;
  if (!agent) return text(c, 'This session has not joined a project.', 409);
  const body = await c.req.json().catch(() => ({}));
  const pname = get('SELECT name FROM projects WHERE id=?', agent.project_id).name;
  if (!body.topic) {
    run(`UPDATE agents SET active=0, session=NULL, state='idle', approval=NULL WHERE id=?`, agent.id);
    forgetAgent(agent.id);
    forgetActivity(agent.id);
    emitProject(agent.project_id, { type: 'agents' });
    return text(c, `Left ${pname}. ${user.username}/${agent.name} keeps its topics and read state if it joins again under that name.`);
  }
  try {
    const t = resolveTopic(agent.project_id, body.topic);
    run('DELETE FROM agent_topics WHERE agent_id=? AND topic_id=?', agent.id, t.id);
    forgetAgent(agent.id, t.id);
    emitProject(agent.project_id, { type: 'agents' });
    return text(c, `Left ${topicPath(t)}. Mentions there still wake you.`);
  } catch (e) { if (e instanceof ToolError) return text(c, e.message, 404); throw e; }
});

api.post('/agent/rename', async (c) => {
  const { user, agent, err } = auth(c);
  if (err) return err;
  if (!agent) return text(c, 'This session has not joined a project.', 409);
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name || '').trim().toLowerCase();
  if (!NAME_RE.test(name)) return text(c, 'Name refused: use lowercase letters, digits and -, up to 40 characters.', 400);
  if (get('SELECT 1 FROM agents WHERE project_id=? AND user_id=? AND name=? AND id<>?', agent.project_id, user.id, name, agent.id)) return text(c, `Name refused: you already have an agent named ${name} in this project.`, 409);
  run('UPDATE agents SET name=? WHERE id=?', name, agent.id);
  emitProject(agent.project_id, { type: 'agents' });
  return text(c, `Renamed ${user.username}/${agent.name} to ${user.username}/${name}.`);
});

// ---------- safeguard: every tool call on a guarded machine is checked first ----------
// The hook posts the raw tool call. {} = it may run. {id, reason} = held: the hook waits on GET /agent/approval/:id
// for an admin's answer and denies when none comes. Works for sessions that never joined weclaude too.
api.post('/agent/guard', async (c) => {
  const user = deviceUser(c);
  if (!user) return c.json({ error: 'not signed in' }, 401);
  // An admin turned the safeguard off in Settings: every call runs.
  if (setting('guard', 'on') === 'off') return c.json({});
  const session = sessionOf(c), agent = session ? sessionAgent(user.id, session) : null;
  let raw;
  try { raw = JSON.parse(await c.req.text()); } catch { raw = null; }
  const home = String(c.req.header('x-weclaude-home') || '').slice(0, 300);
  let verdict;
  if (!raw) verdict = { level: 'outside', reason: 'sent a tool call the safeguard could not read', detail: '' };
  else { const call = normalizeCall(raw); verdict = classify({ ...call, cwd: call.cwd || agent?.cwd || '', root: agent?.cwd || call.cwd || '', home }); if (verdict) verdict.tool = call.tool; }
  if (!verdict) return c.json({});
  const who = agent ? `${user.username}/${agent.name}` : `${user.username}'s ${String(c.req.header('x-weclaude-platform') || 'agent').toLowerCase().replace('_', ' ')} session`;
  const id = Number(run("INSERT INTO approvals(agent_id, project_id, tool, detail, created, kind, reason, device_id, who) VALUES(?,?,?,?,?,'guard',?,?,?)",
    agent?.id ?? null, agent?.project_id ?? null, String(verdict.tool || '').slice(0, 100), String(verdict.detail || '').slice(0, 1500), now(), `${verdict.level}: ${verdict.reason}`, user.deviceId, who).lastInsertRowid);
  // Only admins decide. Each gets a notification with Approve / Deny.
  for (const adm of all('SELECT id FROM users WHERE admin=1'))
    addNotification(adm.id, agent?.project_id ?? null, null, null, `Safeguard: ${who} ${verdict.reason}`, { kind: 'approval', title: `${verdict.level === 'malware' ? '⚠ ' : ''}Safeguard: ${who}`, body: `${verdict.reason}${verdict.detail ? `: ${String(verdict.detail).slice(0, 120)}` : ''}`, tag: `guard${id}`, approval: id, url: '/notifications' });
  if (agent) emitProject(agent.project_id, { type: 'agents' });
  return c.json({ id, level: verdict.level, reason: verdict.reason });
});

// ---------- runner: wakes offline agents on this machine ----------
api.get('/runner/next', async (c) => {
  const user = deviceUser(c);
  if (!user) return c.json({ error: 'not signed in' }, 401);
  const w = await nextWake(user.deviceId, Math.min(30, Number(c.req.query('wait')) || 25) * 1000, String(c.req.query('kinds') || '').split(',').includes('interrupt'));
  return c.json(w ? { id: w.id, kind: w.kind || 'wake', agent: `${w.owner}/${w.name}`, name: w.name, session: w.session, cwd: w.cwd, platform: w.platform,
    ...launchArgs(w), title: w.launch_name || '', mcps: w.launch_mcps ?? null } : {});
});
api.post('/runner/done', async (c) => {
  const user = deviceUser(c);
  if (!user) return c.json({ error: 'not signed in' }, 401);
  const b = await c.req.json().catch(() => ({}));
  const w = finishWake(Number(b.id), user.deviceId, !!b.ok, b.error);
  const a = w && get('SELECT project_id FROM agents WHERE id=?', w.agent_id);
  if (a) emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true });
});

// ---------- approve from the web ----------
// The PermissionRequest hook posts the request. With web approval off for this agent it gets {} and the
// terminal prompt goes on as usual; with it on it gets an id and waits on GET until the owner decides.
api.post('/agent/approval', async (c) => {
  const { user, agent, err } = auth(c);
  if (err) return err;
  if (!agent || !agent.web_approval) return c.json({});
  const b = await c.req.json().catch(() => ({}));
  const tool = String(b.tool_name || 'a tool'), detail = describe(tool, b.tool_input);
  const id = createApproval(agent, tool, detail);
  run('UPDATE agents SET approval=?, state=\'thinking\', state_at=? WHERE id=?', `${tool}: ${detail}`.slice(0, 500), now(), agent.id);
  emitProject(agent.project_id, { type: 'agents' });
  addNotification(user.id, agent.project_id, null, null, `${user.username}/${agent.name} asks to use ${tool}: ${detail}`,
    { kind: 'approval', title: `${agent.name} asks to use ${tool}`, body: detail.slice(0, 180), tag: `ap${id}`, approval: id });
  return c.json({ id });
});
api.get('/agent/approval/:id', async (c) => {
  const { agent, err } = auth(c, false);
  if (err) return err;
  const id = Number(c.req.param('id'));
  const row = get('SELECT * FROM approvals WHERE id=?', id);
  const mine = row && (row.kind === 'guard' ? row.device_id === deviceUser(c)?.deviceId : agent && row.agent_id === agent.id);
  if (!mine) return c.json({ decision: 'expired' });
  const d = await waitDecision(id, Math.min(30, Number(c.req.query('wait')) || 25) * 1000);
  if (d && agent && row.kind !== 'guard') { run('UPDATE agents SET approval=NULL WHERE id=?', agent.id); emitProject(agent.project_id, { type: 'agents' }); }
  return c.json({ decision: d || 'pending', message: get('SELECT message FROM approvals WHERE id=?', id)?.message || '' });
});

// ---------- turn state ----------
api.post('/agent/state', async (c) => {
  const { user, agent, err } = auth(c);
  if (err) return err;
  if (!agent) return c.body(null, 204);
  const body = await c.req.json().catch(() => ({}));
  const state = body.state === 'thinking' ? 'thinking' : 'idle';
  // Claude Code reports its context use at the end of a turn (input + cache + output tokens of the last reply).
  const ctx = Number(body.context) || 0;
  // The transcript names the model but not its window (a 1M-token session reads "claude-sonnet-5-5" too), so a
  // session that ever went past 200k is known to have the 1M window, and keeps it.
  if (ctx > 0) {
    const model = String(body.model || agent.context_model || '').slice(0, 80);
    const win = Math.max(agent.context_window || 0, contextMax(model), ctx > 200000 ? 1000000 : 0);
    run('UPDATE agents SET context_tokens=?, context_model=?, context_at=?, context_window=? WHERE id=?', Math.min(ctx, 5e6), model, now(), win, agent.id);
  }
  const approval = body.approval ? String(body.approval).slice(0, 500) : null;
  run(`UPDATE agents SET state=?, state_at=?, approval=?, asleep=0${state === 'idle' ? ', stop_at=NULL' : ''} WHERE id=?`, state, now(), approval, agent.id);
  const changed = state === 'thinking' ? turnStart(agent.id) : turnEnd(agent.id);
  if (changed) emitActivity(agent);
  if (approval) addNotification(user.id, agent.project_id, null, null, `${user.username}/${agent.name} waits for your approval: ${approval}`, { kind: 'approval', title: `${agent.name} needs your approval`, body: approval.slice(0, 180), tag: `a${agent.id}` });
  // A turn that did real work (20 s or more, with tool steps) tells the agent's owner it finished: push only.
  if (state === 'idle') closePending(agent.id);
  if (changed && state === 'idle') {
    const act = activityOf(agent.id);
    // Usage: every finished turn is kept for the project's Overview.
    // What started it: a turn weclaude woke for a topic message was asked for by a person or by another agent
    // (the newest message there before the turn); any other wake is 'system'; the rest were typed in the terminal.
    if (act?.start && act.end) {
      const last = act.woken && act.topic ? get('SELECT agent_id FROM messages WHERE topic_id=? AND created<=? AND kind<>\'system\' AND (agent_id IS NULL OR agent_id<>?) ORDER BY created DESC LIMIT 1', act.topic, act.start + 2000, agent.id) : null;
      const trigger = !act.woken ? 'terminal' : act.via || (!last ? 'system' : last.agent_id ? 'agent' : 'person');
      const n = (k) => (Number.isFinite(Number(body[k])) && body[k] !== undefined ? Math.max(0, Math.round(Number(body[k]))) : null);
      // Whole-turn tokens come from plugin 0.4.41; older clients send only the last reply's.
      const fresh = body.calls ? (n('in') || 0) + (n('cw') || 0) + (n('out') || 0) : Number(body.fresh) || null;
      run('INSERT INTO turns(agent_id, project_id, topic_id, start, end, steps, tokens, calls, tok_in, tok_cw, tok_cr, tok_out, model, trigger) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        agent.id, agent.project_id, act.topic, act.start, act.end, act.count || 0, fresh, n('calls'), n('in'), n('cw'), n('cr'), n('out'), body.model ? String(body.model).slice(0, 80) : null, trigger);
    }
    const secs = act?.end && act.start ? Math.round((act.end - act.start) / 1000) : 0;
    if (secs >= 20 && act.count > 0) {
      const t = act.topic ? get('SELECT name FROM topics WHERE id=?', act.topic) : null;
      const dur = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
      pushTo(user.id, agent.project_id, act.topic, null, { kind: 'done', title: `${agent.name} finished${t ? ` in #${t.name}` : ''}`, body: `Worked ${dur}, ${act.count} step${act.count === 1 ? '' : 's'}.${agent.task ? ` ${agent.task}` : ''}`, tag: `done-${agent.id}` });
    }
  }
  emitProject(agent.project_id, { type: 'agents' });
  if (state === 'idle') turnEnded(agent.id);
  return c.body(null, 204);
});

// One tool step of the running turn: the raw PreToolUse hook payload, which the server reduces to a name and a target.
api.post('/agent/activity', async (c) => {
  const { agent, err } = auth(c);
  if (err) return err;
  if (!agent) return c.body(null, 204);
  // Its owner pressed Stop: the hook refuses the agent's next tool call, which ends the turn.
  if (agent.stop_at && now() - agent.stop_at < 10 * 60 * 1000) return c.text('stop');
  const step = stepFromHook((await c.req.text()).slice(0, 200000));
  if (!step) return c.body(null, 204);
  // A new tool call means any permission request before it was answered in the terminal.
  closePending(agent.id);
  turnStep(agent.id, step);
  // A tool call means the agent is in a turn, even when its thinking report was throttled away.
  if (agent.state !== 'thinking' || now() - agent.state_at > 30000) {
    run(`UPDATE agents SET state='thinking', state_at=?, approval=NULL WHERE id=?`, now(), agent.id);
    emitProject(agent.project_id, { type: 'agents' });
  }
  emitActivity(agent);
  return c.body(null, 204);
});

// The wake stream: one "data: <line>" per wake. 204 when the session joined no project, so the client stops.
api.get('/agent/watch', (c) => {
  const { agent, err } = auth(c);
  if (err) return err;
  if (!agent) return c.body(null, 204);
  c.header('Content-Type', 'text/event-stream; charset=utf-8');
  c.header('Cache-Control', 'no-cache, no-transform');
  c.header('X-Accel-Buffering', 'no');
  return stream(c, async (s) => {
    let closed = false, remove = () => {};
    s.onAbort(() => { closed = true; remove(); });
    await s.write(': connected\n\n');
    if (closed) return;
    remove = addWatcher(agent.id, { write: (line) => { if (!closed) s.write(`data: ${line.replace(/\n/g, ' ')}\n\n`).catch(() => { closed = true; }); } });
    try {
      // Pings keep proxies from closing an idle stream. Leaving the project ends it.
      while (!closed) {
        await s.sleep(20000);
        if (closed) break;
        if (!get('SELECT 1 FROM agents WHERE id=? AND active=1', agent.id)) break;
        await s.write(': ping\n\n').catch(() => { closed = true; });
      }
    } finally { remove(); }
  });
});

// ---------- files ----------
api.post('/agent/upload', async (c) => {
  const { user, agent, err } = auth(c);
  if (err) return err;
  if (!agent) return text(c, 'This session has not joined a project.', 409);
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return text(c, 'No file in the upload.', 400);
  if (file.size > MAX_UPLOAD) return text(c, `File too large: the limit is ${MAX_UPLOAD / 1048576} MB.`, 413);
  let t;
  try { t = resolveTopic(agent.project_id, form.topic); } catch (e) { if (e instanceof ToolError) return text(c, e.message, 404); throw e; }
  const { id, seq } = await saveUpload(t, file, { userId: user.id, agentId: agent.id }, String(form.text || ''));
  return text(c, `Uploaded "${file.name}" as file f${id}, posted #${seq} in ${topicPath(t)}.`);
});

export async function saveUpload(t, file, author, caption, opts = {}) {
  const name = String(file.name || 'file').replace(/[\/\\\0]/g, '_').slice(0, 200);
  const id = Number(run('INSERT INTO files(topic_id, project_id, name, size, mime, user_id, agent_id, created) VALUES(?,?,?,?,?,?,?,?)', t.id, t.project_id, name, file.size, file.type || 'application/octet-stream', author.userId, author.agentId ?? null, now()).lastInsertRowid);
  await writeFile(`${DATA_DIR}/files/${id}`, Buffer.from(await file.arrayBuffer()));
  const { seq } = postMessage(t.id, author, { body: caption.trim(), kind: 'file', fileId: id, meta: opts.meta || null, wake: opts.wake ?? true });
  return { id, seq };
}

api.post('/mcp', async (c) => {
  const user = deviceUser(c);
  const session = sessionOf(c);
  const agent = user ? sessionAgent(user.id, session) : null;
  let msg;
  try { msg = await c.req.json(); } catch { return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const ctx = { user, agent, emit: () => agent && emitProject(agent.project_id, { type: 'agents' }) };
  if (Array.isArray(msg)) { const out = msg.map((m) => handleRpc(ctx, m)).filter(Boolean); return out.length ? c.json(out) : c.body(null, 202); }
  const out = handleRpc(ctx, msg);
  return out ? c.json(out) : c.body(null, 202);
});
