// weclaude chat page: topics on the left, messages in the middle, members, skills and memory on the right.
import { ICON_PATHS } from './icons.js';
const PID = document.body.dataset.project;
const ME = document.body.dataset.me;
const root = document.getElementById('root');

let state = null;           // /state payload
let topicId = Number(new URLSearchParams(location.hash.slice(1)).get('t')) || null;
let messages = [];          // loaded messages of the open topic
let topicInfo = null;
let replyTo = null;
let pane = localStorage.getItem('weclaude.pane') || 'members';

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
    : h('button', { class: `menu-item ${it.danger ? 'danger' : ''}`, role: 'menuitem', type: 'button', onclick: () => { closeMenu(); guard(it.run)(); } }, icon(it.icon), h('span', {}, it.label))));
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
const canManage = (a) => a.owner === ME || isOwner();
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
    h('nav', { class: 'topics' }, state.groups.map((g) => h('div', { class: 'group' },
      h('div', { class: 'group-name' }, h('span', {}, g.name), h('span', { class: 'row group-actions' },
        isOwner() ? iconBtn('edit', `Rename or delete group ${g.name}`, () => editGroup(g), 'sm') : null,
        h('button', { class: 'icon-btn sm', type: 'button', title: `New topic in ${g.name}`, 'aria-label': `New topic in ${g.name}`, onclick: guard(async () => { const n = await ask(`New topic in ${g.name}`, 'Topic name'); if (n) { const r = await call('POST', `/g/${g.id}/topics`, { name: n }); await load(); await openTopic(r.id); } }) }, icon('add')))),
      g.topics.map((t) => {
        const n = state.agents.filter((a) => a.topics.includes(t.id)).length;
        return h('a', { class: `topic ${t.id === topicId ? 'active' : ''} ${t.unread && t.id !== topicId ? 'unread' : ''}`, href: `#t=${t.id}`, onclick: (e) => { e.preventDefault(); setDrawer(null); guard(openTopic)(t.id); },
          // Drop target for agents dragged from the Members pane.
          ondragover: (e) => { if ([...(e.dataTransfer?.types || [])].includes('application/x-weclaude-agent')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('drop-over'); } },
          ondragleave: (e) => e.currentTarget.classList.remove('drop-over'),
          ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('drop-over'); const id = Number(e.dataTransfer.getData('application/x-weclaude-agent')); if (id) dropAgentOnTopic(id, t.id); } },
          h('span', {}, `# ${t.name}`),
          h('span', { class: 'row topic-badges' }, n ? h('span', { class: 'agent-count', title: `${n} agent${n === 1 ? '' : 's'} in this topic`, 'aria-label': `${n} agent${n === 1 ? '' : 's'}` }, icon('smart_toy'), String(n)) : null,
            t.id !== topicId && t.mentions ? h('span', { class: 'badge mention' }, `@${t.mentions}`) : t.id !== topicId && t.unread ? h('span', { class: 'badge' }, t.unread) : null));
      })))),
    h('button', { class: 'ghost small', onclick: guard(async () => { const g = await ask('New group', 'Group name (for example Backend)'); if (!g) return; const t = await ask(`First topic in ${g}`, 'Topic name', 'General'); const r = await call('POST', `/p/${PID}/groups`, { name: g, topic: t || null }); await load(); if (r.topic) await openTopic(r.topic); }) }, icon('add'), 'New group'),
    h('div', { class: 'side-foot muted' }, h('a', { href: '/settings' }, ME)),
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
  els.main.replaceChildren(els.head, els.list, composer());
}
function updateListChrome() {
  if (!els.list) return;
  els.older.hidden = !(messages.length && messages[0].seq > 1);
  els.empty.hidden = messages.length > 0;
}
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
        iconBtn('search', 'Search this topic', guard(search), 'bordered'),
        isOwner() ? menuBtn('More topic actions', () => [{ icon: 'edit', label: 'Rename topic', run: renameTopic }, '-', { icon: 'delete', label: 'Delete topic', danger: true, run: deleteTopic }], 'bordered') : null)),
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
const continues = (prev, m) => !!prev && prev.author === m.author && ['message', 'file'].includes(m.kind) && ['message', 'file'].includes(prev.kind)
  && m.created - prev.created < GROUP_MS && dayKey(prev.created) === dayKey(m.created) && !m.reply_to;
