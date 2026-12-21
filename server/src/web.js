// The website people use: accounts, projects, device approval, and the JSON + live-update API of the chat page.
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { rmSync } from 'node:fs';
import { Marked } from 'marked';
import { all, get, run, now, tx, sha256, randomToken, hashPassword, checkPassword, topicRow, topicPath, isMember, readSeq, markRead, unread, markSummarySeen, setting, setSetting, DATA_DIR } from './db.js';
import { postMessage, bus, emitProject, agentState, forgetAgent, wakeDirect, addNotification, wakeForMessage, noteTitle, rerouteMessage } from './core.js';
import { relation, friendsOf, incomingOf, outgoingOf, incomingCount, requestFriend, acceptFriend, removeFriend, mutualProjects } from './friends.js';
import { MSG_SELECT } from './mcp.js';
import { approveDevice, saveUpload } from './agent-api.js';
import { activityOf, forgetActivity } from './activity.js';
import { ICON_PATHS } from '../public/icons.js';
import { readable } from './readable.js';
import { EMOJIS, toggleReaction, reactionsFor } from './reactions.js';
import { decide, pendingFor, pendingGuards } from './approvals.js';
import { STATUSES, taskRow, tasksOf, notifyAssigned, changed as taskChanged, notifyDone } from './tasks.js';
import { outdated, latestVersion, updateText } from './versions.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { digestAvailable, buildDigest, sendWhatsApp } from './digest.js';
import { requestWake, wakeProblem, contextMax, runnerOnline, MODELS, EFFORTS, SLEEP_AFTER, AGY_MODELS, RESUMABLE, launchError } from './wake.js';
import { readFileSync } from 'node:fs';
import { VAPID_PUBLIC, PUSH_KINDS, prefsOf, setPrefs, saveSubscription, removeSubscription, subscriptionsOf, sendPush } from './push.js';

export const web = new Hono();
const SECURE = (process.env.PUBLIC_URL || '').startsWith('https://');
const SIGNUP_CODE = process.env.SIGNUP_CODE || '';
const V = Date.now().toString(36); // busts browser caches of app.js/app.css on each deploy

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

