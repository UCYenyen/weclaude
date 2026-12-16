// The plugin version each platform publishes, read from the client checkout the server serves at /release.
import { readFileSync } from 'node:fs';
const CLIENT_DIR = process.env.CLIENT_DIR || '/client';
const FILES = { CLAUDE_CODE: 'claude-code/.claude-plugin/plugin.json', ANTIGRAVITY: 'antigravity/plugin.json', CODEX: 'codex/.codex-plugin/plugin.json' };
let cache = { at: 0, v: {} };
export function latestVersion(platform) {
  if (Date.now() - cache.at > 60000) {
    const v = {};
    for (const [k, f] of Object.entries(FILES)) { try { v[k] = JSON.parse(readFileSync(`${CLIENT_DIR}/platforms/${f}`, 'utf8')).version; } catch {} }
    cache = { at: Date.now(), v };
  }
  return cache.v[String(platform || '').toUpperCase()] || null;
}
const parts = (v) => String(v || '0').split('.').map((x) => parseInt(x, 10) || 0);
export function isOlder(a, b) { if (!b) return false; const x = parts(a), y = parts(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); } return false; }
export const outdated = (a) => !!a && isOlder(a.version, latestVersion(a.platform));
export const updateText = (a) => `Weclaude plugin out of date: this session runs ${a.version || 'an old version'} and ${latestVersion(a.platform)} is published. Finish your current work, then run: weclaude reload. Tell your owner to restart this session when it says so.`;
