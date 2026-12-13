# dsh-agy-usage

Antigravity 用量（`dsh-agy-link`）的 DSH 显示插件：桌面 / 网页的聊天界面，以及 DSH Go（安卓 App）的原生位置。

桌面版 / 网页版（含 DS Bot 的聊天界面）：

- **输入框卡片内的状态条**：`AGY 5h余100% 7d余24%`，挂在输入框自己的 dock 里，宽度与输入框一致；余量低于 20% 变黄、低于 10% 变红；
- 点「详情」展开用量面板：5 小时滚动额度、周额度、重置倒计时与具体时刻、套餐、当前账号、刷新按钮；
- 读不到就显示一条灰字「未读到额度」，不会显示假数字。

DSH Go（安卓 App）：

- **输入框状态条**：`AGY 5h余62% 7d余18%`（超 24 字会截断）
- **原生用量面板**：同样的额度、倒计时、多账号明细，以及「刷新额度」

## 数据来源

插件不自己登录、不解析 `agy` 输出，读的都是 `dsh-agy-link` 已经维护好的号池：宿主侧读它持久化的文件，浏览器侧读它自己的状态路由。

桌面 / 网页（客户端半边）：

- 同源 `GET /plugins/agy-link/status`，靠页面已有的登录 cookie 鉴权；响应里的 `pool` 就是 agy-link 持久化的号池文档；
- 「刷新额度」`POST /plugins/agy-link/pool/refresh-quota` 后再读一次；
- 每 60 秒轮询一次，标签页隐藏时不轮询；401 / 404 / 号池为空都只显示灰字。

宿主侧（`agy_usage` 工具与 DSH Go 用）：

- 默认 `~/.dsh/agy-accounts/pool.json`（设了 `DSH_STATE_DIR` 时是 `$DSH_STATE_DIR/agy-accounts/pool.json`），失败时回退 `pool.json.last-good`；
- 取 `accounts[].quotas` 的 `remainingFraction`（5 小时剩余，0–1）、`weeklyFraction`（周剩余）、`resetTime` / `weeklyResetTime`（ISO 时间）、`planTier`；
- 「刷新额度」会在能拿到登录凭据时调 `POST /plugins/agy-link/pool/refresh-quota`，拿不到就重新读文件并提示「已读取最新缓存」——agy-link 自己每小时轮询一次配额。

宿主侧的读取不依赖 DSH 的 HTTP 认证，所以不受 DSH 0.3 移除 `connection.authenticatedUrl` 的影响；浏览器侧走 agy-link 已有的路由，不需要为新插件再开一个受保护的端点。

## 安装

需要 DSH `>=0.2.1-rc.2 <0.3.0-0` 或 `>=0.3.0-alpha.1 <0.4.0-0`（桌面版 `0.3.0-rc.1` 实测可用），以及已安装并启用的 `dsh-agy-link`。

手机（DSH Go）从 GitHub 装：

```sh
# 在 DSH Go 的本机终端里执行，装到手机自己的引擎
dsh plugin add github:hys2015/dsh-agy-usage
```

桌面版 / 网页版从本地目录装：

```sh
# 在运行引擎的那台主机上执行
dsh plugin --profile web add /绝对路径/dsh-agy-usage
```

或把本目录作为本地 bundle 装进 profile。装好要重启一次内核（或重开 App），桌面端才会加载客户端半边、手机端才会挂上状态条；只刷新页面不够，因为 bundle 的 `dsh.client` 段是在宿主启动时读取的。

注意：状态条和面板只在**手机本机跑引擎**时才有原生位置。手机如果通过 SSH / 中转连电脑上的 DSH，插件会跑在电脑上，手机看不到这两处界面。

## 限制

- 状态条每 60 秒读一次；标签页隐藏时暂停，回到前台再继续。
- 额度快照超过 2 小时没更新时，面板提示「超过 2 小时未刷新」——agy-link 自己每小时轮询一次，一小时内的旧数据是正常的。
- 只显示「剩余」百分比；`dsh-agy-link` 未给出某窗口（例如免费号没有周额度）时该项不显示。
- 多账号时状态条只显示当前 `google` 族活跃账号；面板显示账号数，不逐个列出。
- 读取失败不会把错误数字塞进状态条：有上一次的好数据就继续显示（标「可能已过期」），完全没读到才显示一条灰字。
- 桌面端没有「AI Credits / 多账号明细」，这两项只在 DSH Go 原生面板里；浏览器侧拿不到那些字段。

## 诊断

每次读取的结果（成功或失败）写到 `$DSH_HOME/agy-usage/last.json`（默认 `~/.dsh/agy-usage/last.json`），可以拿来确认桥接是否正常。

## 测试

```sh
npm test
# 等价于 node --test test/agy-usage.test.js test/client.test.js
```

宿主侧测试用临时目录里的假 `pool.json` 覆盖：活跃账号挑选、快照复用窗口、`last-good` 回退、缺文件与空号池报错、无凭据时的刷新降级、状态条 24 字上限、面板各种状态的视图，以及 `dshGo` 清单的协议限额。

客户端测试用假的 ModuleLoader 加载 `client.js`，覆盖：注册到 `conversation.input.dock` 的槽位与 id、`/status` 响应（含 `pool` 直接与裸号池两种形状）的归一化、状态条 chip 与面板行的生成、缺省窗口时隐藏 chip、倒计时与时钟格式、失败时保留上一次好数据、401 时不编数字、刷新走 `POST /plugins/agy-link/pool/refresh-quota`。

## 许可

MIT。
