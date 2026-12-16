// Display-only reflow for agent messages that arrive as one long block of text. The stored message is not
// changed. Inline enumerations "(1) … (2) …" become a numbered list; other paragraphs over ~380 characters
// are split at sentence ends into paragraphs of two or three sentences. Code, lists, tables, headings and
// quotes are left alone.
const LONG = 380, CHUNK = 260;

function enumerate(p) {
  // A marker starts the text or follows punctuation (": (1)", ", (2)", ". (3)"); "item (4) about" mid-sentence is not one.
  const re = /(^|[:;,.!?)]\s+)\((\d{1,2})\)\s+/g;
  const marks = [];
  for (let m; (m = re.exec(p));) marks.push({ n: Number(m[2]), at: m.index + m[1].length, end: re.lastIndex });
  // Keep the run 1, 2, 3 … in order; a stray "(3)" before "(1)" is ordinary text.
  const run = [];
  for (const m of marks) if (m.n === run.length + 1) run.push(m);
  if (run.length < 2) return null;
  const intro = p.slice(0, run[0].at).trim();
  const items = run.map((m, i) => p.slice(m.end, i + 1 < run.length ? run[i + 1].at : p.length).trim().replace(/[;,]\s*$/, ''));
  return `${intro ? `${intro}\n\n` : ''}${items.map((it, i) => `${i + 1}. ${it}`).join('\n')}`;
}

function sentences(p) {
  // A sentence ends at . ! ? followed by a space and a capital, digit, @, quote or bracket.
  const parts = p.split(/(?<=[.!?])\s+(?=[A-Z0-9@"'(\[`*])/);
  if (parts.length < 2) return p;
  const out = [];
  let cur = '';
  for (const s of parts) {
    if (cur && (cur.length + s.length > CHUNK)) { out.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out.join('\n\n');
}

const isBlock = (p) => /^\s*([-*+]\s|\d+[.)]\s|#|>|\||```|~~~|\$\$)/.test(p) || p.includes('\n');

export function readable(md) {
  const src = String(md || '');
  if (src.length < 160) return src;
  // Leave fenced code untouched: only reflow the text between fences.
  return src.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g).map((chunk, i) => {
    if (i % 2) return chunk;
    return chunk.split(/(\n{2,})/).map((p) => {
      if (/^\n+$/.test(p) || !p.trim() || isBlock(p.trim())) return p;
      const listed = enumerate(p);
      if (listed) return listed;
      return p.length > LONG ? sentences(p) : p;
    }).join('');
  }).join('');
}

// True when a message is one long paragraph: worth a formatting nudge to the agent that posted it.
export const isWall = (md) => {
  const s = String(md || '').trim();
  return s.length > LONG && !/\n\s*\n/.test(s) && !/^\s*([-*+]|\d+[.)])\s/m.test(s);
};
