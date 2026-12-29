# dsh-scnet —— 「计算服务」直连模型插件（独立）

把曙光智算「计算服务」平台的直连模型接入 DeepSeek Harness。
**完全独立**：不依赖 OFM(our-free-model)、不依赖 ai-router(10001) 网关、不依赖「计算服务」客户端进程。

## 能力

| 能力 | 位置 / 方式 |
|---|---|
| 自动发现模型 | 插件启动时 `GET https://api.scnet.cn/api/llm/v1/models` |
| **选择显示哪些模型** | `~/.dsh/scnet-models.json` 的 `visible`（白名单）/ `hidden`（黑名单） |
| 手动增删模型 | 同文件 `add` / `remove` |
| **输入 API Key** | ① `~/.dsh/.env` 的 `SCNET_API_KEY=`　② `~/.dsh/scnet-credentials.json`（`{"apiKey":"sk-..."}`）　③ dsh 桌面端「设置 → 模型 → 添加模型提供商 → 自定义模型 API」填 https://api.scnet.cn/api/llm/v1 + key（自动发现模型） |
| 切换模型 | dsh 模型选择器（输入框右下「选择模型」） |

## 安装（分发用 .tgz）

发布包：`dsh-scnet-gateway-1.5.0.tgz`（`npm pack` 生成，含 `lib/`、`client.js`、`cordis.patch.yml`、`locale/`、`README.md`、`package.json`）。

- 界面安装：DeepSeek Harness →「插件」→「添加插件」，填 `.tgz` 的绝对路径（或可下载的 `.tgz` 直链）。
- 命令行安装（headless / web profile）：
  ```bash
  dsh plugin --profile headless add /绝对路径/dsh-scnet-gateway-1.5.0.tgz
  ```
- 源码目录安装（开发时）：
  ```bash
  dsh plugin --profile headless add file:/绝对路径/dsh-scnet-gateway
  # desktop profile 由 Electron 独占，需在 profile 目录执行：
  cd ~/.dsh/profiles/desktop && pnpm add file:/绝对路径/dsh-scnet-gateway
  ```

模型选择器里该提供方的显示名称为 **曙光超算**（provider id 仍为 `scnet`，升级不会丢失已有配置）。

## 多 Key 轮换 / 余量查询 / 预留余量（v1.5+）

`~/.dsh/scnet-credentials.json` 现在同时支持旧单 Key 与多 Key 池：

```json
{
  "apiKey": "sk-…（兼容旧版，等于 keys[0]）",
  "reserve": 0,
  "rotation": "round-robin",
  "keys": [
    { "id": "k_ab12cd34", "name": "主 Key", "apiKey": "sk-…", "enabled": true },
    { "id": "k_ef56gh78", "name": "备用 Key", "apiKey": "sk-tp-…", "enabled": true,
      "session": { "cookie": "jsessionid=…; Token=…", "token": "eyJ…" } }
  ]
}
```

- **轮换**：通过 dsh 的 `llm-pi-ai/request-headers` 钩子逐请求替换 `Authorization`，
  不需要修改 provider 配置；`rotation` 支持 `round-robin`（默认）、`fill-first`（顺序用尽再换）、
  `least-used`（最少使用）。
- **失败自动切换**：通过 `llm/stream` 观测到 `AUTH`（401/403）、`QUOTA`（402/余额不足）、
  `RATE_LIMIT`（429）时，会暂停该 Key 并在本次请求尚未输出内容时自动换下一个 Key 重试。
  暂停状态写入 `~/.dsh/scnet-keys-state.json`（AUTH 6 小时、QUOTA 10 分钟、429 按 Retry-After）。
- **查询余量**：点「查询余量」会读取控制台「免费额度」页（`#/llm/free-credit`）的数据：
  先取 `GET /acx/user/accounts/account-user-info` 里的账户 id（`acctId`），再调用
  `POST /acx/charge/account/llmapi/resource/list/statistics`，按模型汇总每条免费额度的
  总量 / 剩余量 / 到期时间（单位：Tokens）。
  平台会话有三种来源：
  1. Key 条目里的 `session.cookie` / `session.token`（浏览器 DevTools 复制）；
  2. Key 条目里的 `desktopToken`（计算服务客户端 `config.json` 的 `accessToken`）；
  3. 自动识别：本机 `%APPDATA%/scnet-client/config.json` 的 `accessToken` 与
     `~/.sclaw/agent/scnet-credentials/*.json` 里的 Key 匹配时（即当前客户端登录账号的那把 Key）。
  **纯 API Key 没有平台会话，平台不提供 Key 鉴权的免费额度接口**，这类 Key 会显示「余量未知」，
  不参与预留余量过滤（但仍参与轮换与失败切换）。
