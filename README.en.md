# Keep awake · dsh-keep-awake

[中文](README.md) | English

Keeps this computer awake while DeepSeek Harness is working, so a long agent
turn is not interrupted by the display powering off, the system idle-sleeping,
or the screen saver locking the session.

Since 1.1.0 it looks past running Agent turns: background jobs, a manual hold,
active hours, and AC/battery state all feed one decision, and three tools let
the Agent inspect, pin, and release the hold from inside a conversation.

## What it does

The Host half collects every input and hands them to a pure, clock-injectable
policy function that decides whether the machine should be held awake:

- **Agent turns** — any Agent whose driver is running (a turn, including its
  steps, tool calls, and subagents).
- **Background jobs** — jobs in `running` or `stopping` count as work. The
  plugin subscribes to job lifecycle events and also reconciles with `list()`
  every 5 seconds, so a missed event cannot leave the machine awake forever.
- **Manual hold** — `keep_awake_hold` sets an expiry that outranks every
  configured rule, including `mode: off`.
- **Active hours** — an optional local-time window (cross-midnight supported)
  outside which nothing is held.
- **Power** — optionally hold only on AC power, or stop at a battery floor.
  An unreadable power state is treated as AC power.

| Platform | Request held |
|---|---|
| Windows | A hidden PowerShell process holds `SetThreadExecutionState` with continuous, system-required, and display-required flags, re-asserted every 3 seconds |
| macOS | `caffeinate -d -i -w <Host pid>` |
| Linux | `systemd-inhibit --what=idle:sleep --mode=block` |

The hold ends when the work ends, when a background job finishes, when a manual
hold expires, when the plugin row is switched off, or when the Host process
exits. Each helper also watches the Host process, so a crash cannot leave a
request behind; a helper that fails is restarted at most twice per session.

## Install

In the app: **Plugins → Add plugin**, enter
`github:timbrerere/dsh-keep-awake`, then **Enable now**.

From a shell, install into the profile the host actually uses:

```sh
dsh plugin --profile <profile> add github:timbrerere/dsh-keep-awake
```

## Configure it

Open the bundle's **Configure** page in Plugins:

| Field | Values | Default | Meaning |
|---|---|---|---|
| Keep awake | Off / While working / Always | While working | Hold only while work runs, or for as long as DSH runs |
| Keep the display on too | on / off | on | When off, only idle sleep is blocked |
| `releaseDelaySeconds` | 0–600 s | 15 | How long the hold survives after the last work ends |
| `activeHours` | `''` or `HH:MM-HH:MM` | `''` | Empty = all day; `22:00-06:00` crosses midnight; an invalid value is treated as all day and warned about once |
| `acOnly` | on / off | off | Hold only while on AC power |
| `batteryFloorPercent` | 0–100 | 20 | Stop holding at or below this charge; `0` disables the rule |

- **While working** holds only while an Agent turn or a background job runs;
  an idle DSH follows the power plan as usual.
- **Always** holds for as long as DSH runs, including idle time; active hours
  and power rules still apply.
- Changes are stored in the profile's `cordis.patch.yml` and take effect
  immediately; the row does not restart.

## Agent tools

The plugin registers three tools:

| Tool | What it does |
|---|---|
| `keep_awake_status` | Whether a hold is active, why, running agents/jobs, manual-hold seconds left, and the power state |
| `keep_awake_hold` | Hold manually for `{ minutes }` (default 30, capped at 480); works even when the mode is off |
| `keep_awake_release` | Clear the manual hold and immediately re-evaluate the policy |

A manual hold lives in memory only: a Host restart or plugin reload clears it.
That is deliberate — a "stay awake forever" flag that survives restarts is an
easy way to drain a battery nobody remembers.

## Limits

- A lock forced by system policy — for example a domain **Interactive logon:
  Machine inactivity limit**, or "require sign-in on wake" — cannot be
  prevented. Windows can still be locked with Win+L.
- The request is held while the *Host* runs. In `Always` mode, a Desktop window
  that is closed to the tray keeps the request alive until the Host exits.
- Power state is sampled at most every 60 seconds, and only while a hold is
  otherwise wanted (an idle harness spawns no probe), so a battery that just
  crossed the floor may release up to 60 seconds late. Windows reads
  `Win32_Battery`; a machine without a visible battery (desktop, some VMs) is
  treated as AC.
- A Host without the job registry still works: only Agent turns are counted and
  the status tool reports `jobs: "unavailable"`.
- Linux needs `systemd-inhibit`; a distribution without systemd gets no hold.
- The helper is a separate process owned by the Host, so it appears in the
  process list while held.

## Verified on

- Windows: 1.0.0 was exercised end to end (settings page, `While working` hold,
  release after a turn). 1.1.0's policy, tools, job tracking, and power logic
  have unit/integration tests (`node --test test/*.test.mjs`), and the power
  probe was exercised on a real machine — but **the settings page and a real
  hold have not been re-tested after a Host restart in this version**. Check
  them once before shipping.
- The macOS and Linux branches use each platform's standard command but have
  not been exercised on real hardware; on first use there, confirm the hold
  (`caffeinate` in the process list on macOS, `systemd-inhibit --list` on Linux).

## Tests

```sh
node --test test/*.test.mjs
```

Coverage: every policy rule (cross-midnight windows, manual-hold precedence,
unknown power, invalid time strings), job events plus polling reconciliation,
the three tools driven through a fake Cordis context, and the power parsers
with their failure fallback.

## Layout

```
dsh-keep-awake/
├── index.js           # collects inputs, registers tools, drives the hold
├── lib/policy.js      # pure decision: inputs → { hold, reasons, code }
├── lib/jobs.js        # background-job awareness (events + polling)
├── lib/power.js       # three-platform power sampling and cache
├── lib/hold.js        # three-platform hold helpers and lifecycle
├── client.js          # settings page
├── test/              # node:test unit and integration tests
├── cordis.patch.yml   # inserted row
├── locale/            # Chinese and English titles/descriptions
├── docs/DETAIL.md     # plugin detail page
└── icon.svg
```

## License

MIT, see [LICENSE](LICENSE).
