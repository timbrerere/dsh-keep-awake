# Keep awake

Keeps this computer awake while DeepSeek Harness is working, so a long agent
turn is not interrupted by the display powering off, the system idle-sleeping,
or the screen saver locking the session.

## What it does

The Host half watches the live Agent registry. While an Agent's driver is
running — a turn, including its steps, tool calls, and subagents — it holds a
platform "stay awake" request, and it releases that request when no Agent is
running any more.

| Platform | Request held |
|---|---|
| Windows | A hidden process holds `SetThreadExecutionState` with the continuous, system-required, and display-required flags, re-asserted every few seconds. |
| macOS | `caffeinate -d -i -w <Host pid>`. |
| Linux | `systemd-inhibit --what=idle:sleep --mode=block`. |

The hold ends when the turn work ends, when the plugin row is switched off, or
when the Host process exits. Each helper also watches the Host process, so a
crash cannot leave a request behind; a helper that fails is restarted at most
twice per session.

## Configure it

Open **Plugins** in the sidebar, open the **dsh-keep-awake** bundle, and choose
**Configure** on its row. Three fields are available:

- **Keep awake** — `Off`, `While working` (default), or `Always`.
  `While working` holds only while a turn runs; `Always` holds for as long as
  DSH runs, including idle time.
- **Keep the display on too** — on by default. Turned off, only idle sleep is
  blocked and the display may still power off on its own schedule.
- **releaseDelaySeconds** — how long the hold survives after the last turn ends
  (default 15 seconds), so back-to-back turns do not repeatedly arm and release.

Changes are stored in the profile's `cordis.patch.yml` and take effect
immediately; the row does not restart.

## Limits

- A lock forced by system policy — for example a domain **Interactive logon:
  Machine inactivity limit**, or "require sign-in on wake" — cannot be
  prevented by a keep-awake request. Windows can still be locked with Win+L.
- The request is held while the *Host* runs. In `Always` mode, a Desktop window
  that is closed to the tray keeps the request alive until the Host exits.
- Linux needs `systemd-inhibit`; a distribution without systemd gets no hold.
- The helper is a separate process owned by the Host, so it appears in the
  process list while held.

## Verified on

Windows has been exercised end to end: the settings page, the `While working`
hold, and the release after a turn. The macOS and Linux branches use each
platform's standard command but have not been exercised on real hardware; on
first use there, confirm the hold (`caffeinate` in the process list on macOS,
`systemd-inhibit --list` on Linux).

