# Keep awake · dsh-keep-awake

[中文](README.md) | English

Keeps this computer awake while DeepSeek Harness is working, so a long agent
turn is not interrupted by the display powering off, the system idle-sleeping,
or the screen saver locking the session.

## What it does

The Host half watches the live Agent registry. While an Agent's driver is
running — a turn, including its steps, tool calls, and subagents — it holds a
platform "stay awake" request, and releases it when no Agent is running any
more.

| Platform | Request held |
|---|---|
| Windows | A hidden PowerShell process holds `SetThreadExecutionState` with continuous, system-required, and display-required flags, re-asserted every 3 seconds |
| macOS | `caffeinate -d -i -w <Host pid>` |
| Linux | `systemd-inhibit --what=idle:sleep --mode=block` |

The hold ends when the turn work ends, when the plugin row is switched off, or
when the Host process exits. Each helper also watches the Host process, so a
crash cannot leave a request behind; a helper that fails is restarted at most
twice per session.

## Install

In the app: **Plugins → Add plugin**, enter
`github:timbrerere/dsh-keep-awake`, then **Enable now**.

From a shell, install into the profile the host actually uses:

```sh
dsh plugin --profile <profile> add github:timbrerere/dsh-keep-awake
```

## Configure it

Open the bundle's **Configure** page in Plugins:

| Field | Values | Default |
|---|---|---|
| Keep awake | Off / While working / Always | While working |
| Keep the display on too | on / off | on |
| `releaseDelaySeconds` | 0–600 s | 15 |

- **While working** holds only while a turn runs, so an idle DSH does not drain
  the battery or keep the display on all day.
- **Always** holds for as long as DSH runs, including idle time.
- The release delay keeps back-to-back turns from repeatedly arming and
  releasing the hold.

Changes are stored in the profile's `cordis.patch.yml` and take effect
immediately; the row does not restart.

## Limits

- A lock forced by system policy — for example a domain **Interactive logon:
  Machine inactivity limit**, or "require sign-in on wake" — cannot be
  prevented. Windows can still be locked with Win+L.
- The request is held while the *Host* runs. In `Always` mode, a Desktop window
  that is closed to the tray keeps the request alive until the Host exits.
- Linux needs `systemd-inhibit`; a distribution without systemd gets no hold.
- The helper is a separate process owned by the Host, so it appears in the
  process list while held.

## Verification scope

- Windows has been exercised end to end: the settings page, the `While working`
  hold, and the release after a turn.
- The macOS and Linux branches use each platform's standard command, but this
  project has **not** exercised them on real hardware. On first use there,
  confirm the hold is actually present (`caffeinate` in the process list on
  macOS, `systemd-inhibit --list` on Linux).

## Layout

```
dsh-keep-awake/
├── index.js           # counts running agents and decides whether to hold
├── lib/hold.js        # per-platform hold and helper lifecycle
├── client.js          # settings page
├── cordis.patch.yml   # the inserted row
├── locale/            # English and Chinese titles and descriptions
├── docs/DETAIL.md     # plugin detail page
└── icon.svg
```

## License

MIT, see [LICENSE](LICENSE).
