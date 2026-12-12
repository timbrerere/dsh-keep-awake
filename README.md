# 保持唤醒 · dsh-keep-awake

中文 | [English](README.en.md)

让电脑在 DeepSeek Harness 干活时保持清醒：不休眠、不关显示器、不锁屏。长任务跑到一半被屏幕保护
打断的日子到此为止。

从 1.1.0 起，它不只看「有没有 Agent 在跑」，还看后台任务、手动保持、保持时段和电源状态；同时把
三个工具交给 Agent，让对话里就能查询、临时保持和释放。

## 它怎么工作

Host 半边收集所有输入，交给一个不碰系统、可注入时间的纯策略函数决定「现在要不要持有」：

- **Agent 运行**：只要有一个 Agent 的 driver 在跑（一个 turn，包括步骤、工具调用、子 Agent）。
- **后台任务**：`ctx.jobs` 里状态为 `running` / `stopping` 的后台任务也算工作。插件订阅任务
  事件，并每 5 秒用 `list()` 对账一次，避免漏掉事件。
- **手动保持**：Agent 或用户通过 `keep_awake_hold` 设一个到期时间，最高优先，即使配置的模式是
  「关闭」也照样持有。
- **保持时段**：可配置本地时间窗口（支持跨午夜），窗口外不持有。
- **电源**：可要求只在接交流电时持有，或电量低于某个百分比就不再持有；电源读不到时按交流电处理。

| 平台 | 持有的请求 |
|---|---|
| Windows | 一个隐藏的 PowerShell 进程调用 `SetThreadExecutionState`（continuous + system-required + display-required），每 3 秒重新申请 |
| macOS | `caffeinate -d -i -w <Host pid>` |
| Linux | `systemd-inhibit --what=idle:sleep --mode=block` |

turn 结束、后台任务结束、手动保持到期、插件行被关掉、或 Host 进程退出，持有就结束。每个 helper
还会盯着 Host 进程，崩溃不会留下残留请求；helper 意外退出时最多重启 2 次。

## 安装

应用内：**Plugins → Add plugin**，填 `github:timbrerere/dsh-keep-awake`，安装后 **Enable now**。

命令行（把 `<profile>` 换成宿主实际使用的 profile）：

```sh
dsh plugin --profile <profile> add github:timbrerere/dsh-keep-awake
```

## 配置

打开 Plugins 里这个 bundle 的 **配置**：

| 字段 | 取值 | 默认 | 说明 |
|---|---|---|---|
| 保持唤醒 | 关闭 / 工作时 / 始终 | 工作时 | 只在有工作时持有，还是 DSH 跑着就一直持有 |
| 同时保持显示器常亮 | 开 / 关 | 开 | 关掉后只阻止休眠，显示器可以按计划关闭 |
| `releaseDelaySeconds` | 0–600 秒 | 15 | 最后一个工作结束后多久释放，避免连续 turn 反复申请 |
| `activeHours` | `''` 或 `HH:MM-HH:MM` | `''` | 留空为全天；`22:00-06:00` 这类跨午夜窗口也支持；格式不对按全天处理并警告一次 |
| `acOnly` | 开 / 关 | 关 | 只在使用交流电时持有 |
| `batteryFloorPercent` | 0–100 | 20 | 电量降到该值或更低时不再持有；`0` 关闭这条规则 |

- **工作时**：只在有 Agent turn 或后台任务时持有，空闲时按电源计划照常休眠。
- **始终**：DSH 运行期间一直持有，包括空闲时；保持时段和电源规则仍然生效。
- 设置写进 profile 的 `cordis.patch.yml` 并立即生效，插件行不用重启。

## Agent 工具

插件向 Agent 注册三个工具：

| 工具 | 作用 |
|---|---|
| `keep_awake_status` | 当前是否持有、决策原因、运行中的 Agent / 后台任务数、手动保持剩余秒数、电源状态 |
| `keep_awake_hold` | 手动保持一段时间，参数 `{ minutes }`，默认 30，上限 480；模式为「关闭」时也生效 |
| `keep_awake_release` | 清除手动保持并立即重新计算 |

手动保持只存在内存里：Host 重启或插件重新加载会清掉，这是有意的——一个跨重启的「永远醒着」
很容易变成没人记得关的电源消耗。

## 限制

- 系统策略强制的锁屏（例如域策略的「交互式登录：机器不活动限制」，或唤醒后要求登录）拦不住；`Win+L` 手动锁屏也拦不住。
- 持有跟随 **Host** 进程：`始终` 模式下，桌面窗口收到托盘、Host 还在跑，持有就还在。
- 电源状态默认每 60 秒采样一次，且只在需要保持时才采样（空闲时不拉起任何探测进程），所以电量刚刚掉到下限时可能最多晚 60 秒才释放；Windows 用 `Win32_Battery`，电池不可见（台式机、部分虚拟机）时按交流电处理。
- `ctx.jobs` 不可用的宿主上，插件仍然工作，只统计 Agent turn，状态工具会显示 `jobs: "unavailable"`。
- Linux 需要 `systemd-inhibit`；没有 systemd 的发行版拿不到这个持有。
- helper 是 Host 拥有的独立进程，持有期间会出现在进程列表里。

## 验证范围

- Windows：1.0.0 验证过设置页、`工作时` 持有和 turn 结束释放。1.1.0 的策略、工具、后台任务
  与电源逻辑有单元/集成测试（`node --test test/*.test.mjs`），电源探针也在真机上跑通过；
  **但新版本没有在宿主重启后重新手测设置页与真实持有**，发布前请自己打开一次确认。
- macOS 与 Linux 的分支按各自平台的标准命令实现，但**本项目没有在真机上验证过**；第一次在
  这两个平台使用时，请自己确认持有确实生效（macOS 看 `caffeinate` 进程，Linux 看
  `systemd-inhibit --list`）。

## 测试

```sh
node --test test/*.test.mjs
```

覆盖：策略每条规则（含跨午夜、manual 优先、电源未知、非法时间串）、后台任务事件与轮询对账、
三个工具在假 `ctx` 上的注册与执行、电源探针解析与失败降级。

## 目录结构

```
dsh-keep-awake/
├── index.js           # 收集输入、注册工具、驱动持有
├── lib/policy.js      # 纯策略：输入 → { hold, reasons, code }
├── lib/jobs.js        # 后台任务感知（事件 + 轮询对账）
├── lib/power.js       # 三平台电源采样与缓存
├── lib/hold.js        # 三平台的持有实现与 helper 生命周期
├── client.js          # 设置页界面
├── test/              # node:test 单元与集成测试
├── cordis.patch.yml   # 插入的 row
├── locale/            # 中英文标题与描述
├── docs/DETAIL.md     # 插件详情页
└── icon.svg
```

## License

MIT，见 [LICENSE](LICENSE)。