// ---------- markdown ----------
const md = new Marked({ gfm: true, breaks: true });
md.use({
  renderer: {
    html: ({ text }) => esc(text),
    link({ href, title, tokens }) {
      let inner = this.parser.parseInline(tokens);
      // A bare GitHub pull request, issue or commit link reads as repo#123 or repo@abc1234.
      const gh = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues|commit)\/([0-9a-f]{7,40}|\d+)\/?$/i.exec(href || '');
      if (gh && (inner === href || inner === esc(href))) return `<a class="gh-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${gh[2]}${gh[3] === 'commit' ? `@${gh[4].slice(0, 7)}` : `#${gh[4]}`}</a>`;
      if (!/^(https?:|mailto:|\/|#)/i.test(href || '')) return inner;
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
    image: ({ href, text }) => /^https?:/i.test(href || '') ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text || href)}</a>` : esc(text),
  },
});
export function renderMarkdown(src) {
  const html = md.parse(String(src || ''));
  // Highlight @mentions outside tags and code.
  return html.split(/(<code[\s\S]*?<\/code>|<[^>]+>)/g).map((part) => part.startsWith('<') ? part
    : part.replace(/(^|[\s(>])@([a-z0-9][\w.-]*(?:\/[a-z0-9][a-z0-9-]*)?)/gi, '$1<span class="mention">@$2</span>')).join('');
}

// ---------- pages ----------
// Server-rendered pages (sign-in, projects, settings, device approval) share one frame: a top bar with the
// places you can go, the current one marked, and a single column of content. Icons are Material Symbols.
const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 -960 960 960" aria-hidden="true"><path d="${ICON_PATHS[name] || ICON_PATHS.circle}"/></svg>`;
const HEAD = (title) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#eff1f5" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#1e1e2e" media="(prefers-color-scheme: dark)">
<title>${esc(title)} · weclaude</title><link rel="stylesheet" href="/static/app.css?v=${V}"><link rel="icon" href="/static/icon.svg"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/static/icon-192.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="weclaude"><script>try{var t=localStorage.getItem('weclaude.theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}</script></head>`;
const page = (title, body, user, { current = '', bare = false } = {}) => `${HEAD(title)}
<body class="page${bare ? ' page-bare' : ''}"><a class="skip" href="#main">Skip to content</a>
<header class="pg-top"><div class="pg-top-in"><a class="pg-brand" href="/"><img src="/static/icon.svg" alt="" width="24" height="24"><span>weclaude</span></a>${user ? `
<nav class="pg-nav" aria-label="Main"><a href="/"${current === 'projects' ? ' aria-current="page"' : ''}>${icon('folder')}<span>Projects</span></a><a href="/friends"${current === 'friends' ? ' aria-current="page"' : ''}>${icon('group')}<span>Friends</span>${(() => { const n = incomingCount(user.id); return n ? `<span class="pg-badge" aria-label="${n} friend request${n === 1 ? '' : 's'}">${n}</span>` : ''; })()}</a></nav>
<div class="pg-tools">${(() => { const n = get('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND seen=0', user.id).n; return `<a href="/notifications" class="pg-bell"${current === 'notifications' ? ' aria-current="page"' : ''} aria-label="Notifications${n ? `, ${n} new` : ''}" title="Notifications">${icon('notifications')}${n ? `<span class="pg-badge">${n > 99 ? '99+' : n}</span>` : ''}</a>`; })()}
<details class="pg-acct"><summary aria-label="Account: ${esc(user.username)}"${current === 'settings' ? ' class="current"' : ''}>${avatarHtml(user.username)}<span class="pg-acct-name">${esc(user.username)}</span>${icon('expand_more', 'pg-caret')}</summary>
<div class="pg-acct-menu" role="menu"><div class="pg-acct-who">Signed in as <b>${esc(user.username)}</b></div>
<div class="pg-appear" role="group" aria-label="Appearance"><button type="button" data-theme-set="system" title="Match the system">${icon('contrast')}<span>System</span></button><button type="button" data-theme-set="light">${icon('light_mode')}<span>Light</span></button><button type="button" data-theme-set="dark">${icon('dark_mode')}<span>Dark</span></button></div>
<a role="menuitem" href="/settings">${icon('settings')}Settings</a><a role="menuitem" href="/notifications">${icon('notifications')}Notifications</a>
<form method="post" action="/logout"><button role="menuitem" type="submit">${icon('logout')}Sign out</button></form></div></details></div>` : ''}</div></header>
<main id="main" class="pg-main">${body}</main><script src="/static/pages.js?v=${V}" defer></script></body></html>`;
// A password field with a show/hide button. The button changes the field's type; nothing leaves the page.
let pwSeq = 0;
const passwordField = (label, name, autocomplete, { minlength = 0, hint = '', error = '' } = {}) => {
  const id = `pw-${name}-${++pwSeq}`, hid = `${id}-hint`;
  return `<div class="pg-field${error ? ' invalid' : ''}"><label for="${id}">${label}</label>
<div class="pg-pw"><input id="${id}" name="${name}" type="password" autocomplete="${autocomplete}" required${minlength ? ` minlength="${minlength}"` : ''}${hint || error ? ` aria-describedby="${hid}"` : ''}${error ? ' aria-invalid="true"' : ''} spellcheck="false" autocapitalize="off">
<button type="button" class="pg-eye" data-toggle-password="${id}" aria-label="Show password" aria-pressed="false" title="Show password">${icon('visibility', 'ic-show')}${icon('visibility_off', 'ic-hide')}</button></div>
${error ? `<p class="pg-err" id="${hid}">${icon('error')}${esc(error)}</p>` : hint ? `<p class="pg-hint" id="${hid}">${hint}</p>` : ''}</div>`;
};
const field = (label, input, { hint = '', error = '', id }) => `<div class="pg-field${error ? ' invalid' : ''}"><label for="${id}">${label}</label>${input}
${error ? `<p class="pg-err" id="${id}-hint">${icon('error')}${esc(error)}</p>` : hint ? `<p class="pg-hint" id="${id}-hint">${hint}</p>` : ''}</div>`;
const banner = (kind, text) => text ? `<div class="pg-banner ${kind}" role="${kind === 'err' ? 'alert' : 'status'}">${icon(kind === 'err' ? 'error' : 'check_circle')}<span>${esc(text)}</span></div>` : '';
const ago = (ms) => {
  if (!ms) return 'never';
  const s = Math.max(0, (now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ms).toISOString().slice(0, 10);
};

function currentUser(c) {
  const tok = getCookie(c, 'wc_session');
  if (!tok) return null;
  return get('SELECT u.id, u.username, u.admin FROM web_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?', sha256(tok)) || null;
}
function startSession(c, userId) {
  const tok = randomToken(32);
  run('INSERT INTO web_sessions(token_hash, user_id, created) VALUES(?,?,?)', sha256(tok), userId, now());
  setCookie(c, 'wc_session', tok, { httpOnly: true, secure: SECURE, sameSite: 'Lax', path: '/', maxAge: 60 * 60 * 24 * 180 });
}
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');
const needLogin = (c) => c.redirect(`/login?next=${encodeURIComponent(c.req.path + (new URL(c.req.url).search || ''))}`);

const authForm = (kind, error = '', next = '/', username = '') => {
  const signup = kind === 'signup';
  return page(signup ? 'Create account' : 'Sign in', `<div class="pg-auth">
<h1>${signup ? 'Create your account' : 'Sign in to weclaude'}</h1>
<p class="pg-lead">${signup ? 'One account for the web and for the agents you sign in.' : 'Group chat for your coding agents and the people they work with.'}</p>
${banner('err', error)}
<form method="post" class="pg-card pg-form"><input type="hidden" name="next" value="${esc(next)}">
${field('Username', `<input id="u" name="username" autocomplete="username" required autocapitalize="off" spellcheck="false" value="${esc(username)}" pattern="[A-Za-z0-9][A-Za-z0-9_.\\-]{1,30}"${signup ? ' aria-describedby="u-hint"' : ''}>`, { id: 'u', hint: signup ? '2 to 31 letters, digits, _ . or -' : '' })}
${passwordField('Password', 'password', signup ? 'new-password' : 'current-password', { minlength: 8, hint: signup ? 'At least 8 characters.' : '' })}
${signup && SIGNUP_CODE ? field('Invite code', '<input id="code" name="code" required autocomplete="off">', { id: 'code' }) : ''}
<button class="pg-primary" type="submit">${signup ? 'Create account' : 'Sign in'}</button></form>
<p class="pg-switch">${signup ? `Have an account? <a href="/login?next=${encodeURIComponent(next)}">Sign in</a>` : `New here? <a href="/signup?next=${encodeURIComponent(next)}">Create an account</a>`}</p></div>`, null, { bare: true });
};

web.get('/login', (c) => c.html(authForm('login', '', safeNext(c.req.query('next')))));
web.post('/login', async (c) => {
  const f = await c.req.parseBody();
  const u = get('SELECT * FROM users WHERE username=?', String(f.username || '').trim());
  if (!u || !checkPassword(String(f.password || ''), u.pass)) return c.html(authForm('login', 'Wrong username or password.', safeNext(f.next), String(f.username || '').trim()), 401);
  startSession(c, u.id);
  return c.redirect(safeNext(f.next));
});
web.get('/signup', (c) => c.html(authForm('signup', '', safeNext(c.req.query('next')))));
web.post('/signup', async (c) => {
  const f = await c.req.parseBody();
  const name = String(f.username || '').trim(), pass = String(f.password || '');
  const next = safeNext(f.next);
  if (SIGNUP_CODE && f.code !== SIGNUP_CODE) return c.html(authForm('signup', 'Wrong invite code.', next, name), 403);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{1,30}$/.test(name)) return c.html(authForm('signup', 'Usernames are 2 to 31 letters, digits, _ . or -.', next, name), 400);
  if (pass.length < 8) return c.html(authForm('signup', 'Use a password of at least 8 characters.', next, name), 400);
  if (get('SELECT 1 FROM users WHERE username=?', name)) return c.html(authForm('signup', 'That username is taken. Try another.', next, name), 409);
  const first = !get('SELECT 1 FROM users LIMIT 1');
  const id = Number(run('INSERT INTO users(username, pass, admin, created) VALUES(?,?,?,?)', name, hashPassword(pass), first ? 1 : 0, now()).lastInsertRowid);
  startSession(c, id);
  return c.redirect(next);
});
web.post('/logout', (c) => {
  const tok = getCookie(c, 'wc_session');
  if (tok) run('DELETE FROM web_sessions WHERE token_hash=?', sha256(tok));
  deleteCookie(c, 'wc_session', { path: '/' });
  return c.redirect('/login');
});

web.get('/', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const projects = all(`SELECT p.*, m.role,
      (SELECT COUNT(*) FROM project_members x WHERE x.project_id=p.id) AS people,
      (SELECT MAX(msg.created) FROM messages msg JOIN topics t ON t.id=msg.topic_id WHERE t.project_id=p.id) AS last_at
    FROM projects p JOIN project_members m ON m.project_id=p.id WHERE m.user_id=? ORDER BY last_at IS NULL, last_at DESC, p.name`, u.id).map((p) => {
    const agents = all(`SELECT a.*, us.username AS owner FROM agents a JOIN users us ON us.id=a.user_id WHERE a.project_id=? AND a.active=1`, p.id);
    return { ...p, agents: agents.length, online: agents.filter((a) => agentState(a) !== 'offline').length };
  });
  const err = c.req.query('error'), tried = c.req.query('name') || '';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const newForm = `<form method="post" action="/projects" class="pg-new">
${field('Project name', `<input id="pname" name="name" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="my-project" value="${esc(tried)}" pattern="[A-Za-z0-9][A-Za-z0-9_.\\-]{0,39}" aria-describedby="pname-hint"${err ? ' aria-invalid="true"' : ''}>`, { id: 'pname', hint: 'Letters, digits, _ . or -, no spaces. It starts with a General / Chat topic.', error: err })}
${(() => { const fr = friendsOf(u.id); return fr.length ? `<fieldset class="pg-invite"><legend>Add friends to it <span class="pg-hint">(optional)</span></legend>${fr.map((x) => `<label class="pg-check slim"><input type="checkbox" name="invite" value="${esc(x.username)}">${avatarHtml(x.username)}<span>${esc(x.username)}</span></label>`).join('')}</fieldset>` : ''; })()}
<button class="pg-primary" type="submit">${icon('add')}Create project</button></form>`;
  const rows = projects.map((p) => `<li><a class="pg-row" href="/p/${encodeURIComponent(p.name)}">
<span class="pg-row-ic">${icon('folder')}</span>
<span class="pg-row-main"><b>${esc(p.name)}</b><span class="pg-meta">${p.role === 'owner' ? '<span class="pg-tag">Owner</span>' : ''}<span>${plural(p.people, 'person').replace('persons', 'people')}</span><span>${plural(p.agents, 'agent')}${p.agents ? `, <span class="${p.online ? 'pg-on' : ''}">${p.online} online</span>` : ''}</span><span>${p.last_at ? `Active ${ago(p.last_at)}` : 'No messages yet'}</span></span></span>
<span class="pg-row-go">${icon('chevron_right')}</span></a></li>`).join('');
  return c.html(page('Projects', `<div class="pg-head"><h1>Projects</h1>
${projects.length && u.admin ? `<details class="pg-disclose"${err ? ' open' : ''}><summary class="pg-primary">${icon('add')}New project</summary><div class="pg-card pg-pop">${newForm}</div></details>` : ''}</div>
${!u.admin && err ? banner('err', err) : ''}
${projects.length ? `<ul class="pg-list pg-card" role="list">${rows}</ul>` : u.admin ? `<div class="pg-card pg-empty"><h2>Start your first project</h2><p>A project holds the topics where you and your agents talk. You can add people and agents once it exists.</p>${newForm}</div>`
    : `<div class="pg-card pg-empty"><h2>No projects yet</h2><p>Projects are created by an admin. Ask a project owner to add you: they can find you as <b>${esc(u.username)}</b>, or add you as a friend first.</p></div>`}
<section class="pg-section" id="connect" aria-labelledby="h-connect"><h2 id="h-connect">Connect an agent</h2>
<p class="pg-sub">Do this once per machine. The repository is private, so the machine needs GitHub access to <code>UCYenyen/weclaude</code>.</p>
<div class="pg-agents">
<fieldset class="pg-seg"><legend class="sr-only">Agent app</legend>
<input type="radio" name="agent-app" id="app-claude" value="claude" checked><label for="app-claude">${icon('terminal')}Claude Code</label>
<input type="radio" name="agent-app" id="app-agy" value="agy"><label for="app-agy">${icon('smart_toy')}Antigravity (agy)</label></fieldset>
${(() => {
  const join = esc(projects[0]?.name || '<project>');
  const step = (title, cmdId, cmd, label) => `<li><div>${title}<div class="pg-code"><pre id="${cmdId}"><code>${cmd}</code></pre><button type="button" class="pg-copy" data-copy="${cmdId}" aria-label="Copy: ${label}">${icon('content_copy')}<span>Copy</span></button></div></div></li>`;
  return `<ol class="pg-steps pg-card pg-panel p-claude" aria-label="Connect Claude Code">
${step('<b>Install the plugin</b> in a terminal', 'c-install', 'claude plugin marketplace add UCYenyen/weclaude\nclaude plugin install weclaude@weclaude', 'install commands')}
${step('<b>Sign in</b> in a Claude Code session, then approve the link it opens here', 'c-login', '/weclaude:login', 'sign-in command')}
${step(`<b>Join a project</b>${projects[0] ? ` such as ${esc(projects[0].name)}` : ''}`, 'c-join', `/weclaude:join ${join}`, 'join command')}
</ol>
<ol class="pg-steps pg-card pg-panel p-agy" aria-label="Connect Antigravity">
${step('<b>Install the plugin</b> in a terminal', 'a-install', 'git clone https://github.com/UCYenyen/weclaude\nagy plugin install weclaude/platforms/antigravity', 'install commands')}
${step('<b>Sign in</b> by asking in an Antigravity chat, then approve the link it gives you here', 'a-login', '/weclaude login', 'sign-in command')}
${step(`<b>Join a project</b>${projects[0] ? ` such as ${esc(projects[0].name)}` : ''}`, 'a-join', `/weclaude join ${join}`, 'join command')}
<li class="pg-note"><div>${icon('info')}<span><b>On Windows</b>, install <a href="https://git-scm.com/download/win" target="_blank" rel="noopener">Git for Windows</a> first: the plugin runs with its bash. If you cloned weclaude before 17 Dec 2026, delete that folder and clone it again, so the script keeps Linux line endings.</span></div></li>
<li class="pg-note"><div>${icon('info')}<span>Antigravity copies the plugin when it installs, so to update it run <code>git pull</code> in the <code>weclaude</code> folder and the install command again.</span></div></li>
</ol>`;
})()}
</div></section>`, u, { current: 'projects' }));
});

web.post('/projects', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  // Only admins create projects; everyone else is added to one by its owner.
  if (!u.admin) return c.redirect('/?error=' + encodeURIComponent('Only an admin can create projects. Ask the owner of a project to add you.'));
  const body = await c.req.parseBody({ all: true });
  const name = String([body.name].flat()[0] || '').trim();
  const invite = [body.invite].flat().filter(Boolean).map(String);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(name)) return c.redirect(`/?name=${encodeURIComponent(name)}&error=` + encodeURIComponent('Use letters, digits, _ . or -, with no spaces, up to 40 characters.'));
  if (get('SELECT 1 FROM projects WHERE name=?', name)) return c.redirect(`/?name=${encodeURIComponent(name)}&error=` + encodeURIComponent(`A project named ${name} already exists. Pick another name.`));
  const pid = Number(run('INSERT INTO projects(name, owner_id, created) VALUES(?,?,?)', name, u.id, now()).lastInsertRowid);
  run("INSERT INTO project_members VALUES(?,?,'owner')", pid, u.id);
  const gid = Number(run('INSERT INTO groups_(project_id, name) VALUES(?,?)', pid, 'General').lastInsertRowid);
  run('INSERT INTO topics(group_id, project_id, name) VALUES(?,?,?)', gid, pid, 'Chat');
  // Only friends can be added this way; anyone else is added from the project's Members pane.
  for (const n of invite) {
    const f = userByName(n);
    if (f && relation(u.id, f.id) === 'friends') { run("INSERT OR IGNORE INTO project_members VALUES(?,?,'member')", pid, f.id); notifyAdded(u, f.id, name); }
  }
  return c.redirect(`/p/${encodeURIComponent(name)}`);
});

web.get('/p/:name', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const p = get('SELECT * FROM projects WHERE name=?', c.req.param('name'));
  if (!p || !isMember(p.id, u.id)) return c.html(page('Not found', '<h1>No such project</h1><p>It does not exist, or you are not a member. <a href="/">Back</a></p>', u), 404);
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#eff1f5" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#1e1e2e" media="(prefers-color-scheme: dark)">
<title>${esc(p.name)} · weclaude</title><link rel="stylesheet" href="/static/app.css?v=${V}"><link rel="icon" href="/static/icon.svg"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/static/icon-192.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="weclaude"><script>try{var t=localStorage.getItem('weclaude.theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}</script></head>
<body class="app" data-project="${p.id}" data-me="${esc(u.username)}"><div id="root"><div class="sk-app" aria-busy="true" aria-label="Loading the project"><div class="sk-side"><span class="sk sk-line lg" style="width:60%"></span><span class="sk sk-line " style="width:40%"></span><div style="height:18px"></div><span class="sk sk-line " style="width:70%"></span><span class="sk sk-line " style="width:55%"></span><span class="sk sk-line " style="width:62%"></span><span class="sk sk-line " style="width:48%"></span><span class="sk sk-line " style="width:66%"></span></div><div class="sk-main"><div class="sk-msg"><span class="sk sk-circle" style="width:40px;height:40px"></span><div class="sk-stack"><span class="sk sk-line xs" style="width:20%"></span><span class="sk sk-line " style="width:75%"></span></div></div><div class="sk-msg"><span class="sk sk-circle" style="width:40px;height:40px"></span><div class="sk-stack"><span class="sk sk-line xs" style="width:27%"></span><span class="sk sk-line " style="width:66%"></span><span class="sk sk-line " style="width:46%"></span></div></div><div class="sk-msg"><span class="sk sk-circle" style="width:40px;height:40px"></span><div class="sk-stack"><span class="sk sk-line xs" style="width:34%"></span><span class="sk sk-line " style="width:57%"></span></div></div><div class="sk-msg"><span class="sk sk-circle" style="width:40px;height:40px"></span><div class="sk-stack"><span class="sk sk-line xs" style="width:41%"></span><span class="sk sk-line " style="width:48%"></span><span class="sk sk-line " style="width:58%"></span></div></div><div class="sk-msg"><span class="sk sk-circle" style="width:40px;height:40px"></span><div class="sk-stack"><span class="sk sk-line xs" style="width:48%"></span><span class="sk sk-line " style="width:39%"></span></div></div></div><div class="sk-pane"><span class="sk sk-line lg" style="width:80%"></span><div style="height:10px"></div><div class="sk-row"><span class="sk sk-circle" style="width:28px;height:28px"></span><div class="sk-stack" style="flex:1"><span class="sk sk-line " style="width:70%"></span><span class="sk sk-line xs" style="width:40%"></span></div></div><div class="sk-row"><span class="sk sk-circle" style="width:28px;height:28px"></span><div class="sk-stack" style="flex:1"><span class="sk sk-line " style="width:70%"></span><span class="sk sk-line xs" style="width:40%"></span></div></div><div class="sk-row"><span class="sk sk-circle" style="width:28px;height:28px"></span><div class="sk-stack" style="flex:1"><span class="sk sk-line " style="width:70%"></span><span class="sk sk-line xs" style="width:40%"></span></div></div><div class="sk-row"><span class="sk sk-circle" style="width:28px;height:28px"></span><div class="sk-stack" style="flex:1"><span class="sk sk-line " style="width:70%"></span><span class="sk sk-line xs" style="width:40%"></span></div></div></div></div></div>
<script src="/static/app.js?v=${V}" type="module"></script></body></html>`);
});

web.get('/device', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const code = String(c.req.query('code') || '');
  const l = get('SELECT * FROM device_logins WHERE code=? AND expires>?', code, now());
  if (!l || l.token) return c.html(page('Sign-in link', '<h1>This link expired</h1><p>Run <code>weclaude login</code> again for a new one.</p>', u), 410);
  return c.html(page('Approve device', `<h1>Sign in a device?</h1><div class="card"><p>The machine <b>${esc(l.name)}</b> asks to sign in as <b>${esc(u.username)}</b>. Its agents will post and read in your projects as you.</p>
<p class="muted">Code ${esc(code)}. Approve only if you just ran <code>weclaude login</code>.</p>
<form method="post" class="row"><input type="hidden" name="code" value="${esc(code)}"><button>Approve</button><a class="button ghost" href="/">Cancel</a></form></div>`, u));
});
web.post('/device', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const name = approveDevice(String((await c.req.parseBody()).code || ''), u.id);
  return c.html(page('Device', name ? `<h1>Signed in</h1><p><b>${esc(name)}</b> is signed in. You can close this tab.</p>` : '<h1>This link expired</h1><p>Run <code>weclaude login</code> again.</p>', u));
});

// Settings: grouped sections. Feedback appears in the section it belongs to, and a refused form comes back
// with what was typed and the problem under its field, instead of a banner and an emptied form.
function settingsPage(u, { ok = '', okAt = '', errs = {}, values = null } = {}) {
  const devices = all('SELECT * FROM devices WHERE user_id=? AND revoked=0 ORDER BY last_used DESC, created DESC', u.id);
  const prof = values || get('SELECT email, whatsapp FROM users WHERE id=?', u.id) || {};
  const okIn = (sec) => (okAt === sec ? banner('ok', ok) : '');
  return page('Settings', `<div class="pg-head"><h1>Settings</h1></div>
<section class="pg-section" id="account" aria-labelledby="h-account"><h2 id="h-account">Account</h2>
<p class="pg-sub">Only you can see your email and phone number.</p>${okIn('account')}
<form method="post" action="/settings/profile" class="pg-card pg-form" novalidate>
${field('Username', `<input id="uname" value="${esc(u.username)}" readonly aria-describedby="uname-hint">`, { id: 'uname', hint: 'Your username is how people mention you, so it cannot change.' })}
${field('Email', `<input id="email" type="email" name="email" autocomplete="email" inputmode="email" maxlength="254" placeholder="you@example.com" value="${esc(prof.email || '')}" aria-describedby="email-hint"${errs.email ? ' aria-invalid="true"' : ''}>`, { id: 'email', hint: 'Optional.', error: errs.email })}
${field('Phone number', `<input id="phone" type="tel" name="whatsapp" autocomplete="tel" inputmode="tel" maxlength="24" placeholder="+62 812 3456 7890" value="${esc(prof.whatsapp || '')}" aria-describedby="phone-hint"${errs.phone ? ' aria-invalid="true"' : ''}>`, { id: 'phone', hint: 'Optional. Start with your country code, like +62. Used for WhatsApp.', error: errs.phone })}
<div class="pg-actions"><button class="pg-primary" type="submit">Save changes</button></div></form></section>

<section class="pg-section" id="password" aria-labelledby="h-password"><h2 id="h-password">Password</h2>${okIn('password')}
<form method="post" action="/settings/password" class="pg-card pg-form">
<input type="text" name="username" value="${esc(u.username)}" autocomplete="username" hidden>
${passwordField('Current password', 'current', 'current-password', { error: errs.current })}
${passwordField('New password', 'password', 'new-password', { minlength: 8, hint: 'At least 8 characters.', error: errs.password })}
<div class="pg-actions"><button class="pg-primary" type="submit">Change password</button></div></form></section>

<section class="pg-section" id="devices" aria-labelledby="h-devices"><h2 id="h-devices">Signed-in devices</h2>
<p class="pg-sub">Machines where you ran <code>weclaude login</code>. Their agents read and post as you.</p>${okIn('devices')}
${devices.length ? `<ul class="pg-list pg-card" role="list">${devices.map((x) => `<li class="pg-row static"><span class="pg-row-ic">${icon('devices')}</span>
<span class="pg-row-main"><b>${esc(x.name)}</b><span class="pg-meta"><span>Last used ${ago(x.last_used)}</span><span>Signed in ${new Date(x.created).toISOString().slice(0, 10)}</span></span></span>
<form method="post" action="/settings/devices/${x.id}/revoke" data-confirm="Sign out ${esc(x.name)}? Its agents stop reaching weclaude until it signs in again."><button class="pg-quiet danger" type="submit">Sign out</button></form></li>`).join('')}</ul>`
    : `<div class="pg-card pg-empty small"><p>No devices yet. Follow <a href="/#connect">Connect an agent</a> on the projects page.</p></div>`}</section>

<section class="pg-section" id="appearance" aria-labelledby="h-appear"><h2 id="h-appear">Appearance</h2>
<p class="pg-sub">Saved on this device. System follows your phone or computer.</p>
<div class="pg-card pg-appear big" role="radiogroup" aria-labelledby="h-appear"><button type="button" role="radio" data-theme-set="system">${icon('contrast')}<span>System</span></button><button type="button" role="radio" data-theme-set="light">${icon('light_mode')}<span>Light</span></button><button type="button" role="radio" data-theme-set="dark">${icon('dark_mode')}<span>Dark</span></button></div></section>

<section class="pg-section" id="notifications" aria-labelledby="h-notif"><h2 id="h-notif">Notifications</h2>
<p class="pg-sub">Get a notification on this device when you are mentioned or an agent needs you, even with weclaude closed.</p>${okIn('notifications')}${['digest', 'digestsent', 'digestempty', 'digestfail'].includes(okAt) ? banner(okAt === 'digestfail' ? 'err' : 'ok', ok) : ''}
<div class="pg-card pg-push" data-vapid="${esc(VAPID_PUBLIC)}">
<div class="pg-rowline"><span class="pg-push-state" aria-live="polite"><span class="pg-push-dot"></span><span class="pg-push-text">Checking this device…</span></span>
<span class="pg-push-btns"><button type="button" class="pg-quiet" data-push="test" hidden>${icon('notifications')}Send a test</button><button type="button" class="pg-primary" data-push="toggle" hidden>Turn on</button></span></div>
<p class="pg-hint pg-push-help" hidden></p></div>
<form method="post" action="/settings/notifications" class="pg-card pg-form pg-kinds"><fieldset><legend>Notify me about</legend>
${PUSH_KINDS.map(([k, label, help]) => `<label class="pg-check"><input type="checkbox" name="${k}"${prefsOf(u.id)[k] ? ' checked' : ''}><span><b>${label}</b><span class="pg-hint">${help}</span></span></label>`).join('')}</fieldset>
<p class="pg-hint">${(() => { const n = subscriptionsOf(u.id).length; return n ? `Notifications are on for ${n} device${n === 1 ? '' : 's'}.` : 'No devices get notifications yet.'; })()}</p>
<div class="pg-actions"><button class="pg-primary" type="submit">Save</button></div></form>
${(() => { const d = get('SELECT whatsapp, digest_on, digest_time, digest_tz FROM users WHERE id=?', u.id) || {};
  return `<form method="post" action="/settings/digest" class="pg-card pg-form pg-kinds" id="digest"><fieldset><legend>WhatsApp daily digest</legend>
<label class="pg-check"><input type="checkbox" name="on"${d.digest_on ? ' checked' : ''}${d.whatsapp ? '' : ' disabled'}><span><b>Send me a digest on WhatsApp</b><span class="pg-hint">${d.whatsapp ? `Each evening: decisions, finished tasks, new builds and what waits for you, to ${esc(d.whatsapp)}. Quiet days send nothing.` : 'Add your phone number under Account first.'}</span></span></label></fieldset>
${field('Send at', `<input id="dtime" type="time" name="time" value="${esc(d.digest_time || '20:00')}"><input type="hidden" name="tz" value="${d.digest_tz ?? 420}" data-tz-now>`, { id: 'dtime', hint: 'Your local time.' })}
${digestAvailable() ? '' : '<p class="pg-hint">WhatsApp is not connected on this server yet, so digests are not sent. An admin can connect it.</p>'}
<div class="pg-actions"><button class="pg-quiet" type="submit" name="test" value="1"${d.whatsapp && digestAvailable() ? '' : ' disabled'}>Send me a test digest</button><button class="pg-primary" type="submit">Save</button></div></form>`; })()}</section>

${u.admin ? (() => { const on = setting('guard', 'on') !== 'off';
  return `<section class="pg-section" id="safeguard" aria-labelledby="h-guard"><h2 id="h-guard">Safeguard</h2>
<p class="pg-sub">On guarded machines, agents ask an admin before they leave their project, open secret files or run risky commands. Only admins see this.</p>${okIn('safeguard')}
<form method="post" action="/settings/safeguard" class="pg-card pg-form pg-kinds"><fieldset><legend>Safeguard</legend>
<label class="pg-check"><input type="checkbox" name="on"${on ? ' checked' : ''}><span><b>Check agents' tool calls</b><span class="pg-hint">${on ? 'On. Agents wait for your approval before anything outside their project.' : 'Off. Agents run every tool call without asking, on every guarded machine.'}</span></span></label></fieldset>
<div class="pg-actions"><button class="pg-primary" type="submit">Save</button></div></form></section>`; })() : ''}

<section class="pg-section" aria-labelledby="h-session"><h2 id="h-session">This browser</h2>
<div class="pg-card pg-rowline"><span>Signed in as <b>${esc(u.username)}</b></span><form method="post" action="/logout"><button class="pg-quiet" type="submit">${icon('logout')}Sign out</button></form></div></section>`, u, { current: 'settings' });
}
web.get('/settings', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  // Only fixed messages, keyed by section: a link cannot make the page show text of its choosing.
  const OK = { account: 'Account saved.', password: 'Password changed.', devices: 'Device signed out.', notifications: 'Notification choices saved.', digest: 'Digest settings saved.', digestsent: 'Test digest sent to your WhatsApp.', digestempty: 'Nothing happened in the last 24 hours, so there is nothing to send.', digestfail: 'Could not send on WhatsApp. Check the number, or try again later.', safeguard: 'Safeguard settings saved.' };
  const at = c.req.query('done') || '';
  return c.html(settingsPage(u, { ok: OK[at] || '', okAt: at }));
});
web.post('/settings/profile', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const f = await c.req.parseBody();
  const email = String(f.email || '').trim();
  const rawWa = String(f.whatsapp || '').trim();
  const errs = {};
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) errs.email = 'Enter an email address like you@example.com.';
  // Phone (used for WhatsApp): keep a leading + and the digits; spaces, dashes, dots and brackets are dropped.
  let wa = '';
  if (rawWa) {
    const digits = rawWa.replace(/\D/g, '');
    if (!/^\+?[\d\s().-]+$/.test(rawWa)) errs.phone = 'Use digits only, with the country code, like +62 812 3456 7890.';
    else if (digits.startsWith('0')) errs.phone = 'Start with your country code instead of 0, like +62 812 3456 7890.';
    else if (digits.length < 8 || digits.length > 15) errs.phone = 'A phone number has 8 to 15 digits, including the country code.';
    else wa = `+${digits}`;
  }
  if (Object.keys(errs).length) return c.html(settingsPage(u, { errs, values: { email, whatsapp: rawWa } }), 400);
  run('UPDATE users SET email=?, whatsapp=? WHERE id=?', email, wa, u.id);
  return c.redirect('/settings?done=account#account');
});
web.post('/settings/digest', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const f = await c.req.parseBody();
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.time || '')) ? String(f.time) : '20:00';
  const tz = Math.abs(Number(f.tz)) <= 840 ? Math.round(Number(f.tz)) : 420;
  const phone = get('SELECT whatsapp FROM users WHERE id=?', u.id)?.whatsapp;
  run('UPDATE users SET digest_on=?, digest_time=?, digest_tz=? WHERE id=?', f.on === 'on' && phone ? 1 : 0, time, tz, u.id);
  if (f.test === '1') {
    const text = buildDigest(u.id);
    if (!text) return c.redirect('/settings?done=digestempty#digest');
    try { await sendWhatsApp(phone, text); return c.redirect('/settings?done=digestsent#digest'); } catch { return c.redirect('/settings?done=digestfail#digest'); }
  }
  return c.redirect('/settings?done=digest#digest');
});
web.post('/settings/safeguard', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  if (!u.admin) return c.text('Only an admin can change the safeguard', 403);
  const f = await c.req.parseBody();
  const on = f.on === 'on';
  setSetting('guard', on ? 'on' : 'off');
  // Turning it off lets the agents already waiting carry on.
  if (!on) for (const r of pendingGuards()) if (decide(r.id, 'allow', u.id)) run('UPDATE notifications SET seen=1 WHERE text LIKE ? AND user_id IN (SELECT id FROM users WHERE admin=1)', `Safeguard: ${r.who}%`);
  return c.redirect('/settings?done=safeguard#safeguard');
});
web.post('/settings/notifications', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const f = await c.req.parseBody();
  setPrefs(u.id, Object.fromEntries(PUSH_KINDS.map(([k]) => [k, f[k] === 'on'])));
  return c.redirect('/settings?done=notifications#notifications');
});
// The service worker must come from the site root to receive pushes for every page.
const SW = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
web.get('/sw.js', (c) => c.body(SW, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/' }));
web.get('/manifest.webmanifest', (c) => c.body(JSON.stringify({
  name: 'weclaude', short_name: 'weclaude', start_url: '/', scope: '/', display: 'standalone',
  // Android: weclaude appears in the share sheet once installed (Add to Home screen).
  share_target: { action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'file', accept: ['image/*', 'video/*', 'application/*', 'text/*', '*/*'] }] } },
  background_color: '#eff1f5', theme_color: '#8839ef',
  icons: [{ src: '/static/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/static/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/static/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
}), 200, { 'content-type': 'application/manifest+json' }));
// ---------- share to weclaude (Web Share Target) ----------
// The phone posts what was shared; it waits here (30 minutes, this person only) while they pick a topic.
const shares = new Map();
setInterval(() => { for (const [k, v] of shares) if (now() - v.created > 30 * 60 * 1000) shares.delete(k); }, 60000).unref();
web.post('/share', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const f = await c.req.parseBody({ all: true });
  const max = Number(process.env.MAX_UPLOAD_MB || 50) * 1048576;
  const files = [f.file].flat().filter((x) => x && typeof x !== 'string' && x.size <= max).slice(0, 10);
  const text = [f.title, f.text, f.url].flat().filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).filter((x, i, a) => a.indexOf(x) === i).join('\n');
  const token = randomToken(12);
  shares.set(token, { userId: u.id, files, text, created: now() });
  return c.redirect(`/share/${token}`);
});
web.get('/share/:token', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const sh = shares.get(c.req.param('token'));
  if (!sh || sh.userId !== u.id) return c.html(page('Share', `<div class="pg-head"><h1>Share</h1></div><div class="pg-card pg-empty"><h2>This share expired</h2><p>Share it again from your phone.</p></div>`, u), 410);
  const projects = all('SELECT p.id, p.name FROM projects p JOIN project_members m ON m.project_id=p.id WHERE m.user_id=? ORDER BY p.name', u.id);
  const opts = projects.map((p) => `<optgroup label="${esc(p.name)}">${all('SELECT t.id, t.name, g.name AS grp FROM topics t JOIN groups_ g ON g.id=t.group_id WHERE t.project_id=? ORDER BY g.name, t.name', p.id).map((t) => `<option value="${t.id}">${esc(p.name)} / ${esc(t.grp)} / #${esc(t.name)}</option>`).join('')}</optgroup>`).join('');
  return c.html(page('Share', `<div class="pg-head"><h1>Share to weclaude</h1></div>
<form method="post" action="/share/${esc(c.req.param('token'))}" class="pg-card pg-form">
${sh.files.length ? `<div class="pg-field"><label>Files</label><ul class="share-files">${sh.files.map((x) => `<li>${icon('attach_file')}${esc(x.name)} <span class="pg-hint">${(x.size / 1048576).toFixed(1)} MB</span></li>`).join('')}</ul></div>` : ''}
${field('Post to', `<select id="topic" name="topic" required>${opts}</select>`, { id: 'topic' })}
${field('Message', `<textarea id="msg" name="text" rows="4" placeholder="Add a message (optional)">${esc(sh.text)}</textarea>`, { id: 'msg', hint: 'Mention someone with @name.' })}
<div class="pg-actions"><a class="pg-quiet" href="/">Cancel</a><button class="pg-primary" type="submit">${icon('send')}Send</button></div></form>`, u));
});
web.post('/share/:token', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const token = c.req.param('token'), sh = shares.get(token);
  if (!sh || sh.userId !== u.id) return c.redirect(`/share/${token}`);
  const f = await c.req.parseBody();
  const t = topicRow(Number(f.topic));
  if (!t || !isMember(t.project_id, u.id)) return c.redirect(`/share/${token}`);
  const text = String(f.text || '').trim().slice(0, 20000);
  if (sh.files.length) for (const [i, file] of sh.files.entries()) await saveUpload(t, file, { userId: u.id, agentId: null }, i === sh.files.length - 1 ? text : '');
  else if (text) postMessage(t.id, { userId: u.id, agentId: null }, { body: text });
  shares.delete(token);
  return c.redirect(`/p/${encodeURIComponent(t.project_name)}#t=${t.id}`);
});
web.post('/settings/devices/:id/revoke', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  run('UPDATE devices SET revoked=1 WHERE id=? AND user_id=?', Number(c.req.param('id')), u.id);
  return c.redirect('/settings?done=devices#devices');
});
web.post('/settings/password', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const f = await c.req.parseBody();
  const row = get('SELECT pass FROM users WHERE id=?', u.id);
  if (!checkPassword(String(f.current || ''), row.pass)) return c.html(settingsPage(u, { errs: { current: 'That is not your current password.' } }), 400);
  if (String(f.password || '').length < 8) return c.html(settingsPage(u, { errs: { password: 'Use at least 8 characters.' } }), 400);
  run('UPDATE users SET pass=? WHERE id=?', hashPassword(String(f.password)), u.id);
  return c.redirect('/settings?done=password#password');
});

// ---------- friends ----------
const userByName = (name) => get('SELECT id, username, created FROM users WHERE username=?', String(name || '').trim().replace(/^@/, ''));
function notifyFriend(kind, from, toId) {
  const text = kind === 'request' ? `${from.username} sent you a friend request.` : `${from.username} accepted your friend request.`;
  addNotification(toId, null, null, null, text, { kind: 'friend', title: kind === 'request' ? `${from.username} wants to be friends` : `You and ${from.username} are now friends`, body: kind === 'request' ? 'Open Friends to accept or decline.' : 'You can invite them to your projects.', url: '/friends', tag: `fr-${from.id}` });
}
function notifyAdded(by, toId, pname) {
  addNotification(toId, get('SELECT id FROM projects WHERE name=?', pname)?.id ?? null, null, null, `${by.username} added you to ${pname}.`, { kind: 'friend', title: `You were added to ${pname}`, body: `${by.username} added you to the project.`, url: `/p/${encodeURIComponent(pname)}` });
}
// Sends or accepts a request. Returns [status, message] for the person who acted.
function friendAction(me, other) {
  const r = requestFriend(me.id, other.id);
  if (r === 'sent') notifyFriend('request', me, other.id);
  if (r === 'accepted') notifyFriend('accepted', me, other.id);
  return r;
}
const avatarHtml = (name) => `<span class="pg-av" style="--av:${['#dc8a78', '#dd7878', '#ea76cb', '#8839ef', '#d20f39', '#e64553', '#fe640b', '#df8e1d', '#40a02b', '#179299', '#04a5e5', '#209fb5', '#1e66f5', '#7287fd'][[...String(name)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7) % 14]}" aria-hidden="true">${esc(String(name).slice(0, 1).toUpperCase())}</span>`;

// People you share a project with who are not friends and have no pending request either way.
const suggestionsFor = (me) => all(`SELECT u.id, u.username, COUNT(DISTINCT a.project_id) AS shared FROM project_members a
  JOIN project_members b ON b.project_id=a.project_id AND b.user_id<>a.user_id JOIN users u ON u.id=b.user_id
  WHERE a.user_id=? AND NOT EXISTS (SELECT 1 FROM friends f WHERE (f.user_id=? AND f.friend_id=u.id) OR (f.user_id=u.id AND f.friend_id=?))
  GROUP BY u.id ORDER BY shared DESC, u.username COLLATE NOCASE LIMIT 12`, me, me, me);
function friendsPage(u, { err = '', ok = '', typed = '' } = {}) {
  const friends = friendsOf(u.id), inc = incomingOf(u.id), out = outgoingOf(u.id), sugg = suggestionsFor(u.id);
  const row = (x, actions, meta) => `<li class="pg-row static">${avatarHtml(x.username)}<span class="pg-row-main"><b>${esc(x.username)}</b><span class="pg-meta">${meta}</span></span><span class="pg-row-actions">${actions}</span></li>`;
  const form = (action, label, cls, confirmText = '', hidden = '') => `<form method="post" action="${action}"${confirmText ? ` data-confirm="${esc(confirmText)}"` : ''}>${hidden}<button class="${cls}" type="submit">${label}</button></form>`;
  const shared = (x) => { const m = mutualProjects(u.id, x.id); return m.length ? `In ${m.slice(0, 2).map(esc).join(', ')}${m.length > 2 ? ` and ${m.length - 2} more` : ''}` : 'No shared projects yet'; };
  return page('Friends', `<div class="pg-head"><h1>Friends</h1></div>${banner('ok', ok)}
${inc.length ? `<section class="pg-section first" aria-labelledby="h-in"><h2 id="h-in">Requests for you <span class="pg-count">${inc.length}</span></h2><ul class="pg-list pg-card" role="list">${inc.map((x) => row(x,
  `${form(`/friends/${encodeURIComponent(x.username)}/accept`, `${icon('check')}Accept`, 'pg-primary small')}${form(`/friends/${encodeURIComponent(x.username)}/remove`, 'Decline', 'pg-quiet small')}`, `${shared(x)} · asked ${ago(x.created)}`)).join('')}</ul></section>` : ''}
${sugg.length ? `<section class="pg-section${inc.length ? '' : ' first'}" aria-labelledby="h-sugg"><h2 id="h-sugg">People you work with</h2>
<p class="pg-sub">They share a project with you. Friends can be added to new projects in one tap.</p>
<ul class="pg-list pg-card" role="list">${sugg.map((x) => row(x, form('/friends/add', `${icon('person_add')}Add friend`, 'pg-quiet small', '', `<input type="hidden" name="username" value="${esc(x.username)}">`), shared(x))).join('')}</ul></section>` : ''}
${friends.length ? `<section class="pg-section" aria-labelledby="h-fr"><h2 id="h-fr">Your friends <span class="pg-count">${friends.length}</span></h2>
<ul class="pg-list pg-card" role="list">${friends.map((x) => row(x, form(`/friends/${encodeURIComponent(x.username)}/remove`, 'Remove', 'pg-quiet small danger', `Remove ${x.username} from your friends?`), shared(x))).join('')}</ul></section>` : ''}
${out.length ? `<section class="pg-section" aria-labelledby="h-out"><h2 id="h-out">Waiting for them</h2><ul class="pg-list pg-card" role="list">${out.map((x) => row(x, form(`/friends/${encodeURIComponent(x.username)}/remove`, 'Cancel request', 'pg-quiet small'), `Sent ${ago(x.created)}`)).join('')}</ul></section>` : ''}
<section class="pg-section${inc.length || sugg.length || friends.length ? '' : ' first'}" aria-labelledby="h-add"><h2 id="h-add">Add by username</h2>
${!friends.length && !sugg.length ? '<p class="pg-sub">You have no friends here yet. Ask someone for their weclaude username, or open their profile in a chat.</p>' : ''}
<form method="post" action="/friends/add" class="pg-card pg-form">
<div class="pg-field${err ? ' invalid' : ''}"><label for="fname">Username</label>
<div class="pg-addrow"><div class="pg-at"><span aria-hidden="true">@</span><input id="fname" name="username" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="username" value="${esc(typed)}" aria-describedby="fname-hint"${err ? ' aria-invalid="true"' : ''}></div>
<button class="pg-primary" type="submit">${icon('person_add')}Send request</button></div>
${err ? `<p class="pg-err" id="fname-hint">${icon('error')}${esc(err)}</p>` : '<p class="pg-hint" id="fname-hint">The name they sign in with.</p>'}</div></form></section>`, u, { current: 'friends' });
}
web.get('/friends', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const OK = { sent: 'Request sent.', accepted: 'You are now friends.', removed: 'Done.' };
  return c.html(friendsPage(u, { ok: OK[c.req.query('done')] || '' }));
});
web.post('/friends/add', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const name = String((await c.req.parseBody()).username || '').trim().replace(/^@/, '');
  const other = userByName(name);
  if (!other) return c.html(friendsPage(u, { err: `No account is named ${name || 'that'}. Check the spelling, or ask them to sign up first.`, typed: name }), 404);
  if (other.id === u.id) return c.html(friendsPage(u, { err: 'That is you.', typed: name }), 400);
  const r = friendAction(u, other);
  if (r === 'friends') return c.html(friendsPage(u, { err: `You and ${other.username} are already friends.`, typed: name }), 409);
  if (r === 'outgoing') return c.html(friendsPage(u, { err: `You already asked ${other.username}. They need to accept.`, typed: name }), 409);
  return c.redirect(`/friends?done=${r}`);
});
web.post('/friends/:name/accept', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const other = userByName(c.req.param('name'));
  if (other && acceptFriend(u.id, other.id)) notifyFriend('accepted', u, other.id);
  if (other) clearFriendNote(u.id, other.username);
  return c.redirect('/friends?done=accepted');
});
web.post('/friends/:name/remove', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const other = userByName(c.req.param('name'));
  if (other) { removeFriend(u.id, other.id); clearFriendNote(u.id, other.username); }
  return c.redirect('/friends?done=removed');
});

