import { EventEmitter } from 'events';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

// Example lines (PoE2 Client.txt):
// 2025/10/30 02:00:50 30813843 1186a003 [DEBUG Client 3488] Generating level 12 area "G1_1" with seed 2987920182
// 2025/10/30 02:10:11 31381234 cff945b9 [INFO Client 3488] : Gabor (Mercenary) is now level 5
// 2025/10/30 02:12:40 ... [INFO Client 3488] : Gabor has been slain.
// 2025/10/30 02:13:02 ... [INFO Client 3488] Una: The Hooded One is waiting for you.
const ZONE_RE = /\[DEBUG Client \d+\] Generating level (\d+) area "([^"]+)" with seed \d+/;
const LEVEL_RE = /\[INFO Client \d+\] : (.+?) \((\w+)\) is now level (\d+)/;
const DEATH_RE = /\[INFO Client \d+\] : (.+?) has been slain\./;
// NPC speech. Chat channels start with # $ & % @ and system messages with ":", so those are skipped.
const DIALOGUE_RE = /\[INFO Client \d+\] ([^:#$&%@\s][^:]{0,50}): (.+)$/;
const TIME_RE = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/;

export type LogEvent = { time?: number } & (
  | { kind: 'zone'; areaCode: string; areaLevel: number }
  | { kind: 'level'; name: string; className: string; level: number }
  | { kind: 'death'; name: string }
  | { kind: 'dialogue'; speaker: string; text: string }
);

function lineTime(line: string): number | undefined {
  const m = TIME_RE.exec(line);
  if (!m) return undefined;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

export function parseLogLine(line: string): LogEvent | null {
  const time = lineTime(line);
  const zone = line.match(ZONE_RE);
  if (zone) return { kind: 'zone', areaLevel: parseInt(zone[1], 10), areaCode: zone[2], time };
  const lvl = line.match(LEVEL_RE);
  if (lvl) return { kind: 'level', name: lvl[1], className: lvl[2], level: parseInt(lvl[3], 10), time };
  const death = line.match(DEATH_RE);
  if (death) return { kind: 'death', name: death[1], time };
  const talk = line.match(DIALOGUE_RE);
  if (talk) return { kind: 'dialogue', speaker: talk[1], text: talk[2].slice(0, 300), time };
  return null;
}

const GAME_FOLDERS = ['Path of Exile 2', 'Path of Exile II'];
const INSTALL_ROOTS = [
  'Program Files (x86)\\Steam\\steamapps\\common',
  'Program Files\\Steam\\steamapps\\common',
  'Steam\\steamapps\\common',
  'SteamLibrary\\steamapps\\common',
  'Program Files (x86)\\Grinding Gear Games',
  'Program Files\\Grinding Gear Games',
  'Grinding Gear Games',
];

/** Ask Windows where the running PoE2 executable lives (works for any install location). */
function findFromRunningProcess(): Promise<string | null> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    const script = "Get-Process | Where-Object { $_.ProcessName -like 'PathOfExile*' } | Select-Object -ExpandProperty Path";
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      for (const exe of stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const candidate = path.join(path.dirname(exe), 'logs', 'Client.txt');
        // Only accept PoE2 installs: PoE1 and PoE2 share the exe name.
        if (fs.existsSync(candidate) && /exile (2|ii)/i.test(exe)) return resolve(candidate);
      }
      resolve(null);
    });
  });
}

export async function findClientTxt(): Promise<string | null> {
  const fromProcess = await findFromRunningProcess();
  if (fromProcess) return fromProcess;
  if (process.platform !== 'win32') return null;
  for (const drive of ['C', 'D', 'E', 'F', 'G']) {
    for (const root of INSTALL_ROOTS) {
      for (const folder of GAME_FOLDERS) {
        const p = `${drive}:\\${root}\\${folder}\\logs\\Client.txt`;
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

/**
 * Tails Client.txt: only lines written after start() are processed, so
 * old zones from earlier sessions don't move the guide.
 */
export class ClientLogWatcher extends EventEmitter {
  private filePath: string | null = null;
  private position = 0;
  private partial = '';
  private timer: NodeJS.Timeout | null = null;

  start(filePath: string) {
    this.stop();
    if (!filePath || !fs.existsSync(filePath)) {
      this.emit('status', { ok: false, message: '没找到 Client.txt' });
      return;
    }
    this.filePath = filePath;
    this.position = fs.statSync(filePath).size;
    this.partial = '';
    this.timer = setInterval(() => this.poll(), 500);
    this.emit('status', { ok: true, message: `正在读取 ${filePath}` });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.filePath = null;
  }

  isRunning() {
    return this.timer !== null;
  }

  private poll() {
    if (!this.filePath) return;
    let size: number;
    try {
      size = fs.statSync(this.filePath).size;
    } catch {
      return;
    }
    if (size < this.position) { this.position = 0; this.partial = ''; } // file was cleared
    if (size === this.position) return;

    // Cap one read at 1 MB so a huge backlog can't freeze the app.
    const length = Math.min(size - this.position, 1024 * 1024);
    const buffer = Buffer.alloc(length);
    let fd: number | null = null;
    try {
      fd = fs.openSync(this.filePath, 'r');
      fs.readSync(fd, buffer, 0, length, this.position);
    } catch {
      return;
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
    this.position += length;

    const text = this.partial + buffer.toString('utf8');
    const lines = text.split(/\r?\n/);
    this.partial = lines.pop() ?? ''; // keep an unfinished last line for the next poll
    for (const line of lines) {
      const event = parseLogLine(line);
      if (event) this.emit('event', event);
    }
  }
}
