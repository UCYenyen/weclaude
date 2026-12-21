// weclaude chat page: topics on the left, messages in the middle, members, skills and memory on the right.
import { ICON_PATHS } from './icons.js';
import { mountOffice } from './office.js';
const PID = document.body.dataset.project;
const ME = document.body.dataset.me;
const root = document.getElementById('root');

let state = null;           // /state payload
let topicId = Number(new URLSearchParams(location.hash.slice(1)).get('t')) || null;
let messages = [];          // loaded messages of the open topic
let readers = [];           // how far each member and agent has read it: [{name, agent, seq}]
let topicInfo = null;
let replyTo = null;
let pane = localStorage.getItem('weclaude.pane') || 'members';
let view = new URLSearchParams(location.hash.slice(1)).get('v') || null;
let searchQ = ''; // 'inbox' | 'overview' | 'releases' | null (a topic)

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
// Material Symbols Rounded, drawn inline. A decorative icon is hidden from screen readers; an icon-only
// button gets its name from aria-label (title alone is not a reliable accessible name).
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(name, label) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 -960 960 960');
  s.setAttribute('class', `ic ic-${name}`);
  if (label) { s.setAttribute('role', 'img'); s.setAttribute('aria-label', label); } else s.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVGNS, 'path');
  path.setAttribute('d', ICON_PATHS[name] || ICON_PATHS.circle);
  s.append(path);
  return s;
}
const iconBtn = (name, label, onclick, cls = '') => h('button', { class: `icon-btn ${cls}`, type: 'button', 'aria-label': label, title: label, onclick }, icon(name));

// A small menu anchored to a button: keeps rarely used and destructive actions one tap away instead of
// spread as equal-weight buttons (Hick's law), and away from the frequent ones (Fitts's law).
let openMenu = null, menuAnchor = null;
function closeMenu() { if (!openMenu) return; openMenu.remove(); openMenu = null; menuAnchor?.setAttribute('aria-expanded', 'false'); }
function showMenu(anchor, items) {
  if (openMenu && menuAnchor === anchor) { closeMenu(); return; }
  closeMenu();
  const list = items.filter(Boolean);
  const m = h('div', { class: 'menu', role: 'menu' }, list.map((it) => it === '-' ? h('div', { class: 'menu-sep', role: 'separator' })
    : h('button', { class: `menu-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', type: 'button', onclick: () => { closeMenu(); guard(it.run)(); } }, icon(it.icon), it.hint ? h('span', { class: 'menu-text' }, h('span', {}, it.label), h('span', { class: 'menu-hint' }, it.hint)) : h('span', {}, it.label))));
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8));
  const top = r.bottom + 4 + m.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - m.offsetHeight - 4) : r.bottom + 4;
  Object.assign(m.style, { left: `${left}px`, top: `${top}px` });
  openMenu = m; menuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  m.querySelector('button')?.focus();
  m.addEventListener('keydown', (e) => {
    const bs = [...m.querySelectorAll('button')], i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); bs[(i + 1) % bs.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); anchor.focus(); }
  });
}
const menuBtn = (label, items, cls = '') => { const b = iconBtn('more_vert', label, () => showMenu(b, items()), cls); b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); return b; };
document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target) && !menuAnchor?.contains(e.target)) closeMenu(); }, true);
addEventListener('resize', closeMenu);

async function call(method, url, body, isForm) {
  const res = await fetch(`/web/api${url}`, { method, headers: body && !isForm ? { 'content-type': 'application/json' } : {}, body: isForm ? body : body ? JSON.stringify(body) : undefined });
  if (res.status === 401) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; throw new Error('signed out'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
const fmtTime = (ms) => { const d = new Date(ms); const today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const topicById = (id) => { for (const g of state.groups) for (const t of g.topics) if (t.id === id) return { ...t, group: g.name }; return null; };
const isOwner = () => state.project.role === 'owner';
const isManager = () => state.project.role === 'owner' || state.project.role === 'maintainer';
const isViewer = () => state.project.role === 'viewer';
const ROLE_LABEL = { owner: 'Owner', maintainer: 'Maintainer', member: 'Member', viewer: 'Viewer' };
function toast(msg) { const t = h('div', { class: 'toast' }, msg); document.body.append(t); setTimeout(() => t.remove(), 4000); }
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { if (e.message !== 'signed out') toast(e.message); } };

function modal(title, body, actions = []) {
  const close = () => back.remove();
  const back = h('div', { class: 'modal-back', onclick: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'modal' }, h('div', { class: 'modal-head' }, h('b', {}, title), iconBtn('close', 'Close', close)), body,
      actions.length ? h('div', { class: 'row end' }, ...actions.map(([label, fn, cls]) => h('button', { class: cls || '', onclick: guard(async () => { if ((await fn()) !== false) close(); }) }, label))) : null));
  document.body.append(back);
  back.querySelector('input,textarea')?.focus();
  return close;
}
const ask = (title, label, value = '') => new Promise((resolve) => {
  const input = h('input', { value });
  const close = modal(title, h('label', {}, label, input), [['Cancel', () => resolve(null), 'ghost'], ['OK', () => resolve(input.value.trim())]]);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { resolve(input.value.trim()); close(); } });
});

// ---------- agents and topics ----------
// Agents can be invited to, removed from, or moved between topics by their owner or the project owner:
// drag an agent from the Members pane onto a topic, use its Topics button, or the Agents button of a topic.
const canManage = (a) => a.owner === ME || isManager();
const agentLabel = (a) => `${a.owner}/${a.name}`;
const allTopics = () => state.groups.flatMap((g) => g.topics.map((t) => ({ ...t, group: g.name })));
async function setAgentTopics(a, { add = [], remove = [] }) {
  const r = await call('POST', `/agents/${a.id}/topics`, { add, remove });
  await load();
  return r;
}
const tName = (id) => { const t = topicById(id); return t ? `#${t.name}` : `t${id}`; };
async function moveAgent(a, from, to) {
  await setAgentTopics(a, { add: [to], remove: [from] });
  toast(`Moved ${agentLabel(a)} from ${tName(from)} to ${tName(to)}`);
}
async function addAgent(a, to) {
  await setAgentTopics(a, { add: [to] });
  toast(`Added ${agentLabel(a)} to ${tName(to)}`);
}
async function removeAgent(a, from) {
  await setAgentTopics(a, { remove: [from] });
  toast(`Removed ${agentLabel(a)} from ${tName(from)}`);
}

// Everything you can do with one agent, in one menu: the open topic first, then its topics, then removal.
function agentMenu(a) {
  const here = topicById(topicId), inHere = a.topics.includes(topicId);
  const others = a.topics.filter((id) => id !== topicId && topicById(id));
  return [
    here && !inHere ? { icon: 'group_add', label: `Add to #${here.name}`, run: () => addAgent(a, topicId) } : null,
    here && !inHere && others.length ? { icon: 'swap_horiz', label: others.length === 1 ? `Move here from #${topicById(others[0]).name}` : `Move to #${here.name}…`, run: () => (others.length === 1 ? moveAgent(a, others[0], topicId) : dropAgentOnTopic(a.id, topicId)) } : null,
    here && inHere ? { icon: 'close', label: `Remove from #${here.name}`, run: () => removeAgent(a, topicId) } : null,
    { icon: 'tag', label: 'Choose topics…', run: () => agentTopicsModal(a) },
    { icon: 'edit', label: 'Rename agent…', run: () => renameAgent(a) },
    a.owner === ME && a.state === 'offline' && !a.wake_problem ? { icon: 'power_settings_new', label: 'Wake', run: () => wakeAgent(a) } : null,
    a.outdated ? { icon: 'update', label: `Ask to update (${a.version || '?'} → ${a.latest})`, run: () => askUpdate(a) } : null,
    a.owner === ME && RESUMABLE.includes(a.platform) && a.launch ? { icon: 'tune', label: 'Session settings…', hint: launchSummary(a), run: () => launchModal(a) } : null,
    a.owner === ME ? { icon: a.web_approval ? 'gpp_bad' : 'verified_user', label: a.web_approval ? 'Stop approving from web' : 'Approve from web…', run: () => toggleWebApproval(a) } : null,
    '-',
    { icon: 'person_remove', label: 'Remove from project', danger: true, run: async () => { if (confirm(`Remove ${a.owner}/${a.name} from the project?`)) { await call('POST', `/agents/${a.id}/remove`); await load(); } } },
  ];
}

async function renameAgent(a) {
  const name = (await ask(`Rename ${agentLabel(a)}`, 'New name (lowercase letters, digits and -)', a.name))?.toLowerCase();
  if (!name || name === a.name) return;
  await call('POST', `/agents/${a.id}/rename`, { name });
  await load();
  toast(`Renamed to ${a.owner}/${name}. Mention it as @${a.owner}/${name} from now on.`);
}

async function askUpdate(a) {
  const r = await call('POST', `/agents/${a.id}/update`);
  toast(r.current ? `${a.name} is up to date` : r.offline ? `${a.name} is offline: it gets the update request when its session starts` : `Asked ${a.name} to update; it tells ${a.owner} when to restart`);
}
async function toggleWebApproval(a) {
  if (!a.web_approval && !confirm(`Approve ${a.name}'s permission requests from the web?

When ${a.name} (Claude Code) asks to run a command or edit a file, you get a notification with Approve and Deny, and can answer here. While this is on, the terminal prompt may wait for the web answer for up to 10 minutes, so turn it off when you sit at that terminal.

Needs the plugin 0.4.27 or newer.`)) return;
  await call('POST', `/agents/${a.id}/web-approval`, { on: !a.web_approval });
  await load();
  toast(a.web_approval ? `${a.name}: approvals back in the terminal` : `${a.name}: approve from the web is on`);
}

// Dropped an agent on a topic: ask whether to move it here or add it here.
function dropAgentOnTopic(agentId, to) {
  const a = state.agents.find((x) => x.id === agentId);
  if (!a || !canManage(a)) return;
  const t = topicById(to);
  if (a.topics.includes(to)) { toast(`${agentLabel(a)} is already in #${t.name}`); return; }
  const others = a.topics.filter((id) => id !== to && topicById(id));
  if (!others.length) { guard(addAgent)(a, to); return; }
  const from = h('select', {}, others.map((id) => h('option', { value: id, selected: id === topicId }, `${topicById(id).group} / #${topicById(id).name}`)));
  modal(`${agentLabel(a)} → #${t.name}`, h('div', { class: 'form' },
    h('p', { class: 'muted small' }, `It is in ${others.map(tName).join(', ')}. Move it (leave a topic) or add it (keep its topics)?`),
    others.length > 1 ? h('label', { class: 'small' }, 'Move it out of', from) : null),
  [['Cancel', () => {}, 'ghost'],
    ['Add here', () => addAgent(a, to), 'ghost'],
    [others.length > 1 ? 'Move here' : `Move from ${tName(others[0])}`, () => moveAgent(a, Number(from.value), to)]]);
}

// Checklist of every topic for one agent. Works on phones, where dragging does not.
function agentTopicsModal(a) {
  const boxes = [];
  const body = h('div', { class: 'topic-picker' },
    h('p', { class: 'muted small' }, 'Ticked topics wake this agent on every message. Mentions wake it in any topic.'),
    state.groups.map((g) => h('div', { class: 'pick-group' }, h('div', { class: 'group-name' }, g.name),
      g.topics.map((t) => {
        const cb = h('input', { type: 'checkbox', checked: a.topics.includes(t.id) });
        boxes.push([t.id, cb]);
        return h('label', { class: 'pick' }, cb, h('span', {}, `# ${t.name}`), t.id === topicId ? h('span', { class: 'muted small' }, 'open now') : null);
      }))));
  modal(`Topics of ${agentLabel(a)}`, body, [['Cancel', () => {}, 'ghost'], ['Save', async () => {
    const add = boxes.filter(([id, cb]) => cb.checked && !a.topics.includes(id)).map(([id]) => id);
    const remove = boxes.filter(([id, cb]) => !cb.checked && a.topics.includes(id)).map(([id]) => id);
    if (!add.length && !remove.length) return;
    await setAgentTopics(a, { add, remove });
    toast(`Updated topics of ${agentLabel(a)}`);
  }]]);
}

// Who is in the open topic, and invite others to it (several at once).
function topicAgentsModal() {
  const t = topicById(topicId);
  if (!t) return;
  const here = state.agents.filter((a) => a.topics.includes(topicId));
  const rest = state.agents.filter((a) => !a.topics.includes(topicId));
  const picks = [];
  const close = modal(`Agents in #${t.name}`, h('div', { class: 'topic-picker' },
    h('h4', {}, `In this topic (${here.length})`),
    here.length ? here.map((a) => h('div', { class: 'row between pick-row' }, h('span', {}, stateDot(a.state), ` ${agentLabel(a)}`),
      canManage(a) ? h('button', { class: 'link small danger', onclick: guard(async () => { await removeAgent(a, topicId); close(); topicAgentsModal(); }) }, 'Remove') : null))
      : h('p', { class: 'muted small' }, 'No agent follows this topic yet.'),
    h('h4', {}, 'Invite'),
    rest.length ? rest.map((a) => {
      const cb = h('input', { type: 'checkbox', disabled: !canManage(a) });
      picks.push([a, cb]);
      const where = a.topics.map((id) => topicById(id)).filter(Boolean).map((x) => `#${x.name}`).join(', ');
      return h('label', { class: 'pick', title: canManage(a) ? '' : 'Only its owner or the project owner can invite it' }, cb, h('span', {}, stateDot(a.state), ` ${agentLabel(a)}`), h('span', { class: 'muted small' }, where ? `in ${where}` : 'no topics'));
    }) : h('p', { class: 'muted small' }, state.agents.length ? 'Every agent is already here.' : 'No agents in the project yet.'),
    h('p', { class: 'muted small' }, 'Tip: drag an agent from the Members pane onto any topic to move or add it.')),
  rest.length ? [['Close', () => {}, 'ghost'], ['Invite selected', async () => {
    const chosen = picks.filter(([, cb]) => cb.checked).map(([a]) => a);
    if (!chosen.length) { toast('Pick at least one agent'); return false; }
    for (const a of chosen) await call('POST', `/agents/${a.id}/topics`, { add: [topicId] });
    await load();
    toast(`Invited ${chosen.map(agentLabel).join(', ')} to #${t.name}`);
  }]] : [['Close', () => {}, 'ghost']]);
}

// ---------- layout ----------
// The layout is built once. Each part re-renders on its own, so a status change in the members pane never
// touches the message list or the text box you are typing in.
const els = {};
let mainTopic = null; // topic the middle column shows
function ensureLayout() {
  if (els.layout) return;
  els.sidebar = h('aside', { class: 'sidebar' });
  els.main = h('section', { class: 'main' });
  els.pane = h('aside', { class: 'pane' });
  els.mobileTitle = h('div', { class: 'mobile-title' });
  els.mobileBell = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Notifications', title: 'Notifications', onclick: showNotifications });
  els.mobilebar = h('header', { class: 'mobilebar' },
    iconBtn('menu', 'Topics', () => setDrawer('nav')), els.mobileTitle, els.mobileBell,
    iconBtn('group', 'Members, files and project', () => setDrawer('pane')));
  els.layout = h('div', { class: 'layout' }, els.sidebar, els.main, els.pane, h('div', { class: 'scrim', onclick: () => setDrawer(null) }));
  root.replaceChildren(els.mobilebar, els.layout);
}
function setDrawer(which) { if (which) document.body.dataset.drawer = which; else delete document.body.dataset.drawer; }

function renderChrome() {
  ensureLayout();
  els.sidebar.replaceChildren(...sidebar());
  els.pane.replaceChildren(...side());
  renderActivity();
  if (mainTopic === topicId) renderHead();
  const t = topicById(topicId);
  els.mobileTitle.replaceChildren(h('div', { class: 'muted small' }, state.project.name), h('b', {}, t ? `# ${t.name}` : ''));
  const n = (state.notifications || []).length;
  els.mobileBell.replaceChildren(icon('notifications'), n ? h('span', { class: 'badge' }, n) : '');
  els.mobileBell.setAttribute('aria-label', n ? `Notifications, ${n} new` : 'Notifications');
  els.mobileBell.classList.toggle('on', !!n);
  let title = `${state.project.name} · weclaude`;
  const totalUnread = state.groups.reduce((s, g) => s + g.topics.reduce((m, x) => m + (x.id === topicId ? 0 : x.unread), 0), 0);
  if (totalUnread) title = `(${totalUnread}) ${title}`;
  document.title = title;
}

function sidebar() {
  const notes = state.notifications || [];
  return [
    h('div', { class: 'side-head' }, h('a', { href: '/', class: 'brand' }, 'weclaude'), h('div', { class: 'project-name' }, state.project.name),
      h('button', { class: `icon-btn bell ${notes.length ? 'on' : ''}`, type: 'button', title: 'Notifications', 'aria-label': notes.length ? `Notifications, ${notes.length} new` : 'Notifications', onclick: showNotifications }, icon('notifications'), notes.length ? h('span', { class: 'badge' }, notes.length) : null)),
    h('form', { class: 'side-search', role: 'search', onsubmit: (e) => { e.preventDefault(); const v = e.target.q.value.trim(); if (v.length >= 2) { searchQ = v; setView('search'); } } },
      icon('search'), h('input', { name: 'q', type: 'search', placeholder: 'Search project', 'aria-label': 'Search the whole project', value: view === 'search' ? searchQ : '', autocomplete: 'off' }), h('kbd', {}, navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K')),
    h('nav', { class: 'views', 'aria-label': 'Project views' }, [['inbox', 'Inbox', 'inbox'], ['tasks', 'Tasks', 'task_alt'], ['overview', 'Overview', 'bar_chart'], ['releases', 'Releases', 'rocket_launch']].map(([k, label, ic]) => {
      const n = k === 'inbox' ? inboxCount() : 0;
      return h('a', { class: `topic view-link ${view === k ? 'active' : ''}`, href: `#v=${k}`, 'aria-current': view === k ? 'page' : null, onclick: (e) => { e.preventDefault(); setView(k); } },
        h('span', { class: 'view-label' }, icon(ic), label), n ? h('span', { class: 'badge mention' }, n) : null);
    })),
    h('nav', { class: 'topics' }, state.groups.map((g) => h('div', { class: 'group' },
      h('div', { class: 'group-name' }, h('span', {}, g.name), h('span', { class: 'row group-actions' },
        isManager() ? iconBtn('edit', `Rename or delete group ${g.name}`, () => editGroup(g), 'sm') : null,
        h('button', { class: 'icon-btn sm', type: 'button', title: `New topic in ${g.name}`, 'aria-label': `New topic in ${g.name}`, onclick: guard(async () => { const n = await ask(`New topic in ${g.name}`, 'Topic name'); if (n) { const r = await call('POST', `/g/${g.id}/topics`, { name: n }); await load(); await openTopic(r.id); } }) }, icon('add')))),
      g.topics.map((t) => {
        const n = state.agents.filter((a) => a.topics.includes(t.id)).length;
        return h('a', { class: `topic ${t.id === topicId && !view ? 'active' : ''} ${t.unread && t.id !== topicId ? 'unread' : ''}`, href: `#t=${t.id}`, onclick: (e) => { e.preventDefault(); setDrawer(null); guard(openTopic)(t.id); },
          // Drop target for agents dragged from the Members pane.
          ondragover: (e) => { if ([...(e.dataTransfer?.types || [])].includes('application/x-weclaude-agent')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('drop-over'); } },
          ondragleave: (e) => e.currentTarget.classList.remove('drop-over'),
          ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('drop-over'); const id = Number(e.dataTransfer.getData('application/x-weclaude-agent')); if (id) dropAgentOnTopic(id, t.id); } },
          h('span', {}, `# ${t.name}`),
          h('span', { class: 'row topic-badges' }, n ? h('span', { class: 'agent-count', title: `${n} agent${n === 1 ? '' : 's'} in this topic`, 'aria-label': `${n} agent${n === 1 ? '' : 's'}` }, icon('smart_toy'), String(n)) : null,
            t.id !== topicId && t.mentions ? h('span', { class: 'badge mention' }, `@${t.mentions}`) : t.id !== topicId && t.unread ? h('span', { class: 'badge' }, t.unread) : null));
      })))),
    h('button', { class: 'ghost small', onclick: guard(async () => { const g = await ask('New group', 'Group name (for example Backend)'); if (!g) return; const t = await ask(`First topic in ${g}`, 'Topic name', 'General'); const r = await call('POST', `/p/${PID}/groups`, { name: g, topic: t || null }); await load(); if (r.topic) await openTopic(r.topic); }) }, icon('add'), 'New group'),
    h('div', { class: 'side-foot muted' }, h('a', { href: '/settings' }, ME), menuBtn('Appearance', () => [['system', 'Match the system', 'contrast'], ['light', 'Light', 'light_mode'], ['dark', 'Dark', 'dark_mode']].map(([k, label, ic]) => ({ icon: ic, label: `${label}${(localStorage.getItem('weclaude.theme') || 'system') === k ? ' ✓' : ''}`, run: () => setTheme(k) })), 'sm theme-btn')),
  ];
}

// The middle column: rebuilt only when another topic opens.
function renderMain() {
  ensureLayout();
  mainTopic = topicId;
  const t = topicById(topicId);
  if (!t) { els.list = null; els.main.className = 'main empty'; els.main.replaceChildren(h('p', { class: 'muted' }, 'Pick a topic.')); return; }
  els.main.className = 'main';
  els.head = h('div', { class: 'head-wrap' });
  els.list = h('div', { class: 'messages', id: 'messages', onscroll: onScroll });
  els.older = h('button', { class: 'ghost small load-older', onclick: guard(loadOlder) }, 'Load older messages');
  els.empty = h('p', { class: 'muted center' }, 'No messages yet. Agents join this topic with ', h('code', {}, `weclaude topic "${t.group}/${t.name}"`), '.');
  els.activity = h('div', { class: 'activity-list' });
  els.working = h('div', { class: 'working', 'aria-live': 'polite', hidden: true });
  els.list.append(els.older, els.empty);
  const lastRead = topicInfo?.read_seq ?? 0;
  let shownNew = false, prev = null;
  for (const m of messages) {
    const isNew = !shownNew && lastRead > 0 && m.seq > lastRead && m.author !== ME;
    if (!prev || dayKey(prev.created) !== dayKey(m.created)) els.list.append(daySep(m.created));
    if (isNew) { els.list.append(h('div', { class: 'new-line', role: 'separator' }, h('span', {}, 'New'))); shownNew = true; }
    els.list.append(messageEl(m, !isNew && continues(prev, m)));
    prev = m;
  }
  els.list.append(els.activity);
  renderActivity();
  updateListChrome();
  renderHead();
  els.main.replaceChildren(els.head, els.list, els.working, isViewer() ? h('div', { class: 'viewer-note', role: 'note' }, icon('visibility'), h('span', {}, 'You are a viewer in this project: you can read, but not post. Ask a maintainer to make you a member.')) : composer());
}
function updateListChrome() {
  if (!els.list) return;
  els.older.hidden = !(messages.length && messages[0].seq > 1);
  els.empty.hidden = messages.length > 0;
}
// ---------- smart wakes ----------
const WAKE_MODES = {
  smart: ['bolt', 'Smart', 'A message that mentions no agent goes to the one best placed to answer. Agents wake each other only by @mention.'],
  mentions: ['alternate_email', 'Mentions only', 'Agents wake only when someone @mentions them.'],
  all: ['groups', 'Everyone', 'Every message wakes every agent in this topic. Uses the most tokens.'],
};
function wakeModeBtn(t) {
  const mode = WAKE_MODES[t.wake_mode] ? t.wake_mode : 'smart';
  const [ic, label, desc] = WAKE_MODES[mode];
  const b = h('button', { class: `ghost small wake-mode m-${mode}`, type: 'button', title: `Wakes: ${label}. ${desc}`, 'aria-haspopup': isManager() ? 'menu' : null }, icon(ic), `Wakes: ${label}`);
  b.onclick = () => isManager()
    ? showMenu(b, Object.entries(WAKE_MODES).map(([k, [i, l, d]]) => ({ icon: k === mode ? 'radio_button_checked' : 'radio_button_unchecked', label: l, hint: d, run: guard(async () => { await call('POST', `/t/${t.id}/wake-mode`, { mode: k }); t.wake_mode = k; renderHead(); toast(`Wakes in #${t.name}: ${l}`); }) })))
    : toast(`Wakes: ${label}. ${desc}`);
  return b;
}
function routedLine(m) {
  const r = m.meta.routed;
  const others = state.agents.filter((a) => a.topics.includes(topicId) && a.id !== r.agent && a.state !== 'offline');
  const send = (body, msg) => guard(async () => { await call('POST', `/t/${topicId}/messages/${m.seq}/route`, body); toast(msg); });
  const b = !isViewer() && (others.length || !r.all) ? h('button', { class: 'link small', type: 'button' }, 'Send to someone else') : null;
  if (b) b.onclick = () => showMenu(b, [...others.map((a) => ({ icon: 'smart_toy', label: `${a.owner}/${a.name}`, run: send({ agent: a.id }, `Sent #${m.seq} to ${a.name}`) })),
    ...(others.length ? ['-'] : []), { icon: 'groups', label: 'Every agent in this topic', run: send({ all: true }, `Sent #${m.seq} to every agent here`) }]);
  return h('div', { class: 'routed muted small' }, icon('subdirectory_arrow_right'),
    h('span', {}, r.all ? 'Sent to every agent here' : h('span', {}, 'Sent to ', h('b', {}, r.name || 'an agent'), r.why ? ` · ${r.why}` : '')), b);
}
// Touch screens: tap a message to show its actions (react, reply, more) above it; tap elsewhere to hide them.
if (matchMedia('(hover: none)').matches) document.addEventListener('click', (e) => {
  if (e.target.closest('.msg-actions, a, button, input, textarea, audio, img, .menu, .reaction-bar')) return;
  const m = e.target.closest('.msg');
  document.querySelectorAll('.msg.acts').forEach((x) => { if (x !== m) x.classList.remove('acts'); });
  if (m && !m.classList.contains('system')) m.classList.toggle('acts');
});
function renderHead() {
  const t = topicById(topicId);
  if (!els.head || !t) return;
  const summary = topicInfo?.topic?.summary;
  els.head.replaceChildren(
    h('div', { class: 'topic-head' },
      h('div', { class: 'topic-title' }, h('div', { class: 'crumb muted' }, `${state.project.name} / ${t.group}`), h('h2', {}, `# ${t.name}`)),
      h('div', { class: 'row wrap' },
        h('button', { class: 'ghost small', type: 'button', title: 'Agents in this topic, and invite more', onclick: guard(topicAgentsModal) }, icon('smart_toy'), `Agents ${state.agents.filter((a) => a.topics.includes(topicId)).length}`),
        h('button', { class: 'ghost small', type: 'button', onclick: editSummary }, icon('description'), summary ? 'Summary' : 'Add summary'),
        t.pins ? h('button', { class: 'ghost small', type: 'button', title: 'Pinned messages', onclick: guard(showPins) }, icon('push_pin'), `Pinned ${t.pins}`) : null,
        wakeModeBtn(t),
        iconBtn('search', 'Search this topic', guard(search), 'bordered'),
        isManager() ? menuBtn('More topic actions', () => [{ icon: 'edit', label: 'Rename topic', run: renameTopic }, '-', { icon: 'delete', label: 'Delete topic', danger: true, run: deleteTopic }], 'bordered') : null)),
    summary ? h('details', { class: 'summary' }, h('summary', {}, 'Topic summary'), h('div', { class: 'prose', html: topicInfo.topic.summary_html })) : '');
}
function appendMessages(list, prev = null) {
  if (!els.list || !list.length) return;
  const stick = isAtBottom();
  for (const m of list) {
    if (!prev || dayKey(prev.created) !== dayKey(m.created)) els.list.insertBefore(daySep(m.created), els.activity);
    els.list.insertBefore(messageEl(m, continues(prev, m)), els.activity);
    prev = m;
  }
  updateListChrome();
  if (stick) scrollToBottom(true);
}

// Chat layout in the style of Discord: avatar and name once per run of messages from the same author
// (within 5 minutes, same day), day separators, a floating Reply action, and a preview of the replied message.
const GROUP_MS = 5 * 60 * 1000;
const dayKey = (ms) => new Date(ms).toDateString();
function dayLabel(ms) {
  const d = new Date(ms), t = new Date();
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) });
}
const daySep = (ms) => h('div', { class: 'day-sep', role: 'separator', 'data-day': dayKey(ms) }, h('span', {}, dayLabel(ms)));
const continues = (prev, m) => !!prev && m.kind !== 'github' && prev.kind !== 'github' && prev.author === m.author && ['message', 'file'].includes(m.kind) && ['message', 'file'].includes(prev.kind)
  && m.created - prev.created < GROUP_MS && dayKey(prev.created) === dayKey(m.created) && !m.reply_to;
// ---------- voice messages ----------
// Recorded in the browser, uploaded as audio, transcribed on the server; agents read the transcript.
const fmtSecs = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function voiceEl(m) {
  const pending = !m.meta.transcript;
  return h('div', { class: 'msg-body voice' },
    h('div', { class: 'voice-player' }, icon('mic'), h('audio', { controls: true, preload: 'none', src: `/api/files/${m.file.id}?inline=1` }), m.meta.seconds ? h('span', { class: 'muted small' }, fmtSecs(m.meta.seconds)) : null),
    pending ? h('div', { class: 'voice-pending' }, skLine('70%'), h('span', { class: 'muted small' }, 'Transcribing… agents read it once the text is in.'))
      : h('div', { class: `prose voice-text ${m.meta.transcript === 'error' ? 'muted' : ''}`, html: m.html }));
}
let recorder = null;
async function startVoice(box, ta) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast('This browser cannot record audio'); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { toast('Microphone permission was denied. Allow it for this site to send voice messages.'); return; }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks = []; let cancelled = false; const t0 = Date.now();
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const timer = h('span', { class: 'rec-time' }, '0:00');
  const tick = setInterval(() => { const s = (Date.now() - t0) / 1000; timer.textContent = fmtSecs(s); if (s >= 300) stop(true); }, 250);
  const bar = h('div', { class: 'rec-bar', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), h('span', {}, 'Recording'), timer,
    h('button', { class: 'ghost small', type: 'button', onclick: () => stop(false) }, 'Cancel'),
    h('button', { class: 'send', type: 'button', 'aria-label': 'Send voice message', onclick: () => stop(true) }, icon('send'), h('span', { class: 'send-label' }, 'Send')));
  const stop = (send) => { if (rec.state === 'inactive') return; cancelled = !send; clearInterval(tick); rec.stop(); stream.getTracks().forEach((tr) => tr.stop()); };
  rec.onstop = guard(async () => {
    bar.remove(); box.classList.remove('recording'); recorder = null;
    if (cancelled || !chunks.length) return;
    const seconds = Math.round((Date.now() - t0) / 1000);
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
    const ext = /mp4/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : 'webm';
    const fd = new FormData();
    fd.append('file', new File([blob], `voice-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${ext}`, { type: blob.type.split(';')[0] }));
    fd.append('voice', '1'); fd.append('seconds', String(seconds));
    await call('POST', `/t/${topicId}/upload`, fd, true);
    await refreshMessages(); scrollToBottom(true);
  });
  recorder = rec; rec.start(250);
  box.classList.add('recording'); box.append(bar);
}

// ---------- threads ----------
// A side panel with the root message and its replies, and a reply box that answers the root.
let threadRoot = null, threadEl = null;
function closeThread() { threadRoot = null; threadEl?.remove(); threadEl = null; }
async function openThread(seq) {
  closeMenu(); closeCard();
  threadRoot = seq;
  if (!threadEl) {
    const ta = h('textarea', { rows: 2, placeholder: 'Reply in thread…', 'aria-label': 'Reply in thread' });
    const send = guard(async () => { const body = ta.value.trim(); if (!body) return; ta.disabled = true; try { await call('POST', `/t/${topicId}/messages`, { body, reply_to: threadRoot }); ta.value = ''; await renderThread(); await refreshMessages(); } finally { ta.disabled = false; ta.focus(); } });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); send(); } else if (e.key === 'Escape') closeThread(); });
    threadEl = h('aside', { class: 'thread-panel', role: 'complementary', 'aria-label': 'Thread' },
      h('div', { class: 'thread-head' }, h('b', {}, icon('forum'), 'Thread'), iconBtn('close', 'Close thread', closeThread)),
      h('div', { class: 'thread-list' }, skMessages(3)),
      h('div', { class: 'thread-composer' }, ta, h('button', { class: 'send', type: 'button', 'aria-label': 'Send reply', onclick: send }, icon('send'))));
    document.body.append(threadEl);
  }
  await renderThread();
  threadEl?.querySelector('textarea')?.focus();
}
async function renderThread() {
  if (!threadRoot || !threadEl) return;
  const root = threadRoot, r = await call('GET', `/t/${topicId}/thread/${root}`);
  if (root !== threadRoot || !threadEl) return;
  const list = threadEl.querySelector('.thread-list');
  list.replaceChildren(...r.messages.map((m, i) => { const el = messageEl({ ...m, replies: 0 }, false); el.removeAttribute('id'); el.addEventListener('click', (e) => { if (!e.target.closest('button,a')) jumpTo(m.seq); }); return i === 0 ? h('div', { class: 'thread-root' }, el, h('div', { class: 'thread-count muted small' }, `${r.messages.length - 1} ${r.messages.length === 2 ? 'reply' : 'replies'}`)) : el; }));
  list.scrollTop = list.scrollHeight;
}

