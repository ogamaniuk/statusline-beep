# statusline-beep

Plays a short tone when a Claude Code session finishes a response or asks for a
permission, so a wall of tabs tells you which one wants you without being read.

**One beep means ready; two means permission required.** Completion tones use
one consistent pitch by default, while permission prompts use two lower beeps
with a clear pause. Optional project pitches can map each git root onto an
eight-note A-major pentatonic scale on Windows or through a custom player.

## Install

Requirements:

- Claude Code with plugin support. If `/plugin` is not recognized, update
  Claude Code first.
- Node.js 18 or newer available as `node` on your `PATH` (`node --version`).

Run these commands **inside an interactive Claude Code session**, not in your
terminal:

```text
/plugin marketplace add ogamaniuk/statusline-beep
/plugin install statusline-beep@statusline-beep
/reload-plugins
```

The first command adds this repository's plugin catalog; the second installs
`statusline-beep` from that catalog at user scope. The final command activates
the new hooks without restarting Claude Code.

To verify the installation, run `/plugin`, open **Installed**, and confirm that
`statusline-beep` is enabled with no load errors. Then send Claude a short
prompt: a tone should play when the response finishes.

For local development, clone this repository and point Claude Code at the
directory directly from your terminal:

```sh
claude --plugin-dir .
```

### Installation troubleshooting

- **`/plugin` is not recognized:** update Claude Code, restart it, and retry.
- **The marketplace was added but the plugin is not found:** run
  `/plugin marketplace update statusline-beep`, then retry the install command.
- **The plugin is installed but does not beep:** run `node --version`, check the
  **Errors** tab under `/plugin`, and confirm the plugin is enabled. On Linux,
  the terminal bell must also be enabled in your terminal emulator.
- **You changed or updated the plugin during a session:** run `/reload-plugins`.

## Configuration

On by default; no configuration file is required. Optional settings live in the
`beep` block of `~/.statusline/config.json` (`%USERPROFILE%\.statusline\config.json`
on Windows). Override the directory with `STATUSLINE_HOME`. The file is read
fresh on every event, so a change applies immediately — no restart. Set
`beep.enabled` to `false` to turn it off.

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `on_stop` | `true` | Sound when a response finishes |
| `on_notification` | `true` | Sound when a permission prompt opens |
| `notification_filter` | `null` | Optional regex over the permission notification message |
| `min_interval_ms` | `0` | Optional machine-wide debounce; disabled by default so concurrent sessions are not swallowed |
| `quiet_hours` | `null` | `["22:00","08:00"]`, local time, wraps midnight |
| `project_pitch` | `false` | Opt in to project-specific pitches on Windows or with a custom player |
| `command` | `null` | Custom player: `[exe, ...args]` runs directly, a string runs through the shell. `STATUSLINE_BEEP_EVENT` and `STATUSLINE_BEEP_FREQ` are set in its environment |

Quiet hours are checked *before* an optional debounce marker is touched, so a
quiet night can never swallow the first beep of the morning.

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

On macOS the built-in Ping sound is used, and on Linux the terminal bell is
used. Those players preserve the one-beep/two-beep event pattern but do not
support project-specific pitch. A custom player can use
`STATUSLINE_BEEP_EVENT` and `STATUSLINE_BEEP_FREQ` on any platform.
