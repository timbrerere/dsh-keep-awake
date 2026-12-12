# Changelog

## 1.1.0

### 中文

- 新增纯策略模块 `lib/policy.js`：把「是否保持唤醒」变成可注入时间的纯函数，返回 `{ hold, reasons, code }`。
- 新增后台任务感知：统计 `running` / `stopping` 的后台任务，订阅任务事件并每 5 秒对账；宿主没有 `ctx.jobs` 时降级运行并警告。
- 新增电源守卫：Windows 读 `Win32_Battery`，macOS 读 `pmset -g batt`，Linux 读 `/sys/class/power_supply`；默认每 60 秒采样一次且只在需要保持时采样（间隔不短于 30 秒），失败视为未知（按交流电处理）。
- 新增配置 `activeHours`（支持跨午夜）、`acOnly`、`batteryFloorPercent`，设置页同步增加三个字段，改动立即生效。
- 新增三个 Agent 工具：`keep_awake_status`、`keep_awake_hold`（默认 30 分钟，上限 480）、`keep_awake_release`；手动保持在 `mode: off` 下同样生效。
- 新增测试：策略规则、电源解析、任务感知、假 `ctx` 上驱动真实 `apply` 的集成测试。
- 文档：README 中英、DETAIL、locale 描述、本 CHANGELOG 同步更新。

### English

- Added `lib/policy.js`: a pure, clock-injectable decision function returning `{ hold, reasons, code }`.
- Added background-job awareness: counts `running` / `stopping` jobs, subscribes to job events, and reconciles with `ctx.jobs.list()` every 5 seconds; a Host without `ctx.jobs` degrades with a warning instead of failing.
- Added power guards: `Win32_Battery` on Windows, `pmset -g batt` on macOS, `/sys/class/power_supply` on Linux; sampled no more often than every 60 seconds and only while a hold is wanted, and an unreadable state is treated as AC power.
- Added `activeHours` (cross-midnight supported), `acOnly`, and `batteryFloorPercent`, plus the three matching settings fields; changes apply immediately.
- Added three Agent tools: `keep_awake_status`, `keep_awake_hold` (default 30 minutes, capped at 480), and `keep_awake_release`; a manual hold works even in `mode: off`.
- Added tests: policy rules, power parsers, job sensing, and integration tests that drive the real `apply()` through a fake Cordis context.
- Docs: bilingual READMEs, DETAIL, locale descriptions, and this changelog.

## 1.0.0

- Initial release: holds the machine awake while an Agent turn runs.
- 首次发布：Agent turn 运行时保持唤醒。