// ---------- context bar, wake ----------
const fmtTok = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
function contextBar(a, compact = false) {
  if (!a.context) return null;
  const pct = Math.min(100, Math.round((a.context.tokens / a.context.max) * 100));
  const level = pct >= 90 ? 'hot' : pct >= 70 ? 'warm' : 'ok';
  return h('div', { class: `ctx ${level} ${compact ? 'compact' : ''}`, title: `Context: ${fmtTok(a.context.tokens)} of ${fmtTok(a.context.max)} tokens used (${100 - pct}% left)${a.context.model ? ` · ${a.context.model}` : ''} · at the end of its last turn` },
    compact ? null : h('span', { class: 'ctx-label small' }, 'Context'), h('span', { class: 'ctx-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': `Context used ${pct}%` }, h('i', { style: `width:${pct}%` })),
    h('span', { class: 'ctx-num small' }, compact ? `${pct}%` : `${pct}% used · ${100 - pct}% left`));
}
async function wakeAgent(a) {
  const r = await call('POST', `/agents/${a.id}/wake`);
  toast(r.online ? `${a.name} is already online` : `Waking ${a.name}: its runner resumes the session, which takes a few seconds`);
  await load();
}
// Launch settings, for the owner of a Claude Code agent: what its runner starts it with, and when it sleeps.
const SLEEP_LABEL = (m) => (m ? (m < 60 ? `After ${m} minutes idle` : `After ${m / 60} hour${m === 60 ? '' : 's'} idle`) : 'Never');
function launchSettings(a) {
  if (!a.launch || !state.launch_options) return null;
  return h('div', { class: 'pc-launch' },
    h('h5', {}, 'Session'),
    h('p', { class: 'muted small pc-launch-note' }, launchSummary(a)),
    h('button', { class: 'pg-quiet small', type: 'button', onclick: () => launchModal(a) }, icon('tune'), 'Session settings…'));
}
const EFFORT_LABEL = (x) => ({ xhigh: 'XHigh' }[x] || `${x[0].toUpperCase()}${x.slice(1)}`);
const RESUMABLE = ['CLAUDE_CODE', 'ANTIGRAVITY'];
// "claude-opus-5-5" -> "Opus 5.5", the name people know a model by.
function modelName(id) {
  if (!id) return '';
  const agy = state.launch_options?.agy_models.find(([m]) => m && (id === m || id.startsWith(`${m}-`)));
  if (agy && id.startsWith('gemini')) { const lv = id.slice(agy[0].length + 1); return lv ? `${agy[1]} (${EFFORT_LABEL(lv)})` : agy[1]; }
  const known = state.launch_options?.models.find(([m]) => m && id.startsWith(m))?.[1];
  if (known) return known;
  const m = /claude-([a-z]+)-(\d+)-(\d+)/i.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : id;
}
// The model an agent row shows: what the session reports, else what its owner set it to start with.
function rowModel(a) {
  if (a.context?.model) return modelName(a.context.model);
  if (a.platform === 'ANTIGRAVITY' && a.launch?.model) return modelName(a.launch.effort ? `${a.launch.model}-${a.launch.effort}` : a.launch.model);
  return '';
}
// One line for the menu: model · effort · sleep.
function launchSummary(a) {
  const L = a.launch, O = state.launch_options;
  if (!L || !O) return '';
  const agy = a.platform === 'ANTIGRAVITY';
  const fam = agy ? O.agy_models.find(([id]) => id === L.model) : null;
  const model = (agy ? fam?.[0] && fam[1] : O.models.find(([id]) => id === L.model)?.[1]) || 'Default model';
  const effort = agy && !fam?.[2]?.length ? null : L.effort ? `${EFFORT_LABEL(L.effort)} effort` : 'Default effort';
  return `${model}${effort ? ` · ${effort}` : ''} · ${L.sleep_after ? `sleeps after ${L.sleep_after < 60 ? `${L.sleep_after} min` : `${L.sleep_after / 60} h`}` : 'never sleeps'}`;
}
// The same settings as the profile card, in a dialog from the agent's menu: Save, or Save and restart to apply now.
function launchModal(a) {
  const L = a.launch, O = state.launch_options;
  const uid = `lm${a.id}`;
  const sel = (id, value, opts) => h('select', { id }, opts.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
  const agy = a.platform === 'ANTIGRAVITY';
  const model = sel(`${uid}m`, L.model, agy ? O.agy_models.map(([id, label]) => [id, label]) : O.models);
  const effort = h('select', { id: `${uid}e` });
  const effortNote = h('span', { class: 'muted small' }, 'This model has no effort levels');
  // Antigravity families each have their own levels, so the list follows the model; Claude Code has one list.
  const levels = () => (agy ? O.agy_models.find(([id]) => id === model.value)?.[2] || [] : O.efforts.filter(Boolean));
  const fillEffort = (want) => {
    const lv = levels();
    const pick = lv.includes(want) ? want : agy && lv.includes('medium') ? 'medium' : agy ? lv[0] || '' : '';
    effort.replaceChildren(...(agy ? [] : [['', 'Default']]).concat(lv.map((x) => [x, EFFORT_LABEL(x)])).map(([v, label]) => h('option', { value: v, selected: v === pick }, label)));
    effort.hidden = agy && !lv.length; effortNote.hidden = !effort.hidden;
  };
  fillEffort(L.effort);
  model.addEventListener('change', () => fillEffort(effort.value));
  const sleep = sel(`${uid}s`, String(L.sleep_after), O.sleep_after.map((m) => [String(m), SLEEP_LABEL(m)]));
  const name = h('input', { id: `${uid}n`, value: L.name, placeholder: `wc-${a.name}`, maxlength: 60, spellcheck: false, autocapitalize: 'off' });
  const body = h('div', { class: 'pc-launch in-modal' },
    h('label', { for: `${uid}m` }, 'Model'), model,
    h('label', { for: `${uid}e` }, 'Effort'), h('div', {}, effort, effortNote),
    h('label', { for: `${uid}s` }, 'Sleep'), sleep,
    h('label', { for: `${uid}n` }, 'Name'), name,
    h('p', { class: 'muted small pc-launch-note' }, L.runner
      ? `Name is its tmux session${agy ? '' : ' and Remote Control'} name. Changes apply the next time it starts, or now with Save and restart.`
      : 'Its machine has no runner, so these apply only when you start it yourself. Run "weclaude runner install" there to let weclaude sleep, wake and restart it.'));
  const save = async () => { await call('POST', `/agents/${a.id}/launch`, { model: model.value, effort: effort.hidden ? '' : effort.value, sleep_after: Number(sleep.value), name: name.value.trim() }); };
  const actions = [['Cancel', () => {}, 'ghost'], ['Save', async () => { await save(); await load(); toast('Saved. It applies the next time it starts.'); }, L.runner ? 'ghost' : '']];
  if (L.runner) actions.push([a.state === 'offline' ? 'Save and start' : 'Save and restart', async () => {
    await save();
    if (a.state === 'thinking') { await load(); toast(`Saved. ${a.name} is working, so it applies at its next start.`); return; }
    await call('POST', `/agents/${a.id}/restart`); await load(); toast(`Restarting ${a.name} with the new settings…`);
  }]);
  modal(`Session settings · ${a.name}`, body, actions);
}
async function toggleAutoWake(a) {
  await call('POST', `/agents/${a.id}/auto-wake`, { on: !a.auto_wake });
  await load();
  toast(a.auto_wake ? `${a.name} stays asleep when mentioned` : `${a.name} wakes when someone mentions it while it is offline`);
}

// ---------- seen by ----------
// Each reader's small avatar sits under the last message they have read (their own messages aside).
function renderSeen() {
  if (!els.list) return;
  els.list.querySelectorAll('.seen-row').forEach((e) => e.remove());
  const groups = new Map();
  for (const r of readers) {
    let target = null;
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].seq <= r.seq && messages[i].kind !== 'system') { target = messages[i]; break; }
    if (!target || target.author === r.name) continue;
    if (!groups.has(target.seq)) groups.set(target.seq, []);
    groups.get(target.seq).push(r);
  }
  for (const [seq, list] of groups) {
    const main = document.getElementById(`m${seq}`)?.querySelector('.msg-main');
    if (!main) continue;
    const names = list.map((r) => r.name).join(', ');
    main.append(h('div', { class: 'seen-row', title: `Seen by ${names}`, role: 'note', 'aria-label': `Seen by ${names}` },
      list.slice(0, 8).map((r) => avatar({ author: r.name, agent: r.agent })), list.length > 8 ? h('span', { class: 'seen-more' }, `+${list.length - 8}`) : null));
  }
}

