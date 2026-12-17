// weclaude transcription worker: runs on the host (systemd: weclaude-transcribe), next to the server's data.
// Picks pending voice messages, converts them with ffmpeg and transcribes them with whisper.cpp; the server
// applies the text and wakes the topic's agents. One at a time, at low priority.
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = process.env.DATA_DIR || '/var/www/websites/weclaude/data';
const MODEL = process.env.WHISPER_MODEL || '/home/ubuntu/.local/share/whisper/ggml-small.bin';
const WHISPER = process.env.WHISPER_BIN || '/usr/local/bin/whisper-cli';
const FFMPEG = process.env.FFMPEG_BIN || '/usr/bin/ffmpeg';
const run = (bin, args, timeout) => new Promise((res, rej) => execFile(bin, args, { timeout, maxBuffer: 16 << 20 }, (e, out, err) => (e ? rej(new Error(String(err || e.message).slice(-400))) : res(out))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let db = null;
const open = () => { db = new DatabaseSync(`${DATA}/weclaude.db`); db.exec('PRAGMA busy_timeout=8000'); };
console.log(`weclaude transcribe: data ${DATA}, model ${MODEL}`);
for (;;) {
  try {
    if (!db) open();
    const row = db.prepare("SELECT * FROM transcripts WHERE status='pending' ORDER BY created LIMIT 1").get();
    if (!row) { await sleep(2500); continue; }
    db.prepare("UPDATE transcripts SET status='working' WHERE file_id=?").run(row.file_id);
    const dir = mkdtempSync(join(tmpdir(), 'wc-voice-'));
    try {
      const src = `${DATA}/files/${row.file_id}`;
      if (!existsSync(src)) throw new Error('audio file missing');
      await run(FFMPEG, ['-loglevel', 'error', '-y', '-i', src, '-t', '600', '-ar', '16000', '-ac', '1', join(dir, 'a.wav')], 120000);
      const seconds = Math.round(((statSync(join(dir, 'a.wav')).size - 44) / 32000) * 10) / 10;
      await run(WHISPER, ['-m', MODEL, '-l', 'auto', '-t', '3', '-nt', '-f', join(dir, 'a.wav'), '-otxt', '-of', join(dir, 'out')], 600000);
      const text = readFileSync(join(dir, 'out.txt'), 'utf8').replace(/\s+/g, ' ').trim();
      db.prepare("UPDATE transcripts SET status='done', text=?, seconds=?, done=? WHERE file_id=?").run(text || '(no speech heard)', seconds, Date.now(), row.file_id);
      console.log(`transcribed f${row.file_id} (${seconds}s): ${text.slice(0, 60)}`);
    } catch (e) {
      db.prepare("UPDATE transcripts SET status='error', error=?, done=? WHERE file_id=?").run(String(e.message).slice(0, 500), Date.now(), row.file_id);
      console.error(`failed f${row.file_id}: ${e.message}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } catch (e) {
    // the table may not exist until the server has started once; the database may be busy
    if (!/no such table/.test(e.message)) console.error(e.message);
    db = null; await sleep(5000);
  }
}
