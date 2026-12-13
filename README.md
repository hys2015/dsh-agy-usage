# dsh-agy-usage

Antigravity 用量（`dsh-agy-link`）的 DSH Go 原生显示插件。

在 DSH Go（安卓 App）里给 Antigravity 加两处原生界面：

- **输入框状态条**：`AGY 5h余62% 7d余18%`（额度剩余百分比，超 24 字会截断）
- **用量面板**：5 小时滚动额度、周额度、重置倒计时、套餐、当前账号、AI Credits、多账号明细，以及「刷新额度」按钮

桌面版 / 网页版没有原生位置，插件在那里只保持一份诊断缓存，不显示界面。

## 数据来源

插件不自己登录、不解析 `agy` 输出，直接读 `dsh-agy-link` 持久化的号池快照：

- 默认 `~/.dsh/agy-accounts/pool.json`（设了 `DSH_STATE_DIR` 时是 `$DSH_STATE_DIR/agy-accounts/pool.json`），失败时回退 `pool.json.last-good`；
- 取 `accounts[].quotas` 的 `remainingFraction`（5 小时剩余，0–1）、`weeklyFraction`（周剩余）、`resetTime` / `weeklyResetTime`（ISO 时间）、`planTier`；
- 「刷新额度」会在能拿到登录凭据时调 `POST /plugins/agy-link/pool/refresh-quota`，拿不到就重新读文件并提示「已读取最新缓存」——agy-link 自己每小时轮询一次配额。

不依赖 DSH 的 HTTP 认证，所以桌面、网页和 dsh-go 手机引擎行为一致，也不受 DSH 0.3 移除 `connection.authenticatedUrl` 的影响。

## 安装

需要 DSH `>=0.2.1-rc.2 <0.3.0-0` 或 `>=0.3.0-alpha.1 <0.4.0-0`（桌面版 `0.3.0-rc.1` 实测可用），以及已安装并启用的 `dsh-agy-link`。

手机（DSH Go）从 GitHub 装：

```sh
# 在 DSH Go 的本机终端里执行，装到手机自己的引擎
dsh plugin add github:markheng/dsh-agy-usage
```

桌面版 / 网页版从本地目录装：

```sh
# 在运行引擎的那台主机上执行
dsh plugin --profile web add /绝对路径/dsh-agy-usage
```

或把本目录作为本地 bundle 装进 profile。安装后刷新页面 / 重开 App；改代码后按宿主说明重启内核重载。

装好要重启一次内核（或重开 App）才会挂上状态条。

注意：状态条和面板只在**手机本机跑引擎**时才有原生位置。手机如果通过 SSH / 中转连电脑上的 DSH，插件会跑在电脑上，手机看不到这两处界面。

## 限制

- 状态条每 60 秒读一次；面板打开后随之刷新。
- 只显示「剩余」百分比；`dsh-agy-link` 未给出某窗口（例如免费号没有周额度）时该项不显示。
- 多账号时状态条显示当前 `google` 族活跃账号，面板列出全部已启用账号。
- 读取失败不会把错误数字塞进状态条，只把状态条收起。

## 诊断

每次读取的结果（成功或失败）写到 `$DSH_HOME/agy-usage/last.json`（默认 `~/.dsh/agy-usage/last.json`），可以拿来确认桥接是否正常。

## 测试

```sh
node --test test/agy-usage.test.js
```

测试用临时目录里的假 `pool.json` 覆盖：活跃账号挑选、快照复用窗口、`last-good` 回退、缺文件与空号池报错、无凭据时的刷新降级、状态条 24 字上限、面板各种状态的视图，以及 `dshGo` 清单的协议限额。

## 许可

MIT。