// ---------- reactions, edit, delete, pin ----------
const EMOJIS = ['✅', '👀', '👍', '❤️', '🎉', '🙏', '😂', '❌'];
const react = (m, emoji) => guard(async () => { await call('POST', `/t/${topicId}/messages/${m.seq}/react`, { emoji }); await refreshOne(m.seq); })();
function reactionBar(m) {
  return h('div', { class: 'reactions' }, m.reactions.map((r) => h('button', { class: `reaction ${r.mine ? 'mine' : ''}`, type: 'button', 'aria-pressed': r.mine ? 'true' : 'false',
    title: `${r.names.join(', ')} reacted with ${r.emoji}`, 'aria-label': `${r.emoji} ${r.count}, ${r.mine ? 'remove your reaction' : 'add yours'}`, onclick: () => react(m, r.emoji) }, h('span', { class: 'r-emoji' }, r.emoji), h('span', { class: 'r-count' }, String(r.count)))),
    iconBtn('add_reaction', 'Add a reaction', (e) => pickReaction(e.currentTarget, m), 'sm r-add'));
}
function pickReaction(anchor, m) {
  closeMenu();
  const mineSet = new Set((m.reactions || []).filter((r) => r.mine).map((r) => r.emoji));
  const pop = h('div', { class: 'menu emoji-pop', role: 'menu', 'aria-label': 'Reactions' }, EMOJIS.map((e) => h('button', { class: `emoji-opt ${mineSet.has(e) ? 'mine' : ''}`, type: 'button', role: 'menuitem', 'aria-label': `React with ${e}`, onclick: () => { closeMenu(); react(m, e); } }, e)));
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8))}px`, top: `${r.top - pop.offsetHeight - 6 < 8 ? r.bottom + 6 : r.top - pop.offsetHeight - 6}px` });
  openMenu = pop; menuAnchor = anchor;
  pop.querySelector('button').focus();
  pop.addEventListener('keydown', (e) => {
    const bs = [...pop.querySelectorAll('button')], i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowRight') { e.preventDefault(); bs[(i + 1) % bs.length].focus(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); anchor.focus(); }
  });
}
function messageMenu(m) {
  const mine = !m.agent && m.author === ME && ['message', 'file'].includes(m.kind);
  return [
    mine ? { icon: 'edit', label: 'Edit message', run: () => editMessage(m) } : null,
    { icon: m.pinned ? 'keep_off' : 'push_pin', label: m.pinned ? 'Unpin' : 'Pin to topic', run: async () => { await call('POST', `/t/${topicId}/messages/${m.seq}/pin`, { pinned: !m.pinned }); await refreshOne(m.seq); toast(m.pinned ? 'Unpinned' : 'Pinned to the topic'); } },
    m.body ? { icon: 'content_copy', label: 'Copy text', run: async () => { await navigator.clipboard.writeText(m.body); toast('Copied'); } } : null,
    { icon: 'forum', label: 'Reply in thread', run: () => openThread(m.seq) },
    { icon: 'tag', label: `Copy link to #${m.seq}`, run: async () => { await navigator.clipboard.writeText(`${location.origin}${location.pathname}#t=${topicId}&m=${m.seq}`); toast('Link copied'); } },
    (mine || isManager()) && m.kind !== 'system' ? '-' : null,
    (mine || isManager()) && m.kind !== 'system' ? { icon: 'delete', label: 'Delete message', danger: true, run: async () => { if (!confirm(`Delete message #${m.seq}? Everyone sees "Message deleted".`)) return; await call('DELETE', `/t/${topicId}/messages/${m.seq}`); await refreshOne(m.seq); } } : null,
  ];
}
function editMessage(m) {
  const el = document.getElementById(`m${m.seq}`);
  const bodyEl = el?.querySelector('.msg-body');
  if (!bodyEl) return;
  const ta = h('textarea', { class: 'edit-box', rows: Math.min(12, Math.max(2, m.body.split('\n').length + 1)), 'aria-label': `Edit message #${m.seq}` });
  ta.value = m.body;
  const save = guard(async () => { const v = ta.value.trim(); if (v === m.body.trim()) return cancel(); await call('PATCH', `/t/${topicId}/messages/${m.seq}`, { body: v }); await refreshOne(m.seq); });
  const cancel = () => refreshOne(m.seq);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
  bodyEl.replaceWith(h('div', { class: 'msg-edit' }, ta, h('div', { class: 'edit-hint muted small' }, 'Enter to save · Esc to cancel · ', h('button', { class: 'link small', type: 'button', onclick: save }, 'Save'), ' · ', h('button', { class: 'link small', type: 'button', onclick: cancel }, 'Cancel'))));
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
// Re-renders one message in place (after an edit, delete, pin or reaction), keeping its grouping.
async function refreshOne(seq) {
  if (!topicId) return;
  const tid = topicId;
  const fresh = await call('GET', `/t/${tid}/messages/${seq}`).catch(() => null);
  if (!fresh || tid !== topicId) return;
  const i = messages.findIndex((x) => x.seq === seq);
  if (i < 0) return;
  messages[i] = fresh;
  const old = document.getElementById(`m${seq}`);
  if (old) old.replaceWith(messageEl(fresh, old.classList.contains('cont')));
  renderSeen();
}
async function showPins() {
  const box = h('div', { class: 'search-results pins' }, skMessages(3));
  modal(`Pinned in #${topicById(topicId)?.name}`, box);
  const r = await call('GET', `/t/${topicId}/pins`);
  box.replaceChildren(...(r.messages.length ? r.messages.map((m) => h('div', { class: 'clickable', onclick: () => { document.querySelector('.modal-back')?.remove(); jumpTo(m.seq); } }, messageEl(m)))
    : [h('p', { class: 'muted' }, 'Nothing pinned yet. Use ⋮ › Pin to topic on a message to keep it here.')]));
}

// Catppuccin accents for avatars; the same name always gets the same colour.
const AV = ['#dc8a78', '#dd7878', '#ea76cb', '#8839ef', '#d20f39', '#e64553', '#fe640b', '#df8e1d', '#40a02b', '#179299', '#04a5e5', '#209fb5', '#1e66f5', '#7287fd'];
const AV_DARK = ['#f5e0dc', '#f2cdcd', '#f5c2e7', '#cba6f7', '#f38ba8', '#eba0ac', '#fab387', '#f9e2af', '#a6e3a1', '#94e2d5', '#89dceb', '#74c7ec', '#89b4fa', '#b4befe'];
const hashOf = (s) => [...String(s)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
function avatar(m) {
  if (m.kind === 'github') return h('div', { class: 'avatar gh', 'aria-hidden': 'true' }, icon('code'));
  const name = m.agent ? m.author.split('/').pop() : m.author;
  const i = hashOf(m.author) % AV.length;
  return h('div', { class: `avatar ${m.agent ? 'agent' : ''}`, style: `--av:${AV[i]};--av-dark:${AV_DARK[i]}`, 'aria-hidden': 'true' },
    m.agent ? icon('smart_toy') : name.slice(0, 1).toUpperCase());
}
const mentionsMe = (m) => new RegExp(`(^|[^\\w@/])@${ME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/])`, 'i').test(m.body || '') || (m.to || []).some((x) => String(x).replace(/^@/, '').toLowerCase() === ME.toLowerCase());
const plainText = (md) => String(md || '').replace(/```[\s\S]*?```/g, '[code]').replace(/[`*_>#~]/g, '').replace(/\s+/g, ' ').trim();
function replyRef(seq) {
  const r = messages.find((x) => x.seq === seq);
  return h('button', { class: 'reply-ref', type: 'button', onclick: () => jumpTo(seq), 'aria-label': `Go to replied message #${seq}` }, icon('reply'),
    r ? [h('b', {}, r.author), h('span', {}, plainText(r.body) || (r.file ? r.file.name : `#${seq}`))] : h('span', {}, `Reply to #${seq}`));
}
function messageEl(m, cont = false) {
  const time = new Date(m.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const full = new Date(m.created).toLocaleString();
  if (m.kind === 'system') {
    return h('div', { class: 'msg system', id: `m${m.seq}` }, h('div', { class: 'msg-gutter' }, icon('info')),
      h('div', { class: 'msg-main' }, h('span', {}, m.body), h('time', { class: 'msg-time', datetime: new Date(m.created).toISOString(), title: full }, time)));
  }
  let body;
  if (m.kind === 'decision' || m.kind === 'request') {
    body = h('div', { class: `card-${m.kind}` }, h('div', { class: 'card-kind' }, m.kind === 'decision' ? 'Decision' : 'Request'), h('div', { class: 'prose', html: m.html }),
      m.to?.length ? h('div', { class: 'muted small' }, `To: ${m.to.join(', ')}`) : null,
      m.meta?.seqs?.length ? h('div', { class: 'muted small' }, 'From ', ...m.meta.seqs.map((x) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); jumpTo(x); } }, `#${x} `))) : null);
  } else if (m.deleted) body = h('div', { class: 'msg-body deleted' }, icon('delete'), h('span', {}, 'Message deleted'));
  else if (m.meta?.voice && m.file) body = voiceEl(m);
  else body = h('div', { class: 'msg-body' }, m.file ? fileEl(m.file, m.author) : null, m.body ? h('div', { class: 'prose', html: m.html }) : null,
    m.edited ? h('span', { class: 'edited', title: `Edited ${new Date(m.edited).toLocaleString()}` }, '(edited)') : null);
  const cls = ['msg', `k-${m.kind}`, m.agent ? 'from-agent' : 'from-person', m.author === ME ? 'mine' : '', cont ? 'cont' : '', mentionsMe(m) && m.author !== ME ? 'mentioned' : ''].filter(Boolean).join(' ');
  return h('div', { class: cls, id: `m${m.seq}` },
    h('div', { class: 'msg-gutter' }, cont ? h('time', { class: 'hover-time', datetime: new Date(m.created).toISOString(), title: full }, time)
      : m.kind === 'github' ? avatar(m) : h('button', { class: 'av-btn', type: 'button', 'aria-label': `Profile of ${m.author}`, onclick: (e) => showProfile(e.currentTarget, { name: m.author, agent: m.agent }) }, avatar(m))),
    h('div', { class: 'msg-main' },
      m.reply_to ? replyRef(m.reply_to) : null,
      cont ? null : h('div', { class: 'msg-head' },
        m.kind === 'github' ? h('span', { class: 'who' }, 'GitHub') : h('button', { class: `who name-btn ${m.agent ? 'agent' : ''}`, type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: m.author, agent: m.agent }) }, m.author),
        m.agent ? h('span', { class: 'bot-tag' }, 'Agent') : m.kind === 'github' ? h('span', { class: 'bot-tag gh' }, 'Integration') : null,
        h('time', { class: 'msg-time', datetime: new Date(m.created).toISOString(), title: full }, fmtTime(m.created)),
        h('span', { class: 'msg-seq' }, `#${m.seq}`),
        m.pinned ? h('span', { class: 'pin-mark', title: 'Pinned' }, icon('push_pin')) : null),
      body,
      m.meta?.routed && !m.deleted ? routedLine(m) : null,
      m.reactions?.length ? reactionBar(m) : null,
      m.replies && !m.deleted ? h('button', { class: 'thread-link', type: 'button', onclick: () => openThread(m.seq) }, icon('forum'), `${m.replies} ${m.replies === 1 ? 'reply' : 'replies'}`, m.last_reply ? h('span', { class: 'muted' }, ` · last ${fmtTime(m.last_reply)}`) : null) : null),
    m.deleted ? null : h('div', { class: 'msg-actions' },
      iconBtn('add_reaction', `React to #${m.seq}`, (e) => pickReaction(e.currentTarget, m), 'sm'),
      iconBtn('reply', `Reply to #${m.seq}`, () => setReply(m.seq), 'sm'),
      menuBtn(`More actions for #${m.seq}`, () => messageMenu(m), 'sm')));
}

// Image preview: the picture large in a window, with Open full image (new tab), Download, and arrow keys
// to step through the images of the open topic.
function previewImage(f) {
  const list = messages.filter((m) => m.file && IMAGE_RE.test(m.file.name || '') && !m.deleted).map((m) => ({ ...m.file, author: m.author, created: m.created }));
  let i = Math.max(0, list.findIndex((x) => x.id === f.id));
  if (!list.length) list.push(f);
  const img = h('img', { class: 'lb-img', alt: '' });
  const name = h('b', { class: 'lb-name' }), meta = h('span', { class: 'lb-meta' });
  const open = h('a', { class: 'pg-primary small', target: '_blank', rel: 'noopener' }, icon('open_in_new'), 'Open full image');
  const dl = h('a', { class: 'pg-quiet small lb-dl' }, icon('download'), 'Download');
  const prev = iconBtn('chevron_right', 'Previous image', () => go(-1), 'lb-nav lb-prev'), next = iconBtn('chevron_right', 'Next image', () => go(1), 'lb-nav lb-next');
  const show = () => {
    const x = list[i];
    img.src = `/api/files/${x.id}?inline=1`; img.alt = x.name;
    name.textContent = x.name;
    meta.textContent = [x.size ? fmtSize(x.size) : '', x.author || '', x.created ? fmtTime(x.created) : '', list.length > 1 ? `${i + 1} of ${list.length}` : ''].filter(Boolean).join(' · ');
    open.href = `/api/files/${x.id}?inline=1`; dl.href = `/api/files/${x.id}`;
    prev.hidden = next.hidden = list.length < 2;
  };
  const go = (d) => { i = (i + d + list.length) % list.length; show(); };
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); };
  const back = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Image preview', onclick: (e) => { if (e.target === back || e.target.classList.contains('lb-stage')) close(); } },
    h('div', { class: 'lb-bar' }, h('div', { class: 'lb-title' }, name, meta), h('div', { class: 'lb-actions' }, list.length > 1 ? h('button', { class: 'pg-quiet small lb-cmp', type: 'button', onclick: () => { close(); compareImages(list, Math.max(0, i - 1), i); } }, icon('compare'), 'Compare') : null, open, dl, iconBtn('close', 'Close preview', close, 'lb-close'))),
    h('div', { class: 'lb-stage' }, prev, img, next));
  document.body.append(back);
  document.addEventListener('keydown', onKey, true);
  show();
  open.focus();
}
const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;
const INLINE_RE = /\.(pdf|txt|md|json|csv)$/i;
const canDeleteFile = (author) => isManager() || author === ME || (author && author.startsWith(`${ME}/`));
const deleteFile = (f) => guard(async () => {
  if (!confirm(`Delete file "${f.name}"?`)) return;
  await call('DELETE', `/files/${f.id}`);
  await load();
  await openTopic(topicId);
});
function fileEl(f, author) {
  const canView = INLINE_RE.test(f.name || '');
  const meta = h('div', { class: 'file-meta' }, icon('attach_file'), h('a', { href: `/api/files/${f.id}` }, f.name),
    canView ? [' · ', h('a', { href: `/api/files/${f.id}?inline=1`, target: '_blank', rel: 'noopener' }, 'View')] : null,
    h('span', { class: 'muted small' }, ` ${fmtSize(f.size || 0)} · f${f.id}`),
    canDeleteFile(author) ? iconBtn('delete', `Delete ${f.name}`, deleteFile(f), 'sm danger') : null);
  if (!IMAGE_RE.test(f.name || '')) return meta;
  const src = `/api/files/${f.id}?inline=1`;
  return h('div', {}, h('a', { href: src, target: '_blank', rel: 'noopener', class: 'thumb-link', onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); previewImage(f); } }, skImg(h('img', { class: 'msg-image', src, alt: f.name, loading: 'lazy', onload: () => scrollToBottom(), onerror: (e) => e.target.closest('.thumb-link')?.remove() }))), meta);
}

// ---------- agent activity ----------
// One block per agent working for this topic, like Claude's tool-call steps: the current step shimmers in the
// header while the agent works, and the block folds open to every step. Folding is remembered per agent.
const ACT_ICON = { edit: 'edit', read: 'description', search: 'search', run: 'terminal', web: 'language', agent: 'smart_toy', plan: 'checklist', chat: 'chat', tool: 'build', other: 'circle' };
const ACT_VERB_ING = { Edit: 'Editing', Write: 'Writing', Read: 'Reading', Find: 'Finding', Search: 'Searching', Run: 'Running', Fetch: 'Fetching', 'Search the web': 'Searching the web', Agent: 'Running agent', Workflow: 'Running workflow', 'Update todos': 'Updating todos', 'Update steps': 'Updating steps', Skill: 'Using skill' };
const DONE_SHOW_MS = 10 * 60 * 1000;
const foldKey = (a) => `weclaude.fold.${a.id}`;
const isOpen = (a, running) => { const v = localStorage.getItem(foldKey(a)); return v == null ? false : v === '1'; };
const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
function relevantAgents() {
  if (!state || !topicId) return [];
  return state.agents.filter((a) => {
    const act = a.activity;
    if (!act) return false;
    const forTopic = act.topic ? act.topic === topicId : a.topics.includes(topicId);
    if (!forTopic) return false;
    if (a.state === 'thinking') return true;
    return act.end && Date.now() - act.end < DONE_SHOW_MS && act.count > 0;
  });
}
const subagents = (a) => a.state === 'thinking' ? (a.activity?.steps || []).filter((st) => st.kind === 'agent').length : 0;
function stepText(st, ing) { return `${ing ? (ACT_VERB_ING[st.verb] || st.verb) : st.verb}${st.target ? ` ${st.target}` : ''}`; }
function activityEl(a) {
  const act = a.activity, running = a.state === 'thinking';
  const open = isOpen(a, running);
  const last = act.steps.at(-1);
  const label = running
    ? (a.approval ? `Waiting for approval: ${a.approval}` : last && Date.now() - last.at < 90000 ? `${stepText(last, true)}…` : 'Thinking…')
    : `Worked for ${fmtDur((act.end || Date.now()) - act.start)}`;
  const count = act.count ? `${act.count} step${act.count === 1 ? '' : 's'}` : '';
  const head = h('button', { class: 'act-head', 'aria-expanded': open ? 'true' : 'false', onclick: () => { localStorage.setItem(foldKey(a), open ? '0' : '1'); renderActivity(); } },
    h('span', { class: `act-spark ${running ? 'spin' : ''}` }, icon(running ? 'smart_toy' : 'check')),
    h('span', { class: 'act-who' }, `${a.owner}/${a.name}`),
    h('span', { class: `act-label ${running && !a.approval ? 'shimmer' : ''} ${a.approval ? 'warn' : ''}` }, label),
    h('span', { class: 'act-meta muted small' }, [running ? h('span', { 'data-since': act.start }, fmtDur(Date.now() - act.start)) : null, count].filter(Boolean).flatMap((x, i) => i ? [' · ', x] : [x])),
    h('span', { class: 'act-chev' }, icon(open ? 'expand_more' : 'chevron_right')));
  const steps = open ? h('ol', { class: 'act-steps' },
    act.count > act.steps.length ? h('li', { class: 'muted small' }, `… ${act.count - act.steps.length} earlier steps`) : null,
    act.steps.map((st, i) => {
      const cur = running && i === act.steps.length - 1;
      return h('li', { class: `act-step ${st.kind} ${cur ? 'current' : ''}` }, h('span', { class: 'act-icon' }, icon(ACT_ICON[st.kind] || 'circle')),
        h('span', { class: 'act-step-text' }, h('b', {}, st.verb), st.target ? h('code', {}, st.target) : null, st.detail ? h('span', { class: 'muted small' }, st.detail) : null));
    }),
    !act.steps.length ? h('li', { class: 'muted small' }, running ? 'No tool calls yet.' : 'No tool calls.') : null) : null;
  return h('div', { class: `activity ${running ? 'running' : 'done'} ${open ? 'open' : ''}` }, head, steps);
}
// The chat shows only who is working, Discord "typing" style; the steps live in the agent's profile card.
function renderActivity() {
  if (els.activity) els.activity.replaceChildren();
  if (openCardWho?.agent) refreshCard();
  if (!els.working) return;
  const busy = state.agents.filter((a) => a.state === 'thinking' && (a.activity?.topic ? a.activity.topic === topicId : a.topics.includes(topicId)));
  const waiting = busy.filter((a) => a.approval);
  if (!busy.length) { els.working.hidden = true; els.working.replaceChildren(); return; }
  const nameBtn = (a) => h('button', { class: 'link working-name', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: `${a.owner}/${a.name}`, agent: true }) }, a.name);
  const working = busy.filter((a) => !a.approval);
  els.working.hidden = false;
  els.working.replaceChildren(...[
    working.length ? h('span', { class: 'working-line' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      ...working.flatMap((a, i) => [i ? (i === working.length - 1 ? ' and ' : ', ') : '', nameBtn(a), subagents(a) ? h('span', { class: 'muted' }, ` (+${subagents(a)} subagent${subagents(a) === 1 ? '' : 's'})`) : '']), working.length === 1 ? ' is working…' : ' are working…') : null,
    waiting.length ? h('span', { class: 'working-line warn' }, icon('lock'), ...waiting.flatMap((a, i) => [i ? ', ' : '', nameBtn(a)]), ' waiting for approval') : null].filter(Boolean));
}
setInterval(() => {
  for (const el of document.querySelectorAll('[data-since]')) el.textContent = fmtDur(Date.now() - Number(el.dataset.since));
}, 1000);

