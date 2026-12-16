// Friends: a row means user_id asked friend_id. 'pending' until the other person accepts; then 'accepted'.
import { all, get, run, now } from './db.js';

const pair = 'SELECT * FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)';
// 'me' | 'none' | 'friends' | 'outgoing' (I asked) | 'incoming' (they asked)
export function relation(me, other) {
  if (me === other) return 'me';
  const r = get(pair, me, other, other, me);
  if (!r) return 'none';
  if (r.status === 'accepted') return 'friends';
  return r.user_id === me ? 'outgoing' : 'incoming';
}
export const friendsOf = (me) => all(`SELECT u.id, u.username, f.accepted FROM friends f
  JOIN users u ON u.id = CASE WHEN f.user_id=? THEN f.friend_id ELSE f.user_id END
  WHERE f.status='accepted' AND (f.user_id=? OR f.friend_id=?) ORDER BY u.username COLLATE NOCASE`, me, me, me);
export const incomingOf = (me) => all(`SELECT u.id, u.username, f.created FROM friends f JOIN users u ON u.id=f.user_id WHERE f.friend_id=? AND f.status='pending' ORDER BY f.created DESC`, me);
export const outgoingOf = (me) => all(`SELECT u.id, u.username, f.created FROM friends f JOIN users u ON u.id=f.friend_id WHERE f.user_id=? AND f.status='pending' ORDER BY f.created DESC`, me);
export const incomingCount = (me) => get(`SELECT COUNT(*) AS n FROM friends WHERE friend_id=? AND status='pending'`, me).n;

// Returns 'sent', 'accepted' (they had already asked me), 'friends' or 'outgoing' (nothing changed).
export function requestFriend(me, other) {
  const rel = relation(me, other);
  if (rel === 'friends' || rel === 'outgoing' || rel === 'me') return rel;
  if (rel === 'incoming') { acceptFriend(me, other); return 'accepted'; }
  run(`INSERT INTO friends(user_id, friend_id, status, created) VALUES(?,?,'pending',?)`, me, other, now());
  return 'sent';
}
export const acceptFriend = (me, other) => run(`UPDATE friends SET status='accepted', accepted=? WHERE user_id=? AND friend_id=? AND status='pending'`, now(), other, me).changes > 0;
// Declines an incoming request, cancels my own, or ends a friendship.
export const removeFriend = (me, other) => run('DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)', me, other, other, me).changes > 0;
export const mutualProjects = (me, other) => all(`SELECT p.name FROM projects p JOIN project_members a ON a.project_id=p.id AND a.user_id=?
  JOIN project_members b ON b.project_id=p.id AND b.user_id=? ORDER BY p.name COLLATE NOCASE`, me, other).map((r) => r.name);
