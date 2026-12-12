# 保持唤醒 · dsh-keep-awake

中文 | [English](README.en.md)

让电脑在 DeepSeek Harness 干活时保持清醒：不休眠、不关显示器、不锁屏。长任务跑到一半被屏幕保护
打断的日子到此为止。

## 它怎么工作

Host 半边盯着正在运行的 Agent。只要有一个 Agent 的 driver 在跑——一个 turn，包括它的步骤、工具
调用、子 Agent——它就向系统申请一个「保持唤醒」的持有；没有 Agent 在跑时释放。

| 平台 | 持有的请求 |
|---|---|
| Windows | 一个隐藏的 PowerShell 进程调用 `SetThreadExecutionState`（continuous + system-required + display-required），每 3 秒重新申请 |
| macOS | `caffeinate -d -i -w <Host pid>` |
| Linux | `systemd-inhibit --what=idle:sleep --mode=block` |

turn 结束、插件行被关掉、或 Host 进程退出，持有就结束。每个 helper 还会盯着 Host 进程，
崩溃不会留下残留请求；helper 意外退出时最多重启 2 次。

## 安装

应用内：**Plugins → Add plugin**，填 `github:timbrerere/dsh-keep-awake`，安装后 **Enable now**。

命令行（把 `<profile>` 换成宿主实际使用的 profile）：

```sh
dsh plugin --profile <profile> add github:timbrerere/dsh-keep-awake
```

## 配置

打开 Plugins 里这个 bundle 的 **配置**：

| 字段 | 取值 | 默认 |
|---|---|---|
| 保持唤醒 | 关闭 / 工作时 / 始终 | 工作时 |
| 同时保持显示器常亮 | 开 / 关 | 开 |
| `releaseDelaySeconds` | 0–600 秒 | 15 |

- **工作时**：只在 turn 运行时持有，空闲时按电源计划照常休眠。
- **始终**：DSH 运行期间一直持有，包括空闲时。
- 释放延迟让连续多个 turn 不用反复申请和释放。

设置写进 profile 的 `cordis.patch.yml` 并立即生效，插件行不用重启。

## 限制

- 系统策略强制的锁屏（例如域策略的「交互式登录：机器不活动限制」，或唤醒后要求登录）拦不住；`Win+L` 手动锁屏也拦不住。
- 持有跟随 **Host** 进程：`始终` 模式下，桌面窗口收到托盘、Host 还在跑，持有就还在。
- Linux 需要 `systemd-inhibit`；没有 systemd 的发行版拿不到这个持有。
- helper 是 Host 拥有的独立进程，持有期间会出现在进程列表里。

## 验证范围

- Windows 上完整跑过：设置页、`工作时` 持有、turn 结束释放。
- macOS 与 Linux 的分支按各自平台的标准命令实现，但**本项目没有在真机上验证过**；第一次在
  这两个平台使用时，请自己确认持有确实生效（macOS 看 `caffeinate` 进程，Linux 看
  `systemd-inhibit --list`）。

## 目录结构

```
dsh-keep-awake/
├── index.js           # 统计运行中的 Agent，决定是否持有
├── lib/hold.js        # 三平台的持有实现与 helper 生命周期
├── client.js          # 设置页界面
├── cordis.patch.yml   # 插入的 row
├── locale/            # 中英文标题与描述
├── docs/DETAIL.md     # 插件详情页
└── icon.svg
```

## License

MIT，见 [LICENSE](LICENSE)。