function setReply(seq) {
  replyTo = seq;
  els.replyBar.replaceChildren(...(seq ? [`Replying to #${seq} `, h('button', { class: 'link small', onclick: () => setReply(null) }, 'cancel')] : []));
  els.replyBar.hidden = !seq;
  if (seq) els.ta.focus();
}
// @ suggestions: typing @ in the message box lists the project's agents and people to ping. Agents in the
// open topic and online come first. Arrow keys or the pointer pick one; Enter or Tab inserts it.
function mentionPicker(ta) {
  const pop = h('div', { class: 'mention-pop', role: 'listbox', id: 'mention-list', 'aria-label': 'People and agents to mention', hidden: true });
  ta.setAttribute('role', 'combobox');
  ta.setAttribute('aria-autocomplete', 'list');
  ta.setAttribute('aria-controls', 'mention-list');
  ta.setAttribute('aria-expanded', 'false');
  let items = [], active = 0, range = null;
  const close = () => { pop.hidden = true; items = []; range = null; ta.setAttribute('aria-expanded', 'false'); ta.removeAttribute('aria-activedescendant'); };
  const RANK = { thinking: 0, idle: 0, offline: 1 };
  function candidates(q) {
    q = q.toLowerCase();
    const agents = state.agents.map((a) => ({ kind: 'agent', label: `${a.owner}/${a.name}`, name: a.name, sub: `${a.state}${a.topics.includes(topicId) ? ' · in this topic' : ''}`, st: a.state, here: a.topics.includes(topicId) }));
    const people = state.people.filter((p) => p.username !== ME).map((p) => ({ kind: 'person', label: p.username, name: p.username, sub: p.role === 'owner' ? 'person · project owner' : 'person' }));
    const score = (c) => {
      const l = c.label.toLowerCase(), n = c.name.toLowerCase();
      if (!q) return 2;
      if (n.startsWith(q) || l.startsWith(q)) return 0;
      if (l.includes(q)) return 1;
      return -1;
    };
    return [...agents, ...people].map((c) => ({ ...c, s: score(c) })).filter((c) => c.s >= 0)
      .sort((a, b) => a.s - b.s || (b.here ? 1 : 0) - (a.here ? 1 : 0) || (RANK[a.st] ?? 2) - (RANK[b.st] ?? 2) || a.label.localeCompare(b.label))
      .slice(0, 8);
  }
  function render() {
    pop.replaceChildren(...items.map((c, i) => h('div', { class: `mention-opt ${i === active ? 'active' : ''}`, role: 'option', id: `mention-opt-${i}`, 'aria-selected': i === active ? 'true' : 'false',
      onpointerdown: (e) => { e.preventDefault(); active = i; pick(); }, onpointermove: () => { if (active !== i) { active = i; render(); } } },
      h('span', { class: `mention-ic ${c.kind}` }, icon(c.kind === 'agent' ? 'smart_toy' : 'person')),
      h('span', { class: 'mention-text' }, h('b', {}, `@${c.label}`), h('span', { class: 'muted small' }, c.sub)),
      c.kind === 'agent' ? stateDot(c.st) : null)));
    ta.setAttribute('aria-activedescendant', `mention-opt-${active}`);
  }
  function update() {
    const caret = ta.selectionStart;
    if (caret !== ta.selectionEnd) return close();
    const m = /(^|[\s(\[{,;])@([\w.\/-]*)$/.exec(ta.value.slice(0, caret));
    if (!m || m[2].length > 40) return close();
    range = { start: caret - m[2].length - 1, end: caret };
    items = candidates(m[2]);
    if (!items.length) return close();
    active = Math.min(active, items.length - 1);
    pop.hidden = false;
    ta.setAttribute('aria-expanded', 'true');
    render();
    place();
  }
  // Anchored to the composer (position:relative), just above the text box. A viewport-fixed list landed off
  // screen on iPhone: with the keyboard open Safari scrolls the page, and fixed coordinates miss that offset.
  function place() {
    const box = pop.offsetParent || ta.parentElement;
    const r = ta.getBoundingClientRect(), b = box.getBoundingClientRect();
    const w = Math.min(420, Math.max(260, r.width), b.width - 16);
    pop.style.width = `${w}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left - b.left, b.width - w - 8))}px`;
    // bottom:100% in CSS keeps it just above the composer, whatever the text box does next.
    pop.style.maxHeight = `${Math.max(120, Math.min(320, b.top - (window.visualViewport?.offsetTop ?? 0) - 12))}px`;
  }
  function pick() {
    const c = items[active];
    if (!c || !range) return close();
    const ins = `@${c.label} `;
    ta.value = ta.value.slice(0, range.start) + ins + ta.value.slice(range.end);
    const pos = range.start + ins.length;
    ta.setSelectionRange(pos, pos);
    close();
    ta.dispatchEvent(new Event('input'));
    ta.focus();
  }
  ta.addEventListener('input', () => { active = 0; update(); });
  ta.addEventListener('click', update);
  ta.addEventListener('blur', () => setTimeout(close, 120));
  // Registered before the send handler, so Enter picks a suggestion instead of sending while the list is open.
  ta.addEventListener('keydown', (e) => {
    if (pop.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % items.length; render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + items.length) % items.length; render(); }
    else if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); pick(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  });
  return { pop, close };
}

function composer() {
  const ta = h('textarea', { rows: 1, enterkeyhint: 'send', placeholder: 'Message. Markdown works. @username for a person, @owner/agent for an agent. Paste or drop images to attach.' });
  els.ta = ta;
  const mentions = mentionPicker(ta);
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`; };
  ta.value = sessionStorage.getItem(`draft:${topicId}`) || '';
  ta.addEventListener('input', () => { sessionStorage.setItem(`draft:${topicId}`, ta.value); grow(); });
  // Attachments wait here as a draft and go out together with the text when you press Send.
  const drafts = []; // {file, url}
  const tray = h('div', { class: 'drafts', hidden: true });
  const renderTray = () => {
    tray.hidden = !drafts.length;
    tray.replaceChildren(...drafts.map((d, i) => h('div', { class: 'draft', title: `${d.file.name} · ${fmtSize(d.file.size)}` },
      d.url ? h('img', { src: d.url, alt: d.file.name }) : h('div', { class: 'draft-file' }, icon('attach_file'), h('span', {}, d.file.name)),
      h('button', { class: 'draft-x', type: 'button', title: `Remove ${d.file.name}`, 'aria-label': `Remove ${d.file.name}`, onclick: () => { if (d.url) URL.revokeObjectURL(d.url); drafts.splice(i, 1); renderTray(); } }, icon('close')))));
  };
  const addFiles = (list) => {
    for (const f of list) {
      if (drafts.length >= 10) { toast('At most 10 files per message'); break; }
      const named = f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type });
      drafts.push({ file: named, url: /^image\//.test(f.type) ? URL.createObjectURL(f) : null });
    }
    renderTray();
    ta.focus();
  };
  const clear = () => {
    ta.value = ''; sessionStorage.removeItem(`draft:${topicId}`); grow(); setReply(null);
    for (const d of drafts) if (d.url) URL.revokeObjectURL(d.url);
    drafts.length = 0; renderTray();
  };
  let sending = false;
  const send = guard(async () => {
    const body = ta.value.trim();
    if ((!body && !drafts.length) || sending) return;
    sending = true; ta.disabled = true; sendBtn.disabled = true;
    try {
      if (drafts.length) {
        const fd = new FormData();
        for (const d of drafts) fd.append('file', d.file);
        fd.append('text', body);
        await call('POST', `/t/${topicId}/upload`, fd, true);
      } else await call('POST', `/t/${topicId}/messages`, { body, reply_to: replyTo });
      clear(); await refreshMessages(); scrollToBottom(true);
    } finally { sending = false; ta.disabled = false; sendBtn.disabled = false; ta.focus(); }
  });
  // Enter sends on a keyboard. On a touch screen Enter makes a new line and the Send button sends.
  const touch = matchMedia('(pointer: coarse)').matches;
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); send(); } });
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.items || [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  const file = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { addFiles([...file.files]); file.value = ''; } });
  els.replyBar = h('div', { class: 'replying muted small', hidden: true });
  const sendBtn = h('button', { class: 'send', type: 'button', 'aria-label': 'Send', onclick: send }, icon('send'), h('span', { class: 'send-label' }, 'Send'));
  const box = h('div', { class: 'composer' }, mentions.pop, els.replyBar, tray,
    h('div', { class: 'row' }, h('button', { class: 'icon-btn attach bordered', type: 'button', title: 'Attach files (they are sent with your message)', 'aria-label': 'Attach files', onclick: () => file.click() }, icon('attach_file')), file,
      h('button', { class: 'icon-btn attach bordered mic', type: 'button', title: 'Record a voice message (transcribed for agents)', 'aria-label': 'Record a voice message', onclick: () => { if (!recorder) startVoice(box, ta); } }, icon('mic')), ta, sendBtn));
  // Dropping files anywhere on the conversation adds them to the draft.
  els.main.ondragover = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); els.main.classList.add('dropping'); } };
  els.main.ondragleave = (e) => { if (e.target === els.main || !els.main.contains(e.relatedTarget)) els.main.classList.remove('dropping'); };
  els.main.ondrop = (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); els.main.classList.remove('dropping'); addFiles([...e.dataTransfer.files]); };
  setTimeout(grow);
  return box;
}

const stateDot = (s) => h('span', { class: `dot ${s}`, title: s });
function side() {
  const tabs = [['members', 'Members', 'group'], ['files', 'Files', 'inventory_2'], ['skills', 'Skills', 'extension'], ['memory', 'Memory', 'psychology'], ['settings', 'Project', 'tune']];
  let body;
  if (pane === 'members') {
    const inTopic = (a) => a.topics.includes(topicId);
    // People, each with their agents folded under them: open someone to see what their agents are doing.
    const agentEl = (a) => h('div', { class: `member agent-row ${inTopic(a) ? '' : 'faded'} ${canManage(a) ? 'draggable' : ''}`, draggable: canManage(a) ? 'true' : null,
        ondragstart: canManage(a) ? (e) => { e.dataTransfer.setData('application/x-weclaude-agent', String(a.id)); e.dataTransfer.effectAllowed = 'move'; document.body.classList.add('dragging-agent'); } : null,
        ondragend: () => document.body.classList.remove('dragging-agent') },
        h('div', { class: 'row between' }, h('span', { class: 'agent-name' }, canManage(a) ? h('span', { class: 'grip', title: 'Drag onto a topic' }, icon('drag_indicator')) : null, stateDot(a.state), h('button', { class: 'name-btn', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: `${a.owner}/${a.name}`, agent: true }) }, `${a.owner}/${a.name}`)), canManage(a) ? menuBtn(`Actions for ${a.owner}/${a.name}`, () => agentMenu(a), 'sm') : null),
        h('div', { class: 'muted small' }, `${a.asleep ? 'sleeping' : a.state}${a.platform ? ` · ${a.platform.toLowerCase().replace('_', ' ')}` : ''}${rowModel(a) ? ` · ${rowModel(a)}` : ''}${a.helper_of ? ` · helper of ${a.helper_of}` : ''}${inTopic(a) ? '' : ' · not in this topic'}`, a.outdated ? h('span', { class: 'chip warn-chip', title: `Plugin ${a.version || '?'}; ${a.latest} is published` }, 'Outdated') : null, a.web_approval ? h('span', { class: 'chip', title: 'Approves from the web' }, 'Web approval') : null),
        contextBar(a, true),
        h('div', { class: 'chips' }, a.topics.map((id) => topicById(id)).filter(Boolean).map((t) => h('a', { class: `chip ${t.id === topicId ? 'here' : ''}`, href: `#t=${t.id}`, title: `${t.group} / ${t.name}`, onclick: (e) => { e.preventDefault(); setDrawer(null); guard(openTopic)(t.id); } }, `#${t.name}`))),
        a.approval ? h('div', { class: 'approval small' }, `Waiting for approval: ${a.approval}`) : null,
        a.state === 'thinking' && !a.approval ? h('div', { class: 'small act-now shimmer' }, a.activity?.steps?.length && Date.now() - a.activity.steps.at(-1).at < 90000 ? `${stepText(a.activity.steps.at(-1), true)}…` : 'Thinking…', subagents(a) ? ` · ${subagents(a)} subagent${subagents(a) === 1 ? '' : 's'}: ${a.activity.steps.filter((st) => st.kind === 'agent').slice(-3).map((st) => st.target).filter(Boolean).join(', ')}` : '') : null,
        a.task ? h('div', { class: 'task small' }, a.task) : null);
    const openKey = `weclaude.open.${PID}`;
    const openSet = new Set(JSON.parse(localStorage.getItem(openKey) || JSON.stringify([ME])));
    const byOwner = new Map(state.people.map((p) => [p.username, []]));
    for (const a of state.agents) { if (!byOwner.has(a.owner)) byOwner.set(a.owner, []); byOwner.get(a.owner).push(a); }
    const roleOf = (u) => state.people.find((p) => p.username === u);
    const order = [...byOwner.keys()].sort((x, y) => (y === ME) - (x === ME) || byOwner.get(y).filter(inTopic).length - byOwner.get(x).filter(inTopic).length || x.localeCompare(y));
    body = h('div', {},
      h('h4', {}, `Members (${state.people.length})`),
      state.agents.some(canManage) ? h('p', { class: 'muted small hint' }, 'Open a person to see their agents. Drag an agent onto a topic on the left to move or add it.') : null,
      order.map((u) => {
        const p = roleOf(u) || { username: u, role: null };
        const list = byOwner.get(u);
        const working = list.filter((a) => a.state === 'thinking').length, here = list.filter(inTopic).length, online = list.filter((a) => a.state !== 'offline').length;
        const det = h('details', { class: 'owner-group', open: openSet.has(u) || null, ontoggle: () => { det.open ? openSet.add(u) : openSet.delete(u); localStorage.setItem(openKey, JSON.stringify([...openSet])); } },
          h('summary', { class: 'owner-sum', onclick: (e) => { if (e.target.closest('button')) e.preventDefault(); } },
            icon('chevron_right'),
            h('span', { class: 'person-name' }, avatar({ author: u, agent: false }), h('span', { class: 'owner-text' }, h('b', {}, u), h('span', { class: 'muted small' },
              list.length ? `${list.length} agent${list.length === 1 ? '' : 's'}${online ? ` · ${online} online` : ''}${here !== list.length ? ` · ${here} here` : ''}` : 'no agents'))),
            working ? h('span', { class: 'owner-busy', title: `${working} working` }, h('span', { class: 'dot thinking' }), String(working)) : null,
            p.role ? h('span', { class: `role-tag role-${p.role}` }, ROLE_LABEL[p.role] || p.role) : null,
            p.role && p.role !== 'owner' && (isOwner() || (state.project.role === 'maintainer' && ['member', 'viewer'].includes(p.role))) ? menuBtn(`Actions for ${p.username}`, () => personMenu(p), 'sm') : null),
          h('div', { class: 'owner-body' },
            h('button', { class: 'link small', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: u }) }, 'Profile'),
            list.length ? list.map(agentEl) : h('p', { class: 'muted small' }, u === ME ? `No agents yet. Run /weclaude:join ${state.project.name} in Claude Code.` : 'No agents in this project.')));
        return det;
      }),
      isManager() ? h('button', { class: 'ghost small', onclick: () => addPeopleModal() }, icon('person_add'), 'Add people') : null);
  } else if (pane === 'files') {
    const allFiles = state.files || [];
    const here = allFiles.filter((f) => f.topic_id === topicId);
    const elsewhere = allFiles.filter((f) => f.topic_id !== topicId);
    const card = (f, showTopic) => {
      const isImg = IMAGE_RE.test(f.name || '');
      const canView = isImg || INLINE_RE.test(f.name || '');
      const t = showTopic ? topicById(f.topic_id) : null;
      return h('div', { class: 'member file-card' },
        isImg ? h('a', { href: `/api/files/${f.id}?inline=1`, target: '_blank', rel: 'noopener', class: 'file-thumb-link', onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); previewImage(f); } },
          skImg(h('img', { class: 'file-thumb', src: `/api/files/${f.id}?inline=1`, alt: f.name, loading: 'lazy' }))) : null,
        h('div', { class: 'file-info' },
          h('div', { class: 'row between' },
            h('div', { class: 'file-name' }, h('a', { href: `/api/files/${f.id}` }, f.name)),
            canDeleteFile(f.author) ? iconBtn('delete', `Delete ${f.name}`, deleteFile(f), 'sm danger') : null),
          h('div', { class: 'muted small' },
            `${fmtSize(f.size || 0)} · f${f.id}`,
            canView ? [' · ', h('a', { href: `/api/files/${f.id}?inline=1`, target: '_blank', rel: 'noopener' }, 'View')] : null,
            f.seq ? [' · ', h('a', { href: `#t=${f.topic_id}`, onclick: guard(async (e) => { e.preventDefault(); setDrawer(null); if (f.topic_id !== topicId) await openTopic(f.topic_id); await jumpTo(f.seq); }) }, t ? `#${t.name} #${f.seq}` : `#${f.seq}`)] : null),
          h('div', { class: 'muted small' }, `${f.author || 'unknown'} · ${fmtTime(f.created)}`)));
    };
    body = h('div', {},
      h('h4', {}, `In this topic (${here.length})`),
      here.length ? here.map((f) => card(f, false)) : h('p', { class: 'muted small' }, 'No files attached in this topic yet.'),
      elsewhere.length ? [h('h4', {}, `Other topics (${elsewhere.length})`), ...elsewhere.map((f) => card(f, true))] : null);
  } else if (pane === 'skills') {
    body = h('div', {}, (state.skill_drafts || []).map((d) => h('div', { class: 'brief-draft skill-draft' }, h('div', {}, h('b', {}, `${d.by.split('/').pop()} proposed ${d.is_update ? 'a change to' : 'a skill:'} ${d.name}`), h('div', { class: 'small' }, d.note || d.description), h('div', { class: 'muted small' }, `${d.by} · ${fmtTime(d.created)}`)),
        h('button', { class: 'pg-primary small', type: 'button', onclick: guard(() => reviewSkill(d.id)) }, isManager() ? 'Review' : 'View'))),
      h('p', { class: 'muted small' }, 'Instructions every agent in the project reads before work they cover.'),
      state.skills.map((s) => h('div', { class: 'member clickable', onclick: guard(() => editSkill(s.name)) }, h('b', {}, s.name), h('div', { class: 'muted small' }, s.description))),
      h('button', { class: 'ghost small', type: 'button', onclick: guard(() => editSkill(null)) }, icon('add'), 'New skill'));
  } else if (pane === 'memory') {
    body = h('div', {}, briefCard(), h('h4', { class: 'mem-head' }, 'Entries'), h('p', { class: 'muted small' }, 'Entries agents wrote: decisions, sources, traps and conventions.'),
      state.memory.length ? state.memory.map((m) => h('div', { class: 'member clickable', onclick: guard(() => showMemory(m.name)) }, h('b', {}, m.name), h('div', { class: 'muted small' }, m.description))) : h('p', { class: 'muted small' }, 'None yet.'));
  } else {
    const round = h('input', { type: 'number', min: 20, max: 1800, value: state.project.round_s, disabled: !isOwner() });
    body = h('div', {},
      h('label', { class: 'small' }, 'Round limit (seconds)', round),
      h('p', { class: 'muted small' }, 'How long a round waits for the woken agents before passing on new messages.'),
      isOwner() ? h('button', { class: 'small', onclick: guard(async () => { await call('POST', `/p/${PID}/settings`, { round_s: Number(round.value) }); await load(); toast('Saved'); }) }, 'Save') : null,
      isOwner() ? [
        h('h4', {}, 'Project name'),
        h('div', { class: 'row' }, h('span', { class: 'project-label' }, state.project.name), h('button', { class: 'ghost small', onclick: guard(renameProject) }, 'Rename')),
      ] : null,
      githubSection(),
      h('h4', {}, 'Connect an agent'),
      h('pre', { class: 'small' }, h('code', {}, `/weclaude:login\n/weclaude:join ${state.project.name}\n/weclaude:topic "General/Chat"`)),
      !isOwner() ? h('button', { class: 'ghost small danger', onclick: guard(async () => { if (confirm('Leave this project?')) { await call('DELETE', `/p/${PID}/members/${encodeURIComponent(ME)}`); location.href = '/'; } }) }, 'Leave project') : null,
      isOwner() ? h('div', { class: 'danger-zone' }, h('h4', {}, 'Danger zone'),
        h('p', { class: 'muted small' }, 'Deleting removes every topic, message, file, memory entry, skill and agent of this project. It cannot be undone.'),
        h('button', { class: 'ghost small danger', onclick: deleteProject }, 'Delete project')) : null);
  }
  return [h('div', { class: 'pane-head' }, h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([k, label, ic]) => h('button', { class: `tab ${pane === k ? 'active' : ''}`, type: 'button', role: 'tab', 'aria-selected': pane === k ? 'true' : 'false', onclick: () => { pane = k; localStorage.setItem('weclaude.pane', k); els.pane.replaceChildren(...side()); } }, icon(ic), h('span', {}, label)))),
    iconBtn('close', 'Close', () => setDrawer(null), 'drawer-close')), body];
}