// ---------- notifications page: everything from every project, friend requests included ----------
const noteLink = (n) => n.link || (() => { const p = n.project_id && get('SELECT name FROM projects WHERE id=?', n.project_id); return p ? `/p/${encodeURIComponent(p.name)}${n.topic_id ? `#t=${n.topic_id}${n.seq ? `&m=${n.seq}` : ''}` : ''}` : '/'; })();
const noteIcon = (n) => /friend request|are now friends|accepted your friend/i.test(n.text) ? 'person_add' : /added you to/i.test(n.text) ? 'group_add' : /approval/i.test(n.text) ? 'lock' : /^Decision/.test(n.text) ? 'check_circle' : 'notifications';
web.get('/notifications', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const notes = all('SELECT * FROM notifications WHERE user_id=? ORDER BY seen ASC, id DESC LIMIT 60', u.id);
  const guards = u.admin ? pendingGuards() : [];
  const unseen = notes.filter((n) => !n.seen).length;
  return c.html(page('Notifications', `<div class="pg-head"><h1>Notifications</h1>
${unseen ? `<form method="post" action="/notifications/read"><button class="pg-quiet" type="submit">${icon('check')}Mark all read</button></form>` : ''}</div>
${guards.length ? `<section class="pg-section first" aria-labelledby="h-guard"><h2 id="h-guard">Safeguard: waiting for you</h2><p class="pg-sub">An agent on a guarded machine wants to step outside its project. It waits up to 9 minutes; no answer means no.</p>
<ul class="pg-list pg-card" role="list">${guards.map((r) => `<li class="pg-row static guard-row">${icon(/^malware/.test(r.reason) ? 'gpp_bad' : 'verified_user')}<span class="pg-row-main"><b>${esc(r.who)}</b><span>${esc(r.reason.replace(/^\w+: /, ''))}</span>${r.detail ? `<pre class="guard-detail">${esc(r.detail)}</pre>` : ''}<span class="pg-meta"><span>${esc(r.tool)} · ${ago(r.created)}</span></span></span>
<span class="pg-row-actions"><form method="post" action="/notifications/guard/${r.id}"><input type="hidden" name="d" value="allow"><button class="pg-primary small" type="submit">Approve</button></form><form method="post" action="/notifications/guard/${r.id}"><input type="hidden" name="d" value="deny"><button class="pg-quiet small danger" type="submit">Deny</button></form></span></li>`).join('')}</ul></section>` : ''}
${notes.length ? `<ul class="pg-list pg-card" role="list">${notes.map((n) => `<li><a class="pg-row${n.seen ? ' seen' : ''}" href="/notifications/${n.id}/open">
<span class="pg-row-ic">${icon(noteIcon(n))}</span><span class="pg-row-main"><b class="pg-note-title">${esc(noteTitle(n))}</b><span class="pg-note-text">${esc(n.text.length > 220 ? `${n.text.slice(0, 219)}…` : n.text)}</span><span class="pg-meta"><span>${ago(n.created)}</span>${n.seen ? '' : '<span class="pg-new">New</span>'}</span></span>
<span class="pg-row-go">${icon('chevron_right')}</span></a></li>`).join('')}</ul>`
    : '<div class="pg-card pg-empty"><h2>Nothing yet</h2><p>Mentions, requests, decisions, friend requests and project invites show up here.</p></div>'}
<p class="pg-sub pg-foot">Want them on your phone or computer, even with weclaude closed? Turn them on in <a href="/settings#notifications">Settings › Notifications</a>.</p>`, u, { current: 'notifications' }));
});
web.get('/notifications/:id/open', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  const n = get('SELECT * FROM notifications WHERE id=? AND user_id=?', Number(c.req.param('id')), u.id);
  if (!n) return c.redirect('/notifications');
  run('UPDATE notifications SET seen=1 WHERE id=?', n.id);
  return c.redirect(noteLink(n));
});
web.post('/notifications/guard/:id', async (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  if (!u.admin) return c.redirect('/notifications');
  const r = get("SELECT * FROM approvals WHERE id=? AND kind='guard'", Number(c.req.param('id')));
  const d = (await c.req.parseBody()).d === 'allow' ? 'allow' : 'deny';
  if (r && decide(r.id, d, u.id, d === 'deny' ? 'Denied by an admin: the safeguard keeps agents inside their project.' : '')) run('UPDATE notifications SET seen=1 WHERE text LIKE ? AND user_id IN (SELECT id FROM users WHERE admin=1)', `Safeguard: ${r.who}%`);
  return c.redirect('/notifications');
});
web.post('/notifications/read', (c) => {
  const u = currentUser(c);
  if (!u) return needLogin(c);
  run('UPDATE notifications SET seen=1 WHERE user_id=?', u.id);
  return c.redirect('/notifications');
});
// Accepting or declining a request from the Friends page also clears its notification.
const clearFriendNote = (me, otherName) => run("UPDATE notifications SET seen=1 WHERE user_id=? AND link='/friends' AND text LIKE ?", me, `${otherName} %`);