// Catppuccin accents for avatars; the same name always gets the same colour.
const AV = ['#dc8a78', '#dd7878', '#ea76cb', '#8839ef', '#d20f39', '#e64553', '#fe640b', '#df8e1d', '#40a02b', '#179299', '#04a5e5', '#209fb5', '#1e66f5', '#7287fd'];
const AV_DARK = ['#f5e0dc', '#f2cdcd', '#f5c2e7', '#cba6f7', '#f38ba8', '#eba0ac', '#fab387', '#f9e2af', '#a6e3a1', '#94e2d5', '#89dceb', '#74c7ec', '#89b4fa', '#b4befe'];
const hashOf = (s) => [...String(s)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
function avatar(m) {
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
  } else body = h('div', { class: 'msg-body' }, m.file ? fileEl(m.file, m.author) : null, m.body ? h('div', { class: 'prose', html: m.html }) : null);
  const cls = ['msg', `k-${m.kind}`, m.agent ? 'from-agent' : 'from-person', m.author === ME ? 'mine' : '', cont ? 'cont' : '', mentionsMe(m) && m.author !== ME ? 'mentioned' : ''].filter(Boolean).join(' ');
  return h('div', { class: cls, id: `m${m.seq}` },
    h('div', { class: 'msg-gutter' }, cont ? h('time', { class: 'hover-time', datetime: new Date(m.created).toISOString(), title: full }, time)
      : h('button', { class: 'av-btn', type: 'button', 'aria-label': `Profile of ${m.author}`, onclick: (e) => showProfile(e.currentTarget, { name: m.author, agent: m.agent }) }, avatar(m))),
    h('div', { class: 'msg-main' },
      m.reply_to ? replyRef(m.reply_to) : null,
      cont ? null : h('div', { class: 'msg-head' },
        h('button', { class: `who name-btn ${m.agent ? 'agent' : ''}`, type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: m.author, agent: m.agent }) }, m.author),
        m.agent ? h('span', { class: 'bot-tag' }, 'Agent') : null,
        h('time', { class: 'msg-time', datetime: new Date(m.created).toISOString(), title: full }, fmtTime(m.created)),
        h('span', { class: 'msg-seq' }, `#${m.seq}`)),
      body),
    h('div', { class: 'msg-actions' }, iconBtn('reply', `Reply to #${m.seq}`, () => setReply(m.seq), 'sm')));
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;
const INLINE_RE = /\.(pdf|txt|md|json|csv)$/i;
const canDeleteFile = (author) => isOwner() || author === ME || (author && author.startsWith(`${ME}/`));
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
  return h('div', {}, h('a', { href: src, target: '_blank', rel: 'noopener', class: 'thumb-link' }, h('img', { class: 'msg-image', src, alt: f.name, loading: 'lazy', onload: () => scrollToBottom(), onerror: (e) => e.target.closest('.thumb-link')?.remove() })), meta);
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
function renderActivity() {
  if (!els.activity) return;
  const stick = isAtBottom();
  els.activity.replaceChildren(...relevantAgents().map(activityEl));
  if (stick) scrollToBottom(true);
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
  // Fixed to the viewport just above the text box, like the menus, so no scrolling parent can clip it.
  function place() {
    const r = ta.getBoundingClientRect();
    const w = Math.min(420, Math.max(260, r.width));
    pop.style.width = `${w}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    pop.style.top = `${Math.max(8, r.top - pop.offsetHeight - 6)}px`;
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
    h('div', { class: 'row' }, h('button', { class: 'icon-btn attach bordered', type: 'button', title: 'Attach files (they are sent with your message)', 'aria-label': 'Attach files', onclick: () => file.click() }, icon('attach_file')), file, ta, sendBtn));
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
    body = h('div', {},
      h('h4', {}, 'Agents'),
      state.agents.some(canManage) ? h('p', { class: 'muted small hint' }, 'Drag an agent onto a topic on the left to move or add it.') : null,
      state.agents.length ? state.agents.map((a) => h('div', { class: `member agent-row ${inTopic(a) ? '' : 'faded'} ${canManage(a) ? 'draggable' : ''}`, draggable: canManage(a) ? 'true' : null,
        ondragstart: canManage(a) ? (e) => { e.dataTransfer.setData('application/x-weclaude-agent', String(a.id)); e.dataTransfer.effectAllowed = 'move'; document.body.classList.add('dragging-agent'); } : null,
        ondragend: () => document.body.classList.remove('dragging-agent') },
        h('div', { class: 'row between' }, h('span', { class: 'agent-name' }, canManage(a) ? h('span', { class: 'grip', title: 'Drag onto a topic' }, icon('drag_indicator')) : null, stateDot(a.state), h('button', { class: 'name-btn', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: `${a.owner}/${a.name}`, agent: true }) }, `${a.owner}/${a.name}`)), canManage(a) ? menuBtn(`Actions for ${a.owner}/${a.name}`, () => agentMenu(a), 'sm') : null),
        h('div', { class: 'muted small' }, `${a.state}${a.platform ? ` · ${a.platform.toLowerCase().replace('_', ' ')}` : ''}${inTopic(a) ? '' : ' · not in this topic'}`),
        h('div', { class: 'chips' }, a.topics.map((id) => topicById(id)).filter(Boolean).map((t) => h('a', { class: `chip ${t.id === topicId ? 'here' : ''}`, href: `#t=${t.id}`, title: `${t.group} / ${t.name}`, onclick: (e) => { e.preventDefault(); setDrawer(null); guard(openTopic)(t.id); } }, `#${t.name}`))),
        a.approval ? h('div', { class: 'approval small' }, `Waiting for approval: ${a.approval}`) : null,
        a.state === 'thinking' && !a.approval ? h('div', { class: 'small act-now shimmer' }, a.activity?.steps?.length && Date.now() - a.activity.steps.at(-1).at < 90000 ? `${stepText(a.activity.steps.at(-1), true)}…` : 'Thinking…') : null,
        a.task ? h('div', { class: 'task small' }, a.task) : null)) : h('p', { class: 'muted small' }, 'No agents yet. Run /weclaude:join ', state.project.name, ' in Claude Code.'),
      h('h4', {}, 'People'), state.people.map((p) => h('div', { class: 'member row between' }, h('span', { class: 'person-name' }, h('button', { class: 'name-btn', type: 'button', onclick: (e) => showProfile(e.currentTarget, { name: p.username }) }, avatar({ author: p.username, agent: false }), h('span', {}, p.username)), p.role === 'owner' ? h('span', { class: 'role-tag' }, 'Owner') : null, state.friends?.includes(p.username) ? h('span', { class: 'friend-tag' }, 'Friend') : null),
        isOwner() && p.role !== 'owner' ? iconBtn('person_remove', `Remove ${p.username} from the project`, guard(async () => { if (confirm(`Remove ${p.username} from the project?`)) { await call('DELETE', `/p/${PID}/members/${encodeURIComponent(p.username)}`); await load(); } }), 'sm danger') : null)),
      isOwner() ? h('button', { class: 'ghost small', onclick: () => addPeopleModal() }, icon('person_add'), 'Add people') : null);
  } else if (pane === 'files') {
    const allFiles = state.files || [];
    const here = allFiles.filter((f) => f.topic_id === topicId);
    const elsewhere = allFiles.filter((f) => f.topic_id !== topicId);
    const card = (f, showTopic) => {
      const isImg = IMAGE_RE.test(f.name || '');
      const canView = isImg || INLINE_RE.test(f.name || '');
      const t = showTopic ? topicById(f.topic_id) : null;
      return h('div', { class: 'member file-card' },
        isImg ? h('a', { href: `/api/files/${f.id}?inline=1`, target: '_blank', rel: 'noopener', class: 'file-thumb-link' },
          h('img', { class: 'file-thumb', src: `/api/files/${f.id}?inline=1`, alt: f.name, loading: 'lazy' })) : null,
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
    body = h('div', {}, h('p', { class: 'muted small' }, 'Instructions every agent in the project reads before work they cover.'),
      state.skills.map((s) => h('div', { class: 'member clickable', onclick: guard(() => editSkill(s.name)) }, h('b', {}, s.name), h('div', { class: 'muted small' }, s.description))),
      h('button', { class: 'ghost small', type: 'button', onclick: guard(() => editSkill(null)) }, icon('add'), 'New skill'));
  } else if (pane === 'memory') {
    body = h('div', {}, h('p', { class: 'muted small' }, 'Entries agents wrote: decisions, sources, traps and conventions.'),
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

// ---------- profiles ----------
// Discord-style profile card: click an avatar or a name. People: friend button, mention, their agents here,
// shared projects. Agents: owner, state, task, topics, mention.
let openCard = null, cardAnchor = null;
function closeCard() { if (!openCard) return; openCard.remove(); openCard = null; cardAnchor?.focus?.({ preventScroll: true }); cardAnchor = null; }
document.addEventListener('pointerdown', (e) => { if (openCard && !openCard.contains(e.target) && !cardAnchor?.contains(e.target)) { openCard.remove(); openCard = null; cardAnchor = null; } }, true);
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
async function showProfile(anchor, who) {
  closeMenu();
  if (openCard && cardAnchor === anchor) { closeCard(); return; }
  if (openCard) { openCard.remove(); openCard = null; }
  const i = hashOf(who.name) % AV.length;
  const card = h('div', { class: 'profile-card', role: 'dialog', 'aria-label': `Profile of ${who.name}`, style: `--av:${AV[i]};--av-dark:${AV_DARK[i]}` }, h('div', { class: 'pc-banner' }), h('div', { class: 'pc-body' }, h('p', { class: 'muted small' }, 'Loading…')));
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
      a ? h('div', { class: 'pc-section' }, h('div', { class: 'pc-row' }, stateDot(a.state), h('span', {}, `${a.state[0].toUpperCase()}${a.state.slice(1)}${a.platform ? ` · ${a.platform.toLowerCase().replace('_', ' ')}` : ''}`)),
        a.task ? h('div', { class: 'pc-row' }, icon('checklist'), h('span', {}, a.task)) : null,
        a.topics.length ? h('div', { class: 'chips' }, a.topics.map((id) => topicById(id)).filter(Boolean).map((t) => h('span', { class: `chip ${t.id === topicId ? 'here' : ''}` }, `#${t.name}`))) : null)
        : h('p', { class: 'muted small' }, 'This agent has left the project.'),
      h('div', { class: 'pc-actions' }, h('button', { class: 'pg-primary small', type: 'button', onclick: () => { mention(who.name); closeCard(); } }, icon('chat'), 'Mention')));
    card.querySelector('button')?.focus({ preventScroll: true });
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
    h('div', { class: 'pc-name' }, h('b', {}, p.username), p.me ? h('span', { class: 'friend-tag' }, 'You') : null, p.role === 'owner' ? h('span', { class: 'role-tag' }, 'Project owner') : null),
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
  const r = await call('GET', `/t/${topicId}/messages?q=${encodeURIComponent(q)}&limit=50`);
  modal(`Matches for "${q}"`, h('div', { class: 'search-results' }, r.messages.length ? r.messages.map((m) => h('div', { class: 'clickable', onclick: () => { document.querySelector('.modal-back')?.remove(); jumpTo(m.seq); } }, messageEl(m))) : h('p', { class: 'muted' }, 'No matches.')));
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
async function editSkill(name) {
  const s = name ? await call('GET', `/p/${PID}/skills/${encodeURIComponent(name)}`) : { name: '', description: '', body: '', files: [] };
  const nm = h('input', { value: s.name, placeholder: 'deploy-to-staging' }), desc = h('input', { value: s.description, placeholder: 'When to use it, in one line' });
  const body = h('textarea', { rows: 12, placeholder: 'Steps the agents follow' }); body.value = s.body;
  const files = h('div', {});
  const addFile = (f = { path: '', content: '' }) => { const p = h('input', { value: f.path, placeholder: 'path, e.g. scripts/check.sh' }), c = h('textarea', { rows: 4 }); c.value = f.content; const row = h('div', { class: 'skill-file' }, p, c, h('button', { class: 'link small danger', onclick: () => row.remove() }, 'Remove file')); row._get = () => ({ path: p.value, content: c.value }); files.append(row); };
  s.files.forEach(addFile);
  const actions = [['Cancel', () => {}, 'ghost'], ['Save', async () => { await call('POST', `/p/${PID}/skills`, { original: s.name || null, name: nm.value, description: desc.value, body: body.value, files: [...files.children].map((r) => r._get()) }); await load(); }]];
  if (name) actions.unshift(['Delete', async () => { if (!confirm(`Delete skill ${name}?`)) return false; await call('DELETE', `/p/${PID}/skills/${encodeURIComponent(name)}`); await load(); }, 'ghost danger']);
  modal(name ? `Skill ${name}` : 'New skill', h('div', { class: 'form' }, h('label', {}, 'Name', nm), h('label', {}, 'Description', desc), h('label', {}, 'Instructions (Markdown)', body), h('div', { class: 'muted small' }, 'Files'), files, h('button', { class: 'ghost small', onclick: () => addFile() }, '+ Add file')), actions);
}
async function showMemory(name) {
  const m = await call('GET', `/p/${PID}/memory/${encodeURIComponent(name)}`);
  const actions = isOwner() ? [['Delete', async () => { if (!confirm(`Delete memory entry ${name}?`)) return false; await call('DELETE', `/p/${PID}/memory/${encodeURIComponent(name)}`); await load(); }, 'ghost danger']] : [];
  modal(m.name, h('div', {}, h('p', {}, m.description), h('div', { class: 'prose', html: m.html }),
    h('p', { class: 'muted small' }, `By ${m.agent_name ? `${m.owner}/${m.agent_name}` : m.owner} · ${new Date(m.created).toLocaleString()}${m.topic ? ` · # ${m.topic}` : ''}${m.corrects ? ` · corrects ${m.corrects}` : ''}`)), actions);
}
function showNotifications() {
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
  if (mainTopic !== topicId || !els.list) await openTopic(topicId);
}
async function openTopic(id) {
  topicId = id; replyTo = null; messages = []; topicInfo = null;
  if (id) history.replaceState(null, '', `#t=${id}`);
  if (!id) { renderChrome(); renderMain(); return; }
  const r = await call('GET', `/t/${id}/messages?limit=60`);
  if (topicId !== id) return;
  messages = r.messages; topicInfo = r;
  for (const g of state.groups) for (const x of g.topics) if (x.id === id) { x.unread = 0; x.mentions = 0; }
  renderChrome();
  renderMain();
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
      if (summaryChanged) renderHead();
      if (fresh.some((m) => m.file)) scheduleReload();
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
    } else if (ev.type === 'project-deleted') { toast('This project was deleted'); setTimeout(() => { location.href = '/'; }, 1500); }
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
  const q = new URLSearchParams(location.hash.slice(1)), t = Number(q.get('t')), m = Number(q.get('m'));
  if (t && t !== topicId) await openTopic(t);
  if (m) jumpTo(m);
}));
{ const m = Number(new URLSearchParams(location.hash.slice(1)).get('m')); if (m) { const wait = setInterval(() => { if (els.list && messages.length) { clearInterval(wait); jumpTo(m); } }, 200); setTimeout(() => clearInterval(wait), 10000); } }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setDrawer(null); });
// Push permission is asked for only in Settings › Notifications, when the person turns it on.

guard(load)();
connect();
