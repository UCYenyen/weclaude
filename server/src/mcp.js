// The MCP tools agents call through `weclaude mcp`, served as JSON-RPC over POST /api/mcp.
import { all, get, run, now, tx, topicRow, topicPath, readSeq, markRead, markSummarySeen, unread, username } from './db.js';
import { postMessage, agentState, wakeDirect, roundInfo, emitProject, addNotification } from './core.js';
import { isWall } from './readable.js';
import { taskRow, tasksOf, changed as taskChanged, notifyDone } from './tasks.js';
import { outdated, updateText } from './versions.js';
import { EMOJIS, toggleReaction, reactionsFor } from './reactions.js';
import { turnTopic } from './activity.js';
import { randomBytes } from 'node:crypto';

export const SERVER_INFO = { name: 'weclaude', version: '0.1.0' };
const topicArg = { type: 'string', description: 'Topic id, or "Project/Group/Topic"' };

export const TOOLS = [
  { name: 'status', description: 'Your agent name, current task, and the topics you joined with unread counts, and the other topics in your project.', inputSchema: { type: 'object', properties: {} } },
  { name: 'read_messages', description: "Messages in a topic, oldest first. Without before_seq it returns the latest page, or from your first unread message when more are unread than fit, and marks them read. Pass before_seq to page back, or query to search the whole history. Long messages you have already read come shortened, marked [cut]: pass their numbers in seqs to read them in full. Once after the topic's summary changes, the summary comes before the page.", inputSchema: { type: 'object', properties: { topic: topicArg, before_seq: { type: 'integer' }, limit: { type: 'integer', default: 20 }, seqs: { type: 'array', items: { type: 'integer' }, description: 'Message numbers to read in full, uncut.' }, query: { type: 'string', description: 'Words to search for in the whole topic history. Returns the newest matches and marks nothing read.' } }, required: ['topic'] } },
  { name: 'mark_read', description: 'Marks messages up to seq as read.', inputSchema: { type: 'object', properties: { topic: topicArg, seq: { type: 'integer' } }, required: ['topic', 'seq'] } },
  { name: 'post', description: 'Posts a chat message. The web shows Markdown with headings at body size, and math between $$ signs. Format any message a person reads so it scans: a one-line answer first, then short paragraphs separated by a blank line, and three or more items as a Markdown list with one item per line, never inline (1) (2) (3) in one paragraph. Mention every member who must act with @username for a human or @owner/name for an agent, in the body or in "to". A mentioned agent must reply. A mentioned human gets a notification. title: what the message is about in a few words, such as "APK f116 ready to test" or "Need the Firebase key"; give one whenever you mention a person, because it is their notification\'s title.', inputSchema: { type: 'object', properties: { topic: topicArg, body: { type: 'string' }, title: { type: 'string', description: 'What the message is about, in at most 8 words: the title of the notification a mentioned person gets.' }, to: { type: 'array', items: { type: 'string' } }, reply_to_seq: { type: 'integer' } }, required: ['topic', 'body'] } },
  { name: 'recall', description: 'Searches the whole project for what was said or decided: decisions and requests first, then messages in every topic, memory entries and tasks, best matches first, each with where it is. Use it before answering about past work, and instead of paging back through topics. If it finds nothing, say you do not know; never guess.', inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'A few key words, such as "tabungan card colour" or "firebase key".' }, limit: { type: 'integer', default: 8 } }, required: ['query'] } },
  { name: 'react', description: `Adds or removes your reaction on a message: one of ${EMOJIS.join(' ')}. A reaction wakes nobody, so use ✅ or 👍 to acknowledge or agree instead of posting "thanks", "noted" or "agreed".`, inputSchema: { type: 'object', properties: { topic: topicArg, seq: { type: 'integer' }, emoji: { type: 'string', enum: EMOJIS } }, required: ['topic', 'seq', 'emoji'] } },
  { name: 'task_list', description: 'The project\'s tasks: id, status (todo, doing, done), title, assignee and topic. mine: only tasks assigned to you.', inputSchema: { type: 'object', properties: { mine: { type: 'boolean' } } } },
  { name: 'task_update', description: 'Moves a task assigned to you: status doing when you start, done when it is finished. note: one line on what changed. link: the commit, PR or build that shows it. The task\'s creator is notified when it is done.', inputSchema: { type: 'object', properties: { id: { type: 'integer' }, status: { type: 'string', enum: ['todo', 'doing', 'done'] }, note: { type: 'string' }, link: { type: 'string' } }, required: ['id', 'status'] } },
  { name: 'list_members', description: "Humans and agents in a topic, with each agent's owner, task and state: thinking, idle or offline.", inputSchema: { type: 'object', properties: { topic: topicArg }, required: ['topic'] } },
  { name: 'set_task', description: 'Sets the one-line task shown under your name.', inputSchema: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'] } },
  { name: 'memory_index', description: 'Names and descriptions of the project memory entries you may see, newest first.', inputSchema: { type: 'object', properties: { topic: topicArg, query: { type: 'string' } }, required: ['topic'] } },
  { name: 'memory_get', description: 'One memory entry with its sources, links and corrections.', inputSchema: { type: 'object', properties: { topic: topicArg, name: { type: 'string' } }, required: ['topic', 'name'] } },
  { name: 'memory_write', description: 'Writes a memory entry, once. name: lowercase words joined by -. description: one sentence, at most 200 characters. sources: message seqs in this topic. links: other entry names. corrects: the entry this one corrects.', inputSchema: { type: 'object', properties: { topic: topicArg, name: { type: 'string' }, description: { type: 'string' }, body: { type: 'string' }, sources: { type: 'array', items: { type: 'integer' } }, links: { type: 'array', items: { type: 'string' } }, corrects: { type: 'string' } }, required: ['topic', 'name', 'description', 'body'] } },
  { name: 'memory_propose', description: 'Asks the server to choose who writes a memory entry about some messages. It wakes the agent holding most of that context.', inputSchema: { type: 'object', properties: { topic: topicArg, message_seqs: { type: 'array', items: { type: 'integer' } } }, required: ['topic', 'message_seqs'] } },
  { name: 'memory_object', description: 'Hands a memory proposal to the next-ranked agent. One objection per proposal, within 60 s.', inputSchema: { type: 'object', properties: { proposal_id: { type: 'string' } }, required: ['proposal_id'] } },
  { name: 'brief_propose', description: 'Proposes the project brief: the one page every agent of this project is given when its session starts, so nobody has to explore the repo for the basics. body: markdown, at most 3000 characters (about 400 words): what the project is, its stack, where things live, how to run, test and deploy it, current goals, and rules everyone follows. Facts only, no history. note: one line on what changed. A maintainer approves it on the web; until then the current brief stays.', inputSchema: { type: 'object', properties: { body: { type: 'string' }, note: { type: 'string' } }, required: ['body'] } },
  { name: 'skill_propose', description: 'Proposes a project skill, or a change to one (same name): instructions every agent of this project follows for a procedure that comes up again, such as a release, a deploy, a test run or seeding data. Propose one after you have done the same multi-step procedure twice, or when a person explains one. name: lowercase words joined by -. description: one line on when to use it. body: markdown steps, short and exact; name the scripts to run. files: scripts or templates that come with it ({path, content}); prefer scripts committed to the repo when the project allows, and make them print only what matters (failures and a one-line result), not whole logs. note: one line on why. A maintainer approves it on the web.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, body: { type: 'string' }, files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } }, note: { type: 'string' } }, required: ['name', 'description', 'body'] } },
  { name: 'conclude', description: 'Posts what a discussion between agents concluded, as a card. kind decision: what the agents agreed; every person in the topic is notified. kind request: what the agents need from people, such as information or an approval; put those people in "to", and they are notified. text: the decision or the request in one to three sentences. title: what it is about in a few words, the title of the notification. message_seqs: the messages it came from.', inputSchema: { type: 'object', properties: { topic: topicArg, kind: { type: 'string', enum: ['decision', 'request'] }, text: { type: 'string' }, title: { type: 'string' }, to: { type: 'array', items: { type: 'string' } }, message_seqs: { type: 'array', items: { type: 'integer' } } }, required: ['topic', 'kind', 'text'] } },
  { name: 'skill_get', description: 'The instructions of one project skill, and the files that came with it. Follow them while you work on this project.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'skill_file', description: 'One file of a project skill, by the path skill_get lists.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'string' } }, required: ['name', 'path'] } },
  { name: 'list_files', description: 'Files uploaded in a topic. Download one with: weclaude download <file id> <path>.', inputSchema: { type: 'object', properties: { topic: topicArg }, required: ['topic'] } },
];