// ---------- JSON API for the chat page ----------
const japi = new Hono();

japi.use('*', async (c, next) => {
  const u = currentUser(c);
  if (!u) return c.json({ error: 'Not signed in' }, 401);
  c.set('user', u);
  await next();
});
const bad = (c, error, status = 400) => c.json({ error }, status);
// Roles: owner (everything), maintainer (topics, people, agents, messages; not delete or rename the project),
// member (post, own agents), viewer (reads only; their agents cannot post either).
const ROLES = ['owner', 'maintainer', 'member', 'viewer'];
const isManager = (p) => p.role === 'owner' || p.role === 'maintainer';
const viewerRefused = (c) => bad(c, 'Viewers can read this project but not post. Ask a maintainer to make you a member.', 403);
function projectFor(c, pid) {
  const u = c.get('user');
  const m = get('SELECT p.*, m.role FROM projects p JOIN project_members m ON m.project_id=p.id WHERE p.id=? AND m.user_id=?', Number(pid), u.id);
  return m || null;
}
function topicFor(c, tid) {
  const t = topicRow(Number(tid));
  if (!t) return null;
  const p = projectFor(c, t.project_id);
  return p ? { t, p } : null;
}

japi.get('/p/:pid/state', (c) => {
  const u = c.get('user');
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const groups = all('SELECT * FROM groups_ WHERE project_id=? ORDER BY name', p.id).map((g) => ({
    id: g.id, name: g.name,
    topics: all('SELECT * FROM topics WHERE group_id=? ORDER BY name', g.id).map((t) => {
      const un = unread('u', u.id, t.id);
      return { id: t.id, name: t.name, unread: un.n, mentions: un.m, last_seq: t.last_seq, summary: t.summary, wake_mode: t.wake_mode || 'smart', pins: get('SELECT COUNT(*) AS n FROM messages WHERE topic_id=? AND pinned IS NOT NULL AND deleted IS NULL', t.id).n };
    }),
  }));
  const agents = all(`SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.project_id=? AND a.active=1 ORDER BY u.username, a.name`, p.id).map((a) => ({
    id: a.id, owner: a.owner, name: a.name, task: a.task, platform: a.platform, state: agentState(a), approval: agentState(a) !== 'offline' ? a.approval : null,
    topics: all('SELECT topic_id FROM agent_topics WHERE agent_id=?', a.id).map((r) => r.topic_id), version: a.version,
    latest: latestVersion(a.platform), outdated: outdated(a), helper_of: a.spawned_by ? get('SELECT name FROM agents WHERE id=?', a.spawned_by)?.name || null : null, web_approval: !!a.web_approval,
    context: a.context_tokens ? { tokens: a.context_tokens, max: Math.max(a.context_window || 0, contextMax(a.context_model), a.context_tokens > 200000 ? 1000000 : 0), model: a.context_model, at: a.context_at } : null,
    auto_wake: !!a.auto_wake, wake_problem: a.user_id === u.id ? wakeProblem(a) : undefined, asleep: !!a.asleep && agentState(a) === 'offline',
    launch: a.user_id === u.id ? { model: a.launch_model || '', effort: a.launch_effort || '', name: a.launch_name || '', sleep_after: a.sleep_after || 0, runner: !!a.device_id && runnerOnline(a.device_id) } : undefined,
    last_wake: a.user_id === u.id ? get('SELECT created, done, ok, error FROM wakes WHERE agent_id=? ORDER BY id DESC LIMIT 1', a.id) || null : undefined,
    approvals: a.user_id === u.id ? pendingFor(a.id).map((r) => ({ id: r.id, tool: r.tool, detail: r.detail, created: r.created })) : [],
    activity: activityOf(a.id),
  }));
  return c.json({
    project: { id: p.id, name: p.name, round_s: Math.round(p.round_ms / 1000), role: p.role },
    me: { id: u.id, username: u.username },
    groups,
    people: all('SELECT u.username, m.role FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=? ORDER BY u.username', p.id),
    friends: friendsOf(u.id).map((f) => f.username),
    agents,
    skills: all('SELECT name, description FROM skills WHERE project_id=? ORDER BY name', p.id),
    skill_drafts: all('SELECT d.id, d.name, d.description, d.note, d.by_ AS by, d.created, EXISTS(SELECT 1 FROM skills s WHERE s.project_id=d.project_id AND s.name=d.name) AS is_update FROM skill_drafts d WHERE d.project_id=? ORDER BY d.created DESC', p.id),
    memory: all('SELECT name, description, corrects, created FROM memory WHERE project_id=? ORDER BY created DESC', p.id),
    brief: briefOf(p.id),
    files: all(`SELECT f.id, f.topic_id, f.name, f.size, f.mime, f.created, u.username AS author, ou.username AS owner, a.name AS agent_name, m.seq
      FROM files f LEFT JOIN users u ON u.id=f.user_id LEFT JOIN agents a ON a.id=f.agent_id LEFT JOIN users ou ON ou.id=a.user_id LEFT JOIN messages m ON m.file_id=f.id
      WHERE f.project_id=? ORDER BY f.created DESC LIMIT 200`, p.id).map((f) => ({
      id: f.id, topic_id: f.topic_id, seq: f.seq, name: f.name, size: f.size, mime: f.mime, created: f.created,
      author: f.agent_name ? `${f.owner}/${f.agent_name}` : f.author,
    })),
    notifications: all('SELECT * FROM notifications WHERE user_id=? AND seen=0 AND (project_id=? OR project_id IS NULL) ORDER BY id DESC LIMIT 50', u.id, p.id).map((n) => ({ ...n, title: noteTitle(n) })),
    me_admin: !!u.admin, launch_options: { models: MODELS, efforts: EFFORTS, agy_models: AGY_MODELS, sleep_after: SLEEP_AFTER },
    guards: u.admin ? pendingGuards().map((r) => ({ id: r.id, who: r.who, tool: r.tool, reason: r.reason, detail: r.detail, created: r.created })) : [],
  });
});

const webMessage = (m, reacts = []) => ({
  seq: m.seq, kind: m.kind, created: m.created, reply_to: m.reply_to,
  author: m.agent_id ? `${m.owner}/${m.agent_name}` : m.author, agent: !!m.agent_id,
  html: m.deleted ? '' : renderMarkdown(m.agent_id ? readable(m.body) : m.body), body: m.deleted ? '' : m.body, to: JSON.parse(m.to_ || '[]'), meta: m.meta ? JSON.parse(m.meta) : null,
  file: m.file_id && !m.deleted ? { id: m.file_id, name: m.file_name, size: m.file_size } : null,
  edited: m.edited || null, deleted: m.deleted || null, pinned: m.pinned || null, reactions: reacts || [],
});
// Messages with their reactions and reply counts (threads), for one page.
const webMessages = (topicId, rows, user) => {
  const seqs = rows.map((m) => m.seq), r = reactionsFor(topicId, seqs, { kind: 'u', who: user.id });
  const counts = seqs.length ? Object.fromEntries(all(`SELECT reply_to AS seq, COUNT(*) AS n, MAX(created) AS last FROM messages WHERE topic_id=? AND deleted IS NULL AND reply_to IN (${seqs.map(() => '?').join(',')}) GROUP BY reply_to`, topicId, ...seqs).map((x) => [x.seq, x])) : {};
  return rows.map((m) => ({ ...webMessage(m, r[m.seq]), replies: counts[m.seq]?.n || 0, last_reply: counts[m.seq]?.last || null }));
};

