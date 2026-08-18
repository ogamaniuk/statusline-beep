'use strict';
// The attention beep, a standalone Claude Code plugin. See README.md.
//
// Beeps are observed without making a sound: every case sets beep.command to a
// marker script, so the built-in PowerShell/afplay path never runs on CI.
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const { test } = require('node:test');
const assert = require('node:assert');
const { patternCount, windowsTone, PERMISSION_GAP_MS } = require('../tones');
const HOOKS = require('../hooks/hooks.json');

const TESTROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-beep-'));
const BEEP = path.join(__dirname, '..', 'beep.js');
const MARKER_JS = path.join(TESTROOT, 'marker.js');
fs.writeFileSync(
  MARKER_JS,
  "require('fs').appendFileSync(process.argv[2], (process.env.STATUSLINE_BEEP_EVENT || '?') + '\\n');\n"
);
// Writes only after a delay, so "did it wait for its player?" can be asserted
// without polling.
const SLOW_JS = path.join(TESTROOT, 'slow.js');
fs.writeFileSync(
  SLOW_JS,
  "setTimeout(() => require('fs').appendFileSync(process.argv[2], 'late\\n'), 300);\n"
);
// Never exits: stands in for a player that hangs.
const HANG_JS = path.join(TESTROOT, 'hang.js');
fs.writeFileSync(HANG_JS, 'setInterval(() => {}, 1000);\n');
// Same idea, but records the pitch chosen.
const FREQ_JS = path.join(TESTROOT, 'freq.js');
fs.writeFileSync(
  FREQ_JS,
  "require('fs').appendFileSync(process.argv[2], (process.env.STATUSLINE_BEEP_FREQ || '?') + '\\n');\n"
);

let n = 0;
function freshHome(beep, script) {
  const home = path.join(TESTROOT, `home-${++n}`);
  fs.mkdirSync(home, { recursive: true });
  const log = path.join(home, 'beeps.log');
  if (beep !== undefined) {
    const cfg = beep === null ? {} : { beep: { command: ['node', script || MARKER_JS, log], ...beep } };
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(cfg));
  }
  return { home, log };
}

// A directory that looks like a repo root to the git-root walk.
function fakeRepo(name) {
  const root = path.join(TESTROOT, `repo-${name}`);
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  return root;
}

