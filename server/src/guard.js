// Safeguard for agents on guarded machines (the VPS): every tool call is checked before it runs.
// Inside the agent's project, ordinary work passes. Secrets, anything outside the project, machine-level
// commands and malware patterns are held for an admin's approval; no answer means deny.
// Works on Claude Code (tool_name/tool_input) and Antigravity (toolCall.name/args) hook payloads.

const SECRET_FILE = /(^|\/)(\.env(?!\.(example|sample|template|dist)$)(\.[\w.-]+)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.pgpass|\.git-credentials|credentials(\.json)?|secrets?(\.[\w]+)?|token(s)?(\.\w+)?|gowa\.json|vapid\.json|[\w.-]+\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|authorized_keys|known_hosts|\.credentials\.json|shadow|gshadow|sudoers)$/i;
const SECRET_DIR = /(^|\/)(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.config\/gcloud|\.config\/gh|\.config\/weclaude|\.config\/algonova-mcp|\.config\/cis-mcp|\.config\/elearn-mcp)(\/|$)/i;
const SECRET_CMD = /\b(printenv|env\s*$|env\s*[|>;&]|set\s*$|export\s+-p|declare\s+-x|docker\s+(inspect|exec[^\n]*\benv\b)|cat\s+\/proc\/[^\s]*\/environ|\/proc\/(self|\d+)\/environ|security\s+find-|gpg\s+--export-secret|aws\s+configure\s+get|gh\s+auth\s+token|git\s+config\s+[^\n]*credential)/i;
const SYSTEM_CMD = /(^|[\s;&|(`$])(sudo|su|doas|systemctl|service|journalctl|docker|podman|crontab|ssh|scp|sftp|rsync\s+[^\n]*:|ufw|iptables|nft|useradd|usermod|userdel|passwd|chpasswd|visudo|mount|umount|reboot|shutdown|halt|kill\s+-9\s+1\b|pkill|killall|apt(-get)?|dpkg|snap|nginx|certbot)(\s|$)/i;
const MALWARE = [
  [/\/dev\/(tcp|udp)\/[\w.-]+\/\d+/i, 'a reverse shell (/dev/tcp)'],
  [/\b(nc|ncat|netcat)\b[^\n]*\s-(e|c)\s/i, 'a reverse shell (netcat -e)'],
  [/\bsocat\b[^\n]*\b(exec|system):/i, 'a reverse shell (socat exec)'],
  [/\bmkfifo\b[^\n]*\b(nc|ncat|netcat|sh|bash)\b/i, 'a reverse shell (fifo + netcat)'],
  [/socket\.socket\([^)]*\)[\s\S]{0,400}(subprocess|os\.dup2|pty\.spawn)/i, 'a reverse shell (Python socket + subprocess)'],
  [/(require\(['"]child_process['"]\)|child_process)[\s\S]{0,400}net\.(Socket|connect)|net\.(Socket|connect)[\s\S]{0,400}child_process/i, 'a reverse shell (Node net + child_process)'],
  [/\bbash\s+-i\b[^\n]*[>&]\s*\/dev\//i, 'an interactive reverse shell'],
  [/\b(xmrig|minerd|cpuminer|nicehash|cryptonight|randomx)\b|stratum\+(tcp|ssl):\/\//i, 'a crypto miner'],
  [/\b(curl|wget|fetch)\b[^\n|;]*\|\s*(sudo\s+)?(ba|z|k|da)?sh\b/i, 'download-and-run (curl | sh)'],
  [/\bbase64\s+(-d|--decode)\b[^\n]*\|\s*(ba|z)?sh\b|\becho\s+[A-Za-z0-9+/=]{40,}\s*\|\s*base64\s+(-d|--decode)/i, 'decode-and-run (base64 | sh)'],
  [/\beval\s*\(\s*(atob|Buffer\.from)\(|\bexec\s*\(\s*(base64\.b64decode|zlib\.decompress|bytes\.fromhex)/i, 'obfuscated code execution'],
  [/>>?\s*~?\/?[\w/.-]*\.ssh\/authorized_keys|authorized_keys/i, 'adding an SSH key (backdoor)'],
  [/\(crontab\s+-l[^)]*\)\s*\|\s*crontab|\/etc\/cron|\/var\/spool\/cron/i, 'a cron job (persistence)'],
  [/\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(--no-preserve-root\s+)?\/(\s|$|\*)|\bmkfs\.|\bdd\s+if=\/dev\/(zero|urandom)\s+of=\/dev\/sd/i, 'wiping the disk'],
  [/\bchmod\s+[ugoa]*\+?[0-7]*s\b|\bchmod\s+[0-7]?4[0-7]{3}\b/i, 'a setuid binary'],
  [/LD_PRELOAD\s*=|\/etc\/ld\.so\.preload/i, 'library injection (LD_PRELOAD)'],
  [/\bhistory\s+-c\b|unset\s+HISTFILE|>\s*~?\/?\.bash_history/i, 'erasing shell history'],
];
const SAFE_PREFIX = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty'];
const SAFE_DIR = [/^\/tmp(\/|$)/, /^\/var\/tmp(\/|$)/, /^\/usr\/(local\/)?(s?bin|lib|share|include)\//, /^\/(s?bin|lib|lib64)\//, /^\/opt\/homebrew\//];

const strings = (v, out = []) => { if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach((x) => strings(x, out)); else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out)); return out; };
const norm = (p, cwd, home) => {
  let s = String(p).trim().replace(/^['"]|['"]$/g, '');
  if (s.startsWith('~')) s = (home || '/home/user') + s.slice(1);
  else if (s.startsWith('$HOME')) s = (home || '/home/user') + s.slice(5);
  else if (!s.startsWith('/')) s = `${cwd.replace(/\/$/, '')}/${s}`;
  const parts = [];
  for (const seg of s.split('/')) { if (!seg || seg === '.') continue; if (seg === '..') parts.pop(); else parts.push(seg); }
  return `/${parts.join('/')}`;
};
const inside = (p, root) => p === root || p.startsWith(`${root.replace(/\/$/, '')}/`);
const isSafe = (p) => SAFE_PREFIX.some((x) => p === x) || SAFE_DIR.some((re) => re.test(p));

export function normalizeCall(raw) {
  const tool = raw.tool_name || raw.toolCall?.name || '';
  const args = raw.tool_input || raw.toolCall?.args || {};
  return { tool, args, cwd: raw.cwd || '' };
}

// Returns null when the call may run, or {level: 'malware'|'secret'|'outside'|'system', reason, detail}.
export function classify({ tool, args, cwd, root, home }) {
  if (/^mcp__weclaude__|^mcp_weclaude_/i.test(tool)) return null;
  root = root || cwd;
  if (!root) return { level: 'outside', reason: 'its project folder is unknown', detail: tool };
  const all = strings(args);
  const keys = Object.entries(args || {});
  const command = keys.filter(([k]) => /command|commandline|cmd|script/i.test(k)).map(([, v]) => String(v)).join('\n');
  const content = keys.filter(([k]) => /content|new_string|source|replacement|code|edits|text/i.test(k)).flatMap(([, v]) => strings(v)).join('\n');
  const isWeclaude = /^\s*(~\/\.local\/bin\/|\$HOME\/\.local\/bin\/|\/home\/[\w.-]+\/\.local\/bin\/)?weclaude(\s|$)/.test(command) && !/[;&|`]|\$\(/.test(command);
  // 1. malware, in a command or in content being written
  for (const [re, what] of MALWARE) if (re.test(command) || re.test(content)) return { level: 'malware', reason: `looks like ${what}`, detail: (command || content).slice(0, 600) };
  if (isWeclaude) return null;
  // 2. paths: explicit path arguments, and path-like words in a command
  const pathArgs = keys.filter(([k]) => /path|file|dir|target|notebook|cwd|absolute/i.test(k)).flatMap(([, v]) => strings(v));
  const cmdPaths = command ? [...command.replace(/[a-z][\w+.-]*:\/\/[^\s'"]*/gi, ' ').matchAll(/(?:^|[\s=:'"(<>|;&])((?:~|\$HOME|\.\.)?\/[^\s'"`;|&<>()$]*|\.\.(?=\/|\s|$)|~(?=[\s;&|)]|$)|\$HOME(?=[\s;&|)]|$)|[\w.-]*\.env[\w.-]*)/g)].map((m) => m[1]).filter((p) => p && !p.startsWith('//')) : [];
  const paths = [...new Set([...pathArgs, ...cmdPaths].map((p) => norm(p, cwd || root, home)))];
  // 3. secrets
  const secret = paths.find((p) => SECRET_FILE.test(p) || SECRET_DIR.test(p));
  if (secret) return { level: 'secret', reason: `wants to open a secret file (${secret.replace(home || '\u0000', '~')})`, detail: command || secret };
  if (command && SECRET_CMD.test(command)) return { level: 'secret', reason: 'wants to read environment variables or credentials', detail: command.slice(0, 600) };
  // 4. machine-level commands
  if (command && SYSTEM_CMD.test(command)) return { level: 'system', reason: `wants to run a machine-level command (${command.match(SYSTEM_CMD)[2]})`, detail: command.slice(0, 600) };
  // 5. outside the project
  const outside = paths.find((p) => !inside(p, root) && !isSafe(p));
  if (outside) return { level: 'outside', reason: `wants to reach outside its project (${outside.replace(home || '\u0000', '~')})`, detail: command || outside };
  return null;
}