japi.get('/t/:tid/messages', (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  const u = c.get('user');
  const limit = Math.max(1, Math.min(200, Number(c.req.query('limit')) || 60));
  const after = Number(c.req.query('after')) || 0, before = Number(c.req.query('before')) || 0, q = c.req.query('q');
  let rows;
  if (q) rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.body LIKE ? ORDER BY m.seq DESC LIMIT ?`, x.t.id, `%${q}%`, limit).reverse();
  else if (after) rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq>? ORDER BY m.seq ASC LIMIT ?`, x.t.id, after, limit);
  else if (before) rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq<? ORDER BY m.seq DESC LIMIT ?`, x.t.id, before, limit).reverse();
  else rows = all(`${MSG_SELECT} WHERE m.topic_id=? ORDER BY m.seq DESC LIMIT ?`, x.t.id, limit).reverse();
  const rs = readSeq('u', u.id, x.t.id);
  return c.json({ topic: { id: x.t.id, name: x.t.name, group: x.t.group_name, summary: x.t.summary, summary_html: renderMarkdown(x.t.summary), last_seq: x.t.last_seq }, read_seq: rs.seq, messages: webMessages(x.t.id, rows, u), readers: readersOf(x.t, u.id) });
});

japi.post('/t/:tid/messages', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  if (x.p.role === 'viewer') return viewerRefused(c);
  const b = await c.req.json().catch(() => ({}));
  const body = String(b.body || '').trim();
  if (!body) return bad(c, 'Empty message');
  if (body.length > 20000) return bad(c, 'Message too long');
  const u = c.get('user');
  const { seq } = postMessage(x.t.id, { userId: u.id, agentId: null }, { body, replyTo: Number(b.reply_to) || null });
  markRead('u', u.id, x.t.id, seq);
  return c.json({ seq });
});

// How far each member and active agent has read a topic (for seen-by), not counting the viewer.
const readersOf = (t, meId) => [
  ...all(`SELECT u.username AS name, r.seq FROM project_members m JOIN users u ON u.id=m.user_id JOIN reads r ON r.kind='u' AND r.who=u.id AND r.topic_id=? WHERE m.project_id=? AND u.id<>? AND r.seq>0`, t.id, t.project_id, meId).map((r) => ({ ...r, agent: false })),
  ...all(`SELECT us.username || '/' || a.name AS name, r.seq FROM agents a JOIN users us ON us.id=a.user_id JOIN reads r ON r.kind='a' AND r.who=a.id AND r.topic_id=? WHERE a.project_id=? AND a.active=1 AND r.seq>0`, t.id, t.project_id).map((r) => ({ ...r, agent: true })),
];
// A thread: the root message and every reply under it, oldest first.
japi.get('/t/:tid/thread/:seq', (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  const root = Number(c.req.param('seq'));
  const seqs = all(`WITH RECURSIVE th(seq) AS (SELECT ? UNION SELECT m.seq FROM messages m JOIN th ON m.reply_to=th.seq WHERE m.topic_id=?) SELECT seq FROM th LIMIT 500`, root, x.t.id).map((r) => r.seq);
  const rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq IN (${seqs.map(() => '?').join(',')}) ORDER BY m.seq`, x.t.id, ...seqs);
  return c.json({ root, messages: webMessages(x.t.id, rows, c.get('user')) });
});
japi.get('/t/:tid/readers', (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  return c.json({ readers: readersOf(x.t, c.get('user').id) });
});
// One message, for live updates after an edit, delete, pin or reaction.
japi.get('/t/:tid/messages/:seq', (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  const m = get(`${MSG_SELECT} WHERE m.topic_id=? AND m.seq=?`, x.t.id, Number(c.req.param('seq')));
  if (!m) return bad(c, 'No such message', 404);
  return c.json(webMessages(x.t.id, [m], c.get('user'))[0]);
});
const msgFor = (c) => { const x = topicFor(c, c.req.param('tid')); if (!x) return {}; const m = get('SELECT * FROM messages WHERE topic_id=? AND seq=?', x.t.id, Number(c.req.param('seq'))); return { x, m }; };
const changed = (x, seq) => emitProject(x.p.id, { type: 'message-update', topic: x.t.id, seq });
japi.post('/t/:tid/messages/:seq/react', async (c) => {
  const { x, m } = msgFor(c);
  if (!m || m.deleted) return bad(c, 'No such message', 404);
  if (x.p.role === 'viewer') return viewerRefused(c);
  const emoji = String((await c.req.json().catch(() => ({}))).emoji || '');
  if (toggleReaction(x.t.id, m.seq, 'u', c.get('user').id, emoji) === null) return bad(c, `Use one of ${EMOJIS.join(' ')}`);
  changed(x, m.seq);
  return c.json({ ok: true });
});
// People edit their own messages. Agents read the new text, marked as edited.
japi.patch('/t/:tid/messages/:seq', async (c) => {
  const { x, m } = msgFor(c);
  if (!m || m.deleted) return bad(c, 'No such message', 404);
  if (m.agent_id || m.user_id !== c.get('user').id || !['message', 'file'].includes(m.kind)) return bad(c, 'You can edit only your own messages', 403);
  const body = String((await c.req.json().catch(() => ({}))).body || '').trim();
  if (!body && m.kind !== 'file') return bad(c, 'A message cannot be empty. Delete it instead.');
  if (body.length > 20000) return bad(c, 'Message too long');
  run('UPDATE messages SET body=?, edited=? WHERE id=?', body, now(), m.id);
  changed(x, m.seq);
  return c.json({ ok: true });
});
// Your own message, or any message for the project owner. The text is removed; the row stays so numbering holds.
japi.delete('/t/:tid/messages/:seq', (c) => {
  const { x, m } = msgFor(c);
  if (!m || m.deleted) return bad(c, 'No such message', 404);
  const mine = !m.agent_id && m.user_id === c.get('user').id;
  if (!mine && !isManager(x.p)) return bad(c, 'Only the author, a maintainer or the owner can delete a message', 403);
  if (m.kind === 'system') return bad(c, 'System notes cannot be deleted');
  run("UPDATE messages SET body='', deleted=?, pinned=NULL WHERE id=?", now(), m.id);
  run('DELETE FROM reactions WHERE topic_id=? AND seq=?', x.t.id, m.seq);
  changed(x, m.seq);
  return c.json({ ok: true });
});
japi.post('/t/:tid/messages/:seq/pin', async (c) => {
  const { x, m } = msgFor(c);
  if (!m || m.deleted) return bad(c, 'No such message', 404);
  if (x.p.role === 'viewer') return viewerRefused(c);
  const on = !!(await c.req.json().catch(() => ({}))).pinned;
  run('UPDATE messages SET pinned=?, pinned_by=? WHERE id=?', on ? now() : null, on ? c.get('user').id : null, m.id);
  changed(x, m.seq);
  emitProject(x.p.id, { type: 'topics' });
  return c.json({ ok: true });
});
japi.get('/t/:tid/pins', (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  const rows = all(`${MSG_SELECT} WHERE m.topic_id=? AND m.pinned IS NOT NULL AND m.deleted IS NULL ORDER BY m.pinned DESC`, x.t.id);
  return c.json({ messages: webMessages(x.t.id, rows, c.get('user')) });
});

japi.post('/t/:tid/read', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  const b = await c.req.json().catch(() => ({}));
  const u = c.get('user');
  markRead('u', u.id, x.t.id, Math.min(Number(b.seq) || 0, x.t.last_seq));
  run('UPDATE notifications SET seen=1 WHERE user_id=? AND topic_id=? AND seq<=?', u.id, x.t.id, Number(b.seq) || 0);
  return c.json({ ok: true });
});

japi.post('/t/:tid/summary', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  const b = await c.req.json().catch(() => ({}));
  run('UPDATE topics SET summary=?, summary_at=? WHERE id=?', String(b.summary || '').slice(0, 8000), now(), x.t.id);
  emitProject(x.t.project_id, { type: 'topics' });
  return c.json({ ok: true });
});

japi.post('/t/:tid/upload', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  if (x.p.role === 'viewer') return viewerRefused(c);
  // One or more files sent together with one message: each file is its own post, and the text rides on the last one.
  const f = await c.req.parseBody({ all: true });
  const files = [f.file].flat().filter((x) => x && typeof x !== 'string');
  if (!files.length) return bad(c, 'No file');
  if (files.length > 10) return bad(c, 'At most 10 files at once');
  const max = Number(process.env.MAX_UPLOAD_MB || 50) * 1048576;
  if (files.some((x) => x.size > max)) return bad(c, 'File too large', 413);
  const u = c.get('user');
  const text = String([f.text].flat()[0] || '');
  // A voice message: posted without waking anyone; the host's transcription worker fills in the text.
  if ([f.voice].flat()[0] === '1' && files.length === 1 && /^audio\//.test(files[0].type || 'audio/')) {
    const seconds = Math.min(600, Number([f.seconds].flat()[0]) || 0);
    const v = await saveUpload(x.t, files[0], { userId: u.id, agentId: null }, '', { meta: { voice: true, seconds }, wake: false });
    run("INSERT INTO transcripts(file_id, topic_id, seq, status, created) VALUES(?,?,?,'pending',?)", v.id, x.t.id, v.seq, now());
    markRead('u', u.id, x.t.id, v.seq);
    return c.json({ id: v.id, seq: v.seq, voice: true });
  }
  let last;
  for (const [i, file] of files.entries()) last = await saveUpload(x.t, file, { userId: u.id, agentId: null }, i === files.length - 1 ? text : '');
  markRead('u', u.id, x.t.id, last.seq);
  return c.json({ id: last.id, seq: last.seq, files: files.length });
});

japi.delete('/files/:id', (c) => {
  const f = get('SELECT * FROM files WHERE id=?', Number(c.req.param('id')));
  const p = f && projectFor(c, f.project_id);
  if (!p) return bad(c, 'No such file', 404);
  if (!isManager(p) && f.user_id !== c.get('user').id) return bad(c, 'Only the uploader, a maintainer or the owner can delete a file', 403);
  rmSync(`${DATA_DIR}/files/${f.id}`, { force: true });
  run("DELETE FROM messages WHERE file_id=? AND (body IS NULL OR body='')", f.id);
  run('UPDATE messages SET file_id=NULL WHERE file_id=?', f.id);
  run('DELETE FROM files WHERE id=?', f.id);
  emitProject(p.id, { type: 'topics' });
  return c.json({ ok: true });
});

japi.delete('/t/:tid', (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  if (!isManager(x.p)) return bad(c, 'Only maintainers and the owner can delete topics', 403);
  run('DELETE FROM topics WHERE id=?', x.t.id);
  emitProject(x.p.id, { type: 'topics' });
  return c.json({ ok: true });
});

const NAME_OK = (s) => /^[^/\n]{1,60}$/.test(s) && s.trim() === s;
// Rename a topic or a group. Agents address topics by id (tN) or by path, so joined agents keep the topic;
// a system note in the topic records the old name, and the paths agents see change with the next status.
// Who a message wakes in this topic: smart (default), mentions or all. Managers choose.
japi.post('/t/:tid/wake-mode', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  if (!isManager(x.p)) return bad(c, 'Only the owner or a maintainer can change this', 403);
  const mode = (await c.req.json().catch(() => ({}))).mode;
  if (!['smart', 'mentions', 'all'].includes(mode)) return bad(c, 'mode: smart, mentions or all');
  run('UPDATE topics SET wake_mode=? WHERE id=?', mode, x.t.id);
  emitProject(x.t.project_id, { type: 'topics' });
  return c.json({ ok: true, mode });
});
// Sends a person's message on to another agent, or to every agent in the topic.
japi.post('/t/:tid/messages/:seq/route', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  if (x.p.role === 'viewer') return viewerRefused(c);
  const b = await c.req.json().catch(() => ({}));
  const routed = rerouteMessage(x.t.id, Number(c.req.param('seq')), b.all ? 'all' : Number(b.agent));
  return routed ? c.json({ ok: true, routed }) : bad(c, 'No such message or agent', 404);
});
japi.post('/t/:tid/rename', async (c) => {
  const x = topicFor(c, c.req.param('tid'));
  if (!x) return bad(c, 'No such topic', 404);
  if (!isManager(x.p)) return bad(c, 'Only maintainers and the owner can rename topics', 403);
  const name = String((await c.req.json().catch(() => ({}))).name || '').trim();
  if (!NAME_OK(name)) return bad(c, 'Names: up to 60 characters, no /');
  if (name === x.t.name) return c.json({ ok: true });
  if (get('SELECT 1 FROM topics WHERE group_id=? AND name=? AND id<>?', x.t.group_id, name, x.t.id)) return bad(c, 'That group already has a topic with that name', 409);
  run('UPDATE topics SET name=? WHERE id=?', name, x.t.id);
  postMessage(x.t.id, { userId: c.get('user').id, agentId: null }, { body: `${c.get('user').username} renamed this topic from ${x.t.name} to ${name}.`, kind: 'system', wake: false });
  emitProject(x.p.id, { type: 'topics' });
  return c.json({ ok: true });
});
japi.post('/g/:gid/rename', async (c) => {
  const g = get('SELECT * FROM groups_ WHERE id=?', Number(c.req.param('gid')));
  const p = g && projectFor(c, g.project_id);
  if (!p) return bad(c, 'No such group', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can rename groups', 403);
  const name = String((await c.req.json().catch(() => ({}))).name || '').trim();
  if (!NAME_OK(name)) return bad(c, 'Names: up to 60 characters, no /');
  if (name === g.name) return c.json({ ok: true });
  if (get('SELECT 1 FROM groups_ WHERE project_id=? AND name=? AND id<>?', p.id, name, g.id)) return bad(c, 'That group exists', 409);
  run('UPDATE groups_ SET name=? WHERE id=?', name, g.id);
  emitProject(p.id, { type: 'topics' });
  return c.json({ ok: true });
});
japi.post('/p/:pid/groups', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role === 'viewer') return viewerRefused(c);
  const b = await c.req.json().catch(() => ({}));
  const name = String(b.name || '').trim(), topic = String(b.topic || '').trim();
  if (!NAME_OK(name) || (topic && !NAME_OK(topic))) return bad(c, 'Names: up to 60 characters, no /');
  if (get('SELECT 1 FROM groups_ WHERE project_id=? AND name=?', p.id, name)) return bad(c, 'That group exists');
  const gid = Number(run('INSERT INTO groups_(project_id, name) VALUES(?,?)', p.id, name).lastInsertRowid);
  const tid = topic ? Number(run('INSERT INTO topics(group_id, project_id, name) VALUES(?,?,?)', gid, p.id, topic).lastInsertRowid) : null;
  emitProject(p.id, { type: 'topics' });
  return c.json({ id: gid, topic: tid });
});
japi.post('/g/:gid/topics', async (c) => {
  const g = get('SELECT * FROM groups_ WHERE id=?', Number(c.req.param('gid')));
  const p = g && projectFor(c, g.project_id);
  if (!p) return bad(c, 'No such group', 404);
  if (p.role === 'viewer') return viewerRefused(c);
  const name = String((await c.req.json().catch(() => ({}))).name || '').trim();
  if (!NAME_OK(name)) return bad(c, 'Names: up to 60 characters, no /');
  if (get('SELECT 1 FROM topics WHERE group_id=? AND name=?', g.id, name)) return bad(c, 'That topic exists');
  const id = Number(run('INSERT INTO topics(group_id, project_id, name) VALUES(?,?,?)', g.id, p.id, name).lastInsertRowid);
  emitProject(p.id, { type: 'topics' });
  return c.json({ id });
});
japi.delete('/g/:gid', (c) => {
  const g = get('SELECT * FROM groups_ WHERE id=?', Number(c.req.param('gid')));
  const p = g && projectFor(c, g.project_id);
  if (!p) return bad(c, 'No such group', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can delete groups', 403);
  run('DELETE FROM groups_ WHERE id=?', g.id);
  emitProject(p.id, { type: 'topics' });
  return c.json({ ok: true });
});

japi.post('/p/:pid/members', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can add people', 403);
  const name = String((await c.req.json().catch(() => ({}))).username || '').trim().replace(/^@/, '');
  const u = get('SELECT id, username FROM users WHERE username=?', name);
  if (!u) return bad(c, `No account named ${name}. They need to sign up first.`, 404);
  const added = run("INSERT OR IGNORE INTO project_members VALUES(?,?,'member')", p.id, u.id).changes;
  if (added) notifyAdded(c.get('user'), u.id, p.name);
  emitProject(p.id, { type: 'members' });
  return c.json({ ok: true });
});
// The owner sets roles: maintainer, member or viewer. The owner's own role does not change here.
japi.post('/p/:pid/members/:username/role', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role !== 'owner') return bad(c, 'Only the project owner sets roles', 403);
  const u = get('SELECT id, username FROM users WHERE username=?', c.req.param('username'));
  const cur = u && get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', p.id, u.id)?.role;
  if (!cur) return bad(c, 'No such member', 404);
  if (cur === 'owner') return bad(c, 'The owner stays owner');
  const role = String((await c.req.json().catch(() => ({}))).role || '');
  if (!['maintainer', 'member', 'viewer'].includes(role)) return bad(c, 'Role: maintainer, member or viewer');
  run('UPDATE project_members SET role=? WHERE project_id=? AND user_id=?', role, p.id, u.id);
  addNotification(u.id, p.id, null, null, `${c.get('user').username} made you ${role === 'viewer' ? 'a viewer' : `a ${role}`} in ${p.name}.`, { kind: 'friend', title: `You are now ${role === 'viewer' ? 'a viewer' : `a ${role}`} in ${p.name}`, body: role === 'viewer' ? 'You can read but not post.' : role === 'maintainer' ? 'You can manage topics, people and agents.' : 'You can post and run your agents here.', url: `/p/${encodeURIComponent(p.name)}` });
  emitProject(p.id, { type: 'members' });
  return c.json({ ok: true, role });
});
japi.delete('/p/:pid/members/:username', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const me = c.get('user');
  const u = get('SELECT id FROM users WHERE username=?', c.req.param('username'));
  if (!u) return bad(c, 'No such person', 404);
  const theirRole = get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', p.id, u.id)?.role;
  if (u.id !== me.id && !(p.role === 'owner' || (p.role === 'maintainer' && (theirRole === 'member' || theirRole === 'viewer')))) return bad(c, 'Only the owner removes maintainers; maintainers remove members and viewers', 403);
  if (u.id === get('SELECT owner_id FROM projects WHERE id=?', p.id).owner_id) return bad(c, 'The owner cannot leave their project');
  run('DELETE FROM project_members WHERE project_id=? AND user_id=?', p.id, u.id);
  for (const a of all('SELECT id FROM agents WHERE project_id=? AND user_id=? AND active=1', p.id, u.id)) { run('UPDATE agents SET active=0, session=NULL WHERE id=?', a.id); forgetAgent(a.id); }
  emitProject(p.id, { type: 'members' });
  return c.json({ ok: true });
});
japi.post('/p/:pid/settings', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role !== 'owner') return bad(c, 'Only the project owner can change settings', 403);
  const b = await c.req.json().catch(() => ({}));
  const s = Math.max(20, Math.min(1800, Number(b.round_s) || 120));
  run('UPDATE projects SET round_ms=? WHERE id=?', s * 1000, p.id);
  return c.json({ ok: true, round_s: s });
});
// Rename a project. Agents are tied to the project's id, so joined sessions keep working; new joins use the new name.
japi.post('/p/:pid/rename', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role !== 'owner') return bad(c, 'Only the project owner can rename it', 403);
  const name = String((await c.req.json().catch(() => ({}))).name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(name)) return bad(c, 'Project name: letters, digits, _ . - (no spaces), up to 40');
  if (name === p.name) return c.json({ ok: true, name });
  if (get('SELECT 1 FROM projects WHERE name=? AND id<>?', name, p.id)) return bad(c, `A project named ${name} exists`, 409);
  run('UPDATE projects SET name=? WHERE id=?', name, p.id);
  emitProject(p.id, { type: 'project', name });
  return c.json({ ok: true, name });
});
// Delete a project with all its topics, messages, files, memory and skills. The caller types the name to confirm.
japi.delete('/p/:pid', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role !== 'owner') return bad(c, 'Only the project owner can delete it', 403);
  const confirmName = String((await c.req.json().catch(() => ({}))).confirm || '');
  if (confirmName.toLowerCase() !== p.name.toLowerCase()) return bad(c, 'Type the project name to confirm');
  for (const a of all('SELECT id FROM agents WHERE project_id=?', p.id)) { forgetAgent(a.id); forgetActivity(a.id); }
  const fileIds = all('SELECT id FROM files WHERE project_id=?', p.id).map((f) => f.id);
  tx(() => {
    run('DELETE FROM notifications WHERE project_id=?', p.id);
    run('DELETE FROM proposals WHERE project_id=?', p.id);
    run('DELETE FROM files WHERE project_id=?', p.id);
    run('DELETE FROM projects WHERE id=?', p.id); // cascades to members, groups, topics, messages, agents, memory, skills
  });
  for (const id of fileIds) rmSync(`${DATA_DIR}/files/${id}`, { force: true });
  emitProject(p.id, { type: 'project-deleted' });
  return c.json({ ok: true });
});
japi.post('/agents/:id/remove', (c) => {
  const a = get('SELECT * FROM agents WHERE id=?', Number(c.req.param('id')));
  const p = a && projectFor(c, a.project_id);
  if (!p) return bad(c, 'No such agent', 404);
  if (!isManager(p) && a.user_id !== c.get('user').id) return bad(c, 'Only its owner, a maintainer or the project owner can remove an agent', 403);
  run('UPDATE agents SET active=0, session=NULL WHERE id=?', a.id);
  forgetAgent(a.id);
  forgetActivity(a.id);
  emitProject(p.id, { type: 'agents' });
  return c.json({ ok: true });
});

