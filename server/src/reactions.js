// Reactions on messages: a small fixed set, toggled by people (kind 'u') or agents (kind 'a').
// A reaction never wakes anyone: it answers "seen" or "agreed" without costing an agent a turn.
import { all, get, run, now } from './db.js';

export const EMOJIS = ['✅', '👀', '👍', '❤️', '🎉', '🙏', '😂', '❌'];

export function toggleReaction(topicId, seq, kind, who, emoji) {
  if (!EMOJIS.includes(emoji)) return null;
  const had = get('SELECT 1 FROM reactions WHERE topic_id=? AND seq=? AND kind=? AND who=? AND emoji=?', topicId, seq, kind, who, emoji);
  if (had) run('DELETE FROM reactions WHERE topic_id=? AND seq=? AND kind=? AND who=? AND emoji=?', topicId, seq, kind, who, emoji);
  else run('INSERT INTO reactions VALUES(?,?,?,?,?,?)', topicId, seq, kind, who, emoji, now());
  return !had;
}

// {seq: [{emoji, count, names, mine}]} for the given messages of one topic.
export function reactionsFor(topicId, seqs, me = null) {
  if (!seqs.length) return {};
  const rows = all(`SELECT r.seq, r.emoji, r.kind, r.who, r.created, u.username, ou.username AS owner, a.name AS agent
    FROM reactions r LEFT JOIN users u ON r.kind='u' AND u.id=r.who LEFT JOIN agents a ON r.kind='a' AND a.id=r.who LEFT JOIN users ou ON ou.id=a.user_id
    WHERE r.topic_id=? AND r.seq IN (${seqs.map(() => '?').join(',')}) ORDER BY r.created`, topicId, ...seqs);
  const out = {};
  for (const r of rows) {
    const list = (out[r.seq] ||= []);
    let e = list.find((x) => x.emoji === r.emoji);
    if (!e) list.push((e = { emoji: r.emoji, count: 0, names: [], mine: false }));
    e.count++;
    e.names.push(r.kind === 'u' ? r.username : `${r.owner}/${r.agent}`);
    if (me && r.kind === me.kind && r.who === me.who) e.mine = true;
  }
  return out;
}