// A quiet-hours window that definitely contains (or excludes) right now,
// expressed in local time so the test never depends on the clock's value.
function clockWindow(fromMinutesFromNow, toMinutesFromNow) {
  const fmt = (delta) => {
    const d = new Date(Date.now() + delta * 60000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  return [fmt(fromMinutesFromNow), fmt(toMinutesFromNow)];
}

function runBeep(home, payload, extraEnv) {
  return new Promise((resolve) => {
    const env = { ...process.env, STATUSLINE_HOME: home, ...(extraEnv || {}) };
    delete env.STATUSLINE_SELF;
    if (extraEnv && extraEnv.STATUSLINE_SELF) env.STATUSLINE_SELF = extraEnv.STATUSLINE_SELF;
    const child = spawn(process.execPath, [BEEP], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}

async function beeps(log, expected) {
  for (let i = 0; i < 40; i++) {
    let lines = [];
    try {
      lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    } catch (e) {
      /* not written yet */
    }
    if (lines.length >= expected) return lines;
    await new Promise((r) => setTimeout(r, 25));
  }
  return [];
}

async function silent(log) {
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(!fs.existsSync(log), 'no beep should have been spawned');
}

function assertClean(res) {
  assert.strictEqual(res.code, 0, 'always exits 0');
  assert.strictEqual(res.stdout, '', 'never prints — Claude Code reads this stream');
}

test('a Stop event beeps', async () => {
  const { home, log } = freshHome({ enabled: true });
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(log, 1), ['Stop']);
});

test('it outlives its player instead of cutting the tone off', async () => {
  // The bug this exists for (2026-08-17): on Windows a detached process gets no
  // console, so powershell.exe exited 0 without ever running its -Command, and
  // an attached player is job-killed the instant the hook exits. Nothing made a
  // sound all day while this suite stayed green, because every case polled for
  // the marker afterwards instead of asserting the hook had waited for it.
  const { home, log } = freshHome({ enabled: true }, SLOW_JS);
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' }));
  assert.ok(fs.existsSync(log), 'the player must have finished BEFORE the hook exited');
});

test('a player that hangs cannot keep the hook alive', async () => {
  const { home } = freshHome({ enabled: true }, HANG_JS);
  const t0 = Date.now();
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' }));
  assert.ok(Date.now() - t0 < 8000, 'exits despite a player that never exits');
});

test('a Notification event beeps with its own trigger name', async () => {
  const { home, log } = freshHome({ enabled: true });
  assertClean(await runBeep(home, {
    session_id: 's1',
    hook_event_name: 'Notification',
    notification_type: 'permission_prompt',
    message: 'Claude needs your permission to use Bash',
  }));
  assert.deepStrictEqual(await beeps(log, 1), ['Notification']);
});

test('only permission notifications beep', async () => {
  for (const notification_type of ['idle_prompt', 'auth_success', 'elicitation_dialog']) {
    const { home, log } = freshHome({ enabled: true });
    assertClean(await runBeep(home, {
      session_id: 's1', hook_event_name: 'Notification', notification_type, message: 'Attention',
    }));
    await silent(log);
  }
});

test('the hook manifest filters permission notifications before spawning Node', () => {
  assert.strictEqual(HOOKS.hooks.Notification[0].matcher, 'permission_prompt');
});

test('permission tones have two notes with an audible gap', () => {
  assert.strictEqual(patternCount('Stop'), 1);
  assert.strictEqual(patternCount('Notification'), 2);
  assert.strictEqual(windowsTone('Stop', 659), '[console]::beep(659,150)');
  const permission = windowsTone('Notification', 659);
  assert.strictEqual((permission.match(/\[console\]::beep/g) || []).length, 2);
  assert.match(permission, new RegExp(`Start-Sleep -Milliseconds ${PERMISSION_GAP_MS}`));
});

test('a subagent Stop does not beep — it is not the user\'s turn ending', async () => {
  const { home, log } = freshHome({ enabled: true });
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop', agent_id: 'sub-1' }));
  await silent(log);
});

test('beeping is on by default', async () => {
  const { home, log } = freshHome({});
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(log, 1), ['Stop']);
});

test('debouncing is off by default, so concurrent sessions are not randomly swallowed', async () => {
  const { home, log } = freshHome({});
  assertClean(await runBeep(home, { session_id: 'a', hook_event_name: 'Stop' }));
  assertClean(await runBeep(home, { session_id: 'b', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(log, 2), ['Stop', 'Stop']);
  assert.ok(!fs.existsSync(path.join(home, '.last-beep')), 'no debounce marker is needed when disabled');
});

test('beeping can be explicitly disabled', async () => {
  const { home, log } = freshHome({ enabled: false });
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' }));
  await silent(log);
});

test('on_stop and on_notification gate their own trigger', async () => {
  const a = freshHome({ enabled: true, on_stop: false });
  assertClean(await runBeep(a.home, { session_id: 's', hook_event_name: 'Stop' }));
  assertClean(await runBeep(a.home, {
    session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt',
  }));
  assert.deepStrictEqual(await beeps(a.log, 1), ['Notification'], 'only the notification sounds');

  const b = freshHome({ enabled: true, on_notification: false, min_interval_ms: 0 });
  assertClean(await runBeep(b.home, {
    session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt',
  }));
  assertClean(await runBeep(b.home, { session_id: 's', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(b.log, 1), ['Stop'], 'only the stop sounds');
});

test('notification_filter narrows to permission prompts', async () => {
  const { home, log } = freshHome({ enabled: true, notification_filter: 'permission', min_interval_ms: 0 });
  assertClean(await runBeep(home, {
    session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt',
    message: 'Approval is needed',
  }));
  await silent(log);
  assertClean(await runBeep(home, {
    session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt',
    message: 'Claude needs your permission to use Bash',
  }));
  assert.deepStrictEqual(await beeps(log, 1), ['Notification']);
});

test('the debounce collapses a burst of tabs finishing together', async () => {
  const { home, log } = freshHome({ enabled: true, min_interval_ms: 60000 });
  assertClean(await runBeep(home, { session_id: 'a', hook_event_name: 'Stop' }));
  assertClean(await runBeep(home, { session_id: 'b', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(log, 1), ['Stop'], 'the second is swallowed');

  const off = freshHome({ enabled: true, min_interval_ms: 0 });
  assertClean(await runBeep(off.home, { session_id: 'a', hook_event_name: 'Stop' }));
  assertClean(await runBeep(off.home, { session_id: 'b', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(off.log, 2), ['Stop', 'Stop']);
});

test('a corrupt config stays silent rather than guessing', async () => {
  const { home, log } = freshHome();
  fs.writeFileSync(path.join(home, 'config.json'), '{ "beep": oops');
  const res = await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' });
  assertClean(res);
  assert.strictEqual(res.stderr, '');
  await silent(log);
});

test('an unparseable payload never beeps', async () => {
  const { home, log } = freshHome({ enabled: true });
  assertClean(await runBeep(home, 'not json at all'));
  await silent(log);
});

test('an event that is neither Stop nor Notification is ignored', async () => {
  const { home, log } = freshHome({ enabled: true });
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash' }));
  assert.ok(!fs.existsSync(path.join(home, '.last-beep')), 'the config read is skipped entirely');
  await silent(log);
});

test('the self-observation guard keeps the classifier from beeping at you', async () => {
  const { home, log } = freshHome({ enabled: true });
  assertClean(await runBeep(home, { session_id: 's1', hook_event_name: 'Stop' }, { STATUSLINE_SELF: '1' }));
  await silent(log);
});

test('each project gets its own note, and a subdirectory keeps the repo\'s', async () => {
  const alpha = fakeRepo('alpha');
  const beta = fakeRepo('beta');
  const nested = path.join(alpha, 'src', 'deep');
  fs.mkdirSync(nested, { recursive: true });

  const freqFor = async (cwd) => {
    const { home, log } = freshHome({ enabled: true, min_interval_ms: 0, project_pitch: true }, FREQ_JS);
    await runBeep(home, { session_id: 's', hook_event_name: 'Stop', cwd });
    return (await beeps(log, 1))[0];
  };

  const a = await freqFor(alpha);
  const deep = await freqFor(nested);
  assert.match(a, /^\d+$/, 'a pitch was chosen');
  assert.strictEqual(deep, a, 'a subdirectory sounds like its repo, not a new project');

  // Any two given repos may legitimately share a note — the scale is finite, and
  // the pitch is a hint, not an identifier. What must hold is that the hash
  // spreads: a realistic set of repos does not collapse onto one note.
  const notes = [await freqFor(beta)];
  for (let i = 0; i < 11; i++) notes.push(await freqFor(fakeRepo(`spread-${i}`)));
  assert.ok(new Set(notes).size >= 4, `12 repos spread over ${new Set(notes).size} notes`);
  // Whatever the hash picks must be a note from the scale — never silence or a
  // value PowerShell would reject.
  for (const f of notes.concat(a)) assert.ok(Number(f) >= 659 && Number(f) <= 1760, `${f} in scale`);
});

test('the same project sounds the same on every run', async () => {
  const repo = fakeRepo('stable');
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const { home, log } = freshHome({ enabled: true, min_interval_ms: 0, project_pitch: true }, FREQ_JS);
    await runBeep(home, { session_id: `s${i}`, hook_event_name: 'Stop', cwd: repo });
    runs.push((await beeps(log, 1))[0]);
  }
  assert.strictEqual(runs[0], runs[1], 'the hash is stable, so you can learn the note');
});

test('project pitch is opt-in; the default returns every project to one note', async () => {
  const freqFor = async (cwd) => {
    const { home, log } = freshHome({ enabled: true }, FREQ_JS);
    await runBeep(home, { session_id: 's', hook_event_name: 'Stop', cwd });
    return (await beeps(log, 1))[0];
  };
  assert.strictEqual(await freqFor(fakeRepo('one')), await freqFor(fakeRepo('two')));
});

test('quiet hours silence the beep, and let it through outside the window', async () => {
  const inside = freshHome({ enabled: true, quiet_hours: clockWindow(-30, 30) });
  assertClean(await runBeep(inside.home, { session_id: 's', hook_event_name: 'Stop' }));
  assert.ok(!fs.existsSync(path.join(inside.home, '.last-beep')),
    'a quiet night must not consume the debounce and swallow the morning beep');
  await silent(inside.log);

  const outside = freshHome({ enabled: true, quiet_hours: clockWindow(60, 120) });
  assertClean(await runBeep(outside.home, { session_id: 's', hook_event_name: 'Stop' }));
  assert.deepStrictEqual(await beeps(outside.log, 1), ['Stop']);
});

test('a quiet-hours window that wraps midnight is honoured', async () => {
  // Starts an hour ago and ends an hour from now, but written so it spans
  // midnight whenever the test runs near it.
  const wrapping = freshHome({ enabled: true, quiet_hours: clockWindow(-60, 60) });
  assertClean(await runBeep(wrapping.home, {
    session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt',
  }));
  await silent(wrapping.log);
});

test('a malformed quiet_hours window is ignored rather than silencing everything', async () => {
  for (const bad of [['22:00'], 'nope', ['9am', '5pm'], ['12:00', '12:00'], ['99:99', '08:00']]) {
    const { home, log } = freshHome({ enabled: true, quiet_hours: bad, min_interval_ms: 0 });
    assertClean(await runBeep(home, { session_id: 's', hook_event_name: 'Stop' }));
    assert.deepStrictEqual(await beeps(log, 1), ['Stop'], `window ${JSON.stringify(bad)} should not mute`);
  }
});
