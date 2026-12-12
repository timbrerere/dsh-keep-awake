# Keep awake

Keeps this computer awake while DeepSeek Harness is working, so a long agent
turn is not interrupted by the display powering off, the system idle-sleeping,
or the screen saver locking the session.

## What it does

The Host half collects the facts below and hands them to `lib/policy.js`, a pure
function that returns `{ hold, reasons, code }`. The Host only performs that
decision: it engages or releases a platform hold (`lib/hold.js`).

| Input | Source |
|---|---|
| running Agent turns | live Agent registry (`ctx.agents`), `agent/status` events |
| running background jobs | `ctx.jobs` events (`running` / `stopping`) plus a `list()` reconcile every 5s |
| manual hold | `keep_awake_hold` tool, epoch-ms expiry |
| active hours | `activeHours` config, interpreted as local time |
| power state | `lib/power.js`, sampled at most every 60s and only while a hold is wanted |

Precedence, highest first:

1. A manual hold that has not expired holds, even when `mode` is `off`.
2. `mode: 'off'` never holds.
3. An `activeHours` window restricts when holding is allowed.
4. `acOnly` / `batteryFloorPercent` refuse to hold on battery.
5. `mode: 'always'` holds; `mode: 'working'` holds while agents or jobs run.

The reasons and the decision code are returned by the status tool, so a user
can see exactly which rule produced "hold" or "no hold".

## Platform requests

| Platform | Request held |
|---|---|
| Windows | A hidden process holds `SetThreadExecutionState` with the continuous, system-required, and display-required flags, re-asserted every 3 seconds |
| macOS | `caffeinate -d -i -w <Host pid>` |
| Linux | `systemd-inhibit --what=idle:sleep --mode=block` |

The hold ends when the decision turns false (after `releaseDelaySeconds`), when
the plugin row is switched off, or when the Host process exits. Each helper also
watches the Host process, so a crash cannot leave a request behind; a helper
that fails is restarted at most twice per session.

## Tools

- `keep_awake_status` — mode, hold, code, reasons, running agents/jobs, seconds
  left on a manual hold, and the power state. `jobs: "unavailable"` means the
  Host has no job registry.
- `keep_awake_hold { minutes? }` — sets a manual expiry (default 30, capped at
  480 minutes). It works in every mode, including `off`.
- `keep_awake_release` — clears the manual hold and re-evaluates immediately.

The manual hold is in memory only; a Host restart or plugin reload clears it.

## Configure it

Open **Plugins** in the sidebar, open the **dsh-keep-awake** bundle, and choose
**Configure** on its row:

- **Keep awake** — `Off`, `While working` (default), or `Always`.
- **Keep the display on too** — on by default.
- **releaseDelaySeconds** — how long the hold survives after the last work ends
  (default 15 seconds, 0–600).
- **activeHours** — `''` for all day, otherwise `HH:MM-HH:MM` in local time.
  Cross-midnight windows such as `22:00-06:00` are supported. An unreadable
  value is treated as all day and warned about once.
- **acOnly** — when on, do not hold while the machine runs on battery.
- **batteryFloorPercent** — stop holding at or below this charge (default 20,
  0 disables). The power source is sampled at most every 60 seconds, and only while a hold is otherwise wanted.

Changes are stored in the profile's `cordis.patch.yml` and take effect
immediately; the row does not restart.

## Power sampling

- Windows: `Win32_Battery` through PowerShell/CIM. No battery visible (desktop,
  some VMs) is reported as AC power with an unknown charge.
- macOS: `pmset -g batt`.
- Linux: `/sys/class/power_supply/*` (`Mains`/`AC` online state plus the first
  `Battery` capacity).

A failed or unsupported probe yields `null`, which the policy treats as AC
power; the failure is logged once per failure streak. Sampling never throws and
never keeps the process alive.

## Job awareness

`ctx.jobs` is not a hard dependency. Cordis has no optional injection in this
version, so the plugin acquires the registry at apply time and keeps watching
for it; a Host without it still counts Agent turns and reports
`jobs: "unavailable"`. With a registry, the plugin subscribes to
`{ owners: 'all' }` lifecycle events and also rebuilds its view from
`ctx.jobs.list()` (unowned jobs once, plus each live Agent session's owned jobs)
every 5 seconds. A listing failure keeps the previous view, so a transient error
cannot release a hold by accident.

## Limits

- A lock forced by system policy — for example a domain **Interactive logon:
  Machine inactivity limit**, or "require sign-in on wake" — cannot be
  prevented. Windows can still be locked with Win+L.
- The request is held while the *Host* runs. In `Always` mode, a Desktop window
  that is closed to the tray keeps the request alive until the Host exits.
- Power is sampled at most every 60 seconds, and only while the machine would
  otherwise be held; a battery that just crossed the floor may release up to
  60 seconds late.
- Linux needs `systemd-inhibit`; a distribution without systemd gets no hold.
- The helper is a separate process owned by the Host, so it appears in the
  process list while held.

## Verified on

1.0.0 was exercised end to end on Windows: the settings page, the
`While working` hold, and the release after a turn. 1.1.0's policy, tools, job
tracking, and power parsers have unit/integration tests, and the power probe was
run on a real machine; the new settings fields and a real hold have **not** been
re-tested after a Host restart in this version. The macOS and Linux branches use
each platform's standard command but have not been exercised on real hardware.