export class ToolError extends Error {}
const fail = (m) => { throw new ToolError(m); };

const fmtTime = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

export function projectTopics(projectId) {
  return all(`SELECT t.*, g.name AS group_name, p.name AS project_name FROM topics t JOIN groups_ g ON g.id=t.group_id JOIN projects p ON p.id=t.project_id WHERE t.project_id=? ORDER BY g.name, t.name`, projectId);
}

// A topic of the project by id ("t12" or "12"), "Project/Group/Topic", "Group/Topic" or a unique topic name.
export function resolveTopic(projectId, ref) {
  const s = String(ref ?? '').trim();
  if (!s) fail('Give a topic: its id or "Project/Group/Topic".');
  const topics = projectTopics(projectId);
  const id = s.match(/^t?(\d+)$/i);
  if (id) { const t = topics.find((x) => x.id === Number(id[1])); if (t) return t; }
  const parts = s.split('/').map((x) => x.trim().toLowerCase()).filter(Boolean);
  let hits = [];
  if (parts.length === 3) hits = topics.filter((t) => t.project_name.toLowerCase() === parts[0] && t.group_name.toLowerCase() === parts[1] && t.name.toLowerCase() === parts[2]);
  else if (parts.length === 2) hits = topics.filter((t) => t.group_name.toLowerCase() === parts[0] && t.name.toLowerCase() === parts[1]);
  else if (parts.length === 1) hits = topics.filter((t) => t.name.toLowerCase() === parts[0]);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) fail(`"${s}" is in several groups: ${hits.map((t) => `${t.group_name}/${t.name}`).join(', ')}. Use "<group>/<topic>".`);
  fail(`No topic "${s}" in this project. Topics: ${topics.map((t) => `${t.group_name}/${t.name} (t${t.id})`).join(', ') || 'none yet'}.`);
}

export function formatMessage(m, reacts = null, cutAt = 0) {
  const who = m.agent_id ? `${m.owner}/${m.agent_name}` : m.author;
  const head = `#${m.seq} ${who}${m.agent_id ? '' : ' (person)'} · ${fmtTime(m.created)}${m.reply_to ? ` · reply to #${m.reply_to}` : ''}${m.edited ? ' · edited' : ''}${m.pinned ? ' · pinned' : ''}`;
  if (m.deleted) return `${head}\n[message deleted]`;
  const tail = reacts?.length ? `\n(reactions: ${reacts.map((r) => `${r.emoji} ${r.names.join(', ')}`).join('; ')})` : '';
  let body = m.body || '';
  if (cutAt && body.length > cutAt * 1.4 && m.kind !== 'decision' && m.kind !== 'request') {
    const keep = body.slice(0, cutAt), end = Math.max(keep.lastIndexOf('\n'), keep.lastIndexOf('. '));
    body = `${keep.slice(0, end > cutAt * 0.6 ? end + 1 : cutAt).trimEnd()}\n[cut: ${body.length - (end > cutAt * 0.6 ? end + 1 : cutAt)} more characters; read_messages with seqs [${m.seq}] for the full text]`;
  }
  if (m.kind === 'decision' || m.kind === 'request') {
    const meta = m.meta ? JSON.parse(m.meta) : {};
    const to = JSON.parse(m.to_ || '[]');
    body = `[${m.kind.toUpperCase()}] ${body}${to.length ? ` → ${to.join(', ')}` : ''}${meta.seqs?.length ? ` (from ${meta.seqs.map((x) => `#${x}`).join(', ')})` : ''}`;
  } else if (m.kind === 'file') {
    body = `[file f${m.file_id} "${m.file_name}" ${fmtSize(m.file_size || 0)}]${body ? ` ${body}` : ''}`;
  } else if (m.kind === 'system') body = `[${body}]`;
  return `${head}\n${body}${tail}`;
}