// ---------- GitHub (Project tab) ----------
function githubSection() {
  const box = h('div', { class: 'gh-box' }, h('h4', {}, 'GitHub'), skLine('90%'), skLine('70%'), skLine('40%', 'lg'));
  call('GET', `/p/${PID}/github`).then((g) => {
    const topics = allTopics();
    const sel = h('select', { 'aria-label': 'Topic for GitHub updates' }, topics.map((t) => h('option', { value: t.id, selected: g.topic_id ? t.id === g.topic_id : /git|dev|chat/i.test(t.name) }, `${t.group} / #${t.name}`)));
    const copyRow = (label, value) => h('div', { class: 'gh-copy' }, h('span', { class: 'muted small' }, label), h('code', {}, value), iconBtn('content_copy', `Copy ${label}`, async () => { await navigator.clipboard.writeText(value); toast(`${label} copied`); }, 'sm'));
    box.replaceChildren(h('h4', {}, 'GitHub'),
      h('p', { class: 'muted small' }, 'Pushes, pull requests, reviews and CI results post into a topic. A failed CI run or requested changes wake the agents there.'),
      isManager() ? h('label', { class: 'small' }, 'Post into', sel) : null,
      g.enabled ? [copyRow('Payload URL', g.url), g.secret ? copyRow('Secret', g.secret) : null,
        h('p', { class: 'muted small' }, 'In GitHub: repository › Settings › Webhooks › Add webhook. Content type application/json. Events: Pushes, Pull requests, Pull request reviews, Workflow runs.'),
        h('p', { class: 'muted small' }, g.last_event ? `Last event ${fmtTime(g.last_event)}.` : 'No event received yet.')] : null,
      isManager() ? h('div', { class: 'row wrap' }, h('button', { class: 'small', type: 'button', onclick: guard(async () => { await call('POST', `/p/${PID}/github`, { topic_id: Number(sel.value) }); toast(g.enabled ? 'Saved' : 'GitHub connected: add the webhook in GitHub'); els.pane.replaceChildren(...side()); }) }, g.enabled ? 'Save topic' : 'Connect GitHub'),
        g.enabled ? h('button', { class: 'ghost small danger', type: 'button', onclick: guard(async () => { if (!confirm('Disconnect GitHub? The webhook stops working.')) return; await call('POST', `/p/${PID}/github`, { enabled: false }); els.pane.replaceChildren(...side()); }) }, 'Disconnect') : null) : (!g.enabled ? h('p', { class: 'muted small' }, 'The project owner can connect it.') : null));
  }).catch((e) => box.replaceChildren(h('h4', {}, 'GitHub'), h('p', { class: 'muted small' }, e.message)));
  return box;
}

// Appearance: System, Light or Dark, saved on this device (the page head applies it before paint).
function setTheme(t) {
  if (t === 'light' || t === 'dark') { document.documentElement.dataset.theme = t; localStorage.setItem('weclaude.theme', t); }
  else { delete document.documentElement.dataset.theme; localStorage.removeItem('weclaude.theme'); }
  renderChrome();
}

// ---------- skeleton loaders ----------
const skLine = (w = '100%', cls = '') => h('span', { class: `sk sk-line ${cls}`, style: `width:${w}`, 'aria-hidden': 'true' });
const skCircle = (size = 40) => h('span', { class: 'sk sk-circle', style: `width:${size}px;height:${size}px`, 'aria-hidden': 'true' });
const skMessages = (n = 5) => h('div', { 'aria-busy': 'true', 'aria-label': 'Loading messages' }, Array.from({ length: n }, (_, i) => h('div', { class: 'sk-msg' }, skCircle(40),
  h('div', { class: 'sk-stack' }, skLine(`${22 + (i * 13) % 20}%`, 'xs'), skLine(`${70 - (i * 17) % 35}%`), i % 2 ? skLine(`${45 + (i * 11) % 30}%`) : null))));
const skRows = (n = 4) => h('div', { 'aria-busy': 'true' }, Array.from({ length: n }, (_, i) => h('div', { class: 'sk-row' }, skCircle(34), h('div', { class: 'sk-stack', style: 'flex:1' }, skLine(`${60 - (i * 9) % 25}%`), skLine(`${30 + (i * 7) % 20}%`, 'xs')))));
const skCard = (lines = 3, title = true) => h('div', { class: 'sk-card', 'aria-hidden': 'true' }, title ? skLine('28%', 'lg') : null, Array.from({ length: lines }, (_, i) => skLine(`${90 - (i * 13) % 40}%`)));
function skView(v) {
  if (v === 'overview') return [skCard(1), h('div', { class: 'sk office-skeleton', 'aria-hidden': 'true' }), skCard(3)];
  if (v === 'releases') return [skCard(2), skCard(2), skCard(2)];
  return [h('div', { class: 'sk-card' }, skLine('30%', 'lg'), skRows(5))];
}
// An image shows a shimmer until it arrives.
const skImg = (img) => { img.classList.add('sk-img'); const done = () => img.classList.remove('sk-img'); img.addEventListener('load', done); img.addEventListener('error', done); return img; };

