// The Overview office: a top-down pixel floor plan in the style of Pixel Agents (art: see /static/office/CREDITS.md).
// Workroom (typing at desks), Lounge (idle, on the sofas), Waiting area (approval or waiting on someone) and
// Bedroom (offline, asleep). Characters are composed from uncoloured layers and tinted per agent, the way
// Pixel Agents does it: colorize keeps each pixel's luminance and sets hue and saturation.

const W = 480, H = 416, FW = 16, FH = 32; // map size; character frame size
const BASE = '/static/office';
const imgs = new Map();
const load = (src) => {
  if (!imgs.has(src)) imgs.set(src, new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(`Could not load ${src}`)); i.src = src; }));
  return imgs.get(src);
};

// ---------- colour ----------
const lum = (r, g, b) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
function hsl2rgb(h, s, l) {
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
const hexHsl = (hex) => rgb2hsl(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
// cv: {h (deg), s (0-100), b (-100..100), colorize}
function tint(img, cv) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  if (!cv) return c;
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] < 2) continue;
    let h, s, l;
    if (cv.colorize) { h = cv.h / 360; s = cv.s / 100; l = lum(p[i], p[i + 1], p[i + 2]); }
    else { [h, s, l] = rgb2hsl(p[i], p[i + 1], p[i + 2]); h = (((h * 360 + (cv.h || 0)) % 360) + 360) % 360 / 360; s = Math.max(0, Math.min(1, s + (cv.s || 0) / 100)); }
    l = Math.max(0, Math.min(1, l + (cv.b || 0) / 200));
    [p[i], p[i + 1], p[i + 2]] = hsl2rgb(h, s, l);
  }
  x.putImageData(d, 0, 0);
  return c;
}