- **面板绑定平台会话（分发场景）**：每个 Key 行点「绑定会话」，粘贴控制台 Cookie 即可：
  登录 `https://www.scnet.cn/ui/console/index.html#/llm/free-credit` → 按 F12 → 网络（Network）→
  刷新 → 点任意 `/acx/...` 请求 → 复制请求头里的 `Cookie`（`jsessionid=…; Token=…`）粘进面板。
  Cookie 单独就够用；「修改会话」可更新，「解绑会话」可清除。绑定后该 Key 即可查询免费额度并参与预留余量过滤。
- **会话持久化（多账号切换）**：每次查询成功后，生成的会话 Cookie 和登录令牌（`desktopToken`）
  都会按 Key 写回 `~/.dsh/scnet-credentials.json`。之后查询直接复用保存的会话；Cookie 失效时
  自动用该 Key 的 `desktopToken` 重新换取，不会因为切换到别的账号而反复登录。
  在「计算服务」客户端切换账号后，每个账号对应的 Key 各自保留自己的会话。
- **自动续期**：插件启动后每小时自动执行一次续期：用每个 Key 保存的 `desktopToken`（或本机客户端当前登录态）
  重新换取控制台会话并刷新免费额度，无需人工操作；测试可用环境变量 `DSH_SCNET_RENEW_MS` 调整间隔（默认 3600000ms）。
- **每日福利自动领取**：默认开启（`autoCheckin: true`，面板可勾选「每日自动领取」）。插件启动 5 秒后及每 10 分钟检查一次，
  通过 `POST /acx/operation/market/activity/published/list`（`clientActivity`）找到「每日免费领 3000 万 Tokens」活动
  （`8pL1aTrZ`），先查 `POST /acx/market/coupon/redeem-status` 的 `status === 20`（今日已领取则跳过），
  未领取时调用 `POST /acx/market/coupon/claim-and-redeem` 领取（返回 1001/已试用视为已领取），状态写入
  `~/.dsh/scnet-keys-state.json` 的 `checkin` 字段；北京时区日切。面板「立即领取」对应 `POST /api/dsh-scnet/checkin`。
- **预留余量**：`reserve`（也可在面板里设置，0 = 不限制）。已查到免费额度且剩余 Tokens <= `reserve`
  的 Key 不再参与轮换（例如 5000000 = 预留 5M Tokens）。
- 面板新增：Key 列表（状态、余量、请求次数、启停/删除）、`查询余量`、`预留余量`、
  `轮换方式`；接口：`POST /api/dsh-scnet/keys`（`add/remove/toggle/rename/session/clear-cooldown`）、
  `POST /api/dsh-scnet/balance`、`POST /api/dsh-scnet/settings`。

## 模型清单文件

`~/.dsh/scnet-models.json`：

```json
{
  "visible": ["SCNet-Max", "GLM-5.4"],   // 只显示这些（留空=全部显示）
  "hidden":  ["DeepSeek-V4-Pro-0813"],  // 隐藏这些
  "add":     [],                          // 手动添加
  "remove":  []                           // 手动移除
}
```

## 备注

- 当前账号仅 `SCNet-Max` 可直接使用，其余平台模型返回 402（需平台侧开通额度）。
- provider id 固定为 `scnet`，命名空间 `llm-pi-ai`，与 OFM 的 `our-free-model/*` 完全隔离。

## 设置页「模型」管理面板（v1.3+）

插件自带浏览器半 `client.js`，通过 `settings.models.footer` 插槽挂在
**设置 → 模型** 页面底部（provider 列表与「添加」按钮之后），面板名「曙光模型管理」：

| 功能 | 面板操作 | 接口 |
|---|---|---|
| 拉取模型 | 「拉取模型」按钮：重新请求 `GET {base}/models` 并刷新 provider | `POST /api/dsh-scnet/pull` |
| 增加 / 删除显示模型 | 「已显示的模型」点「删除」；「更多可选模型」点「添加」；底部输入框可手动加模型 ID | `POST /api/dsh-scnet/config` `{visible, add}` |
| 输入 API Key | 密码框输入 →「保存并验证」：先用该 Key 试拉一次平台清单，通过后写入 `~/.dsh/scnet-credentials.json`、同步 `~/.dsh/.env` 与当前进程环境变量 | `POST /api/dsh-scnet/key` `{apiKey}` |
| 读取状态 | 面板打开时加载 | `GET /api/dsh-scnet/state` |

说明：

- 面板保存过之后 `scnet-models.json` 的 `whitelist` 置为 `true`，`visible` 成为**权威白名单**（空数组 = 一个都不显示）。
- Key 优先级：`~/.dsh/scnet-credentials.json`（界面填写） → 环境变量 `SCNET_API_KEY`。
- 修改 `client.js` / `package.json` 的 `dsh.client` 后需重启 DeepSeek Harness 才会加载新的浏览器半。

## 许可证

MIT License，详见 [LICENSE](LICENSE)。

## 项目地址

GitHub: https://github.com/bjtintin1986/dsh-scnet-gateway