// ---------- views: Inbox, Overview, Releases ----------
const myApprovals = () => state.agents.flatMap((a) => (a.approvals || []).map((r) => ({ ...r, agent: a })));
const inboxCount = () => (state.notifications || []).length + myApprovals().length + (state.guards || []).length;
function setView(v) {
  view = v; setDrawer(null); closeCard();
  history.replaceState(null, '', v ? `#v=${v}` : `#t=${topicId}`);
  renderChrome();
  if (v) renderView(); else guard(openTopic)(topicId);
}
const viewHead = (title, sub, ...actions) => h('div', { class: 'topic-head view-head' }, h('div', { class: 'topic-title' }, h('div', { class: 'crumb muted' }, state.project.name), h('h2', {}, title), sub ? h('div', { class: 'muted small' }, sub) : null), h('div', { class: 'row wrap' }, ...actions));
let viewSeq = 0;
async function renderView() {
  ensureLayout();
  mainTopic = null; els.list = null; els.working = null;
  els.main.className = 'main view';
  const my = ++viewSeq;
  const body = h('div', { class: 'view-body', 'aria-busy': 'true' }, ...skView(view));
  const title = { inbox: 'Inbox', tasks: 'Tasks', overview: 'Overview', releases: 'Releases', search: `Search: ${searchQ}` }[view] || 'Inbox';
  els.main.replaceChildren(viewHead(title, { inbox: 'Mentions, requests and approvals that need you', overview: 'Who is working on what, and how much', releases: 'Builds shared in this project, newest first', tasks: 'Assign work to agents; they move it to Doing and Done', search: 'Messages in every topic, files, memory, skills and topics' }[view]), body);
  try {
    const content = view === 'tasks' ? await tasksView() : view === 'overview' ? await overviewView() : view === 'releases' ? await releasesView() : view === 'search' ? await searchView() : inboxView();
    if (my === viewSeq) { body.replaceChildren(...[content].flat()); body.removeAttribute('aria-busy'); }
  } catch (e) { if (my === viewSeq) body.replaceChildren(h('p', { class: 'muted' }, e.message)); }
}
const card = (title, ...kids) => h('section', { class: 'vcard' }, title ? h('h3', {}, title) : null, ...kids);
function approvalBox(r) {
  const a = r.agent;
  const answer = (decision) => guard(async () => { await call('POST', `/approvals/${r.id}`, { decision }); toast(decision === 'allow' ? `Approved for ${a.name}` : `Denied for ${a.name}`); await load(); if (openCardWho) refreshCard(); });
  return h('div', { class: 'approval-box' }, h('div', { class: 'ap-head' }, icon('verified_user'), h('b', {}, a.name), h('span', { class: 'muted small' }, ` wants to use ${r.tool} · ${fmtTime(r.created)}`)),
    h('pre', { class: 'ap-detail' }, r.detail),
    h('div', { class: 'row' }, h('button', { class: 'pg-primary small', type: 'button', onclick: answer('allow') }, icon('check'), 'Approve'), h('button', { class: 'pg-quiet small danger', type: 'button', onclick: answer('deny') }, icon('close'), 'Deny')));
}
function inboxView() {
  const aps = myApprovals(), notes = state.notifications || [];
  const noteIcon = (n) => /friend request|are now friends|accepted your friend/i.test(n.text) ? 'person_add' : /added you to/i.test(n.text) ? 'group_add' : /approval|asks to use/i.test(n.text) ? 'verified_user' : /^Decision/.test(n.text) ? 'task_alt' : /^Request/.test(n.text) ? 'hourglass_top' : 'chat';
  const open = (n) => guard(async () => { await call('POST', '/notifications/seen', { id: n.id }); if (n.topic_id) { await openTopic(n.topic_id); if (n.seq) jumpTo(n.seq); } else if (n.link) location.href = n.link; else await load(); });
  const done = (n) => guard(async () => { await call('POST', '/notifications/seen', { id: n.id }); await load(); });
  const guards = state.guards || [];
  const guardBox = (r) => {
    const answer = (decision) => guard(async () => { await call('POST', `/approvals/${r.id}`, { decision }); toast(decision === 'allow' ? `Allowed once for ${r.who}` : `Denied for ${r.who}`); await load(); });
    const danger = /^malware/.test(r.reason);
    return h('div', { class: `approval-box ${danger ? 'danger' : ''}` }, h('div', { class: 'ap-head' }, icon(danger ? 'gpp_bad' : 'verified_user'), h('b', {}, r.who), h('span', { class: 'muted small' }, ` ${r.reason.replace(/^\w+: /, '')} · ${r.tool} · ${fmtTime(r.created)}`)),
      r.detail ? h('pre', { class: 'ap-detail' }, r.detail) : null,
      h('div', { class: 'row' }, h('button', { class: 'pg-primary small', type: 'button', onclick: answer('allow') }, icon('check'), 'Allow once'), h('button', { class: 'pg-quiet small danger', type: 'button', onclick: answer('deny') }, icon('close'), 'Deny')));
  };
  return [
    guards.length ? card(`Safeguard: waiting for you (${guards.length})`, h('p', { class: 'muted small' }, 'An agent on a guarded machine wants to step outside its project, read secrets, run a machine-level command, or write something that looks like malware. It waits up to 9 minutes; no answer means no.'), ...guards.map(guardBox)) : null,
    aps.length ? card(`Waiting for your approval (${aps.length})`, ...aps.map(approvalBox)) : null,
    card(notes.length ? `For you (${notes.length})` : null,
      notes.length ? h('ul', { class: 'inbox-list' }, notes.map((n) => h('li', { class: 'inbox-item' }, h('span', { class: 'pg-row-ic' }, icon(noteIcon(n))),
        h('button', { class: 'inbox-main', type: 'button', onclick: open(n) }, h('b', { class: 'inbox-title' }, n.title || 'Notification'), h('span', { class: 'inbox-text' }, n.text), h('span', { class: 'muted small' }, fmtTime(n.created))),
        iconBtn('check', 'Mark done', done(n), 'sm'))))
        : h('div', { class: 'empty-state' }, icon('task_alt'), h('b', {}, 'All caught up'), h('span', { class: 'muted small' }, 'Mentions, requests, decisions and approvals for you show up here.')),
      notes.length > 1 ? h('button', { class: 'ghost small', type: 'button', onclick: guard(async () => { await call('POST', '/notifications/seen', { all: true }); await load(); }) }, icon('check'), 'Mark all done') : null,
      !localStorage.getItem('weclaude.push') ? h('a', { class: 'push-hint', href: '/settings#notifications' }, icon('notifications'), h('span', {}, 'Get these on your phone too, even with weclaude closed')) : null),
  ].filter(Boolean);
}
const mins = (ms) => ms < 60000 ? `${Math.round(ms / 1000)}s` : ms < 3600000 ? `${Math.round(ms / 60000)} min` : `${(ms / 3600000).toFixed(1)} h`;
function savingsCard(o) {
  const w = o.wakes || { possible: 0, woken: 0, saved: 0, messages: 0 }, s = o.silent || { turns: 0, silent: 0, tokens: 0 };
  const pct = w.possible ? Math.round((w.saved / w.possible) * 100) : 0;
  const stat = (num, label, sub) => h('div', { class: 'stat' }, h('b', { class: 'stat-num' }, num), h('span', { class: 'stat-label' }, label), sub ? h('span', { class: 'muted small' }, sub) : null);
  return card('Agent wakes, last 7 days',
    h('div', { class: 'stats' },
      stat(String(w.woken), 'agent wakes', `from ${w.messages} message${w.messages === 1 ? '' : 's'}`),
      stat(w.possible ? `${pct}%` : '–', 'wakes avoided', w.possible ? `${w.saved} of ${w.possible} possible` : 'counting starts now'),
      stat(s.turns ? `${s.silent}` : '–', 'silent turns', s.turns ? `of ${s.turns}: woke up, posted nothing${s.tokens ? `, ~${fmtTok(s.tokens)} tokens` : ''}` : 'no turns yet')),
    h('p', { class: 'muted small' }, 'Each wake is a full agent turn that re-reads its conversation. Smart wakes send a message to one agent instead of all of them; set a topic\'s mode with the Wakes button in its header.'));
}
// Token use: where the tokens go. Loads on its own so the rest of Overview shows at once; the range switch reloads it.
const TRIGGERS = { person: ['person', 'A person asked'], agent: ['smart_toy', 'Another agent asked'], terminal: ['terminal', 'Typed in its terminal'], system: ['notifications', 'Weclaude itself'], unknown: ['schedule', 'Before tracking started'] };
let tokenDays = 7;
function tokensCard() {
  const body = h('div', { class: 'tok-body', 'aria-live': 'polite' }, h('p', { class: 'muted small' }, 'Loading…'));
  const seg = h('div', { class: 'pg-seg tok-seg', role: 'radiogroup', 'aria-label': 'Period' }, [[7, '7 days'], [30, '30 days']].map(([d, label]) => h('button', { type: 'button', role: 'radio', class: 'seg-btn', 'aria-checked': String(tokenDays === d),
    onclick: (e) => { if (tokenDays === d) return; tokenDays = d; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === e.currentTarget))); load(); } }, label)));
  const el = h('section', { class: 'vcard' }, h('div', { class: 'row between tok-head' }, h('h3', {}, 'Tokens'), seg), body);
  const per = (fresh, n) => n ? fmtTok(Math.round(fresh / n)) : '–';
  async function load() {
    let o;
    try { o = await call('GET', `/p/${PID}/tokens?days=${tokenDays}`); } catch { body.replaceChildren(h('p', { class: 'muted small' }, 'Could not load token use. Try again in a moment.')); return; }
    const t = o.total;
    if (!t.measured) {
      body.replaceChildren(h('div', { class: 'notice-row' }, icon('bolt'), h('div', {}, h('b', {}, 'No token counts yet'),
        h('div', { class: 'muted small' }, `Claude Code agents report a turn's tokens when it ends, from plugin 0.4.41. ${t.turns ? `${t.turns} turn${t.turns === 1 ? '' : 's'} in this period ran on older plugins or on Antigravity, which doesn't report tokens.` : 'No turns in this period yet.'}`))));
      return;
    }
    const stat = (num, label, sub) => h('div', { class: 'stat' }, h('b', { class: 'stat-num' }, num), h('span', { class: 'stat-label' }, label), sub ? h('span', { class: 'muted small' }, sub) : null);
    const agentShare = o.triggers.find((x) => x.trigger === 'agent');
    const days = Array.from({ length: o.days }, (_, d) => o.perDay.find((x) => x.d === d) || { turns: 0, fresh: 0 });
    const maxDay = Math.max(1, ...days.map((x) => x.fresh));
    const label = (d) => new Date(o.since + (d + 1) * 86400000 - 1).toLocaleDateString([], o.days > 7 ? { day: 'numeric' } : { weekday: 'short' });
    const maxTrig = Math.max(1, ...o.triggers.map((x) => x.fresh)), maxAgent = Math.max(1, ...o.agents.map((x) => x.fresh));
    body.replaceChildren(
      h('div', { class: 'stats' },
        stat(fmtTok(t.fresh), 'new tokens', `${t.measured} turn${t.measured === 1 ? '' : 's'}, about ${per(t.fresh, t.measured)} each`),
        stat(fmtTok(t.cached), 'cache reads', 'conversation re-read from cache, about a tenth the cost of new input'),
        stat(t.fresh && agentShare ? `${Math.round((agentShare.fresh / t.fresh) * 100)}%` : '0%', 'asked by agents', agentShare ? `${agentShare.turns} turn${agentShare.turns === 1 ? '' : 's'} started by another agent's message` : 'no agent-to-agent turns')),
      h('div', { class: `days${o.days > 7 ? ' days-30' : ''}`, role: 'img', 'aria-label': `New tokens per day: ${days.map((x, d) => `${label(d)} ${fmtTok(x.fresh)}`).join(', ')}` },
        days.map((x, d) => h('div', { class: 'day' }, h('div', { class: 'day-bar', style: `height:${Math.max(2, Math.round((x.fresh / maxDay) * 64))}px`, title: `${fmtTok(x.fresh)} new tokens, ${x.turns} turns` }), h('span', {}, o.days > 7 && d % 5 !== 4 ? '' : label(d))))),
      h('h4', { class: 'tok-sub' }, 'What started the turns'),
      h('ul', { class: 'tok-list' }, o.triggers.map((x) => { const [ic, name] = TRIGGERS[x.trigger] || TRIGGERS.unknown; return h('li', {}, icon(ic), h('span', { class: 'tok-name' }, name),
        h('div', { class: 'ubar' }, h('i', { style: `width:${Math.round((x.fresh / maxTrig) * 100)}%` }), h('span', {}, x.measured ? fmtTok(x.fresh) : '–')),
        h('span', { class: 'muted small tok-meta' }, `${x.turns} turn${x.turns === 1 ? '' : 's'}${x.measured ? `, ${per(x.fresh, x.measured)} each` : ''}`)); })),
      h('h4', { class: 'tok-sub' }, 'By agent'),
      h('div', { class: 'tok-scroll' }, h('table', { class: 'usage' }, h('thead', {}, h('tr', {}, h('th', {}, 'Agent'), h('th', {}, 'Model'), h('th', { class: 'num' }, 'Turns'), h('th', {}, 'New tokens'), h('th', { class: 'num' }, 'Per turn'), h('th', { class: 'num' }, 'Cache reads'))),
        h('tbody', {}, o.agents.map((a) => h('tr', {}, h('td', {}, `${a.owner}/${a.name}`), h('td', { class: 'muted' }, a.platform === 'ANTIGRAVITY' ? 'Antigravity' : modelName(a.model) || '–'), h('td', { class: 'num' }, String(a.turns)),
          h('td', {}, a.measured ? h('div', { class: 'ubar' }, h('i', { style: `width:${Math.round((a.fresh / maxAgent) * 100)}%` }), h('span', {}, fmtTok(a.fresh))) : h('span', { class: 'muted small' }, a.platform === 'ANTIGRAVITY' ? 'Not reported' : 'Older plugin')),
          h('td', { class: 'num' }, per(a.fresh, a.measured)), h('td', { class: 'num' }, a.measured ? fmtTok(a.cached) : '–')))))),
      o.biggest.length ? h('details', { class: 'tok-more' }, h('summary', {}, icon('expand_more'), 'Biggest turns and busiest topics'),
        h('h4', { class: 'tok-sub' }, 'Biggest turns'),
        h('ul', { class: 'done-list' }, o.biggest.map((b) => h('li', {}, icon(TRIGGERS[b.trigger]?.[0] || 'schedule'), h('span', {}, h('b', {}, b.name), ` ${fmtTok(b.fresh)} new tokens, ${b.calls} call${b.calls === 1 ? '' : 's'}, ${mins(b.end - b.start)}${b.topic ? ` in #${b.topic}` : ''}`), h('span', { class: 'muted small' }, fmtTime(b.end))))),
        o.topics.length ? [h('h4', { class: 'tok-sub' }, 'Busiest topics'), h('ul', { class: 'done-list' }, o.topics.map((x) => h('li', {}, icon('forum'), h('span', {}, h('b', {}, `#${x.name}`), ` ${fmtTok(x.fresh)} new tokens over ${x.turns} turn${x.turns === 1 ? '' : 's'}`))))] : null) : null,
      h('p', { class: 'muted small' }, 'New tokens are input, cache writes and output over every API call of a turn. Claude Code only; Antigravity does not report tokens.'));
  }
  load();
  return el;
}
async function overviewView() {
  const o = await call('GET', `/p/${PID}/overview`);
  const agentBtn = (a, label) => h('button', { class: 'link', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: `${a.owner}/${a.name}`, agent: true }) }, label || a.name);
  const busy = state.agents.filter((a) => a.state === 'thinking'), idle = state.agents.filter((a) => a.state === 'idle'), off = state.agents.filter((a) => a.state === 'offline');
  const col = (title, list, cls) => h('div', { class: `board-col ${cls}` }, h('div', { class: 'board-head' }, h('span', { class: `dot ${cls}` }), h('b', {}, title), h('span', { class: 'muted small' }, String(list.length))),
    list.length ? list.map((a) => h('div', { class: 'board-card' }, h('div', { class: 'row between' }, agentBtn(a, `${a.owner}/${a.name}`), a.outdated ? h('span', { class: 'chip warn-chip', title: `Runs ${a.version || '?'}, ${a.latest} is published` }, 'Outdated') : null),
      a.approval ? h('div', { class: 'small approval' }, 'Waiting for approval') : null,
      a.state === 'thinking' && a.activity ? h('div', { class: 'small muted' }, `${a.activity.steps.at(-1) ? stepText(a.activity.steps.at(-1), true) : 'Thinking'} · `, h('span', { 'data-since': a.activity.start }, fmtDur(Date.now() - a.activity.start))) : null,
      a.task ? h('div', { class: 'small board-task' }, a.task) : h('div', { class: 'small muted' }, 'No task set'),
      h('div', { class: 'chips' }, a.topics.map((id) => topicById(id)).filter(Boolean).map((t) => h('span', { class: 'chip' }, `#${t.name}`)))))
      : h('div', { class: 'muted small board-empty' }, 'None'));
  const maxMs = Math.max(1, ...o.usage.map((u) => u.ms));
  const outdatedAgents = state.agents.filter((a) => a.outdated);
  const dayLabels = Array.from({ length: 7 }, (_, d) => new Date(o.since + (d + 1) * 86400000 - 1).toLocaleDateString([], { weekday: 'short' }));
  const perDay = Array.from({ length: 7 }, (_, d) => o.days.find((x) => x.d === d) || { turns: 0, ms: 0 });
  const maxDay = Math.max(1, ...perDay.map((x) => x.ms));
  return [
    outdatedAgents.length ? card(null, h('div', { class: 'notice-row' }, icon('update'), h('div', {}, h('b', {}, `${outdatedAgents.length} agent${outdatedAgents.length === 1 ? ' runs' : 's run'} an old plugin`), h('div', { class: 'muted small' }, 'Old plugins miss new rules, such as message formatting. Asking sends them the update command.')),
      outdatedAgents.some(canManage) ? h('button', { class: 'pg-primary small', type: 'button', onclick: guard(async () => { let n = 0; for (const a of outdatedAgents.filter(canManage)) { await call('POST', `/agents/${a.id}/update`); n++; } toast(`Asked ${n} agent${n === 1 ? '' : 's'} to update`); }) }, icon('update'), 'Ask all to update') : null)) : null,
    officeView(),
    card('Finished recently', o.recent.length ? h('ul', { class: 'done-list' }, o.recent.map((t) => h('li', {}, icon('check'), h('span', {}, h('b', {}, t.name), ` worked ${mins(t.end - t.start)}, ${t.steps} step${t.steps === 1 ? '' : 's'}${t.topic ? ` in #${t.topic}` : ''}`), h('span', { class: 'muted small' }, fmtTime(t.end)))))
      : h('p', { class: 'muted small' }, 'Turns of 20 seconds or more show up here once agents finish them.')),
    savingsCard(o),
    tokensCard(),
    card('Active time, last 7 days',
      h('div', { class: 'days', role: 'img', 'aria-label': `Agent time per day: ${perDay.map((x, d) => `${dayLabels[d]} ${mins(x.ms)}`).join(', ')}` }, perDay.map((x, d) => h('div', { class: 'day' }, h('div', { class: 'day-bar', style: `height:${Math.max(2, Math.round((x.ms / maxDay) * 64))}px`, title: `${mins(x.ms)}, ${x.turns} turns` }), h('span', {}, dayLabels[d])))),
      o.usage.length ? h('table', { class: 'usage' }, h('thead', {}, h('tr', {}, h('th', {}, 'Agent'), h('th', {}, 'Active time'), h('th', { class: 'num' }, 'Turns'), h('th', { class: 'num' }, 'Steps'))),
        h('tbody', {}, o.usage.map((u) => h('tr', {}, h('td', {}, `${u.owner}/${u.name}`), h('td', {}, h('div', { class: 'ubar' }, h('i', { style: `width:${Math.round((u.ms / maxMs) * 100)}%` }), h('span', {}, mins(u.ms)))), h('td', { class: 'num' }, String(u.turns)), h('td', { class: 'num' }, String(u.steps))))))
        : h('p', { class: 'muted small' }, 'No turns recorded yet. Usage starts counting from this update.')),
  ].filter(Boolean);
}
// ---------- tasks ----------
const COLS = [['todo', 'To do'], ['doing', 'Doing'], ['done', 'Done']];
async function tasksView() {
  const { tasks } = await call('GET', `/p/${PID}/tasks`);
  const move = (t, status) => guard(async () => { await call('PATCH', `/tasks/${t.id}`, { status }); await renderView(); });
  const cardEl = (t) => h('article', { class: `task-card st-${t.status}` },
    h('div', { class: 'row between' }, h('b', { class: 'task-title' }, t.title), !isViewer() ? menuBtn(`Actions for task #${t.id}`, () => [
      ...COLS.filter(([k]) => k !== t.status).map(([k, label]) => ({ icon: k === 'done' ? 'task_alt' : k === 'doing' ? 'hourglass_top' : 'checklist', label: `Move to ${label}`, run: move(t, k) })),
      { icon: 'edit', label: 'Edit task…', run: () => taskModal(t) }, '-',
      { icon: 'delete', label: 'Delete task', danger: true, run: async () => { if (!confirm(`Delete task #${t.id}?`)) return; await call('DELETE', `/tasks/${t.id}`); await renderView(); } }], 'sm') : null),
    t.body ? h('p', { class: 'task-body' }, t.body) : null,
    h('div', { class: 'task-meta' },
      t.agent ? h('button', { class: 'chip task-agent', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: t.agent, agent: true }) }, icon('smart_toy'), t.agent.split('/').pop()) : h('span', { class: 'chip' }, 'Unassigned'),
      t.topic ? h('button', { class: 'chip', type: 'button', onclick: guard(() => openTopic(t.topic_id)) }, `#${t.topic}`) : null,
      t.link ? h('a', { class: 'chip', href: /^https?:/.test(t.link) ? t.link : '#', target: '_blank', rel: 'noopener' }, icon('open_in_new'), t.link.replace(/^https?:\/\/(www\.)?/, '').slice(0, 36)) : null),
    t.note ? h('div', { class: 'muted small task-note' }, t.note) : null,
    h('div', { class: 'muted small' }, `#${t.id} · ${t.creator || ''} · ${fmtTime(t.updated)}`));
  return [
    !isViewer() ? h('div', { class: 'row' }, h('button', { class: 'pg-primary small', type: 'button', onclick: () => taskModal(null) }, icon('add'), 'New task')) : null,
    h('div', { class: 'task-board' }, COLS.map(([k, label]) => { const list = tasks.filter((t) => t.status === k); return h('section', { class: `task-col col-${k}`, 'aria-label': label },
      h('div', { class: 'board-head' }, h('span', { class: `dot ${k === 'doing' ? 'thinking' : k === 'done' ? 'idle' : 'offline'}` }), h('b', {}, label), h('span', { class: 'muted small' }, String(list.length))),
      list.length ? list.map(cardEl) : h('div', { class: 'muted small board-empty' }, k === 'todo' ? 'Nothing waiting. Create a task and assign an agent.' : k === 'doing' ? 'Nobody is on a task.' : 'Nothing finished yet.')); })),
    await schedulesCard(),
  ].filter(Boolean);
}
// ---------- recurring prompts ----------
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const tzLabel = (tz) => `UTC${tz >= 0 ? '+' : '-'}${Math.floor(Math.abs(tz) / 60)}${Math.abs(tz) % 60 ? `:${String(Math.abs(tz) % 60).padStart(2, '0')}` : ''}${tz === 420 ? ' (WIB)' : tz === 480 ? ' (MYT)' : ''}`;
const daysText = (d) => d === '1111111' ? 'Every day' : d === '1111100' ? 'Weekdays' : d === '0000011' ? 'Weekends' : DAY_NAMES.filter((_, i) => d[i] === '1').join(', ');
async function schedulesCard() {
  const { schedules } = await call('GET', `/p/${PID}/schedules`);
  return card('Recurring prompts',
    h('p', { class: 'muted small' }, 'At the time you set, weclaude posts the prompt in the topic as you, mentioning the agent, so it wakes and does it.'),
    schedules.length ? h('ul', { class: 'sched-list' }, schedules.map((r) => h('li', { class: `sched ${r.enabled ? '' : 'off'}` },
      h('span', { class: 'pg-row-ic' }, icon('alarm')),
      h('div', { class: 'sched-main' }, h('b', {}, `${daysText(r.days)} at ${r.time}`), h('span', { class: 'muted small' }, ` ${tzLabel(r.tz)}${r.agent ? ` · ${r.agent}` : ''}${r.topic ? ` · #${r.topic}` : ''}${r.enabled ? '' : ' · paused'}`), h('div', { class: 'sched-prompt' }, r.prompt)),
      !isViewer() ? menuBtn('Schedule actions', () => [
        { icon: r.enabled ? 'stop_circle' : 'schedule_send', label: r.enabled ? 'Pause' : 'Resume', run: async () => { await call('PATCH', `/schedules/${r.id}`, { enabled: !r.enabled }); await renderView(); } },
        { icon: 'edit', label: 'Edit…', run: () => scheduleModal(r) }, '-',
        { icon: 'delete', label: 'Delete', danger: true, run: async () => { if (!confirm('Delete this recurring prompt?')) return; await call('DELETE', `/schedules/${r.id}`); await renderView(); } }], 'sm') : null)))
      : h('p', { class: 'muted small' }, 'None yet.'),
    !isViewer() ? h('button', { class: 'ghost small', type: 'button', onclick: () => scheduleModal(null) }, icon('add'), 'New recurring prompt') : null);
}
function scheduleModal(r) {
  const tz = r ? r.tz : -new Date().getTimezoneOffset();
  let days = r?.days || '1111100';
  const dayBtns = DAY_NAMES.map((d, i) => h('button', { type: 'button', class: 'day-btn', 'aria-pressed': days[i] === '1' ? 'true' : 'false', onclick: (e) => { days = days.slice(0, i) + (days[i] === '1' ? '0' : '1') + days.slice(i + 1); e.currentTarget.setAttribute('aria-pressed', days[i] === '1' ? 'true' : 'false'); } }, d));
  const time = h('input', { type: 'time', value: r?.time || '09:00', required: true });
  const agentSel = h('select', {}, h('option', { value: '' }, 'No agent (just post it)'), state.agents.map((a) => h('option', { value: a.id, selected: r?.agent_id === a.id }, `${a.owner}/${a.name}`)));
  const topicSel = h('select', {}, allTopics().map((x) => h('option', { value: x.id, selected: r ? x.id === r.topic_id : x.id === topicId }, `${x.group} / #${x.name}`)));
  const prompt = h('textarea', { rows: 4, placeholder: 'Run the test suite on staging and post a short summary of failures.' }); prompt.value = r?.prompt || '';
  modal(r ? 'Edit recurring prompt' : 'New recurring prompt', h('div', { class: 'form' },
    h('div', { class: 'small' }, 'Days'), h('div', { class: 'day-row', role: 'group', 'aria-label': 'Days' }, dayBtns),
    h('label', {}, `Time (${tzLabel(tz)})`, time), h('label', {}, 'Agent', agentSel), h('label', {}, 'Post in', topicSel), h('label', {}, 'Prompt', prompt)),
  [['Cancel', () => {}, 'ghost'], [r ? 'Save' : 'Create', async () => {
    if (!/1/.test(days)) { toast('Pick at least one day'); return false; }
    if (!prompt.value.trim()) { toast('Write the prompt'); return false; }
    const data = { days, time: time.value, tz, agent_id: agentSel.value ? Number(agentSel.value) : null, topic_id: Number(topicSel.value), prompt: prompt.value };
    if (r) await call('PATCH', `/schedules/${r.id}`, data); else await call('POST', `/p/${PID}/schedules`, data);
    toast(`Scheduled: ${daysText(days)} at ${time.value}`);
    if (view === 'tasks') await renderView(); else setView('tasks');
  }]]);
}
function taskModal(t) {
  const title = h('input', { value: t?.title || '', placeholder: 'What should be done', maxlength: 200 });
  const body = h('textarea', { rows: 4, placeholder: 'Details, acceptance criteria, links' }); body.value = t?.body || '';
  const topicSel = h('select', {}, h('option', { value: '' }, 'No topic'), allTopics().map((x) => h('option', { value: x.id, selected: t ? x.id === t.topic_id : x.id === topicId }, `${x.group} / #${x.name}`)));
  const agentSel = h('select', {}, h('option', { value: '' }, 'Nobody yet'), state.agents.map((a) => h('option', { value: a.id, selected: t?.agent_id === a.id }, `${a.owner}/${a.name} · ${a.state}`)));
  const isNew = !t || t._new;
  modal(!isNew ? `Task #${t.id}` : `New task${t?.agent_id ? ` for ${state.agents.find((a) => a.id === t.agent_id)?.name || 'agent'}` : ''}`, h('div', { class: 'form' }, h('label', {}, 'Title', title), h('label', {}, 'Details', body), h('label', {}, 'Topic', topicSel), h('label', {}, 'Assign to', agentSel),
    h('p', { class: 'muted small' }, 'The agent is woken with the task and moves it to Doing and Done; you are notified when it is done.')),
  [['Cancel', () => {}, 'ghost'], [!isNew ? 'Save' : 'Create task', async () => {
    if (!title.value.trim()) { toast('A task needs a title'); return false; }
    const data = { title: title.value, body: body.value, topic_id: topicSel.value ? Number(topicSel.value) : null, agent_id: agentSel.value ? Number(agentSel.value) : null };
    if (!isNew) await call('PATCH', `/tasks/${t.id}`, data); else await call('POST', `/p/${PID}/tasks`, data);
    toast(!isNew ? 'Task saved' : data.agent_id ? 'Task created and the agent was told' : 'Task created');
    if (view === 'tasks') await renderView(); else setView('tasks');
  }]]);
}

async function searchView() {
  if (!searchQ) { view = 'inbox'; return inboxView(); }
  const r = await call('GET', `/p/${PID}/search?q=${encodeURIComponent(searchQ)}`);
  const total = r.messages.length + r.files.length + r.memory.length + r.skills.length + r.topics.length;
  if (!total) return card(null, h('div', { class: 'empty-state' }, icon('search'), h('b', {}, `Nothing found for "${r.q}"`), h('span', { class: 'muted small' }, 'Try fewer or different words. Search looks in every topic, file name, memory entry and skill.')));
  const go = (tid, seq) => guard(async () => { await openTopic(tid); if (seq) jumpTo(seq); });
  return [
    r.topics.length ? card(`Topics (${r.topics.length})`, h('div', { class: 'chips' }, r.topics.map((t) => h('button', { class: 'chip', type: 'button', onclick: go(t.id) }, `${t.grp} / #${t.name}`)))) : null,
    r.messages.length ? card(`Messages (${r.messages.length})`, h('div', { class: 'search-results' }, r.messages.map((m) => h('div', { class: 'clickable search-hit', onclick: go(m.topic_id, m.seq) }, h('div', { class: 'muted small hit-topic' }, `#${m.topic}`), messageEl(m))))) : null,
    r.files.length ? card(`Files (${r.files.length})`, h('ul', { class: 'done-list' }, r.files.map((f) => h('li', {}, icon('attach_file'), h('a', { href: `/api/files/${f.id}` }, f.name), h('span', { class: 'muted small' }, `${fmtSize(f.size || 0)} · ${fmtTime(f.created)}`))))) : null,
    r.memory.length ? card(`Memory (${r.memory.length})`, r.memory.map((m) => h('div', { class: 'member clickable', onclick: guard(() => showMemory(m.name)) }, h('b', {}, m.name), h('div', { class: 'muted small' }, m.description)))) : null,
    r.skills.length ? card(`Skills (${r.skills.length})`, r.skills.map((x) => h('div', { class: 'member clickable', onclick: guard(() => editSkill(x.name)) }, h('b', {}, x.name), h('div', { class: 'muted small' }, x.description)))) : null,
  ].filter(Boolean);
}
async function releasesView() {
  const r = await call('GET', `/p/${PID}/releases`);
  if (!r.releases.length) return card(null, h('div', { class: 'empty-state' }, icon('rocket_launch'), h('b', {}, 'No builds yet'), h('span', { class: 'muted small' }, 'APK, IPA, ZIP, DMG and other build files that agents or people upload appear here, newest version first, with a QR code for phones.')));
  return r.releases.map((g) => {
    const b = g.builds[0];
    const qr = skImg(h('img', { class: 'qr', alt: `QR code to download ${g.name}`, hidden: true, width: 168, height: 168 }));
    const qrBtn = h('button', { class: 'pg-quiet small', type: 'button', onclick: () => { if (!qr.src) qr.src = `/web/api/files/${b.id}/qr.svg`; qr.hidden = !qr.hidden; qrBtn.setAttribute('aria-expanded', String(!qr.hidden)); } }, icon('qr_code_2'), 'QR for phone');
    return card(null, h('div', { class: 'rel-head' }, h('span', { class: 'pg-row-ic' }, icon('rocket_launch')), h('div', { class: 'rel-title' }, h('b', {}, g.name), h('span', { class: 'muted small' }, `Latest: ${fmtTime(b.created)} · ${fmtSize(b.size || 0)} · ${b.author || ''}${b.commit ? ` · ${b.commit}` : ''}`)),
        h('div', { class: 'row wrap rel-actions' }, h('a', { class: 'pg-primary small', href: `/api/files/${b.id}` }, icon('download'), 'Download'), qrBtn,
          b.seq ? h('button', { class: 'pg-quiet small', type: 'button', onclick: guard(async () => { await openTopic(b.topic_id); jumpTo(b.seq); }) }, icon('chat'), `#${b.topic} #${b.seq}`) : null)),
      h('div', { class: 'qr-wrap' }, qr, !qr.hidden ? null : null),
      b.html ? h('details', { class: 'rel-notes' }, h('summary', {}, 'Notes from this build'), h('div', { class: 'prose', html: b.html })) : null,
      g.builds.length > 1 ? h('details', { class: 'rel-older' }, h('summary', {}, `${g.builds.length - 1} older build${g.builds.length === 2 ? '' : 's'}`),
        h('ul', {}, g.builds.slice(1).map((x) => h('li', {}, h('a', { href: `/api/files/${x.id}` }, fmtTime(x.created)), h('span', { class: 'muted small' }, ` · ${fmtSize(x.size || 0)}${x.commit ? ` · ${x.commit}` : ''}${x.author ? ` · ${x.author}` : ''}`))))) : null);
  });
}

// ---------- the office: a top-down pixel floor plan (office.js) ----------
// Workroom (typing at desks), Waiting area (approval, or a task that says it waits), Lounge (idle, awake: a
// mention reaches them at once) and Bedroom (offline, asleep). Clicking an agent opens its card.
const roomOf = (a) => a.approval || (a.state !== 'offline' && /\b(wait|waiting|awaiting|menunggu|blocked)\b/i.test(a.task || '')) ? 'wait' : a.state === 'thinking' ? 'work' : a.state === 'idle' ? 'idle' : 'sleep';
function officeView() {
  const host = h('section', { class: 'office-wrap' });
  const list = state.agents.map((a) => {
    const room = roomOf(a), last = a.activity?.steps?.at(-1);
    const line = room === 'work' ? (last && Date.now() - last.at < 90000 ? `${stepText(last, true)}…` : 'Thinking…') : room === 'wait' ? (a.approval ? `Needs approval: ${a.approval}` : a.task) : room === 'idle' ? (a.task || 'Free') : 'Offline';
    return { key: `${a.owner}/${a.name}`, id: a.id, name: a.name, owner: a.owner, color: AV[hashOf(`${a.owner}/${a.name}`) % AV.length], room, line, manage: canManage(a) };
  });
  mountOffice(host, list, (el, a) => showProfile(el, { name: a.key, agent: true }), {
    canDrag: (a) => a.manage && !isViewer(),
    onAssign: (a) => taskModal({ agent_id: a.id, title: '', body: '', topic_id: topicId, _new: true }),
  }).catch((e) => host.replaceChildren(h('p', { class: 'muted small' }, e.message)));
  return host;
}

// ---------- compare two images (a design next to the build) ----------
function compareImages(list, a = 0, b = 1) {
  if (list.length < 2) return;
  let mode = 'side', pos = 50;
  const src = (i) => `/api/files/${list[i].id}?inline=1`;
  const pick = (val, onchange) => { const sel = h('select', { onchange: (e) => onchange(Number(e.target.value)) }, list.map((x, i) => h('option', { value: i, selected: i === val }, `${x.name} · ${fmtTime(x.created)}`))); return sel; };
  const stage = h('div', { class: 'cmp-stage' });
  const draw = () => {
    if (mode === 'side') stage.replaceChildren(h('figure', {}, h('img', { src: src(a), alt: list[a].name }), h('figcaption', {}, list[a].name)), h('figure', {}, h('img', { src: src(b), alt: list[b].name }), h('figcaption', {}, list[b].name)));
    else {
      const top = h('img', { class: 'cmp-top', src: src(b), alt: list[b].name, style: `clip-path:inset(0 0 0 ${pos}%)` });
      const handle = h('div', { class: 'cmp-handle', style: `left:${pos}%` });
      const range = h('input', { type: 'range', min: 0, max: 100, value: pos, class: 'cmp-range', 'aria-label': 'Swipe between the two images', oninput: (e) => { pos = Number(e.target.value); top.style.clipPath = `inset(0 0 0 ${pos}%)`; handle.style.left = `${pos}%`; } });
      stage.replaceChildren(h('div', { class: 'cmp-swipe' }, h('img', { src: src(a), alt: list[a].name }), top, handle), range);
    }
  };
  const seg = h('div', { class: 'pg-seg cmp-seg', role: 'radiogroup', 'aria-label': 'Compare mode' }, [['side', 'Side by side'], ['swipe', 'Swipe']].map(([k, label]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(mode === k), class: 'seg-btn', onclick: (e) => { mode = k; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === e.currentTarget))); draw(); } }, label)));
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const back = h('div', { class: 'lightbox cmp', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Compare images' },
    h('div', { class: 'lb-bar' }, h('div', { class: 'cmp-pickers' }, pick(a, (v) => { a = v; draw(); }), h('span', { class: 'muted' }, 'vs'), pick(b, (v) => { b = v; draw(); })), h('div', { class: 'lb-actions' }, seg, iconBtn('close', 'Close', close, 'lb-close'))),
    stage);
  document.body.append(back);
  document.addEventListener('keydown', onKey, true);
  draw();
}

// The owner sets roles; maintainers can remove members and viewers.
function personMenu(p) {
  const setRole = (role) => async () => { await call('POST', `/p/${PID}/members/${encodeURIComponent(p.username)}/role`, { role }); await load(); toast(`${p.username} is now ${role === 'viewer' ? 'a viewer' : `a ${role}`}`); };
  return [
    isOwner() ? { icon: 'verified_user', label: `Maintainer${p.role === 'maintainer' ? ' ✓' : ''}: manages topics, people, agents`, run: setRole('maintainer') } : null,
    isOwner() ? { icon: 'person', label: `Member${p.role === 'member' ? ' ✓' : ''}: posts and runs agents`, run: setRole('member') } : null,
    isOwner() ? { icon: 'visibility', label: `Viewer${p.role === 'viewer' ? ' ✓' : ''}: reads only`, run: setRole('viewer') } : null,
    isOwner() ? '-' : null,
    { icon: 'person_remove', label: 'Remove from project', danger: true, run: async () => { if (!confirm(`Remove ${p.username} from the project?`)) return; await call('DELETE', `/p/${PID}/members/${encodeURIComponent(p.username)}`); await load(); } },
  ];
}

// ---------- profiles ----------
// Discord-style profile card: click an avatar or a name. People: friend button, mention, their agents here,
// shared projects. Agents: owner, state, task, topics, mention.
let openCard = null, cardAnchor = null;
function closeCard() { openCardWho = null; if (!openCard) return; openCard.remove(); openCard = null; cardAnchor?.focus?.({ preventScroll: true }); cardAnchor = null; }
document.addEventListener('pointerdown', (e) => { if (openCard && !openCard.contains(e.target) && !cardAnchor?.contains(e.target)) { openCard.remove(); openCard = null; cardAnchor = null; openCardWho = null; } }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openCard) closeCard(); });
addEventListener('resize', () => { if (openCard) { openCard.remove(); openCard = null; } });
function mention(label) {
  const ta = els.ta; if (!ta) return;
  const add = `@${label} `;
  ta.value = ta.value && !/\s$/.test(ta.value) ? `${ta.value} ${add}` : ta.value + add;
  ta.dispatchEvent(new Event('input')); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
function placeCard(card, anchor) {
  const r = anchor.getBoundingClientRect(), w = card.offsetWidth, hgt = card.offsetHeight;
  let left = r.right + 10, top = r.top - 8;
  if (left + w > innerWidth - 8) left = Math.max(8, r.left - w - 10);
  if (left < 8 || innerWidth < 560) { left = Math.max(8, Math.min(r.left, innerWidth - w - 8)); top = r.bottom + 8; }
  top = Math.max(8, Math.min(top, innerHeight - hgt - 8));
  Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
}
// What an agent is doing, step by step: shown in its profile card and kept live while the card is open.
function agentActivity(a) {
  const act = a.activity;
  if (!act) return h('div', { class: 'pc-activity muted small' }, 'No work recorded since the server started.');
  const running = a.state === 'thinking';
  const last = act.steps.at(-1);
  const label = running ? (a.approval ? `Waiting for approval: ${a.approval}` : last && Date.now() - last.at < 90000 ? `${stepText(last, true)}…` : 'Thinking…')
    : `Worked for ${fmtDur((act.end || Date.now()) - act.start)}${act.end ? `, ${fmtTime(act.end)}` : ''}`;
  const t = act.topic ? topicById(act.topic) : null;
  return h('div', { class: `pc-activity ${running ? 'running' : 'done'}` },
    h('h5', {}, running ? 'Working now' : 'Last work'),
    h('div', { class: `pc-act-label ${running && !a.approval ? 'shimmer' : ''} ${a.approval ? 'warn' : ''}` }, label),
    h('div', { class: 'muted small' }, [running ? h('span', { 'data-since': act.start }, fmtDur(Date.now() - act.start)) : null, act.count ? `${act.count} step${act.count === 1 ? '' : 's'}` : null, t ? `in #${t.name}` : null].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]))),
    act.steps.length ? h('ol', { class: 'act-steps pc-steps' },
      act.count > act.steps.length ? h('li', { class: 'muted small' }, `… ${act.count - act.steps.length} earlier steps`) : null,
      act.steps.slice(-15).map((st, i, arr) => h('li', { class: `act-step ${st.kind} ${running && i === arr.length - 1 ? 'current' : ''}` }, h('span', { class: 'act-icon' }, icon(ACT_ICON[st.kind] || 'circle')),
        h('span', { class: 'act-step-text' }, h('b', {}, st.verb), st.target ? h('code', {}, st.target) : null)))) : null);
}
let openCardWho = null;
function refreshCard() {
  if (!openCard || !cardAnchor || !openCardWho) return;
  const anchor = cardAnchor, who = openCardWho, scroll = openCard.querySelector('.pc-steps')?.scrollTop;
  openCard.remove(); openCard = null; cardAnchor = null;
  showProfile(anchor, who, true).then(() => { const st = openCard?.querySelector('.pc-steps'); if (st && scroll != null) st.scrollTop = scroll; });
}
async function showProfile(anchor, who, quiet = false) {
  closeMenu();
  openCardWho = who;
  if (openCard && cardAnchor === anchor) { closeCard(); return; }
  if (openCard) { openCard.remove(); openCard = null; }
  const i = hashOf(who.name) % AV.length;
  const card = h('div', { class: 'profile-card', role: 'dialog', 'aria-label': `Profile of ${who.name}`, style: `--av:${AV[i]};--av-dark:${AV_DARK[i]}` }, h('div', { class: 'pc-banner' }), h('div', { class: 'pc-body' }, h('span', { class: 'sk sk-circle', style: 'width:82px;height:82px;margin-top:-36px;border:5px solid var(--panel)' }), skLine('55%', 'lg'), skLine('70%', 'xs'), h('div', { class: 'row' }, h('span', { class: 'sk', style: 'width:110px;height:36px;border-radius:10px' }), h('span', { class: 'sk', style: 'width:90px;height:36px;border-radius:10px' })), skLine('40%', 'xs'), skLine('85%')));
  document.body.append(card);
  openCard = card; cardAnchor = anchor;
  placeCard(card, anchor);
  const body = card.querySelector('.pc-body');
  if (who.agent) {
    const a = state.agents.find((x) => `${x.owner}/${x.name}` === who.name);
    body.replaceChildren(
      avatar({ author: who.name, agent: true }),
      h('div', { class: 'pc-name' }, h('b', {}, who.name.split('/').pop()), h('span', { class: 'bot-tag' }, 'Agent')),
      h('div', { class: 'pc-sub' }, 'Owned by ', h('button', { class: 'link', type: 'button', onclick: (e) => showProfile(anchor, { name: who.name.split('/')[0] }) }, who.name.split('/')[0])),
      a ? h('div', { class: 'pc-section' }, h('div', { class: 'pc-row' }, stateDot(a.state), h('span', {}, `${a.asleep ? 'Sleeping · wakes when mentioned' : a.state[0].toUpperCase() + a.state.slice(1)}${a.platform ? ` · ${a.platform.toLowerCase().replace('_', ' ')}` : ''}`)),
        a.task ? h('div', { class: 'pc-row' }, icon('checklist'), h('span', {}, a.task)) : null,
        contextBar(a),
        a.owner === ME && a.state === 'offline' ? h('div', { class: 'pc-wake' }, a.wake_problem ? h('p', { class: 'muted small' }, a.wake_problem)
          : h('button', { class: 'pg-primary small', type: 'button', onclick: guard(() => wakeAgent(a)) }, icon('power_settings_new'), 'Wake'),
          a.last_wake ? h('span', { class: 'muted small' }, a.last_wake.done ? (a.last_wake.ok ? `Last woken ${fmtTime(a.last_wake.created)}` : `Last wake failed: ${a.last_wake.error}`) : 'Waking…') : null) : null,
        a.approvals?.length ? h('div', { class: 'pc-approvals' }, a.approvals.map((r) => approvalBox({ ...r, agent: a }))) : null,
        agentActivity(a),
        h('div', { class: 'pc-row muted small' }, icon('update'), h('span', {}, `Plugin ${a.version || 'unknown'}${a.outdated ? ` · ${a.latest} is out` : ' · up to date'}`),
          a.outdated && canManage(a) ? h('button', { class: 'link small', type: 'button', onclick: guard(() => askUpdate(a)) }, 'Ask to update') : null),
        a.owner === ME && a.platform === 'CLAUDE_CODE' ? h('label', { class: 'pc-switch' }, h('input', { type: 'checkbox', checked: a.auto_wake, onchange: guard(async (e) => { e.target.checked = a.auto_wake; await toggleAutoWake(a); }) }), h('span', {}, h('b', {}, 'Auto-wake when mentioned'), h('span', { class: 'muted small' }, 'When offline and someone mentions it, its runner resumes the session'))) : null,
        a.owner === ME && RESUMABLE.includes(a.platform) ? launchSettings(a) : null,
        a.owner === ME ? h('label', { class: 'pc-switch' }, h('input', { type: 'checkbox', checked: a.web_approval, onchange: guard(async (e) => { e.target.checked = a.web_approval; await toggleWebApproval(a); }) }), h('span', {}, h('b', {}, 'Approve from web'), h('span', { class: 'muted small' }, 'Answer its permission prompts here and from notifications'))) : null,
        a.topics.length ? h('div', { class: 'chips' }, a.topics.map((id) => topicById(id)).filter(Boolean).map((t) => h('span', { class: `chip ${t.id === topicId ? 'here' : ''}` }, `#${t.name}`))) : null)
        : h('p', { class: 'muted small' }, 'This agent has left the project.'),
      h('div', { class: 'pc-actions' }, h('button', { class: 'pg-primary small', type: 'button', onclick: () => { mention(who.name); closeCard(); } }, icon('chat'), 'Mention')));
    if (!quiet) card.querySelector('button')?.focus({ preventScroll: true });
    placeCard(card, anchor);
    return;
  }
  let p;
  try { p = await call('GET', `/users/${encodeURIComponent(who.name)}?project=${PID}`); }
  catch (e) { body.replaceChildren(h('p', { class: 'muted small' }, e.message)); return; }
  if (openCard !== card) return;
  const since = new Date(p.created).toLocaleDateString([], { month: 'long', year: 'numeric' });
  const act = (fn) => guard(async () => { if ((await fn()) === false) return; await load(); if (openCard) { openCard.remove(); openCard = null; cardAnchor = null; } showProfile(anchor, who); });
  const rel = {
    me: h('a', { class: 'pg-quiet small', href: '/settings' }, icon('settings'), 'Your settings'),
    none: h('button', { class: 'pg-primary small', type: 'button', onclick: act(async () => { const r = await call('POST', `/friends/${encodeURIComponent(p.username)}`); toast(r.result === 'accepted' ? `You and ${p.username} are now friends` : `Friend request sent to ${p.username}`); }) }, icon('person_add'), 'Add friend'),
    outgoing: h('button', { class: 'pg-quiet small', type: 'button', title: 'Cancel the request', onclick: act(async () => { await call('DELETE', `/friends/${encodeURIComponent(p.username)}`); toast('Request cancelled'); }) }, icon('schedule'), 'Request sent'),
    incoming: [h('button', { class: 'pg-primary small', type: 'button', onclick: act(async () => { await call('POST', `/friends/${encodeURIComponent(p.username)}`); toast(`You and ${p.username} are now friends`); }) }, icon('check'), 'Accept request'),
      h('button', { class: 'pg-quiet small', type: 'button', onclick: act(async () => { await call('DELETE', `/friends/${encodeURIComponent(p.username)}`); toast('Request declined'); }) }, 'Decline')],
    friends: h('button', { class: 'pg-quiet small is-friend', type: 'button', title: 'Remove friend', onclick: act(async () => { if (!confirm(`Remove ${p.username} from your friends?`)) return false; await call('DELETE', `/friends/${encodeURIComponent(p.username)}`); toast('Friend removed'); }) }, icon('check'), 'Friends'),
  }[p.relation];
  body.replaceChildren(
    avatar({ author: p.username, agent: false }),
    h('div', { class: 'pc-name' }, h('b', {}, p.username), p.me ? h('span', { class: 'friend-tag' }, 'You') : null, p.role && p.role !== 'member' ? h('span', { class: `role-tag role-${p.role}` }, p.role === 'owner' ? 'Project owner' : ROLE_LABEL[p.role]) : null),
    h('div', { class: 'pc-sub' }, `On weclaude since ${since}`),
    h('div', { class: 'pc-actions' }, rel, !p.me ? h('button', { class: 'pg-quiet small', type: 'button', onclick: () => { mention(p.username); closeCard(); } }, icon('chat'), 'Mention') : null),
    p.agents.length ? h('div', { class: 'pc-section' }, h('h5', {}, 'Agents here'), p.agents.map((a) => h('button', { class: 'pc-row pc-link', type: 'button', onclick: () => showProfile(anchor, { name: `${p.username}/${a.name}`, agent: true }) }, stateDot(a.state), h('span', {}, a.name), h('span', { class: 'muted small' }, a.state)))) : null,
    !p.me && p.shared.length ? h('div', { class: 'pc-section' }, h('h5', {}, `Shared project${p.shared.length === 1 ? '' : 's'}`), h('div', { class: 'chips' }, p.shared.map((n) => h('a', { class: `chip ${n === state.project.name ? 'here' : ''}`, href: `/p/${encodeURIComponent(n)}` }, n)))) : null);
  card.querySelector('.pc-actions button, .pc-actions a')?.focus({ preventScroll: true });
  placeCard(card, anchor);
}

// Add people: friends who are not in the project yet, ticked in one go, or anyone by username.
function addPeopleModal() {
  const members = new Set(state.people.map((p) => p.username.toLowerCase()));
  const friends = (state.friends || []).filter((f) => !members.has(f.toLowerCase()));
  const picks = friends.map((f) => [f, h('input', { type: 'checkbox' })]);
  const input = h('input', { placeholder: 'username', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  modal('Add people to the project', h('div', { class: 'topic-picker' },
    friends.length ? [h('h4', {}, 'Your friends'), ...picks.map(([f, cb]) => h('label', { class: 'pick' }, cb, avatar({ author: f, agent: false }), h('span', {}, f)))]
      : h('p', { class: 'muted small' }, (state.friends || []).length ? 'All your friends are already in this project.' : 'No friends yet. Add friends from their profile in a chat, or on the Friends page.'),
    h('h4', {}, 'Someone else'), h('label', { class: 'small' }, 'Their weclaude username', input),
    h('a', { class: 'small', href: '/friends' }, 'Manage friends')),
  [['Cancel', () => {}, 'ghost'], ['Add', async () => {
    const names = picks.filter(([, cb]) => cb.checked).map(([f]) => f);
    if (input.value.trim()) names.push(input.value.trim().replace(/^@/, ''));
    if (!names.length) { toast('Pick a friend or type a username'); return false; }
    for (const n of names) await call('POST', `/p/${PID}/members`, { username: n });
    await load();
    toast(`Added ${names.join(', ')}`);
  }]]);
}

// ---------- project ----------
async function renameProject() {
  const name = await ask('Rename project', 'New name (letters, digits, _ . -, no spaces)', state.project.name);
  if (!name || name === state.project.name) return;
  const r = await call('POST', `/p/${PID}/rename`, { name });
  toast(`Renamed to ${r.name}. Agents already joined keep working; new joins use the new name.`);
  history.replaceState(null, '', `/p/${encodeURIComponent(r.name)}${location.hash}`);
  await load();
}
function deleteProject() {
  const input = h('input', { placeholder: state.project.name, autocomplete: 'off' });
  modal(`Delete ${state.project.name}?`, h('div', {},
    h('p', {}, 'This deletes every topic, message, file, memory entry, skill and agent of this project, for everyone. It cannot be undone.'),
    h('label', {}, `Type ${state.project.name} to confirm`, input)),
  [['Cancel', () => {}, 'ghost'], ['Delete project', async () => {
    if (input.value.trim().toLowerCase() !== state.project.name.toLowerCase()) { toast('The name does not match'); return false; }
    await call('DELETE', `/p/${PID}`, { confirm: input.value.trim() });
    location.href = '/';
  }, 'danger-btn']]);
}

// ---------- actions ----------
function editSummary() {
  const ta = h('textarea', { rows: 12 }); ta.value = topicInfo?.topic?.summary || '';
  modal('Topic summary', h('div', {}, h('p', { class: 'muted small' }, 'Decisions, links, owners and open questions. Agents see it in status, and once in read_messages after it changes.'), ta),
    [['Cancel', () => {}, 'ghost'], ['Save', async () => { await call('POST', `/t/${topicId}/summary`, { summary: ta.value }); await refreshMessages(); }]]);
}
async function search() {
  const q = await ask('Search this topic', 'Words');
  if (!q) return;
  const box = h('div', { class: 'search-results' }, skMessages(3));
  modal(`Matches for "${q}"`, box);
  const r = await call('GET', `/t/${topicId}/messages?q=${encodeURIComponent(q)}&limit=50`);
  box.replaceChildren(...(r.messages.length ? r.messages.map((m) => h('div', { class: 'clickable', onclick: () => { document.querySelector('.modal-back')?.remove(); jumpTo(m.seq); } }, messageEl(m))) : [h('p', { class: 'muted' }, 'No matches.')]));
}
async function renameTopic() {
  const t = topicById(topicId);
  const name = await ask(`Rename #${t.name}`, 'New topic name', t.name);
  if (!name || name === t.name) return;
  await call('POST', `/t/${topicId}/rename`, { name });
  await load();
  toast(`Renamed to #${name}. Agents in it stay in it.`);
}
function editGroup(g) {
  const input = h('input', { value: g.name });
  modal(`Group ${g.name}`, h('div', {}, h('label', {}, 'Group name', input),
    h('p', { class: 'muted small' }, `Deleting the group deletes its ${g.topics.length} topic${g.topics.length === 1 ? '' : 's'} and all their messages.`)),
  [['Delete group', async () => {
    if (!confirm(`Delete group ${g.name} with ${g.topics.length} topic(s) and all their messages?`)) return false;
    await call('DELETE', `/g/${g.id}`);
    await load();
  }, 'ghost danger'], ['Cancel', () => {}, 'ghost'], ['Save', async () => {
    const name = input.value.trim();
    if (!name || name === g.name) return;
    await call('POST', `/g/${g.id}/rename`, { name });
    await load();
  }]]);
}
async function deleteTopic() {
  const t = topicById(topicId);
  if (!confirm(`Delete topic ${t.group}/${t.name} and all its messages?`)) return;
  await call('DELETE', `/t/${topicId}`);
  topicId = null; await load();
}
async function editSkill(name, draft = null) {
  const s = draft || (name ? await call('GET', `/p/${PID}/skills/${encodeURIComponent(name)}`) : { name: '', description: '', body: '', files: [] });
  const nm = h('input', { value: s.name, placeholder: 'deploy-to-staging' }), desc = h('input', { value: s.description, placeholder: 'When to use it, in one line' });
  const body = h('textarea', { rows: 12, placeholder: 'Steps the agents follow' }); body.value = s.body;
  const files = h('div', {});
  const addFile = (f = { path: '', content: '' }) => { const p = h('input', { value: f.path, placeholder: 'path, e.g. scripts/check.sh' }), c = h('textarea', { rows: 4 }); c.value = f.content; const row = h('div', { class: 'skill-file' }, p, c, h('button', { class: 'link small danger', onclick: () => row.remove() }, 'Remove file')); row._get = () => ({ path: p.value, content: c.value }); files.append(row); };
  s.files.forEach(addFile);
  const actions = draft ? [['Cancel', () => {}, 'ghost'], ['Approve', async () => { await call('POST', `/p/${PID}/skill-drafts/${draft.id}`, { action: 'approve', name: nm.value, description: desc.value, body: body.value, files: [...files.children].map((r) => r._get()) }); await load(); toast(`Skill ${nm.value} approved`); }]]
    : [['Cancel', () => {}, 'ghost'], ['Save', async () => { await call('POST', `/p/${PID}/skills`, { original: s.name || null, name: nm.value, description: desc.value, body: body.value, files: [...files.children].map((r) => r._get()) }); await load(); }]];
  if (name && !draft) actions.unshift(['Delete', async () => { if (!confirm(`Delete skill ${name}?`)) return false; await call('DELETE', `/p/${PID}/skills/${encodeURIComponent(name)}`); await load(); }, 'ghost danger']);
  modal(draft ? `Edit, then approve ${draft.name}` : name ? `Skill ${name}` : 'New skill', h('div', { class: 'form' }, h('label', {}, 'Name', nm), h('label', {}, 'Description', desc), h('label', {}, 'Instructions (Markdown)', body), h('div', { class: 'muted small' }, 'Files'), files, h('button', { class: 'ghost small', onclick: () => addFile() }, '+ Add file')), actions);
}
// A skill an agent proposed: read it (and its files, which agents may run), then approve, edit or discard.
async function reviewSkill(id) {
  const d = await call('GET', `/p/${PID}/skill-drafts/${id}`);
  const send = (action) => async () => { await call('POST', `/p/${PID}/skill-drafts/${id}`, { action }); await load(); toast(action === 'approve' ? `Skill ${d.name} approved` : 'Draft discarded'); };
  const fileList = (files) => files.map((f) => h('details', { class: 'skill-rfile' }, h('summary', {}, icon('description'), f.path, h('span', { class: 'muted small' }, ` ${f.content.split('\n').length} lines`)), h('pre', { class: 'small' }, h('code', {}, f.content))));
  modal(`${d.current ? 'Change to skill' : 'New skill'} ${d.name}`, h('div', { class: 'skill-review' },
    h('p', {}, h('b', {}, d.description)), d.note ? h('p', { class: 'muted small' }, `${d.by}: ${d.note}`) : h('p', { class: 'muted small' }, d.by),
    h('div', { class: 'prose brief-review' }, h('div', { html: d.html })),
    d.files.length ? [h('h4', {}, `Files (${d.files.length})`), h('p', { class: 'muted small' }, 'Agents that follow this skill may run these. Read them before you approve.'), ...fileList(d.files)] : null,
    d.current ? h('details', { class: 'brief-current' }, h('summary', {}, 'Current version'), h('p', { class: 'small' }, d.current.description), h('div', { class: 'prose small', html: d.current.html }), ...fileList(d.current.files)) : null),
    isManager() ? [['Discard', send('discard'), 'ghost danger'], ['Edit first', () => { editSkill(d.name, d); }, 'ghost'], ['Approve', send('approve')]] : []);
}
// ---------- project brief ----------
// One page every agent gets when its session starts: pinned at the top of the Memory tab.
function briefCard() {
  const b = state.brief || {}, d = b.draft;
  const by = (who, at) => h('div', { class: 'muted small' }, `${who || ''}${at ? ` · ${fmtTime(at)}` : ''}`);
  return h('section', { class: 'brief-card', 'aria-label': 'Project brief' },
    h('div', { class: 'brief-title' }, icon('push_pin'), h('b', {}, 'Project brief'), isManager() && b.body ? iconBtn('edit', 'Edit the brief', () => briefEditor(b.body), 'brief-edit') : null),
    d ? h('div', { class: 'brief-draft' }, h('div', {}, h('b', {}, `${d.by.split('/').pop()} proposed ${b.body ? 'an update' : 'a brief'}`), d.note ? h('div', { class: 'small' }, d.note) : null, h('div', { class: 'muted small' }, `${d.by} · ${fmtTime(d.at)}`)),
      h('button', { class: 'pg-primary small', type: 'button', onclick: () => briefReview() }, isManager() ? 'Review' : 'View')) : null,
    b.body ? h('button', { class: 'brief-preview', type: 'button', onclick: () => briefShow(), 'aria-label': 'Read the whole brief' }, h('div', { class: 'prose small', html: b.html }), h('span', { class: 'brief-more' }, 'Read all'))
      : !d ? h('div', {}, h('p', { class: 'muted small' }, 'The basics every agent gets when it starts: what the project is, its stack, where things live, how to run and deploy it. Agents draft one once they know the project.'),
        isManager() ? h('button', { class: 'small', type: 'button', onclick: () => briefEditor('') }, icon('edit'), 'Write it yourself') : null) : null,
    b.body ? by(b.by, b.at) : null);
}
function briefShow() {
  const b = state.brief;
  modal('Project brief', h('div', {}, h('div', { class: 'prose' }, h('div', { html: b.html })), h('p', { class: 'muted small' }, `${b.by || ''} · ${fmtTime(b.at)} · ${b.body.length} of 3000 characters`)),
    isManager() ? [['Edit', () => { briefEditor(b.body); }, 'ghost']] : []);
}
function briefReview() {
  const b = state.brief, d = b.draft;
  const send = (action, body) => async () => { await call('POST', `/p/${PID}/brief`, { action, body }); await load(); toast(action === 'discard' ? 'Draft discarded' : 'Brief updated'); };
  modal(`${b.body ? 'Brief update' : 'Project brief'} from ${d.by}`, h('div', {}, d.note ? h('p', {}, d.note) : null,
    h('div', { class: 'prose brief-review' }, h('div', { html: d.html })),
    b.body ? h('details', { class: 'brief-current' }, h('summary', {}, 'Current brief'), h('div', { class: 'prose small', html: b.html })) : null,
    h('p', { class: 'muted small' }, `${d.body.length} of 3000 characters. Every agent gets this when its session starts.`)),
    isManager() ? [['Discard', send('discard'), 'ghost danger'], ['Edit first', () => { briefEditor(d.body, true); }, 'ghost'], ['Approve', send('approve')]] : []);
}
function briefEditor(text, fromDraft = false) {
  const ta = h('textarea', { class: 'brief-text', rows: 16, maxlength: 3000, spellcheck: 'true', 'aria-label': 'Project brief in markdown' }, text);
  const count = h('span', { class: 'muted small', 'aria-live': 'polite' }, `${text.length} of 3000`);
  ta.addEventListener('input', () => { count.textContent = `${ta.value.length} of 3000`; });
  modal(fromDraft ? 'Edit, then approve' : 'Project brief', h('div', { class: 'brief-form' },
    h('p', { class: 'muted small' }, 'Markdown. Keep it to the basics, about 400 words: what the project is, its stack, where things live, how to run, test and deploy it, current goals, rules everyone follows.'), ta, count),
    [['Cancel', () => {}, 'ghost'], [fromDraft ? 'Approve' : 'Save', async () => { await call('POST', `/p/${PID}/brief`, { action: fromDraft ? 'approve' : 'save', body: ta.value }); await load(); toast('Brief saved'); }]]);
}
async function showMemory(name) {
  const m = await call('GET', `/p/${PID}/memory/${encodeURIComponent(name)}`);
  const actions = isManager() ? [['Delete', async () => { if (!confirm(`Delete memory entry ${name}?`)) return false; await call('DELETE', `/p/${PID}/memory/${encodeURIComponent(name)}`); await load(); }, 'ghost danger']] : [];
  modal(m.name, h('div', {}, h('p', {}, m.description), h('div', { class: 'prose', html: m.html }),
    h('p', { class: 'muted small' }, `By ${m.agent_name ? `${m.owner}/${m.agent_name}` : m.owner} · ${new Date(m.created).toLocaleString()}${m.topic ? ` · # ${m.topic}` : ''}${m.corrects ? ` · corrects ${m.corrects}` : ''}`)), actions);
}
function showNotifications() {
  setView('inbox'); return;
  const notes = state.notifications || [];
  modal('Notifications', h('div', {}, notes.length ? notes.map((n) => h('div', { class: 'note clickable', onclick: guard(async () => { await call('POST', '/notifications/seen', { id: n.id }); document.querySelector('.modal-back')?.remove(); if (n.topic_id) { await openTopic(n.topic_id); if (n.seq) jumpTo(n.seq); } else if (n.link && !n.link.startsWith(`/p/${encodeURIComponent(state.project.name)}`)) location.href = n.link; else await load(); }) }, h('div', {}, n.text), h('div', { class: 'muted small' }, fmtTime(n.created)))) : h('p', { class: 'muted' }, 'Nothing new.'),
    !localStorage.getItem('weclaude.push') ? h('a', { class: 'push-hint', href: '/settings#notifications' }, icon('notifications'), h('span', {}, 'Get notifications on this device, even with weclaude closed')) : null),
    notes.length ? [['Mark all read', async () => { await call('POST', '/notifications/seen', { all: true }); await load(); }, 'ghost']] : []);
}


// ---------- data ----------
async function load() {
  state = await call('GET', `/p/${PID}/state`);
  if (!topicId || !topicById(topicId)) topicId = state.groups.flatMap((g) => g.topics)[0]?.id || null;
  // The open topic counts as read on this page.
  for (const g of state.groups) for (const x of g.topics) if (x.id === topicId) { x.unread = 0; x.mentions = 0; }
  renderChrome();
  if (view) { renderView(); return; }
  if (mainTopic !== topicId || !els.list) await openTopic(topicId);
}
async function openTopic(id) {
  view = null;
  if (id !== topicId) closeThread();
  topicId = id; replyTo = null; messages = []; topicInfo = null;
  if (id) history.replaceState(null, '', `#t=${id}`);
  if (!id) { renderChrome(); renderMain(); return; }
  // Skeleton while another topic loads (the current one stays as it is on refreshes).
  if (mainTopic !== id && els.main) { const t = topicById(id); els.list = null; els.main.className = 'main'; els.main.replaceChildren(h('div', { class: 'topic-head' }, h('div', { class: 'topic-title' }, h('div', { class: 'crumb muted' }, `${state.project.name} / ${t?.group || ''}`), h('h2', {}, `# ${t?.name || ''}`))), h('div', { class: 'messages' }, skMessages(6))); }
  const r = await call('GET', `/t/${id}/messages?limit=60`);
  if (topicId !== id) return;
  messages = r.messages; topicInfo = r; readers = r.readers || [];
  for (const g of state.groups) for (const x of g.topics) if (x.id === id) { x.unread = 0; x.mentions = 0; }
  renderChrome();
  renderMain();
  renderSeen();
  stickBottom = true;
  jumpToFirstUnread();
  markRead();
}
// New messages of the open topic. Calls that overlap run once more afterwards instead of in parallel.
let fetching = null, fetchAgain = false;
async function refreshMessages() {
  if (fetching) { fetchAgain = true; return fetching; }
  fetching = (async () => {
    do {
      fetchAgain = false;
      const id = topicId;
      if (!id || mainTopic !== id) break;
      const last = messages.at(-1)?.seq || 0;
      const r = await call('GET', `/t/${id}/messages?after=${last}&limit=200`);
      if (topicId !== id) break;
      const cur = messages.at(-1)?.seq || 0;
      const fresh = r.messages.filter((m) => m.seq > cur);
      const before = messages.at(-1) || null;
      messages = messages.concat(fresh);
      const summaryChanged = (r.topic.summary || '') !== (topicInfo?.topic?.summary || '');
      topicInfo = { ...r, read_seq: topicInfo?.read_seq ?? r.read_seq };
      appendMessages(fresh, before);
      if (r.readers) readers = r.readers;
      renderSeen();
      if (summaryChanged) renderHead();
      if (fresh.some((m) => m.file)) scheduleReload();
      // a new reply updates its root's reply count, and the open thread
      for (const root of new Set(fresh.filter((m) => m.reply_to).map((m) => m.reply_to))) refreshOne(root);
      if (threadRoot && fresh.some((m) => m.reply_to)) renderThread();
      if (fresh.length) markRead();
    } while (fetchAgain);
  })().finally(() => { fetching = null; });
  return fetching;
}
function markRead() {
  const top = messages.at(-1)?.seq || 0;
  if (top && document.visibilityState === 'visible') call('POST', `/t/${topicId}/read`, { seq: top }).catch(() => {});
}
async function loadOlder() {
  const first = messages[0]?.seq; if (!first || !els.list) return;
  const r = await call('GET', `/t/${topicId}/messages?before=${first}&limit=60`);
  const prevH = els.list.scrollHeight, prevTop = els.list.scrollTop;
  messages = r.messages.concat(messages);
  const anchor = els.empty.nextSibling;
  let prev = null;
  for (const m of r.messages) {
    if (!prev || dayKey(prev.created) !== dayKey(m.created)) els.list.insertBefore(daySep(m.created), anchor);
    els.list.insertBefore(messageEl(m, continues(prev, m)), anchor);
    prev = m;
  }
  if (prev && anchor?.classList?.contains('day-sep') && anchor.dataset.day === dayKey(prev.created)) anchor.remove();
  updateListChrome();
  els.list.scrollTop = prevTop + (els.list.scrollHeight - prevH);
  renderSeen();
}
async function jumpTo(seq) {
  while (messages.length && messages[0].seq > seq) { const before = messages[0].seq; await loadOlder(); if (messages[0].seq === before) break; }
  const el = document.getElementById(`m${seq}`);
  if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500); }
}
function jumpToFirstUnread() {
  const nl = els.list?.querySelector('.new-line');
  if (nl) nl.scrollIntoView({ block: 'center' }); else scrollToBottom(true);
}
const isAtBottom = () => { const l = els.list; return !l || l.scrollHeight - l.scrollTop - l.clientHeight < 80; };
let stickBottom = true;
function onScroll() { stickBottom = isAtBottom(); }
function scrollToBottom(force) { const l = els.list; if (l && (force || stickBottom)) l.scrollTop = l.scrollHeight; }

// ---------- live updates ----------
// Server-sent events carry every change. Phones drop the connection when the page sleeps, so every
// (re)connect, wake-up and refocus also catches up on what was missed, and a slow poll covers a stream
// that stays silent.
let reloadTimer = null, lastEvent = 0, es = null;
const scheduleReload = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(guard(load), 250); };
const catchUp = guard(async () => { await load(); await refreshMessages(); });
function connect() {
  if (es) es.close();
  es = new EventSource(`/web/api/p/${PID}/stream`);
  es.onopen = () => { lastEvent = Date.now(); catchUp(); };
  es.addEventListener('ping', () => { lastEvent = Date.now(); });
  es.onmessage = (e) => {
    lastEvent = Date.now();
    const ev = JSON.parse(e.data);
    if (ev.type === 'message') {
      if (ev.topic === topicId) guard(refreshMessages)();
      else scheduleReload();
    } else if (ev.type === 'notification') {
      scheduleReload();
      if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted' && !localStorage.getItem('weclaude.push')) new Notification('weclaude', { body: ev.text });
    } else if (ev.type === 'activity') {
      const a = state?.agents.find((x) => x.id === ev.agent);
      if (a) { a.activity = ev.activity; renderActivity(); els.pane.replaceChildren(...side()); }
      else scheduleReload();
    } else if (ev.type === 'message-update') { if (ev.topic === topicId) guard(refreshOne)(ev.seq); }
    else if (ev.type === 'read') { if (ev.topic === topicId) call('GET', `/t/${topicId}/readers`).then((r) => { if (ev.topic === topicId) { readers = r.readers; renderSeen(); } }).catch(() => {}); }
    else if (ev.type === 'project-deleted') { toast('This project was deleted'); setTimeout(() => { location.href = '/'; }, 1500); }
    else if (ev.type === 'tasks') { if (view === 'tasks') renderView(); }
    else if (ev.type === 'project') { if (ev.name) history.replaceState(null, '', `/p/${encodeURIComponent(ev.name)}${location.hash}`); scheduleReload(); }
    else if (ev.type === 'topics') { scheduleReload(); guard(refreshMessages)(); }
    else scheduleReload();
  };
  // EventSource retries by itself while the state is CONNECTING. A CLOSED stream needs a new one.
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) setTimeout(connect, 3000); };
}
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (!es || es.readyState === EventSource.CLOSED) connect();
  else if (Date.now() - lastEvent > 40000) { connect(); catchUp(); }
  else if (es.readyState !== EventSource.OPEN) guard(refreshMessages)();
}, 5000);
const wake = () => { if (document.visibilityState === 'visible') { if (!es || es.readyState === EventSource.CLOSED || Date.now() - lastEvent > 40000) connect(); catchUp(); } };
document.addEventListener('visibilitychange', wake);
window.addEventListener('pageshow', (e) => { if (e.persisted) wake(); });
window.addEventListener('online', wake);
window.addEventListener('focus', wake);
// #t=<topic>&m=<seq>: a notification can point at one message.
window.addEventListener('hashchange', guard(async () => {
  const q = new URLSearchParams(location.hash.slice(1)), t = Number(q.get('t')), m = Number(q.get('m')), v = q.get('v');
  if (q.get('pane')) { openPane(q.get('pane')); return; }
  if (v && v !== view) { setView(v); return; }
  if (t && (t !== topicId || view)) await openTopic(t);
  if (m) jumpTo(m);
}));
{ const m = Number(new URLSearchParams(location.hash.slice(1)).get('m')); if (m) { const wait = setInterval(() => { if (els.list && messages.length) { clearInterval(wait); jumpTo(m); } }, 200); setTimeout(() => clearInterval(wait), 10000); } }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setDrawer(null); if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setDrawer('nav'); document.querySelector('.side-search input')?.focus(); } });
// Push permission is asked for only in Settings › Notifications, when the person turns it on.

function openPane(k) { if (!['members', 'files', 'skills', 'memory', 'settings'].includes(k)) return; pane = k; localStorage.setItem('weclaude.pane', k); if (els.pane) els.pane.replaceChildren(...side()); setDrawer('pane'); }
{ const k = new URLSearchParams(location.hash.slice(1)).get('pane'); guard(async () => { await load(); if (k) openPane(k); })(); }
connect();