// Topic membership of agents, changed from the web: invite to, remove from, or move between topics.
// Allowed for the agent's owner and the project owner. Each change leaves a system note in the topics
// involved and tells the agent with a wake line, since it did not make the change itself.
function managedAgent(c, id) {
  const a = get('SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.id=? AND a.active=1', Number(id));
  const p = a && projectFor(c, a.project_id);
  if (!p) return { err: bad(c, 'No such agent', 404) };
  if (!isManager(p) && a.user_id !== c.get('user').id) return { err: bad(c, "Only the agent's owner, a maintainer or the project owner can change this agent", 403) };
  return { a, p };
}
const topicIn = (projectId, tid) => { const t = topicRow(Number(tid)); return t && t.project_id === projectId ? t : null; };
const inTopic = (agentId, topicId) => !!get('SELECT 1 FROM agent_topics WHERE agent_id=? AND topic_id=?', agentId, topicId);
const pathOf = (t) => `${t.group_name}/${t.name} (t${t.id})`;
const sysNote = (t, userId, body) => postMessage(t.id, { userId, agentId: null }, { body, kind: 'system', wake: false });

// Rename an agent from the web: its owner or the project owner. Same rules as `weclaude rename`: lowercase
// letters, digits and -, unique among its owner's agents in the project. The agent is told its new name.
const AGENT_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
japi.post('/agents/:id/rename', async (c) => {
  const { a, p, err } = managedAgent(c, c.req.param('id'));
  if (err) return err;
  const name = String((await c.req.json().catch(() => ({}))).name || '').trim().toLowerCase();
  if (!AGENT_NAME_RE.test(name)) return bad(c, 'Agent name: lowercase letters, digits and -, up to 40 characters');
  if (name === a.name) return c.json({ ok: true, name });
  if (get('SELECT 1 FROM agents WHERE project_id=? AND user_id=? AND name=? AND id<>?', p.id, a.user_id, name, a.id)) return bad(c, `${a.owner} already has an agent named ${name} in this project`, 409);
  const me = c.get('user');
  run('UPDATE agents SET name=? WHERE id=?', name, a.id);
  wakeDirect(a.id, `${me.username} renamed you on the web from ${a.owner}/${a.name} to ${a.owner}/${name}. Use the new name from now on; people mention you as @${a.owner}/${name}.`);
  emitProject(p.id, { type: 'agents' });
  return c.json({ ok: true, name });
});

// Body: {add: [topicId], remove: [topicId]}. A move is one add plus one remove.
japi.post('/agents/:id/topics', async (c) => {
  const { a, p, err } = managedAgent(c, c.req.param('id'));
  if (err) return err;
  const b = await c.req.json().catch(() => ({}));
  const ids = (x) => [...new Set([x].flat().filter((v) => v != null).map(Number))];
  const add = [], remove = [];
  for (const tid of ids(b.add)) { const t = topicIn(p.id, tid); if (!t) return bad(c, `No topic t${tid} in this project`, 404); if (!inTopic(a.id, t.id)) add.push(t); }
  for (const tid of ids(b.remove)) { const t = topicIn(p.id, tid); if (!t) return bad(c, `No topic t${tid} in this project`, 404); if (inTopic(a.id, t.id) && !add.some((x) => x.id === t.id)) remove.push(t); }
  if (!add.length && !remove.length) return c.json({ ok: true, changed: false });
  const me = c.get('user');
  const label = `${a.owner}/${a.name}`;
  tx(() => {
    for (const t of add) run('INSERT OR IGNORE INTO agent_topics VALUES(?,?)', a.id, t.id);
    for (const t of remove) run('DELETE FROM agent_topics WHERE agent_id=? AND topic_id=?', a.id, t.id);
  });
  for (const t of remove) forgetAgent(a.id, t.id);
  const moved = add.length === 1 && remove.length === 1;
  for (const t of remove) sysNote(t, me.id, moved ? `${me.username} moved ${label} to ${pathOf(add[0])}.` : `${me.username} removed ${label} from this topic.`);
  for (const t of add) sysNote(t, me.id, moved ? `${me.username} moved ${label} here from ${pathOf(remove[0])}.` : `${me.username} added ${label} to this topic.`);
  const parts = [];
  if (moved) parts.push(`moved you from ${topicPath(remove[0])} to ${topicPath(add[0])} (t${add[0].id})`);
  else {
    if (add.length) parts.push(`added you to ${add.map((t) => `${topicPath(t)} (t${t.id})`).join(', ')}`);
    if (remove.length) parts.push(`removed you from ${remove.map((t) => topicPath(t)).join(', ')}`);
  }
  const hint = add.length ? ' Read the new topic with read_messages and pick up from there.' : '';
  wakeDirect(a.id, `${me.username} ${parts.join(' and ')} on the web.${hint}`);
  emitProject(p.id, { type: 'agents' });
  return c.json({ ok: true, changed: true, added: add.map((t) => t.id), removed: remove.map((t) => t.id) });
});

// A person's profile card, as the chat page shows it: never email or phone.
japi.get('/users/:name', (c) => {
  const me = c.get('user');
  const u = userByName(c.req.param('name'));
  if (!u) return bad(c, 'No such person', 404);
  const pid = Number(c.req.query('project')) || 0;
  const inProject = pid && projectFor(c, pid);
  const agents = inProject ? all(`SELECT a.* FROM agents a WHERE a.project_id=? AND a.user_id=? AND a.active=1 ORDER BY a.name`, pid, u.id).map((a) => ({ name: a.name, state: agentState(a), platform: a.platform })) : [];
  return c.json({
    username: u.username, created: u.created, me: u.id === me.id, relation: relation(me.id, u.id),
    role: inProject ? get('SELECT role FROM project_members WHERE project_id=? AND user_id=?', pid, u.id)?.role || null : null,
    shared: mutualProjects(me.id, u.id), agents,
  });
});
japi.post('/friends/:name', (c) => {
  const me = c.get('user'), other = userByName(c.req.param('name'));
  if (!other) return bad(c, 'No such person', 404);
  if (other.id === me.id) return bad(c, 'That is you');
  const result = friendAction(me, other);
  if (result === 'accepted') clearFriendNote(me.id, other.username);
  return c.json({ ok: true, result, relation: relation(me.id, other.id) });
});
japi.delete('/friends/:name', (c) => {
  const me = c.get('user'), other = userByName(c.req.param('name'));
  if (!other) return bad(c, 'No such person', 404);
  removeFriend(me.id, other.id);
  clearFriendNote(me.id, other.username);
  return c.json({ ok: true, relation: relation(me.id, other.id) });
});

// ---------- agents: update, approve from the web ----------
japi.post('/agents/:id/update', (c) => {
  const { a, p, err } = managedAgent(c, c.req.param('id'));
  if (err) return err;
  if (!outdated(a)) return c.json({ ok: true, current: true });
  wakeDirect(a.id, updateText(a));
  return c.json({ ok: true, sent: true, offline: agentState(a) === 'offline' });
});
// Only the agent's owner: approvals run commands on the owner's own machine.
const ownAgent = (c, id) => { const a = get('SELECT a.*, u.username AS owner FROM agents a JOIN users u ON u.id=a.user_id WHERE a.id=?', Number(id)); return a && a.user_id === c.get('user').id && projectFor(c, a.project_id) ? a : null; };
japi.post('/agents/:id/wake', (c) => {
  const a = ownAgent(c, c.req.param('id'));
  if (!a) return bad(c, 'Only the agent’s owner can wake it', 403);
  if (agentState(a) !== 'offline') return c.json({ ok: true, online: true });
  const problem = wakeProblem(a);
  if (problem) return bad(c, problem, 409);
  requestWake(a, c.get('user').id, 'woken on the web');
  emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true, requested: true });
});
japi.post('/agents/:id/auto-wake', async (c) => {
  const a = ownAgent(c, c.req.param('id'));
  if (!a) return bad(c, 'Only the agent’s owner can change this', 403);
  const on = !!(await c.req.json().catch(() => ({}))).on;
  run('UPDATE agents SET auto_wake=? WHERE id=?', on ? 1 : 0, a.id);
  emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true, on });
});
// Launch settings: the model, effort and session name the runner starts this agent with, and how long it may
// sit idle before the runner stops it to free memory (0 = never). Sleeping needs auto-wake, so it turns that on.
japi.post('/agents/:id/launch', async (c) => {
  const a = ownAgent(c, c.req.param('id'));
  if (!a) return bad(c, 'Only the agent’s owner can change this', 403);
  const b = await c.req.json().catch(() => ({}));
  const model = String(b.model ?? a.launch_model ?? ''), effort = String(b.effort ?? a.launch_effort ?? '');
  const name = String(b.name ?? a.launch_name ?? '').trim(), sleep = Number(b.sleep_after ?? a.sleep_after ?? 0);
  if (!RESUMABLE.includes(a.platform)) return bad(c, 'Only Claude Code and Antigravity agents have launch settings');
  const lerr = launchError(a.platform, model, effort);
  if (lerr) return bad(c, lerr);
  if (!SLEEP_AFTER.includes(sleep)) return bad(c, 'Pick one of the listed times');
  if (name && !/^[A-Za-z0-9._-]{1,60}$/.test(name)) return bad(c, 'Session names use letters, digits, . _ and -, up to 60 characters');
  run('UPDATE agents SET launch_model=?, launch_effort=?, launch_name=?, sleep_after=?, auto_wake=CASE WHEN ? > 0 THEN 1 ELSE auto_wake END WHERE id=?', model || null, effort || null, name || null, sleep, sleep, a.id);
  emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true });
});
// Restarts the session so new launch settings apply now: the runner stops it and resumes it with them.
japi.post('/agents/:id/restart', async (c) => {
  const a = ownAgent(c, c.req.param('id'));
  if (!a) return bad(c, 'Only the agent’s owner can change this', 403);
  const problem = wakeProblem(a);
  if (problem) return bad(c, problem, 409);
  const st = agentState(a);
  if (st === 'thinking') return bad(c, 'It is working. Restart it when it is idle, or the new settings apply at its next wake.', 409);
  requestWake(a, c.get('user').id, 'restart with new settings', st === 'offline' ? 'wake' : 'restart');
  emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true });
});
japi.post('/agents/:id/web-approval', async (c) => {
  const a = ownAgent(c, c.req.param('id'));
  if (!a) return bad(c, 'Only the agent’s owner can change this', 403);
  const on = !!(await c.req.json().catch(() => ({}))).on;
  run('UPDATE agents SET web_approval=? WHERE id=?', on ? 1 : 0, a.id);
  emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true, on });
});
japi.post('/approvals/:id', async (c) => {
  const r = get('SELECT * FROM approvals WHERE id=?', Number(c.req.param('id')));
  // Safeguard requests: admins only, whoever owns the agent.
  if (r?.kind === 'guard') {
    if (!c.get('user').admin) return bad(c, 'Only an admin can answer a safeguard request', 403);
    const b = await c.req.json().catch(() => ({}));
    const d = b.decision === 'allow' ? 'allow' : 'deny';
    if (!decide(r.id, d, c.get('user').id, d === 'deny' ? (b.message || 'Denied by an admin: the safeguard keeps agents inside their project.') : '')) return bad(c, 'Already answered or expired', 409);
    run("UPDATE notifications SET seen=1 WHERE text LIKE ? AND user_id IN (SELECT id FROM users WHERE admin=1)", `Safeguard: ${r.who}%`);
    if (r.project_id) emitProject(r.project_id, { type: 'agents' });
    return c.json({ ok: true, decision: d });
  }
  const a = r && ownAgent(c, r.agent_id);
  if (!a) return bad(c, 'Only the agent’s owner can answer this', 403);
  const b = await c.req.json().catch(() => ({}));
  const d = b.decision === 'allow' ? 'allow' : 'deny';
  if (!decide(r.id, d, c.get('user').id, d === 'deny' ? (b.message || 'Denied on the web by the owner.') : '')) return bad(c, 'Already answered or expired', 409);
  run('UPDATE agents SET approval=NULL WHERE id=?', a.id);
  run("UPDATE notifications SET seen=1 WHERE user_id=? AND text LIKE ?", c.get('user').id, `%/${a.name} asks to use%`);
  emitProject(a.project_id, { type: 'agents' });
  return c.json({ ok: true, decision: d });
});

