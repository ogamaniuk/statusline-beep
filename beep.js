'use strict';
// Attention beep for Claude Code. Registered by this plugin for the two events
// that mean "this tab is waiting on you": a finished response (Stop) and a
// permission prompt (Notification). Receives the hook payload on stdin.
//
// Lived inside statusline's hook forwarder until 2026-08-17. It was moved out
// because it is not part of that product — it is a terminal nicety that shares
// nothing with capability measurement except a hook payload — and because it
// was the only reason the forwarder, which runs on every event in every
// session, had to read config, spawn a subprocess and linger before exiting.
// Here it runs on its own two events and blocks nothing.
//
// Contract, unchanged: never print (Claude Code reads stdout), always exit 0.
//
// Configuration is the `beep` block of statusline's config.json, read fresh on
// every event so a toggle applies immediately. With no config file present the
// defaults below apply, including beeping being enabled.

// The statusline classifier spawns `claude` with this set; without the guard
// the watcher's own classifier calls would beep at you.
if (process.env.STATUSLINE_SELF === '1') process.exit(0);

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { patternCount, windowsTone, PERMISSION_GAP_MS } = require('./tones');

const DEFAULTS = {
  enabled: true,
  on_stop: true,
  on_notification: true,
  notification_filter: null,
  min_interval_ms: 0,
  quiet_hours: null,
  project_pitch: false,
  command: null,
};

const HOME = process.env.STATUSLINE_HOME || path.join(os.homedir(), '.statusline');

// A major pentatonic, E5–A6: whichever projects a wall of tabs happens to hash
// onto, the notes still sound consonant together. Eight notes is a compromise —
// wide enough that a handful of repos rarely collide, narrow enough that the
// steps stay tellable apart by ear. Collisions are acceptable: the pitch is a
// hint about which tab, not an identifier.
const SCALE = [659, 740, 880, 988, 1109, 1319, 1480, 1760];

// Same repo, same note — so a subdirectory doesn't sound like a different
// project. Walks to the git root and falls back to the cwd itself.
function projectKey(cwd) {
  if (typeof cwd !== 'string' || !cwd) return null;
  let dir = cwd;
  for (let i = 0; i < 24; i++) {
    try {
      if (fs.existsSync(path.join(dir, '.git'))) return dir.toLowerCase();
    } catch (e) {
      break;
    }
    const parent = path.dirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return cwd.toLowerCase();
}

function pitchFor(key) {
  if (!key) return SCALE[0];
  let h = 2166136261; // FNV-1a: stable across runs and machines, unlike hashCode drift
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return SCALE[Math.abs(h) % SCALE.length];
}

function parseClock(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s));
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// ["22:00", "08:00"] — a window that wraps midnight is the normal case here.
function inQuietHours(window, now) {
  if (!Array.isArray(window) || window.length !== 2) return false;
  const from = parseClock(window[0]);
  const to = parseClock(window[1]);
  if (from === null || to === null || from === to) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return from < to ? t >= from && t < to : t >= from || t < to;
}

function readConfig() {
  let text;
  try {
    text = fs.readFileSync(path.join(HOME, 'config.json'), 'utf8');
  } catch (e) {
    // A missing file means there are no overrides. Other read failures are
    // ambiguous, so fail closed instead of sounding unexpectedly.
    return e && e.code === 'ENOENT' ? DEFAULTS : { ...DEFAULTS, enabled: false };
  }
  try {
    const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (raw && typeof raw.beep === 'object' && raw.beep) return { ...DEFAULTS, ...raw.beep };
  } catch (e) {
    /* corrupt config — stay silent rather than guess */
    return { ...DEFAULTS, enabled: false };
  }
  return DEFAULTS;
}

// Debounce marker sits beside the config when there is one, so every tab on the
// machine shares it. With no statusline install, fall back to the temp dir.
function markerPath() {
  try {
    if (fs.existsSync(HOME)) return path.join(HOME, '.last-beep');
  } catch (e) {
    /* unreadable home */
  }
  return path.join(os.tmpdir(), '.statusline-last-beep');
}