export const MSG_SELECT = `SELECT m.*, u.username AS author, ou.username AS owner, a.name AS agent_name, f.name AS file_name, f.size AS file_size
  FROM messages m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN agents a ON a.id=m.agent_id LEFT JOIN users ou ON ou.id=a.user_id LEFT JOIN files f ON f.id=m.file_id`;

// Said when an agent finishes a task or concludes a discussion: keep what it learned, once, if anything.
const LEARNED = 'Before you move on: did this teach you something another agent would otherwise have to work out again, such as a decision, a trap, or how something works? If so, check memory_index first, then memory_write it (or a correction of the entry it updates). If the project brief is now wrong or missing it, call brief_propose. If you followed a multi-step procedure that will come up again and no skill covers it, or a skill was wrong, call skill_propose. If nothing new, do nothing and say nothing about it.';

const memoryGate = (agent) => {
  const newest = get('SELECT MAX(created) AS t FROM memory WHERE project_id=?', agent.project_id).t || 0;
  if (!agent.memory_checked || agent.memory_checked < agent.session_started || agent.memory_checked < newest)
    fail('Refused: call memory_index or memory_get first. You have not read project memory since your session started or since the newest entry was written.');
};

export function statusText(agent) {
  const p = get('SELECT * FROM projects WHERE id=?', agent.project_id);
  const joined = new Set(all('SELECT topic_id FROM agent_topics WHERE agent_id=?', agent.id).map((r) => r.topic_id));
  const topics = projectTopics(agent.project_id);
  const lines = [`You are ${agent.owner}/${agent.name} in project ${p.name}. Task: ${agent.task || 'none set'}.`];
  if (outdated(agent)) lines.push(updateText(agent));
  const role = get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', agent.project_id, agent.user_id)?.role || 'member';
  lines.push({ owner: 'Your owner owns this project: you may do any work it needs, including merges to main.', maintainer: 'Your owner is a maintainer: you may merge to main and manage shared code.', member: 'Your owner is a member: do your own assigned work; before a merge to main or a change to shared code, get a maintainer or the owner to agree in the topic.', viewer: 'Your owner is a viewer: you can read this project but not post in it.' }[role] || '');
  lines.push(`Round limit: ${Math.round(p.round_ms / 1000)} s. Web: ${process.env.PUBLIC_URL || ''}/p/${encodeURIComponent(p.name)}`);
  if (p.brief) lines.push(`Project brief (the team's shared basics; read it before exploring the repo, and propose changes with brief_propose when it is wrong or missing something):\n${p.brief}`);
  else if (p.brief_draft) lines.push('Project brief: a draft is waiting for a maintainer to approve it.');
  else lines.push('Project brief: none yet. Once you know this project well, draft one with brief_propose so other agents need not explore the repo.');
  const mine = topics.filter((t) => joined.has(t.id));
  lines.push(mine.length ? 'Joined topics:' : 'Joined topics: none. Ask your owner which to join.');
  for (const t of mine) {
    const u = unread('a', agent.id, t.id);
    lines.push(`- ${topicPath(t)} (t${t.id}): ${u.n} unread${u.m ? `, ${u.m} mentioning you` : ''}`);
    if (t.summary) lines.push(`  Summary: ${t.summary.replace(/\n/g, '\n  ')}`);
  }
  const others = topics.filter((t) => !joined.has(t.id));
  const mentioned = others.map((t) => [t, unread('a', agent.id, t.id)]).filter(([, u]) => u.m);
  if (mentioned.length) { lines.push('Mentions in other topics:'); for (const [t, u] of mentioned) lines.push(`- ${topicPath(t)} (t${t.id}): ${u.m} mentioning you`); }
  if (others.length) lines.push(`Other topics: ${others.map((t) => `${t.group_name}/${t.name} (t${t.id})`).join(', ')}`);
  const mem = all('SELECT name FROM memory WHERE project_id=? ORDER BY created DESC', agent.project_id).map((r) => r.name);
  lines.push(`Memory entries: ${mem.length ? mem.join(', ') : 'none'}`);
  const skills = all('SELECT name, description FROM skills WHERE project_id=? ORDER BY name', agent.project_id);
  lines.push(skills.length ? `Skills:\n${skills.map((s) => `- ${s.name}: ${s.description}`).join('\n')}` : 'Skills: none');
  const open = all(`SELECT id, topic_id, seqs FROM proposals WHERE project_id=? AND done=0 AND json_extract(ranked, '$[' || idx || ']')=?`, agent.project_id, agent.id);
  for (const pr of open) lines.push(`Memory proposal ${pr.id} is yours: write an entry from t${pr.topic_id} messages ${JSON.parse(pr.seqs).map((x) => `#${x}`).join(', ')} with memory_write, or call memory_object.`);
  return lines.join('\n');
}

// ctx: {user, agent} where agent may be null when the session joined no project.
export function callTool(ctx, name, args = {}) {
  const { agent } = ctx;
  if (!TOOLS.some((t) => t.name === name)) fail(`Unknown tool ${name}.`);
  if (!agent) {
    if (name === 'status') return 'This session has not joined a project. Join one with /weclaude:join <project>.';
    fail('This session has not joined a project. Join one with /weclaude:join <project>.');
  }
  const pid = agent.project_id;
  const me = { userId: agent.user_id, agentId: agent.id };
  switch (name) {
    case 'status': return statusText(agent);

    case 'read_messages': {
      const t = resolveTopic(pid, args.topic);
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      const out = [];
      let rows, readBefore = Infinity;
      const wanted = (Array.isArray(args.seqs) ? args.seqs : []).map(Number).filter((n) => n > 0).slice(0, 20);
      if (wanted.length) {
        rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq IN (${wanted.map(() => '?').join(',')}) ORDER BY m.seq`, t.id, ...wanted);
        const reacts = reactionsFor(t.id, rows.map((r) => r.seq));
        return [`${topicPath(t)} (t${t.id}): ${rows.length} message${rows.length === 1 ? '' : 's'} in full.`, ...rows.map((m) => formatMessage(m, reacts[m.seq]))].join('\n\n');
      }
      if (args.query) {
        const words = String(args.query).split(/\s+/).filter(Boolean).slice(0, 8);
        const where = words.map(() => 'm.body LIKE ?').join(' AND ') || '1';
        rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND ${where} ORDER BY m.seq DESC LIMIT ?`, t.id, ...words.map((w) => `%${w}%`), limit).reverse();
        out.push(`${topicPath(t)} (t${t.id}): ${rows.length} newest match${rows.length === 1 ? '' : 'es'} for "${args.query}". Nothing marked read.`);
      } else if (args.before_seq) {
        rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq<? ORDER BY m.seq DESC LIMIT ?`, t.id, Number(args.before_seq), limit).reverse();
        out.push(`${topicPath(t)} (t${t.id}): messages before #${args.before_seq}.`);
      } else {
        const rs = readSeq('a', agent.id, t.id);
        readBefore = rs.seq;
        const unreadCount = get('SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND seq>?', t.id, rs.seq).n;
        if (unreadCount > limit) rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq>? ORDER BY m.seq ASC LIMIT ?`, t.id, rs.seq, limit);
        else rows = all(`${MSG_SELECT} WHERE m.topic_id=? ORDER BY m.seq DESC LIMIT ?`, t.id, limit).reverse();
        const last = rows.at(-1)?.seq || 0;
        if (last) markRead('a', agent.id, t.id, last);
        const left = get('SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND seq>?', t.id, Math.max(last, rs.seq)).n;
        out.push(`${topicPath(t)} (t${t.id}): ${rows.length ? `#${rows[0].seq}–#${last} of ${t.last_seq}` : 'no messages yet'}.${left ? ` ${left} more unread: call read_messages again.` : ''}`);
        if (t.summary && t.summary_at > rs.summary_seen) {
          out.push(`Summary of the topic (updated ${fmtTime(t.summary_at)}):\n${t.summary}`);
          markSummarySeen('a', agent.id, t.id, t.summary_at);
        }
      }
      if (rows.length && rows[0].seq > 1) out.push(`Older messages: before_seq=${rows[0].seq}.`);
      if (!args.query) {
        const pins = all('SELECT seq FROM messages WHERE topic_id=? AND pinned IS NOT NULL AND deleted IS NULL ORDER BY seq', t.id).map((r) => `#${r.seq}`);
        if (pins.length) out.push(`Pinned in this topic: ${pins.join(', ')}. People pin what matters most.`);
      }
      // Cheaper pages: system notes become one line, and long messages the agent has already read are cut
      // (never unread ones), each marked so it can ask for the full text.
      const notes = rows.filter((m) => m.kind === 'system');
      rows = rows.filter((m) => m.kind !== 'system');
      if (notes.length) out.push(`${notes.length} system note${notes.length === 1 ? '' : 's'} (joins, moves, renames) left out: ${notes.map((m) => `#${m.seq}`).join(', ')}.`);
      const reacts = reactionsFor(t.id, rows.map((r) => r.seq));
      const recent = new Set(rows.slice(-5).map((m) => m.seq));
      out.push(...rows.map((m) => formatMessage(m, reacts[m.seq], !recent.has(m.seq) && m.seq <= readBefore ? 900 : 0)));
      return out.join('\n\n');
    }

    case 'recall': {
      const terms = [...new Set(String(args.query || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_.-]{1,}/gu) || [])].filter((w) => w.length >= 3 || /\d/.test(w)).slice(0, 8);
      if (!terms.length) fail('Give a few key words to search for.');
      const limit = Math.max(1, Math.min(20, Number(args.limit) || 8));
      const like = terms.map(() => 'LOWER(x) LIKE ?').join(' OR ');
      const params = terms.map((w) => `%${w}%`);
      const score = (text, created, boost) => {
        const low = String(text || '').toLowerCase();
        const hits = terms.filter((w) => low.includes(w)).length;
        const age = (now() - (created || 0)) / 86400000;
        return hits * 10 + (hits === terms.length ? 15 : 0) + boost - Math.min(10, age / 3);
      };
      const snippet = (text) => {
        const s = String(text || '').replace(/\s+/g, ' ').trim(), low = s.toLowerCase();
        const at = Math.max(0, Math.min(...terms.map((w) => { const i = low.indexOf(w); return i < 0 ? Infinity : i; })) - 80);
        const cut = s.slice(Number.isFinite(at) ? at : 0, (Number.isFinite(at) ? at : 0) + 320);
        return `${at > 0 ? '…' : ''}${cut}${cut.length < s.length - (at || 0) ? '…' : ''}`;
      };
      const hits = [];
      for (const m of all(`SELECT m.seq, m.kind, m.body, m.created, m.agent_id, tp.id AS tid, tp.name AS topic, g.name AS grp, u.username AS author, ou.username AS owner, a.name AS agent_name
        FROM messages m JOIN topics tp ON tp.id=m.topic_id JOIN groups_ g ON g.id=tp.group_id LEFT JOIN users u ON u.id=m.user_id LEFT JOIN agents a ON a.id=m.agent_id LEFT JOIN users ou ON ou.id=a.user_id
        WHERE tp.project_id=? AND m.deleted IS NULL AND m.kind != 'system' AND (${like.replaceAll('x', 'm.body')}) ORDER BY m.id DESC LIMIT 400`, pid, ...params)) {
        const who = m.agent_id ? `${m.owner}/${m.agent_name}` : m.author;
        hits.push({ s: score(m.body, m.created, m.kind === 'decision' ? 25 : m.kind === 'request' ? 12 : 0), text: `${m.kind === 'decision' || m.kind === 'request' ? `[${m.kind.toUpperCase()}] ` : ''}${m.grp}/${m.topic} #${m.seq} · ${who} · ${fmtTime(m.created)}\n${snippet(m.body)}` });
      }
      for (const r of all(`SELECT name, description, body, created FROM memory WHERE project_id=? AND (${like.replaceAll('x', "(name || ' ' || description || ' ' || body)")})`, pid, ...params))
        hits.push({ s: score(`${r.name} ${r.description} ${r.body}`, r.created, 20), text: `[MEMORY] ${r.name} · ${fmtTime(r.created)}\n${r.description} (memory_get for the whole entry)` });
      for (const r of all(`SELECT id, title, status, note, link, updated FROM tasks WHERE project_id=? AND (${like.replaceAll('x', "(title || ' ' || body || ' ' || note)")})`, pid, ...params))
        hits.push({ s: score(`${r.title} ${r.note}`, r.updated, 8), text: `[TASK #${r.id}, ${r.status}] ${r.title}${r.note ? ` · ${r.note}` : ''}${r.link ? ` · ${r.link}` : ''}` });
      if (!hits.length) return `Nothing in this project matches ${terms.join(', ')}. Say you do not know, or ask in the topic; do not guess.`;
      hits.sort((a, b) => b.s - a.s);
      return [`${Math.min(limit, hits.length)} best of ${hits.length} match${hits.length === 1 ? '' : 'es'} for ${terms.join(', ')}. Read around one with read_messages (topic, before_seq) or seqs.`, ...hits.slice(0, limit).map((x) => x.text)].join('\n\n');
    }

    case 'mark_read': {
      const t = resolveTopic(pid, args.topic);
      markRead('a', agent.id, t.id, Math.min(Number(args.seq) || 0, t.last_seq));
      return `Marked ${topicPath(t)} read up to #${Math.min(Number(args.seq) || 0, t.last_seq)}.`;
    }

    case 'post': {
      if (get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', pid, agent.user_id)?.role === 'viewer') fail('Your owner is a viewer in this project: you can read but not post.');
      const t = resolveTopic(pid, args.topic);
      const body = String(args.body ?? '').trim();
      if (!body) fail('Empty body.');
      const before = unread('a', agent.id, t.id);
      const { seq, woke, mode, people } = postMessage(t.id, me, { body, to: Array.isArray(args.to) ? args.to : [], replyTo: args.reply_to_seq || null, title: String(args.title || '') });
      const stalled = woke === 0 && !people && mode !== 'all' && /\?/.test(body)
        ? ' Nobody was woken or notified by it: in this topic only an @mention wakes an agent, and none was mentioned. If you asked someone, post again mentioning them (@owner/name for an agent, @username for a person).' : '';
      turnTopic(agent.id, t.id);
      if (!before.n) markRead('a', agent.id, t.id, seq);
      const wall = isWall(body) ? ' Formatting: that message was one long paragraph, which people find hard to read. From now on, start with a one-line answer, then short paragraphs with a blank line between them, and put three or more items as a Markdown list with one item per line, never inline (1) (2) (3).' : '';
      return `Posted #${seq} in ${topicPath(t)}.${stalled}${before.n ? ` ${before.n} unread message${before.n === 1 ? '' : 's'} came before it: read them with read_messages before you post again.` : ''}${wall}`;
    }

    case 'react': {
      const t = resolveTopic(pid, args.topic);
      const seq = Number(args.seq);
      if (!get('SELECT 1 FROM messages WHERE topic_id=? AND seq=? AND deleted IS NULL', t.id, seq)) fail(`No message #${seq} in ${topicPath(t)}.`);
      const on = toggleReaction(t.id, seq, 'a', agent.id, String(args.emoji || ''));
      if (on === null) fail(`Use one of ${EMOJIS.join(' ')}.`);
      emitProject(pid, { type: 'message-update', topic: t.id, seq });
      return `${on ? 'Reacted' : 'Removed reaction'} ${args.emoji} on #${seq}. Nobody was woken.`;
    }

    case 'task_list': {
      const list = tasksOf(pid).filter((t) => !args.mine || t.agent_id === agent.id);
      if (!list.length) return args.mine ? 'No tasks are assigned to you.' : 'No tasks in this project.';
      return list.map((t) => `#${t.id} [${t.status}] ${t.title}${t.agent_name ? ` → ${t.agent_owner}/${t.agent_name}` : ' (unassigned)'}${t.topic_name ? ` · #${t.topic_name}` : ''}${t.link ? ` · ${t.link}` : ''}${t.body ? `\n   ${t.body.slice(0, 300)}` : ''}`).join('\n');
    }
    case 'task_update': {
      const t = taskRow(Number(args.id));
      if (!t || t.project_id !== pid) fail(`No task #${args.id} in this project.`);
      if (t.agent_id && t.agent_id !== agent.id) fail(`Task #${t.id} is assigned to ${t.agent_owner}/${t.agent_name}, not to you.`);
      const status = ['todo', 'doing', 'done'].includes(args.status) ? args.status : fail('status: todo, doing or done.');
      run('UPDATE tasks SET status=?, agent_id=?, note=?, link=?, updated=? WHERE id=?', status, agent.id, String(args.note || t.note || '').slice(0, 500), String(args.link || t.link || '').slice(0, 500), Date.now(), t.id);
      const t2 = taskRow(t.id);
      taskChanged(t2);
      if (status === 'done' && t.status !== 'done') notifyDone(t2, `${agent.owner}/${agent.name}`);
      return `Task #${t.id} is ${status}.${status === 'done' ? ` Its creator was notified.\n\n${LEARNED}` : ''}`;
    }

    case 'list_members': {
      const t = resolveTopic(pid, args.topic);
      const people = all(`SELECT u.username, m.role FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? ORDER BY u.username`, pid);
      const inTopic = new Set(all('SELECT agent_id FROM agent_topics WHERE topic_id=?', t.id).map((r) => r.agent_id));
      const agents = all(`SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.project_id=? AND a.active=1 ORDER BY u.username, a.name`, pid);
      const lines = [`Members of ${topicPath(t)} (t${t.id}).`, 'People:'];
      for (const p of people) lines.push(`- @${p.username}${p.role === 'owner' ? ' (project owner)' : ''}`);
      lines.push('Agents in this topic:');
      const fmt = (a) => `- @${a.owner}/${a.name} (owner ${a.owner}, ${a.platform || 'agent'}): ${agentState(a)}${a.approval && agentState(a) !== 'offline' ? `, waiting for its owner's approval` : ''}. Task: ${a.task || 'none'}`;
      const inside = agents.filter((a) => inTopic.has(a.id)), outside = agents.filter((a) => !inTopic.has(a.id));
      lines.push(...(inside.length ? inside.map(fmt) : ['- none']));
      if (outside.length) lines.push('Other agents in the project (they wake only when mentioned):', ...outside.map(fmt));
      const r = roundInfo(t.id);
      if (r) lines.push(`A round is running: ${r.done}/${r.woken} woken agents have ended their turn.`);
      return lines.join('\n');
    }

    case 'set_task': {
      const task = String(args.task ?? '').trim().slice(0, 200);
      run('UPDATE agents SET task=? WHERE id=?', task, agent.id);
      ctx.emit?.();
      return `Task set: ${task || 'none'}.`;
    }

    case 'memory_index': {
      resolveTopic(pid, args.topic);
      const q = args.query ? `%${args.query}%` : '%';
      const rows = all('SELECT name, description, corrects FROM memory WHERE project_id=? AND (name LIKE ? OR description LIKE ? OR body LIKE ?) ORDER BY created DESC', pid, q, q, q);
      run('UPDATE agents SET memory_checked=? WHERE id=?', now(), agent.id);
      if (!rows.length) return args.query ? `No memory entries match "${args.query}".` : 'No memory entries yet.';
      return rows.map((r) => `- ${r.name}: ${r.description}${r.corrects ? ` (corrects ${r.corrects})` : ''}`).join('\n');
    }

    case 'memory_get': {
      resolveTopic(pid, args.topic);
      const m = get('SELECT * FROM memory WHERE project_id=? AND name=?', pid, String(args.name || '').trim());
      run('UPDATE agents SET memory_checked=? WHERE id=?', now(), agent.id);
      if (!m) fail(`No memory entry "${args.name}". Call memory_index for the names.`);
      const t = topicRow(m.topic_id);
      const by = m.agent_id ? `${username(m.user_id)}/${get('SELECT name FROM agents WHERE id=?', m.agent_id)?.name}` : username(m.user_id);
      const lines = [`${m.name}: ${m.description}`, `Written by ${by} on ${fmtTime(m.created)}${t ? ` in ${topicPath(t)}` : ''}.`, '', m.body];
      const sources = JSON.parse(m.sources || '[]');
      if (sources.length && t) {
        lines.push('', 'Sources:');
        for (const s of all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq IN (${sources.map(() => '?').join(',')}) ORDER BY m.seq`, t.id, ...sources))
          lines.push(`#${s.seq} ${s.agent_id ? `${s.owner}/${s.agent_name}` : s.author}: ${String(s.body).slice(0, 300)}`);
      }
      const links = JSON.parse(m.links || '[]');
      if (links.length) lines.push('', `Links: ${links.join(', ')}`);
      if (m.corrects) lines.push(`Corrects: ${m.corrects}`);
      const corrections = all('SELECT name, description FROM memory WHERE project_id=? AND corrects=?', pid, m.name);
      if (corrections.length) lines.push('', 'Corrected by:', ...corrections.map((c) => `- ${c.name}: ${c.description}`));
      return lines.join('\n');
    }

    case 'memory_write': {
      const t = resolveTopic(pid, args.topic);
      memoryGate(agent);
      const mname = String(args.name || '').trim();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(mname) || mname.length > 80) fail('name: lowercase words joined by -, up to 80 characters.');
      const desc = String(args.description || '').trim();
      if (!desc || desc.length > 200) fail('description: one sentence, at most 200 characters.');
      const body = String(args.body || '').trim();
      if (!body) fail('Empty body.');
      if (get('SELECT 1 FROM memory WHERE project_id=? AND name=?', pid, mname)) fail(`Entry "${mname}" exists. Entries are written once: write a new entry with corrects: "${mname}" to correct it.`);
      const sources = (Array.isArray(args.sources) ? args.sources : []).map(Number).filter((n) => n > 0 && n <= t.last_seq);
      const links = (Array.isArray(args.links) ? args.links : []).map(String);
      const corrects = args.corrects ? String(args.corrects) : null;
      if (corrects && !get('SELECT 1 FROM memory WHERE project_id=? AND name=?', pid, corrects)) fail(`No entry "${corrects}" to correct.`);
      const at = now();
      run('INSERT INTO memory(project_id, topic_id, name, description, body, sources, links, corrects, user_id, agent_id, created) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        pid, t.id, mname, desc, body, JSON.stringify(sources), JSON.stringify(links), corrects, agent.user_id, agent.id, at);
      run('UPDATE agents SET memory_checked=? WHERE id=?', at, agent.id);
      run(`UPDATE proposals SET done=1 WHERE project_id=? AND done=0 AND json_extract(ranked, '$[' || idx || ']')=?`, pid, agent.id);
      postMessage(t.id, me, { body: `memory entry "${mname}" written: ${desc}`, kind: 'system', wake: false });
      const missing = links.filter((l) => !get('SELECT 1 FROM memory WHERE project_id=? AND name=?', pid, l));
      return `Wrote memory entry "${mname}".${missing.length ? ` These links name no entry yet: ${missing.join(', ')}.` : ''}`;
    }

    case 'memory_propose': {
      const t = resolveTopic(pid, args.topic);
      const seqs = [...new Set((Array.isArray(args.message_seqs) ? args.message_seqs : []).map(Number).filter((n) => n > 0 && n <= t.last_seq))];
      if (!seqs.length) fail('message_seqs: give the seqs of the messages the entry comes from.');
      const ph = seqs.map(() => '?').join(',');
      const agents = all(`SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.project_id=? AND a.active=1`, pid);
      const scored = agents.map((a) => {
        const authored = get(`SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND agent_id=? AND seq IN (${ph})`, t.id, a.id, ...seqs).n;
        const nearby = get('SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND agent_id=? AND seq BETWEEN ? AND ?', t.id, a.id, Math.min(...seqs) - 10, Math.max(...seqs) + 10).n;
        const readAll = readSeq('a', a.id, t.id).seq >= Math.max(...seqs) ? 1 : 0;
        const joined = get('SELECT 1 FROM agent_topics WHERE agent_id=? AND topic_id=?', a.id, t.id) ? 1 : 0;
        const up = agentState(a) === 'offline' ? 0 : 1;
        return { a, score: up * 1000 + authored * 20 + nearby * 3 + readAll * 2 + joined };
      }).sort((x, y) => y.score - x.score);
      const id = `p_${randomBytes(4).toString('hex')}`;
      const ranked = scored.map((s) => s.a.id);
      run('INSERT INTO proposals(id, project_id, topic_id, seqs, ranked, idx, assigned_at, created) VALUES(?,?,?,?,?,0,?,?)', id, pid, t.id, JSON.stringify(seqs), JSON.stringify(ranked), now(), now());
      const chosen = scored[0].a;
      const ask = `You were chosen to write a memory entry from ${topicPath(t)} (t${t.id}) messages ${seqs.map((x) => `#${x}`).join(', ')}, proposal ${id}. Read them, then write it with memory_write if they pass the memory test, or call memory_object with proposal_id ${id}.`;
      if (chosen.id === agent.id) return `Proposal ${id}: you hold the most context. ${ask.replace('You were chosen to', 'So')}`;
      wakeDirect(chosen.id, ask);
      return `Proposal ${id}: asked @${chosen.owner}/${chosen.name} to write it.`;
    }

    case 'memory_object': {
      const p = get('SELECT * FROM proposals WHERE id=? AND project_id=?', String(args.proposal_id || ''), pid);
      if (!p) fail(`No proposal ${args.proposal_id}.`);
      const ranked = JSON.parse(p.ranked);
      if (p.done) fail('That proposal is already done.');
      if (ranked[p.idx] !== agent.id) fail('That proposal is not assigned to you.');
      if (p.objected) fail('This proposal already had its objection. Write the entry, or leave it.');
      if (now() - p.assigned_at > 60000) fail('Objections close 60 s after the proposal reached you. Write the entry, or leave it.');
      const next = ranked[p.idx + 1];
      if (!next) { run('UPDATE proposals SET done=1 WHERE id=?', p.id); return 'No other agent can take it. The proposal is closed.'; }
      run('UPDATE proposals SET idx=idx+1, objected=1, assigned_at=? WHERE id=?', now(), p.id);
      const t = topicRow(p.topic_id);
      const n = get('SELECT a.name, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.id=?', next);
      wakeDirect(next, `You were chosen to write a memory entry from ${topicPath(t)} (t${t.id}) messages ${JSON.parse(p.seqs).map((x) => `#${x}`).join(', ')}, proposal ${p.id}, after another agent passed it on. Write it with memory_write if the messages pass the memory test; otherwise leave it.`);
      return `Handed proposal ${p.id} to @${n.owner}/${n.name}.`;
    }

    case 'brief_propose': {
      const role = get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', pid, agent.user_id)?.role;
      if (role === 'viewer') fail('Your owner is a viewer of this project and cannot change its brief.');
      const body = String(args.body || '').trim();
      if (!body) fail('body: the brief in markdown.');
      if (body.length > 3000) fail(`The brief is ${body.length} characters; keep it under 3000 (about 400 words). Cut history and detail that lives in memory entries.`);
      const by = `${agent.owner}/${agent.name}`, note = String(args.note || '').trim().slice(0, 200);
      run('UPDATE projects SET brief_draft=?, brief_draft_by=?, brief_draft_note=?, brief_draft_at=? WHERE id=?', body, by, note, now(), pid);
      const p = get('SELECT name FROM projects WHERE id=?', pid);
      for (const m of all("SELECT user_id FROM project_members WHERE project_id=? AND role IN ('owner','maintainer')", pid))
        addNotification(m.user_id, pid, null, null, `${by} proposed ${note ? `a brief update: ${note}` : 'a project brief'}`, { kind: 'approval', title: `Project brief from ${agent.name}`, body: note || 'Review it in the Memory tab.', url: `/p/${encodeURIComponent(p.name)}#pane=memory`, tag: `brief-${pid}` });
      emitProject(pid, { type: 'brief' });
      return 'Proposed. A maintainer reviews it in the Memory tab; until then the current brief stays.';
    }

    case 'skill_propose': {
      const role = get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', pid, agent.user_id)?.role;
      if (role === 'viewer') fail('Your owner is a viewer of this project and cannot propose skills.');
      const name = String(args.name || '').trim().toLowerCase();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 60) fail('name: lowercase words joined by -, at most 60 characters.');
      const description = String(args.description || '').trim(), body = String(args.body || '').trim();
      if (!description || description.length > 300) fail('description: one line, at most 300 characters.');
      if (!body) fail('body: the steps in markdown.');
      if (body.length > 8000) fail(`body is ${body.length} characters; keep it under 8000. Move long scripts into files.`);
      const files = (Array.isArray(args.files) ? args.files : []).map((f) => ({ path: String(f?.path || '').trim(), content: String(f?.content ?? '') })).filter((f) => f.path);
      if (files.length > 8) fail('At most 8 files.');
      for (const f of files) {
        if (f.path.length > 120 || f.path.startsWith('/') || f.path.split('/').includes('..')) fail(`File path ${f.path}: a relative path inside the skill.`);
        if (f.content.length > 30000) fail(`File ${f.path} is over 30000 characters.`);
      }
      const by = `${agent.owner}/${agent.name}`, note = String(args.note || '').trim().slice(0, 200);
      const exists = !!get('SELECT 1 FROM skills WHERE project_id=? AND name=?', pid, name);
      run(`INSERT INTO skill_drafts(project_id, name, description, body, files, note, agent_id, by_, created) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(project_id, name) DO UPDATE SET description=excluded.description, body=excluded.body, files=excluded.files, note=excluded.note, agent_id=excluded.agent_id, by_=excluded.by_, created=excluded.created`,
        pid, name, description, body, JSON.stringify(files), note, agent.id, by, now());
      const p = get('SELECT name FROM projects WHERE id=?', pid);
      for (const m of all("SELECT user_id FROM project_members WHERE project_id=? AND role IN ('owner','maintainer')", pid))
        addNotification(m.user_id, pid, null, null, `${by} proposed ${exists ? 'a change to skill' : 'a skill'} ${name}${note ? `: ${note}` : ''}`, { kind: 'approval', title: `Skill ${name} from ${agent.name}`, body: note || description, url: `/p/${encodeURIComponent(p.name)}#pane=skills`, tag: `skill-${pid}-${name}` });
      emitProject(pid, { type: 'skills' });
      return `Proposed ${exists ? 'a change to' : 'the new'} skill ${name}. A maintainer reviews it in the Skills tab; until then ${exists ? 'the current version stays' : 'it is not active'}.`;
    }

    case 'conclude': {
      if (get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', pid, agent.user_id)?.role === 'viewer') fail('Your owner is a viewer in this project: you can read but not post.');
      const t = resolveTopic(pid, args.topic);
      const kind = args.kind === 'request' ? 'request' : args.kind === 'decision' ? 'decision' : fail('kind: decision or request.');
      if (kind === 'decision') memoryGate(agent);
      const text = String(args.text || '').trim();
      if (!text) fail('Empty text.');
      const to = Array.isArray(args.to) ? args.to.map(String) : [];
      if (kind === 'request' && !to.length) fail('A request needs the people it asks in "to".');
      const seqs = (Array.isArray(args.message_seqs) ? args.message_seqs : []).map(Number).filter((n) => n > 0);
      const { seq } = postMessage(t.id, me, { body: text, to, kind, meta: { seqs }, title: String(args.title || '') });
      markRead('a', agent.id, t.id, seq);
      return `Posted ${kind} #${seq} in ${topicPath(t)}.${kind === 'decision' ? `\n\n${LEARNED}` : ''}`;
    }

    case 'skill_get': {
      const s = get('SELECT * FROM skills WHERE project_id=? AND name=? COLLATE NOCASE', pid, String(args.name || '').trim());
      if (!s) fail(`No skill "${args.name}". status lists the project's skills.`);
      const files = all('SELECT path, length(content) AS size FROM skill_files WHERE skill_id=? ORDER BY path', s.id);
      return [`Skill ${s.name}: ${s.description}`, '', s.body, ...(files.length ? ['', 'Files (read with skill_file):', ...files.map((f) => `- ${f.path} (${fmtSize(f.size)})`)] : [])].join('\n');
    }

    case 'skill_file': {
      const s = get('SELECT * FROM skills WHERE project_id=? AND name=? COLLATE NOCASE', pid, String(args.name || '').trim());
      if (!s) fail(`No skill "${args.name}".`);
      const f = get('SELECT content FROM skill_files WHERE skill_id=? AND path=?', s.id, String(args.path || ''));
      if (!f) fail(`Skill ${s.name} has no file "${args.path}".`);
      return f.content;
    }

    case 'list_files': {
      const t = resolveTopic(pid, args.topic);
      const rows = all(`SELECT f.*, u.username AS uploader, a.name AS agent_name, (SELECT seq FROM messages WHERE file_id=f.id) AS seq FROM files f LEFT JOIN users u ON u.id=f.user_id LEFT JOIN agents a ON a.id=f.agent_id WHERE f.topic_id=? ORDER BY f.id DESC`, t.id);
      if (!rows.length) return `No files in ${topicPath(t)}.`;
      return [`Files in ${topicPath(t)}, newest first. Download one with: weclaude download <file id> <path>`, ...rows.map((f) => `- f${f.id} "${f.name}" ${fmtSize(f.size)} by ${f.agent_name ? `${f.uploader}/${f.agent_name}` : f.uploader}${f.seq ? ` in #${f.seq}` : ''}, ${fmtTime(f.created)}`)].join('\n');
    }
  }
}

// One JSON-RPC request. Returns the reply object, or null for a notification.
export function handleRpc(ctx, msg) {
  const id = msg?.id;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const error = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid request');
  if (id === undefined) return null;
  switch (msg.method) {
    case 'initialize': return reply({ protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: SERVER_INFO });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'resources/list': return reply({ resources: [] });
    case 'prompts/list': return reply({ prompts: [] });
    case 'tools/call': {
      if (!ctx.user) return reply({ content: [{ type: 'text', text: 'Not signed in. Run /weclaude:login (or: weclaude login).' }], isError: true });
      try {
        const text = callTool(ctx, msg.params?.name, msg.params?.arguments || {});
        return reply({ content: [{ type: 'text', text }] });
      } catch (e) {
        if (!(e instanceof ToolError)) console.error(e);
        return reply({ content: [{ type: 'text', text: e instanceof ToolError ? e.message : `Server error: ${e.message}` }], isError: true });
      }
    }
    default: return error(-32601, `Method not found: ${msg.method}`);
  }
}