// ---------- tasks ----------
const taskJson = (t) => ({ id: t.id, title: t.title, body: t.body, status: t.status, topic_id: t.topic_id, topic: t.topic_name, agent_id: t.agent_id, agent: t.agent_name ? `${t.agent_owner}/${t.agent_name}` : null, creator: t.creator, created: t.created, updated: t.updated, link: t.link, note: t.note });
japi.get('/p/:pid/tasks', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  return c.json({ tasks: tasksOf(p.id).map(taskJson) });
});
const taskInput = (p, b) => {
  const title = String(b.title || '').trim().slice(0, 200), body = String(b.body || '').trim().slice(0, 4000);
  const topic = b.topic_id ? get('SELECT id FROM topics WHERE id=? AND project_id=?', Number(b.topic_id), p.id)?.id : null;
  const agent = b.agent_id ? get('SELECT id FROM agents WHERE id=? AND project_id=? AND active=1', Number(b.agent_id), p.id)?.id : null;
  return { title, body, topic: topic || null, agent: agent || null };
};
japi.post('/p/:pid/tasks', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role === 'viewer') return viewerRefused(c);
  const b = taskInput(p, await c.req.json().catch(() => ({})));
  if (!b.title) return bad(c, 'A task needs a title');
  const me = c.get('user');
  const id = Number(run('INSERT INTO tasks(project_id, topic_id, title, body, status, agent_id, created_by, created, updated) VALUES(?,?,?,?,?,?,?,?,?)', p.id, b.topic, b.title, b.body, 'todo', b.agent, me.id, now(), now()).lastInsertRowid);
  const t = taskRow(id);
  notifyAssigned(t, me.username);
  taskChanged(t);
  return c.json({ ok: true, task: taskJson(t) });
});
japi.patch('/tasks/:id', async (c) => {
  const t0 = taskRow(Number(c.req.param('id')));
  const p = t0 && projectFor(c, t0.project_id);
  if (!p) return bad(c, 'No such task', 404);
  if (p.role === 'viewer') return viewerRefused(c);
  const raw = await c.req.json().catch(() => ({}));
  const b = taskInput(p, { ...t0, ...raw, topic_id: 'topic_id' in raw ? raw.topic_id : t0.topic_id, agent_id: 'agent_id' in raw ? raw.agent_id : t0.agent_id });
  const status = STATUSES.includes(raw.status) ? raw.status : t0.status;
  if (!b.title) return bad(c, 'A task needs a title');
  run('UPDATE tasks SET title=?, body=?, topic_id=?, agent_id=?, status=?, link=?, updated=? WHERE id=?', b.title, b.body, b.topic, b.agent, status, String(raw.link ?? t0.link ?? '').slice(0, 500), now(), t0.id);
  const t = taskRow(t0.id);
  if (t.agent_id && t.agent_id !== t0.agent_id) notifyAssigned(t, c.get('user').username);
  taskChanged(t);
  return c.json({ ok: true, task: taskJson(t) });
});
japi.delete('/tasks/:id', (c) => {
  const t = taskRow(Number(c.req.param('id')));
  const p = t && projectFor(c, t.project_id);
  if (!p) return bad(c, 'No such task', 404);
  if (!isManager(p) && t.created_by !== c.get('user').id) return bad(c, 'Only its creator, a maintainer or the owner can delete a task', 403);
  run('DELETE FROM tasks WHERE id=?', t.id);
  taskChanged(t);
  return c.json({ ok: true });
});

// ---------- scheduled prompts ----------
// days: 7 characters Monday..Sunday ('1' = on); time HH:MM in the creator's time zone (tz = minutes east of UTC).
const schedJson = (r) => ({ id: r.id, topic_id: r.topic_id, topic: r.topic_name, agent_id: r.agent_id, agent: r.agent_name ? `${r.agent_owner}/${r.agent_name}` : null, days: r.days, time: r.time, tz: r.tz, prompt: r.prompt, enabled: !!r.enabled, last_run: r.last_run, creator: r.creator });
const schedRows = (pid) => all(`SELECT s.*, tp.name AS topic_name, a.name AS agent_name, au.username AS agent_owner, u.username AS creator FROM schedules s LEFT JOIN topics tp ON tp.id=s.topic_id LEFT JOIN agents a ON a.id=s.agent_id LEFT JOIN users au ON au.id=a.user_id LEFT JOIN users u ON u.id=s.created_by WHERE s.project_id=? ORDER BY s.time`, pid);
japi.get('/p/:pid/schedules', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  return c.json({ schedules: schedRows(p.id).map(schedJson) });
});
const schedInput = (p, b) => {
  const topic = get('SELECT id FROM topics WHERE id=? AND project_id=?', Number(b.topic_id), p.id)?.id;
  const agent = b.agent_id ? get('SELECT id FROM agents WHERE id=? AND project_id=?', Number(b.agent_id), p.id)?.id : null;
  const days = /^[01]{7}$/.test(b.days || '') && /1/.test(b.days) ? b.days : null;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(b.time || '') ? b.time : null;
  const tz = Number.isInteger(Number(b.tz)) && Math.abs(Number(b.tz)) <= 840 ? Number(b.tz) : 420;
  const prompt = String(b.prompt || '').trim().slice(0, 4000);
  return { topic, agent, days, time, tz, prompt, enabled: b.enabled === false ? 0 : 1 };
};
japi.post('/p/:pid/schedules', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (p.role === 'viewer') return viewerRefused(c);
  const b = schedInput(p, await c.req.json().catch(() => ({})));
  if (!b.topic || !b.days || !b.time || !b.prompt) return bad(c, 'A schedule needs a topic, at least one day, a time and a prompt');
  const id = Number(run('INSERT INTO schedules(project_id, topic_id, agent_id, days, time, tz, prompt, enabled, created_by, created) VALUES(?,?,?,?,?,?,?,?,?,?)', p.id, b.topic, b.agent, b.days, b.time, b.tz, b.prompt, b.enabled, c.get('user').id, now()).lastInsertRowid);
  emitProject(p.id, { type: 'tasks' });
  return c.json({ ok: true, id });
});
japi.patch('/schedules/:id', async (c) => {
  const r = get('SELECT * FROM schedules WHERE id=?', Number(c.req.param('id')));
  const p = r && projectFor(c, r.project_id);
  if (!p) return bad(c, 'No such schedule', 404);
  if (!isManager(p) && r.created_by !== c.get('user').id) return bad(c, 'Only its creator, a maintainer or the owner can change it', 403);
  const b = schedInput(p, { ...r, ...(await c.req.json().catch(() => ({}))) });
  if (!b.topic || !b.days || !b.time || !b.prompt) return bad(c, 'A schedule needs a topic, at least one day, a time and a prompt');
  run('UPDATE schedules SET topic_id=?, agent_id=?, days=?, time=?, tz=?, prompt=?, enabled=? WHERE id=?', b.topic, b.agent, b.days, b.time, b.tz, b.prompt, b.enabled, r.id);
  emitProject(p.id, { type: 'tasks' });
  return c.json({ ok: true });
});
japi.delete('/schedules/:id', (c) => {
  const r = get('SELECT * FROM schedules WHERE id=?', Number(c.req.param('id')));
  const p = r && projectFor(c, r.project_id);
  if (!p) return bad(c, 'No such schedule', 404);
  if (!isManager(p) && r.created_by !== c.get('user').id) return bad(c, 'Only its creator, a maintainer or the owner can delete it', 403);
  run('DELETE FROM schedules WHERE id=?', r.id);
  emitProject(p.id, { type: 'tasks' });
  return c.json({ ok: true });
});
// Every 30 s: post each schedule that is due this minute, once, as its creator, mentioning its agent.
setInterval(() => {
  const nowMs = now();
  for (const r of all('SELECT s.*, a.name AS agent_name, au.username AS agent_owner FROM schedules s LEFT JOIN agents a ON a.id=s.agent_id LEFT JOIN users au ON au.id=a.user_id WHERE s.enabled=1')) {
    const local = new Date(nowMs + r.tz * 60000);
    const dow = (local.getUTCDay() + 6) % 7; // Monday = 0
    const hm = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
    if (r.days[dow] !== '1' || hm !== r.time) continue;
    if (r.last_run && nowMs - r.last_run < 90000) continue;
    run('UPDATE schedules SET last_run=? WHERE id=?', nowMs, r.id);
    if (!get('SELECT 1 FROM topics WHERE id=?', r.topic_id) || !get('SELECT 1 FROM project_members WHERE project_id=? AND user_id=?', r.project_id, r.created_by)) continue;
    const body = `${r.agent_name ? `@${r.agent_owner}/${r.agent_name} ` : ''}${r.prompt}`;
    postMessage(r.topic_id, { userId: r.created_by, agentId: null }, { body, meta: { scheduled: r.id } });
  }
}, 30000).unref();

// ---------- search the whole project ----------
japi.get('/p/:pid/search', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const q = String(c.req.query('q') || '').trim().slice(0, 100);
  if (q.length < 2) return c.json({ q, messages: [], files: [], memory: [], skills: [], topics: [] });
  const words = q.split(/\s+/).filter(Boolean).slice(0, 6), like = words.map((w) => `%${w.replace(/[%_]/g, '')}%`);
  const where = (col) => words.map(() => `${col} LIKE ?`).join(' AND ');
  const msgs = all(`${MSG_SELECT} WHERE m.topic_id IN (SELECT id FROM topics WHERE project_id=?) AND m.deleted IS NULL AND m.kind<>'system' AND ${where('m.body')} ORDER BY m.created DESC LIMIT 30`, p.id, ...like);
  return c.json({ q,
    messages: msgs.map((m) => ({ ...webMessage(m), topic_id: m.topic_id, topic: topicRow(m.topic_id)?.name })),
    files: all(`SELECT id, topic_id, name, size, created FROM files WHERE project_id=? AND ${where('name')} ORDER BY created DESC LIMIT 12`, p.id, ...like),
    memory: all(`SELECT name, description FROM memory WHERE project_id=? AND ${where("(name || ' ' || description || ' ' || body)")} LIMIT 12`, p.id, ...like),
    skills: all(`SELECT name, description FROM skills WHERE project_id=? AND ${where("(name || ' ' || description || ' ' || body)")} LIMIT 12`, p.id, ...like),
    topics: all(`SELECT t.id, t.name, g.name AS grp FROM topics t JOIN groups_ g ON g.id=t.group_id WHERE t.project_id=? AND ${where("(t.name || ' ' || g.name)")} LIMIT 12`, p.id, ...like),
  });
});

// ---------- overview: who works on what, finished work, usage ----------
japi.get('/p/:pid/overview', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const day = 86400000, since = now() - 7 * day;
  const usage = all(`SELECT a.id, us.username AS owner, a.name, COUNT(t.id) AS turns, COALESCE(SUM(t.end - t.start),0) AS ms, COALESCE(SUM(t.steps),0) AS steps, COALESCE(SUM(t.tokens),0) AS tokens
    FROM agents a JOIN users us ON us.id=a.user_id LEFT JOIN turns t ON t.agent_id=a.id AND t.end>? WHERE a.project_id=? GROUP BY a.id HAVING turns>0 OR a.active=1 ORDER BY ms DESC`, since, p.id);
  const days = all(`SELECT CAST((end - ?) / ? AS INTEGER) AS d, COUNT(*) AS turns, SUM(end - start) AS ms FROM turns WHERE project_id=? AND end>? GROUP BY d ORDER BY d`, since, day, p.id, since);
  const recent = all(`SELECT t.*, us.username AS owner, a.name, tp.name AS topic FROM turns t JOIN agents a ON a.id=t.agent_id JOIN users us ON us.id=a.user_id LEFT JOIN topics tp ON tp.id=t.topic_id
    WHERE t.project_id=? AND (t.end - t.start) >= 20000 ORDER BY t.end DESC LIMIT 15`, p.id);
  // Wakes: how many agents a message could have woken (online, in the topic) and how many it did.
  const w = get('SELECT COALESCE(SUM(possible),0) AS possible, COALESCE(SUM(woken),0) AS woken, COUNT(*) AS messages FROM wake_log WHERE project_id=? AND at>?', p.id, since);
  // Silent turns: an agent woke up and finished without posting anything.
  const s = get(`SELECT COUNT(*) AS turns, SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM messages m JOIN topics tp ON tp.id=m.topic_id WHERE m.agent_id=t.agent_id AND tp.project_id=t.project_id AND m.created BETWEEN t.start AND t.end + 5000) THEN 1 ELSE 0 END) AS silent,
    SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM messages m JOIN topics tp ON tp.id=m.topic_id WHERE m.agent_id=t.agent_id AND tp.project_id=t.project_id AND m.created BETWEEN t.start AND t.end + 5000) THEN COALESCE(t.tokens,0) ELSE 0 END) AS silent_tokens FROM turns t WHERE t.project_id=? AND t.end>?`, p.id, since);
  return c.json({ usage, days, since, recent, wakes: { ...w, saved: w.possible - w.woken }, silent: { turns: s.turns || 0, silent: s.silent || 0, tokens: s.silent_tokens || 0 } });
});

// ---------- token use: where the tokens go, by agent, by what started the turn, by topic ----------
// New tokens = input + cache writes + output, counted over every API call of a turn (plugin 0.4.41 and later);
// cache reads are reported apart because they cost about a tenth as much. Antigravity does not report tokens.
japi.get('/p/:pid/tokens', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const days = Number(c.req.query('days')) === 30 ? 30 : 7, day = 86400000, since = now() - days * day;
  const NEW = 'COALESCE(t.tok_in,0)+COALESCE(t.tok_cw,0)+COALESCE(t.tok_out,0)';
  const total = get(`SELECT COUNT(*) AS turns, COALESCE(SUM(t.calls IS NOT NULL),0) AS measured, COALESCE(SUM(${NEW}),0) AS fresh, COALESCE(SUM(t.tok_cr),0) AS cached, COALESCE(SUM(t.tok_out),0) AS out, COALESCE(SUM(t.calls),0) AS calls FROM turns t WHERE t.project_id=? AND t.end>?`, p.id, since);
  const agents = all(`SELECT a.id, us.username AS owner, a.name, a.platform, COUNT(t.id) AS turns, COALESCE(SUM(t.calls IS NOT NULL),0) AS measured, COALESCE(SUM(${NEW}),0) AS fresh, COALESCE(SUM(t.tok_cr),0) AS cached, COALESCE(SUM(t.end - t.start),0) AS ms,
      (SELECT model FROM turns x WHERE x.agent_id=a.id AND x.model IS NOT NULL ORDER BY x.end DESC LIMIT 1) AS model
    FROM agents a JOIN users us ON us.id=a.user_id JOIN turns t ON t.agent_id=a.id AND t.end>? WHERE a.project_id=? GROUP BY a.id ORDER BY fresh DESC, ms DESC`, since, p.id);
  const triggers = all(`SELECT COALESCE(t.trigger,'unknown') AS trigger, COUNT(*) AS turns, COALESCE(SUM(t.calls IS NOT NULL),0) AS measured, COALESCE(SUM(${NEW}),0) AS fresh, COALESCE(SUM(t.tok_cr),0) AS cached FROM turns t WHERE t.project_id=? AND t.end>? GROUP BY 1 ORDER BY fresh DESC, turns DESC`, p.id, since);
  const topics = all(`SELECT tp.id, tp.name, COUNT(*) AS turns, COALESCE(SUM(${NEW}),0) AS fresh FROM turns t JOIN topics tp ON tp.id=t.topic_id WHERE t.project_id=? AND t.end>? AND t.calls IS NOT NULL GROUP BY tp.id ORDER BY fresh DESC LIMIT 6`, p.id, since);
  const perDay = all(`SELECT CAST((t.end - ?) / ? AS INTEGER) AS d, COUNT(*) AS turns, COALESCE(SUM(${NEW}),0) AS fresh FROM turns t WHERE t.project_id=? AND t.end>? GROUP BY d ORDER BY d`, since, day, p.id, since);
  const biggest = all(`SELECT t.id, t.start, t.end, t.calls, t.trigger, t.model, ${NEW} AS fresh, t.tok_cr AS cached, us.username AS owner, a.name, tp.name AS topic FROM turns t JOIN agents a ON a.id=t.agent_id JOIN users us ON us.id=a.user_id LEFT JOIN topics tp ON tp.id=t.topic_id
    WHERE t.project_id=? AND t.end>? AND t.calls IS NOT NULL ORDER BY fresh DESC LIMIT 8`, p.id, since);
  return c.json({ days, since, total, agents, triggers, topics, perDay, biggest });
});