// Returns the player process, which the caller MUST wait for. Two Windows
// facts force this (2026-08-17, found because nothing ever made a sound):
// a detached process gets no console at all, and powershell.exe is a console
// host — it exits 0 immediately without running its -Command. Attached, it
// runs, but a hook's children are job-killed the moment the hook exits. So
// the beep only happens if this process outlives it (~320ms for one tone).
function spawnBeep(cfg, event, freq) {
  const opts = {
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, STATUSLINE_BEEP_EVENT: event, STATUSLINE_BEEP_FREQ: String(freq) },
  };
  let child;
  if (Array.isArray(cfg.command) && cfg.command.length) {
    child = spawn(cfg.command[0], cfg.command.slice(1), opts);
  } else if (typeof cfg.command === 'string' && cfg.command.trim()) {
    child = spawn(cfg.command, { ...opts, shell: true });
  } else if (process.platform === 'win32') {
    // Absolute path: hook processes can inherit a stripped PATH. [console]::beep
    // synthesizes a tone even when the sound scheme is "No Sounds", and lets the
    // two triggers sound different.
    const ps = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'
    );
    // Pitch says which project, pattern says what it wants: one note when the
    // response is ready, two an octave down when it is blocked on you.
    const tone = windowsTone(event, freq);
    child = spawn(ps, ['-NoProfile', '-NonInteractive', '-Command', tone], opts);
  } else if (process.platform === 'darwin') {
    const player = '/usr/bin/afplay';
    const sound = '/System/Library/Sounds/Ping.aiff';
    child = patternCount(event) === 1
      ? spawn(player, [sound], opts)
      : spawn('/bin/sh', [
        '-c', '"$1" "$2"; sleep "$3"; "$1" "$2"',
        'statusline-beep', player, sound, String(PERMISSION_GAP_MS / 1000),
      ], opts);
  } else {
    // Terminal bells do not support pitch, but preserving the one-vs-two pattern
    // still makes the event type predictable on Linux and other Unix systems.
    fs.writeFileSync('/dev/tty', '\x07'); // no tty in this session — throws, caller swallows
    if (patternCount(event) === 2) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PERMISSION_GAP_MS);
      fs.writeFileSync('/dev/tty', '\x07');
    }
    return null;
  }
  child.on('error', () => {}); // a missing player must not raise
  return child;
}

function decide(parsed) {
  if (!parsed) return null;
  const event = parsed.hook_event_name;
  if (event !== 'Stop' && event !== 'Notification') return null;
  if (event === 'Stop' && parsed.agent_id) return null; // subagent stop, not the user's turn

  const cfg = readConfig();
  if (!cfg.enabled) return null;
  if (event === 'Stop' && !cfg.on_stop) return null;
  if (event === 'Notification') {
    if (!cfg.on_notification) return null;
    // Notification hooks can fire for idle, auth and MCP elicitation events too.
    // This plugin promises a sound only when an actual permission prompt opens.
    if (parsed.notification_type && parsed.notification_type !== 'permission_prompt') return null;
    if (cfg.notification_filter) {
      if (!new RegExp(cfg.notification_filter, 'i').test(String(parsed.message || ''))) return null;
    }
  }

  // Checked before the marker is touched, so a quiet night never swallows the
  // first beep of the morning.
  if (inQuietHours(cfg.quiet_hours, new Date())) return null;

  // Debounce across every tab on the machine: several sessions finishing at
  // once should sound once. Races here cost at most an extra beep.
  const interval = Number(cfg.min_interval_ms);
  if (Number.isFinite(interval) && interval > 0) {
    const marker = markerPath();
    try {
      if (Date.now() - fs.statSync(marker).mtimeMs < interval) return null;
    } catch (e) {
      /* no marker yet — first beep */
    }
    try {
      fs.writeFileSync(marker, '');
    } catch (e) {
      /* unwritable marker only costs the debounce */
    }
  }
  const freq = cfg.project_pitch ? pitchFor(projectKey(parsed.cwd)) : SCALE[0];
  return spawnBeep(cfg, event, freq);
}

// Capped so a player that never exits cannot keep this process alive.
function exitAfter(child) {
  if (!child) process.exit(0);
  let done = false;
  const finishUp = () => {
    if (done) return;
    done = true;
    process.exit(0);
  };
  child.on('close', finishUp);
  child.on('error', finishUp);
  setTimeout(finishUp, 3000);
}

// A stray UTF-8 BOM makes the payload unparseable, and this whole script's
// failure mode is silence — so it would look exactly like "beeping is off".
// One cheap guard; a BOM has cost this project a file before.
function stripBom(buf) {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.slice(3) : buf;
}

try {
  const chunks = [];
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    let child = null;
    try {
      const data = stripBom(Buffer.concat(chunks));
      if (data.length > 0) {
        let parsed = null;
        try {
          const obj = JSON.parse(data.toString('utf8'));
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj;
        } catch (e) {
          /* unparseable payload — nothing to decide on */
        }
        child = decide(parsed);
      }
    } catch (e) {
      /* a beep must never surface an error */
    }
    exitAfter(child);
  };

  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', finish);
  process.stdin.on('error', finish);
  // Guard: if stdin never ends (unexpected), bail with whatever arrived.
  setTimeout(finish, 2000);
} catch (e) {
  process.exit(0);
}