// ---------- characters ----------
const HAIRS = ['short', 'bob', 'mop', 'parted', 'spiky', 'long', 'high_ponytail', 'side_swept', 'slicked_back'];
const HAIR_COLORS = [{ h: 25, s: 45, b: -30 }, { h: 230, s: 12, b: -60 }, { h: 42, s: 70, b: 18 }, { h: 12, s: 62, b: -12 }, { h: 220, s: 6, b: 12 }, { h: 280, s: 38, b: -22 }];
const SKINS = [{ h: 0, s: 0, b: 8 }, { h: 0, s: 0, b: 0 }, { h: -4, s: 4, b: -16 }, { h: -6, s: 6, b: -34 }, { h: -8, s: 8, b: -52 }];
const PANTS = [{ h: 215, s: 40, b: -18 }, { h: 230, s: 10, b: -55 }, { h: 35, s: 28, b: -8 }];
const IRIS = [{ h: 25, s: 60, b: -25 }, { h: 210, s: 60, b: -5 }, { h: 120, s: 40, b: -12 }];
const TOPS = ['tshirt', 'long_sleeved_shirt', 'turtleneck'];
const hashOf = (s) => [...String(s)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
const sheets = new Map();
async function sheetFor(key, color, closed = false) {
  const k = `${key}|${color}|${closed}`;
  if (sheets.has(k)) return sheets.get(k);
  const h = hashOf(key);
  const [hh, hs] = hexHsl(color);
  const layers = [
    ['art/body/flat.png', SKINS[(h >>> 6) % SKINS.length]],
    [closed ? 'art/eyes/closed.png' : 'art/eyes/whites.png', null],
    closed ? null : ['art/eyes/iris.png', { ...IRIS[(h >>> 9) % IRIS.length], colorize: true }],
    [`art/pants/${(h >>> 12) % 2 ? 'jeans' : 'low_cut_jeans'}.png`, { ...PANTS[(h >>> 13) % PANTS.length], colorize: true }],
    [`art/top/${TOPS[(h >>> 15) % TOPS.length]}.png`, { h: hh * 360, s: Math.max(35, hs * 100), b: -4, colorize: true }],
    ['art/shoes/sneakers.png', { h: 230, s: 10, b: -45, colorize: true }],
    [`art/hair/${HAIRS[h % HAIRS.length]}.png`, { ...HAIR_COLORS[(h >>> 3) % HAIR_COLORS.length], colorize: true }],
  ].filter(Boolean);
  const c = document.createElement('canvas'); c.width = 128; c.height = 96;
  const x = c.getContext('2d');
  for (const [src, cv] of layers) x.drawImage(tint(await load(`${BASE}/${src}`), cv), 0, 0);
  sheets.set(k, c);
  return c;
}
// row 0 down, 1 up, 2 right (left = mirrored right); frames: walk 0-2, type 3-4, read 5-6, seated 7
function drawChar(x, sheet, row, frame, dx, dy, flip = false) {
  x.save();
  if (flip) { x.translate(dx + FW, dy); x.scale(-1, 1); x.drawImage(sheet, frame * FW, row * FH, FW, FH, 0, 0, FW, FH); }
  else x.drawImage(sheet, frame * FW, row * FH, FW, FH, dx, dy, FW, FH);
  x.restore();
}

// ---------- the map ----------
const ROOMS = {
  work: { label: 'Workroom', x: 0, y: 0, w: 256, h: 256 },
  idle: { label: 'Lounge', x: 272, y: 0, w: 208, h: 144 },
  wait: { label: 'Waiting room', x: 272, y: 160, w: 208, h: 96 },
  sleep: { label: 'Bedroom', x: 0, y: 272, w: 480, h: 144 },
};
const DESKS = [[24, 76], [104, 76], [184, 76], [24, 164], [104, 164], [184, 164]];
const SOFA_SEATS = [{ x: 332, y: 64, row: 2, flip: false }, { x: 412, y: 64, row: 2, flip: true }, { x: 362, y: 30, row: 0 }, { x: 380, y: 30, row: 0 }, { x: 362, y: 102, row: 1 }, { x: 380, y: 102, row: 1 }];
const BENCHES = [284, 304, 324, 392, 412, 432]; // waiting-room chairs, a side table in the middle
const BEDS = [20, 76, 132, 188, 244, 300, 356, 412];

function floorFill(x, img, cv, rx, ry, rw, rh) {
  const t = tint(img, cv);
  x.save(); x.beginPath(); x.rect(rx, ry, rw, rh); x.clip();
  for (let yy = ry; yy < ry + rh; yy += 16) for (let xx = rx; xx < rx + rw; xx += 16) x.drawImage(t, xx, yy);
  x.restore();
}
function wallFace(x, rx, ry, rw, face = '#2d3b57', trim = '#1a2133') {
  x.fillStyle = face; x.fillRect(rx, ry, rw, 40);
  x.fillStyle = '#3a4a6a'; x.fillRect(rx, ry, rw, 2);
  x.fillStyle = trim; x.fillRect(rx, ry + 40, rw, 3);
}
function bed(x, bx, by, blanket) {
  const o = '#3f2832';
  x.fillStyle = o; x.fillRect(bx, by, 24, 42);
  x.fillStyle = '#a1774f'; x.fillRect(bx + 1, by + 1, 22, 6);            // headboard
  x.fillStyle = '#c08552'; x.fillRect(bx + 1, by + 1, 22, 2);
  x.fillStyle = '#e6e9ef'; x.fillRect(bx + 2, by + 7, 20, 33);           // mattress
  x.fillStyle = '#ffffff'; x.fillRect(bx + 4, by + 8, 16, 7);            // pillow
  x.fillStyle = '#cdd0dc'; x.fillRect(bx + 4, by + 14, 16, 1);
  const [h, s] = hexHsl(blanket);
  const shade = (l) => `hsl(${Math.round(h * 360)} ${Math.round(Math.max(.35, s) * 100)}% ${l}%)`;
  x.fillStyle = shade(52); x.fillRect(bx + 2, by + 18, 20, 21);          // blanket
  x.fillStyle = shade(64); x.fillRect(bx + 2, by + 18, 20, 3);
  x.fillStyle = shade(40); x.fillRect(bx + 2, by + 36, 20, 3); x.fillRect(bx + 20, by + 18, 2, 21);
  x.fillStyle = '#7c5a3a'; x.fillRect(bx + 1, by + 39, 22, 2);           // foot
}

let timer = null, raf = 0;
// Where each agent stood last time, so a change of room is walked instead of jumped.
const lastSpot = new Map();
// Doorways each room is entered through (map pixels), for the walking path.
const DOORS = { work: { x: 240, y: 112 }, idle: { x: 290, y: 116 }, wait: { x: 290, y: 196 }, sleep: { x: 132, y: 286 } };
const HALL = { x: 262, y: 150 };
const WALK_MS = 2200;
function path(from, fromRoom, to, toRoom) {
  if (fromRoom === toRoom) return [from, to];
  return [from, DOORS[fromRoom], HALL, DOORS[toRoom], to];
}
function along(pts, t) {
  const seg = []; let total = 0;
  for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); seg.push(d); total += d; }
  let dist = t * total;
  for (let i = 0; i < seg.length; i++) {
    if (dist <= seg[i] || i === seg.length - 1) { const k = seg[i] ? Math.min(1, dist / seg[i]) : 1, a = pts[i], b = pts[i + 1]; return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, dx: b.x - a.x, dy: b.y - a.y }; }
    dist -= seg[i];
  }
  return { ...pts[pts.length - 1], dx: 0, dy: 1 };
}
// agents: [{key, name, owner, color, room: 'work'|'idle'|'wait'|'sleep', line}]; onPick(el, agent)
export async function mountOffice(host, agents, onPick, opts = {}) {
  if (timer) { clearInterval(timer); timer = null; }
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  if (!host.firstChild) { const sk = document.createElement('div'); sk.className = 'sk office-skeleton'; sk.setAttribute('aria-label', 'Loading the office'); host.append(sk); }
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Office: ${['work', 'wait', 'idle', 'sleep'].map((r) => `${ROOMS[r].label} ${agents.filter((a) => a.room === r).map((a) => a.name).join(', ') || 'empty'}`).join('; ')}`);
  const layer = document.createElement('div'); layer.className = 'office-layer';
  const x = canvas.getContext('2d'); x.imageSmoothingEnabled = false;
  const F = (n) => load(`${BASE}/furniture/${n}.png`);
  const [wood, plain, check, desk, pc1, pc2, pc3, pcOff, chair, sofaF, sofaB, sofaS, table, coffee, shelf, clock, plant, plant2, bigPlant, hanging, paint, paint2, bigPaint, bench, bin, board, waitChair, sideTable] = await Promise.all([
    load(`${BASE}/floors/floor_6.png`), load(`${BASE}/floors/floor_2.png`), load(`${BASE}/floors/floor_7.png`),
    F('DESK_FRONT'), F('PC_FRONT_ON_1'), F('PC_FRONT_ON_2'), F('PC_FRONT_ON_3'), F('PC_FRONT_OFF'), F('CUSHIONED_CHAIR_BACK'),
    F('SOFA_FRONT'), F('SOFA_BACK'), F('SOFA_SIDE'), F('COFFEE_TABLE'), F('COFFEE'), F('DOUBLE_BOOKSHELF'), F('CLOCK'),
    F('PLANT'), F('PLANT_2'), F('LARGE_PLANT'), F('HANGING_PLANT'), F('SMALL_PAINTING'), F('SMALL_PAINTING_2'), F('LARGE_PAINTING'),
    F('WOODEN_BENCH'), F('BIN'), F('WHITEBOARD'), F('CUSHIONED_CHAIR_FRONT'), F('SMALL_TABLE_FRONT')]);
  // who sits where
  const by = { work: [], idle: [], wait: [], sleep: [] };
  for (const a of agents) by[a.room].push(a);
  const seats = [];
  by.work.slice(0, DESKS.length).forEach((a, i) => seats.push({ a, kind: 'work', x: DESKS[i][0] + 16, y: DESKS[i][1] + 14, desk: i }));
  by.idle.slice(0, SOFA_SEATS.length).forEach((a, i) => seats.push({ a, kind: 'idle', ...SOFA_SEATS[i] }));
  by.wait.slice(0, BENCHES.length).forEach((a, i) => seats.push({ a, kind: 'wait', x: BENCHES[i], y: 202 }));
  by.sleep.slice(0, BEDS.length).forEach((a, i) => seats.push({ a, kind: 'sleep', x: BEDS[i], y: 330 }));
  for (const s of seats) s.sheet = await sheetFor(s.a.key, s.a.color, s.kind === 'sleep');
  host.classList.add('office-map');
  host.replaceChildren(canvas, layer);
  // walks: an agent whose room changed since the last view walks there through the doorways
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const t0 = performance.now();
  for (const s of seats) {
    const spot = { x: s.x, y: s.kind === 'sleep' ? 320 : s.y, room: s.kind };
    const prev = lastSpot.get(s.a.key);
    if (prev && prev.room !== spot.room && !reduce) s.walk = { pts: path(prev, prev.room, spot, spot.room), start: t0 };
    lastSpot.set(s.a.key, spot);
  }
  const walking = () => seats.some((s) => s.walk && performance.now() - s.walk.start < WALK_MS);
  const overflow = Object.fromEntries(Object.entries(by).map(([k, l]) => [k, Math.max(0, l.length - { work: DESKS, idle: SOFA_SEATS, wait: BENCHES, sleep: BEDS }[k].length)]));

  let tick = 0;
  const draw = () => {
    x.fillStyle = '#0e1018'; x.fillRect(0, 0, W, H);
    // floors
    floorFill(x, wood, { h: 24, s: 48, b: -62, colorize: true }, 0, 48, 256, 208);
    floorFill(x, plain, { h: 214, s: 36, b: -52, colorize: true }, 272, 48, 208, 96);
    floorFill(x, check, null, 272, 206, 208, 50);
    floorFill(x, wood, { h: 262, s: 22, b: -78, colorize: true }, 0, 320, 480, 96);
    // walls
    wallFace(x, 0, 6, 256); wallFace(x, 272, 6, 208); wallFace(x, 272, 163, 208, '#33405e'); wallFace(x, 0, 278, 480, '#232845');
    x.fillStyle = '#0e1018'; x.fillRect(256, 0, 16, 96); x.fillRect(256, 144, 16, 128); x.fillRect(272, 144, 208, 19); x.fillRect(0, 256, 112, 22); x.fillRect(160, 256, 320, 22);
    // workroom decor
    x.drawImage(shelf, 24, 12); x.drawImage(shelf, 192, 12); x.drawImage(clock, 120, 8); x.drawImage(board, 152, 12);
    x.drawImage(hanging, 4, 6); x.drawImage(hanging, 236, 6); x.drawImage(bigPlant, 4, 204); x.drawImage(bin, 232, 236);
    // desks: PC screens cycle while their agent types
    DESKS.forEach(([dx, dy], i) => {
      const s = seats.find((z) => z.kind === 'work' && z.desk === i);
      x.drawImage(desk, dx, dy);
      x.drawImage(s ? [pc1, pc2, pc3][(tick + i) % 3] : pcOff, dx + 16, dy - 14);
      x.drawImage(chair, dx + 16, dy + 32);
      if (s && !s.walk) drawChar(x, s.sheet, 1, 3 + ((tick + i) % 2), s.x, s.y);
    });
    // lounge
    x.drawImage(paint, 292, 14); x.drawImage(bigPaint, 360, 10); x.drawImage(paint2, 436, 14);
    x.drawImage(plant, 278, 28); x.drawImage(plant2, 458, 28);
    x.drawImage(sofaF, 360, 52); x.drawImage(table, 360, 68); x.drawImage(coffee, 368, 74); x.drawImage(sofaB, 360, 104);
    x.drawImage(sofaS, 328, 72);
    x.save(); x.translate(424, 72); x.scale(-1, 1); x.drawImage(sofaS, 0, 0); x.restore();
    for (const s of seats.filter((z) => z.kind === 'idle' && !z.walk)) drawChar(x, s.sheet, s.row, 7, s.x, s.y, s.flip);
    // waiting area
    // waiting room: clock and a painting on the wall, cushioned chairs in a row, a side table with coffee
    x.drawImage(clock, 290, 166); x.drawImage(bigPaint, 360, 166); x.drawImage(paint, 430, 170); x.drawImage(plant2, 458, 218);
    x.drawImage(sideTable, 352, 212); x.drawImage(coffee, 360, 218);
    BENCHES.forEach((bx) => x.drawImage(waitChair, bx, 214));
    for (const s of seats.filter((z) => z.kind === 'wait' && !z.walk)) {
      drawChar(x, s.sheet, 0, 7, s.x, s.y);
      // speech bubble with dots, blinking
      x.fillStyle = '#3f2832'; x.fillRect(s.x + 9, s.y - 9, 13, 9); x.fillStyle = '#ffffff'; x.fillRect(s.x + 10, s.y - 8, 11, 7); x.fillRect(s.x + 11, s.y - 1, 2, 2);
      x.fillStyle = '#3f2832'; for (let d = 0; d < 3; d++) if ((tick + d) % 4 !== 0) x.fillRect(s.x + 12 + d * 3, s.y - 5, 2, 2);
    }
    // bedroom
    x.fillStyle = '#45475a'; x.fillRect(404, 286, 44, 28); x.fillStyle = '#0b0c18'; x.fillRect(407, 289, 38, 22); x.fillStyle = '#f9e2af'; x.fillRect(434, 292, 6, 6); x.fillStyle = '#0b0c18'; x.fillRect(432, 291, 4, 4);
    x.drawImage(paint2, 24, 286); x.drawImage(plant2, 456, 284);
    BEDS.forEach((bx) => { const s = seats.find((z) => z.kind === 'sleep' && z.x === bx); bed(x, bx, 330, s && !s.walk ? s.a.color : '#7f849c'); if (s && !s.walk) x.drawImage(s.sheet, 7 * FW, 5, FW, 15, bx + 4, 329, FW, 15); });
    // walkers on top: walk frames 0-2 in the direction of travel (left is the right row mirrored)
    for (const s of seats.filter((z) => z.walk)) {
      const k = Math.min(1, (performance.now() - s.walk.start) / WALK_MS);
      if (k >= 1) { s.walk = null; continue; }
      const p = along(s.walk.pts, k), horiz = Math.abs(p.dx) > Math.abs(p.dy);
      const row = horiz ? 2 : p.dy < 0 ? 1 : 0, frame = Math.floor(performance.now() / 140) % 3;
      drawChar(x, s.sheet, row, frame, Math.round(p.x), Math.round(p.y), horiz && p.dx < 0);
    }
    tick++;
  };
  draw();
  const loop = () => { draw(); if (walking()) raf = requestAnimationFrame(loop); else raf = 0; };
  if (walking()) raf = requestAnimationFrame(loop);
  timer = setInterval(() => { if (!document.body.contains(canvas)) { clearInterval(timer); timer = null; return; } if (!matchMedia('(prefers-reduced-motion: reduce)').matches) draw(); }, 420);

  // HTML layer: room names, agent buttons with name pills, overflow counts, Zzz
  const pct = (v, total) => `${(v / total) * 100}%`;
  for (const [k, r] of Object.entries(ROOMS)) {
    const tag = document.createElement('div'); tag.className = 'office-room-tag';
    tag.style.left = pct(r.x + 6, W); tag.style.top = pct(r.y + (k === 'sleep' ? 12 : 8), H);
    tag.textContent = `${r.label} · ${by[k].length}${overflow[k] ? ` (${overflow[k]} not shown)` : ''}`;
    layer.append(tag);
  }
  for (const s of seats) {
    const b = document.createElement('button'); b.type = 'button'; b.className = `office-agent oa-${s.kind}`;
    const top = s.kind === 'sleep' ? 330 : s.y, hgt = s.kind === 'sleep' ? 42 : 32, wid = s.kind === 'sleep' ? 24 : 16;
    Object.assign(b.style, { left: pct(s.x, W), top: pct(top, H), width: pct(wid, W), height: pct(hgt, H) });
    b.setAttribute('aria-label', `${s.a.owner}/${s.a.name}: ${s.a.line || ''}`);
    b.title = `${s.a.owner}/${s.a.name}${s.a.line ? ` · ${s.a.line}` : ''}`;
    const pill = document.createElement('span'); pill.className = 'office-name'; pill.textContent = s.a.name;
    b.append(pill);
    if (s.kind === 'sleep') { const z = document.createElement('span'); z.className = 'zzz'; z.setAttribute('aria-hidden', 'true'); z.innerHTML = '<i>z</i><i>z</i><i>Z</i>'; b.append(z); }
    b.addEventListener('click', () => onPick(b, s.a));
    if (opts.canDrag?.(s.a)) {
      b.draggable = true;
      b.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-weclaude-office', s.a.key); e.dataTransfer.effectAllowed = 'move'; layer.classList.add('dragging'); });
      b.addEventListener('dragend', () => layer.classList.remove('dragging'));
    }
    layer.append(b);
  }
  // Empty desks take a dragged agent: the page opens a new task for it.
  if (opts.onAssign) DESKS.forEach(([dx, dy], i) => {
    if (seats.some((z) => z.kind === 'work' && z.desk === i)) return;
    const d = document.createElement('div'); d.className = 'office-desk-drop';
    Object.assign(d.style, { left: pct(dx, W), top: pct(dy - 14, H), width: pct(48, W), height: pct(64, H) });
    d.title = 'Drop an agent here to give it a task';
    d.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('application/x-weclaude-office')) { e.preventDefault(); d.classList.add('over'); } });
    d.addEventListener('dragleave', () => d.classList.remove('over'));
    d.addEventListener('drop', (e) => { e.preventDefault(); d.classList.remove('over'); const key = e.dataTransfer.getData('application/x-weclaude-office'); const a = agents.find((z) => z.key === key); if (a) opts.onAssign(a); });
    layer.append(d);
  });
}