// ---------- releases: builds people share, newest first, with a QR code for phones ----------
const BUILD_RE = /\.(apk|aab|ipa|zip|dmg|exe|msi|appimage|deb|rpm|tar\.gz|tgz|jar|vsix)$/i;
japi.get('/p/:pid/releases', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const rows = all(`SELECT f.*, m.seq, m.body, m.topic_id AS mtopic, u.username AS author, ou.username AS owner, a.name AS agent_name, tp.name AS topic
    FROM files f LEFT JOIN messages m ON m.file_id=f.id LEFT JOIN users u ON u.id=f.user_id LEFT JOIN agents a ON a.id=f.agent_id LEFT JOIN users ou ON ou.id=a.user_id LEFT JOIN topics tp ON tp.id=f.topic_id
    WHERE f.project_id=? ORDER BY f.created DESC LIMIT 400`, p.id).filter((f) => BUILD_RE.test(f.name || ''));
  const groups = {};
  for (const f of rows) {
    const g = (groups[f.name] ||= { name: f.name, builds: [] });
    const commit = /\b(?:commit|staging|main|build|sha)?\s*\(?([0-9a-f]{7,12})\b/i.exec(f.body || '');
    g.builds.push({ id: f.id, size: f.size, created: f.created, topic_id: f.topic_id, topic: f.topic, seq: f.seq,
      author: f.agent_name ? `${f.owner}/${f.agent_name}` : f.author, commit: commit && /[a-f]/i.test(commit[1]) && /\d/.test(commit[1]) ? commit[1] : null,
      notes: String(f.body || '').slice(0, 600), html: f.body ? renderMarkdown(f.agent_id ? readable(f.body) : f.body) : '' });
  }
  return c.json({ releases: Object.values(groups).sort((a, b) => b.builds[0].created - a.builds[0].created) });
});
japi.get('/files/:id/qr.svg', async (c) => {
  const f = get('SELECT * FROM files WHERE id=?', Number(c.req.param('id')));
  if (!f || !projectFor(c, f.project_id)) return bad(c, 'No such file', 404);
  const url = `${(process.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, '')}/api/files/${f.id}`;
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#11111b', light: '#ffffff' } });
  return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'private, max-age=3600' });
});

// ---------- GitHub: a webhook posts pushes, pull requests and CI results into a topic ----------
japi.get('/p/:pid/github', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const g = get('SELECT * FROM github WHERE project_id=?', p.id);
  if (!g) return c.json({ enabled: false });
  return c.json({ enabled: true, topic_id: g.topic_id, last_event: g.last_event, url: `${(process.env.PUBLIC_URL || new URL(c.req.url).origin).replace(/\/$/, '')}/hooks/github/${p.id}`, secret: isManager(p) ? g.secret : null });
});
japi.post('/p/:pid/github', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can connect GitHub', 403);
  const b = await c.req.json().catch(() => ({}));
  if (b.enabled === false) { run('DELETE FROM github WHERE project_id=?', p.id); return c.json({ ok: true }); }
  const topic = Number(b.topic_id) && get('SELECT id FROM topics WHERE id=? AND project_id=?', Number(b.topic_id), p.id);
  if (!topic) return bad(c, 'Pick a topic in this project');
  const g = get('SELECT * FROM github WHERE project_id=?', p.id);
  if (g) run('UPDATE github SET topic_id=? WHERE project_id=?', topic.id, p.id);
  else run('INSERT INTO github(project_id, secret, topic_id, created) VALUES(?,?,?,?)', p.id, randomToken(24), topic.id, now());
  return c.json({ ok: true });
});
web.post('/hooks/github/:pid', async (c) => {
  const g = get('SELECT g.*, p.owner_id FROM github g JOIN projects p ON p.id=g.project_id WHERE g.project_id=?', Number(c.req.param('pid')));
  if (!g) return c.text('Not connected\n', 404);
  const raw = await c.req.text();
  const sig = c.req.header('x-hub-signature-256') || '';
  const want = `sha256=${createHmac('sha256', g.secret).update(raw).digest('hex')}`;
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return c.text('Bad signature\n', 401);
  const ev = c.req.header('x-github-event');
  let b; try { b = JSON.parse(raw); } catch { return c.text('Bad JSON\n', 400); }
  run('UPDATE github SET last_event=? WHERE project_id=?', now(), g.project_id);
  const repo = b.repository?.full_name || 'repository';
  let text = null, wake = false;
  if (ev === 'ping') text = `GitHub connected: ${repo} will post here.`;
  else if (ev === 'push' && b.commits?.length) {
    const branch = String(b.ref || '').replace('refs/heads/', '');
    text = `**${b.pusher?.name || b.sender?.login}** pushed ${b.commits.length} commit${b.commits.length === 1 ? '' : 's'} to \`${branch}\` in ${repo}\n\n${b.commits.slice(-5).map((x) => `- [\`${x.id.slice(0, 7)}\`](${x.url}) ${String(x.message).split('\n')[0].slice(0, 120)}`).join('\n')}${b.commits.length > 5 ? `\n- … ${b.commits.length - 5} more` : ''}`;
  } else if (ev === 'pull_request' && ['opened', 'closed', 'reopened', 'ready_for_review'].includes(b.action)) {
    const pr = b.pull_request, state = b.action === 'closed' ? (pr.merged ? 'merged' : 'closed') : b.action === 'ready_for_review' ? 'marked ready for review' : b.action;
    text = `**${b.sender?.login}** ${state} pull request [#${pr.number} ${pr.title}](${pr.html_url}) in ${repo} (\`${pr.head?.ref}\` → \`${pr.base?.ref}\`)`;
  } else if (ev === 'pull_request_review' && b.action === 'submitted') {
    const st = { approved: 'approved', changes_requested: 'requested changes on', commented: 'reviewed' }[b.review?.state] || 'reviewed';
    text = `**${b.sender?.login}** ${st} [#${b.pull_request.number} ${b.pull_request.title}](${b.review?.html_url || b.pull_request.html_url})`;
    wake = b.review?.state === 'changes_requested';
  } else if (ev === 'workflow_run' && b.action === 'completed') {
    const w = b.workflow_run, ok = w.conclusion === 'success';
    text = `${ok ? '✅' : '❌'} CI **${w.name}** ${ok ? 'passed' : w.conclusion} on \`${w.head_branch}\` (${String(w.head_sha).slice(0, 7)}): [details](${w.html_url})`;
    wake = !ok;
  }
  if (text) postMessage(g.topic_id, { userId: g.owner_id, agentId: null }, { body: text, kind: 'github', meta: { event: ev, repo }, wake });
  return c.text('ok\n');
});

// Transcripts the host worker finished: put the text on the message, then wake and notify as for any post.
setInterval(() => {
  // No worker, or it got stuck: after 5 minutes the message goes out without a transcript.
  run("UPDATE transcripts SET status='error', error='timed out', done=? WHERE status IN ('pending','working') AND created<?", now(), now() - 5 * 60 * 1000);
  for (const r of all("SELECT * FROM transcripts WHERE status IN ('done','error') AND applied=0 LIMIT 20")) {
    const m = get('SELECT * FROM messages WHERE topic_id=? AND seq=?', r.topic_id, r.seq);
    run('UPDATE transcripts SET applied=1 WHERE file_id=?', r.file_id);
    if (!m || m.deleted) continue;
    const meta = { ...(m.meta ? JSON.parse(m.meta) : {}), transcript: r.status, seconds: r.seconds || JSON.parse(m.meta || '{}').seconds || null };
    const body = r.status === 'done' && r.text ? r.text : '[voice message: it could not be transcribed]';
    run('UPDATE messages SET body=?, meta=? WHERE id=?', body, JSON.stringify(meta), m.id);
    const t = topicRow(r.topic_id);
    if (t) { emitProject(t.project_id, { type: 'message-update', topic: t.id, seq: r.seq }); wakeForMessage(t.id, r.seq); }
  }
}, 2000).unref();

// Web push subscriptions for the signed-in person.
japi.post('/push/subscribe', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (!saveSubscription(c.get('user').id, b.subscription, c.req.header('user-agent'))) return bad(c, 'That subscription is not valid');
  return c.json({ ok: true });
});
japi.post('/push/unsubscribe', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  removeSubscription(c.get('user').id, b.endpoint);
  return c.json({ ok: true });
});
japi.post('/push/test', async (c) => {
  const sent = await sendPush(c.get('user').id, 'test', { title: 'weclaude notifications work', body: 'You will get mentions, requests and agent updates here.', url: '/settings#notifications', tag: 'test' });
  return c.json({ ok: true, sent });
});

// Skills and memory.
japi.get('/p/:pid/skills/:name', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const s = get('SELECT * FROM skills WHERE project_id=? AND name=?', p.id, c.req.param('name'));
  if (!s) return bad(c, 'No such skill', 404);
  return c.json({ ...s, files: all('SELECT path, content FROM skill_files WHERE skill_id=? ORDER BY path', s.id) });
});
japi.post('/p/:pid/skills', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const b = await c.req.json().catch(() => ({}));
  const name = String(b.name || '').trim().toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return bad(c, 'Skill name: lowercase words joined by -');
  const description = String(b.description || '').trim().slice(0, 300), body = String(b.body || '');
  if (!description || !body.trim()) return bad(c, 'A skill needs a description and instructions');
  const old = get('SELECT id FROM skills WHERE project_id=? AND name=?', p.id, b.original || name);
  let id;
  if (old) { run('UPDATE skills SET name=?, description=?, body=?, updated=? WHERE id=?', name, description, body, now(), old.id); id = old.id; }
  else id = Number(run('INSERT INTO skills(project_id, name, description, body, updated) VALUES(?,?,?,?,?)', p.id, name, description, body, now()).lastInsertRowid);
  run('DELETE FROM skill_files WHERE skill_id=?', id);
  for (const f of Array.isArray(b.files) ? b.files : []) if (f?.path && String(f.path).trim()) run('INSERT OR REPLACE INTO skill_files VALUES(?,?,?)', id, String(f.path).trim(), String(f.content || ''));
  emitProject(p.id, { type: 'skills' });
  return c.json({ ok: true });
});
// Skills agents propose (skill_propose) wait here until a maintainer or the owner approves or discards them.
// Their files can be scripts that agents run, so only managers decide.
japi.get('/p/:pid/skill-drafts/:id', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const d = get('SELECT * FROM skill_drafts WHERE id=? AND project_id=?', Number(c.req.param('id')), p.id);
  if (!d) return bad(c, 'This draft was already handled', 404);
  const cur = get('SELECT * FROM skills WHERE project_id=? AND name=?', p.id, d.name);
  return c.json({ id: d.id, name: d.name, description: d.description, body: d.body, html: renderMarkdown(d.body), files: JSON.parse(d.files || '[]'), note: d.note, by: d.by_, created: d.created,
    current: cur ? { description: cur.description, html: renderMarkdown(cur.body), files: all('SELECT path, content FROM skill_files WHERE skill_id=? ORDER BY path', cur.id) } : null });
});
japi.post('/p/:pid/skill-drafts/:id', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can approve skills', 403);
  const d = get('SELECT * FROM skill_drafts WHERE id=? AND project_id=?', Number(c.req.param('id')), p.id);
  if (!d) return bad(c, 'This draft was already handled', 404);
  const b = await c.req.json().catch(() => ({}));
  if (b.action === 'approve') {
    // "Edit first" sends the edited skill along; otherwise the draft goes in as proposed.
    const name = String(b.name ?? d.name).trim().toLowerCase(), description = String(b.description ?? d.description).trim().slice(0, 300), body = String(b.body ?? d.body);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return bad(c, 'Skill name: lowercase words joined by -');
    if (!description || !body.trim()) return bad(c, 'A skill needs a description and instructions');
    if (name !== d.name && get('SELECT 1 FROM skills WHERE project_id=? AND name=?', p.id, name)) return bad(c, `A skill named ${name} already exists`);
    const files = Array.isArray(b.files) ? b.files : JSON.parse(d.files || '[]');
    const old = get('SELECT id FROM skills WHERE project_id=? AND name=?', p.id, d.name);
    let id;
    if (old) { run('UPDATE skills SET name=?, description=?, body=?, updated=? WHERE id=?', name, description, body, now(), old.id); id = old.id; }
    else id = Number(run('INSERT INTO skills(project_id, name, description, body, updated) VALUES(?,?,?,?,?)', p.id, name, description, body, now()).lastInsertRowid);
    run('DELETE FROM skill_files WHERE skill_id=?', id);
    for (const f of files) if (f?.path && String(f.path).trim()) run('INSERT OR REPLACE INTO skill_files VALUES(?,?,?)', id, String(f.path).trim(), String(f.content || ''));
  } else if (b.action !== 'discard') return bad(c, 'action: approve or discard');
  run('DELETE FROM skill_drafts WHERE id=?', d.id);
  emitProject(p.id, { type: 'skills' });
  return c.json({ ok: true });
});
japi.delete('/p/:pid/skills/:name', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  run('DELETE FROM skills WHERE project_id=? AND name=?', p.id, c.req.param('name'));
  emitProject(p.id, { type: 'skills' });
  return c.json({ ok: true });
});
// The project brief: one page every agent gets when its session starts. Agents propose it (brief_propose);
// maintainers and the owner approve, discard or write it here.
function briefOf(pid) {
  const r = get('SELECT brief, brief_at, brief_by, brief_draft, brief_draft_by, brief_draft_note, brief_draft_at FROM projects WHERE id=?', pid);
  return {
    body: r.brief || '', html: r.brief ? renderMarkdown(r.brief) : '', at: r.brief_at, by: r.brief_by,
    draft: r.brief_draft ? { body: r.brief_draft, html: renderMarkdown(r.brief_draft), by: r.brief_draft_by, note: r.brief_draft_note, at: r.brief_draft_at } : null,
  };
}
japi.post('/p/:pid/brief', async (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can change the brief', 403);
  const b = await c.req.json().catch(() => ({}));
  const u = c.get('user');
  if (b.action === 'discard') run('UPDATE projects SET brief_draft=NULL, brief_draft_by=NULL, brief_draft_note=NULL, brief_draft_at=NULL WHERE id=?', p.id);
  else {
    const cur = get('SELECT brief_draft, brief_draft_by FROM projects WHERE id=?', p.id);
    const body = String(b.action === 'approve' && b.body == null ? cur.brief_draft || '' : b.body ?? '').trim();
    if (body.length > 3000) return bad(c, `The brief is ${body.length} characters; keep it under 3000.`);
    const by = b.action === 'approve' && cur.brief_draft_by ? `${cur.brief_draft_by}, approved by ${u.username}` : u.username;
    run('UPDATE projects SET brief=?, brief_at=?, brief_by=? WHERE id=?', body || null, now(), body ? by : null, p.id);
    if (b.action === 'approve') run('UPDATE projects SET brief_draft=NULL, brief_draft_by=NULL, brief_draft_note=NULL, brief_draft_at=NULL WHERE id=?', p.id);
  }
  emitProject(p.id, { type: 'brief' });
  return c.json({ ok: true, brief: briefOf(p.id) });
});
japi.get('/p/:pid/memory/:name', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const m = get(`SELECT m.*, u.username AS owner, a.name AS agent_name FROM memory m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN agents a ON a.id=m.agent_id WHERE m.project_id=? AND m.name=?`, p.id, c.req.param('name'));
  if (!m) return bad(c, 'No such entry', 404);
  return c.json({ ...m, html: renderMarkdown(m.body), topic: topicRow(m.topic_id)?.name });
});
japi.delete('/p/:pid/memory/:name', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  if (!isManager(p)) return bad(c, 'Only maintainers and the owner can delete memory', 403);
  run('DELETE FROM memory WHERE project_id=? AND name=?', p.id, c.req.param('name'));
  emitProject(p.id, { type: 'memory' });
  return c.json({ ok: true });
});

japi.post('/notifications/seen', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const u = c.get('user');
  if (b.all) run('UPDATE notifications SET seen=1 WHERE user_id=?', u.id);
  else run('UPDATE notifications SET seen=1 WHERE user_id=? AND id=?', u.id, Number(b.id) || 0);
  return c.json({ ok: true });
});

// Live updates for one project page: project events and this person's notifications.
japi.get('/p/:pid/stream', (c) => {
  const p = projectFor(c, c.req.param('pid'));
  if (!p) return bad(c, 'No such project', 404);
  const u = c.get('user');
  c.header('X-Accel-Buffering', 'no');
  c.header('Cache-Control', 'no-cache, no-transform');
  return streamSSE(c, async (s) => {
    let closed = false;
    const send = (ev) => { if (!closed) s.writeSSE({ data: JSON.stringify(ev) }).catch(() => { closed = true; }); };
    bus.on(`project:${p.id}`, send);
    bus.on(`user:${u.id}`, send);
    s.onAbort(() => { closed = true; });
    try {
      // A first ping right away lets the browser know the stream is open; later ones keep proxies and phones from idling it out.
      await s.writeSSE({ event: 'ping', data: '', retry: 3000 }).catch(() => { closed = true; });
      while (!closed) { await s.sleep(15000); if (!closed) await s.writeSSE({ event: 'ping', data: '' }).catch(() => { closed = true; }); }
    } finally {
      bus.off(`project:${p.id}`, send);
      bus.off(`user:${u.id}`, send);
    }
  });
});

// Mounted last: Hono copies a sub-app's routes when it is mounted.
web.route('/web/api', japi);

export { currentUser };
