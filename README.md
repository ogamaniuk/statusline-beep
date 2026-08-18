# statusline-beep

Plays a short tone when a Claude Code session finishes a response or asks for a
permission, so a wall of tabs tells you which one wants you without being read.

**Pitch says which project, pattern says what it wants.** The git root of the
session's cwd is hashed onto an eight-note A-major pentatonic scale — one note
when a response is ready, two an octave down when it is blocked on a permission.
Collisions between projects are expected and fine: the pitch is a hint about
which tab, not an identifier. A subdirectory sounds like its repo.

## Install

```
/plugin marketplace add ogamaniuk/statusline-beep
/plugin install statusline-beep@ogamaniuk
```

For local development, point Claude Code at the directory directly:

```
claude --plugin-dir .
```

## Configuration

On by default. Settings live in the `beep` block of statusline's
`~/.statusline/config.json` (override the directory with `STATUSLINE_HOME`),
read fresh on every event so a change applies immediately — no restart. Set
`beep.enabled` to `false` to turn it off.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `on_stop` | `true` | Sound when a response finishes |
| `on_notification` | `true` | Sound on permission prompts and the idle nudge |
| `notification_filter` | `null` | Regex over the notification message — `"permission"` drops the 60s idle nudge |
| `min_interval_ms` | `1500` | Debounce shared by every tab on the machine |
| `quiet_hours` | `null` | `["22:00","08:00"]`, local time, wraps midnight |
| `project_pitch` | `true` | Off returns every project to one note |
| `command` | `null` | Custom player: `[exe, ...args]` runs directly, a string runs through the shell. `STATUSLINE_BEEP_EVENT` and `STATUSLINE_BEEP_FREQ` are set in its environment |

Quiet hours are checked *before* the debounce marker is touched, so a quiet
night can never swallow the first beep of the morning.

## Why it is its own repo

This started as `plugins/beep/` inside the [statusline](https://github.com/Instafill/statusline)
repo, extracted from `hooks/hook-forward.js` (which runs on every hook event in
every session and whose contract is to spool and exit immediately — the beep
was the only reason that file read config, spawned a subprocess and lingered
before exiting). It moved to its own repo so it can be installed and versioned
independently of statusline: it depends on nothing from that repo and nothing
from statusline depends on it — the only relationship is that both read
`~/.statusline/config.json`'s `beep` block, and statusline owns that schema
since that is where it is configured. The plugin also works without the watcher
or a config file; configuration is only needed to override its defaults.

## Windows note

The player is spawned **attached** and this process waits for it (capped at 3s).
Two facts force that, both learned the hard way: a detached process gets no
console, so `powershell.exe` exits 0 without ever running its `-Command`; and an
attached child is job-killed the moment its parent exits. `[console]::beep` is
used rather than a sound file because it is audible even under the "No Sounds"
scheme. Both hook entries are `async`, so nothing you do ever waits on this.
