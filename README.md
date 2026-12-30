# 曙光超算 · dsh-scnet-gateway

[![Release](https://img.shields.io/badge/release-v1.6.0-blue.svg)](https://github.com/bjtintin1986/dsh-scnet-gateway/releases)
[![License](https://img.shields.io/badge/license-GPL--3.0--or--later%20%7C%20Apache--2.0%20%7C%20MIT-blue.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-plugin-6f42c1.svg)](https://github.com/deepseek-ai)
[![Node](https://img.shields.io/badge/node-%5E22.19%20%7C%7C%20%3E%3D24.0-339933.svg)](package.json)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#)

> DeepSeek Harness 的独立插件：把曙光智算「计算服务」（SCNet）的直连模型接入 dsh。
> 支持**多 API Key 池轮换**、**免费额度查询**、**预留余量**、**平台会话自动续期**、**每日福利自动领取**与**GitHub 热更新**。
> 自持密钥与模型清单，不依赖 OFM / ai-router 网关 / 计算服务客户端进程。

```
[SCNet]  https://api.scnet.cn/api/llm/v1
[DSH]    provider: scnet  ·  displayName: 曙光超算  ·  api: openai-completions
[Plugin] dsh-scnet-gateway 1.6.0
```

---

## 目录

- [一、直接下载](#一直接下载)
- [二、这是什么](#二这是什么)
- [三、能力一览](#三能力一览)
- [四、设置面板](#四设置面板)
- [五、架构与原理](#五架构与原理)
- [六、安装](#六安装)
- [七、快速开始](#七快速开始)
- [八、配置说明](#八配置说明)
- [九、HTTP API](#九http-api)
- [十、自动续期与每日福利](#十自动续期与每日福利)
- [十一、限制与安全说明](#十一限制与安全说明)
- [十二、开发与构建](#十二开发与构建)
- [十三、更新日志](#十三更新日志)
- [十四、许可](#十四许可)
- [十五、免责声明](#十五免责声明)

---

## 一、直接下载

**发布页**：<https://github.com/bjtintin1986/dsh-scnet-gateway/releases/tag/v1.6.0>

**国内更新线路（优先）**：<https://muxone.hubgeek.top/dsh-latest.json>

| 文件 | 说明 |
|---|---|
| `dsh-scnet-gateway-1.6.0.tgz` | 插件安装包（约 18 MB，内含 Windows 登录助手），包含 `lib/`、`client.js`、`cordis.patch.yml`、`locale/`、`README.md`、`package.json` |

**一键安装（GitHub 直链）**：

```bash
dsh plugin --profile desktop add https://github.com/bjtintin1986/dsh-scnet-gateway/raw/main/dsh-scnet-gateway-1.6.0.tgz
```

**本地安装包安装**：

```bash
dsh plugin --profile headless add ./dsh-scnet-gateway-1.6.0.tgz
```

> 修改浏览器端（`client.js`）或 `package.json` 后需要重启 DeepSeek Harness 才会加载新版面板。

---

## 二、这是什么

`dsh-scnet-gateway` 是一个独立、可安装的 DeepSeek Harness（dsh）插件，把曙光智算「计算服务」（SCNet）平台的模型网关接入 dsh 的模型选择器：

- **模型来源**：启动时请求 `GET https://api.scnet.cn/api/llm/v1/models`，自动发现账号可用的模型；
- **模型筛选**：支持白名单 / 黑名单 / 手动添加 / 手动移除，写到 `~/.dsh/scnet-models.json`；
- **登录添加账号**：设置页点「添加账号」会打开 SCNet 登录窗口，登录成功后自动创建 API Key 并绑定控制台会话；
- **多账号（多 Key）**：在设置页面板里添加多个 API Key，逐请求轮换，失败自动切换；
- **免费额度**：读取控制台 `#/llm/free-credit` 的数据，按模型展示剩余 / 总量 / 到期时间；
- **每日福利**：自动领取「每日免费领 3000 万 Tokens」（SCNet-Max，7 天内有效）；
- **平台会话**：持久化 Cookie 与 `desktopToken`，每小时自动续期。
- **完全独立**：推理请求直接打到 `api.scnet.cn`，不依赖 OFM(our-free-model)、ai-router(10001) 网关或「计算服务」客户端进程。

### 适用场景

| 场景 | 使用方式 |
|---|---|
| 本机已安装并登录「计算服务」客户端 | 插件优先自动识别客户端登录态（用于查免费额度），Key 可直接从客户端凭据同步 |
| 只有 SCNet API Key（无客户端） | 在面板「添加账号」粘贴 Key；要查免费额度时再补填一次控制台 Cookie |
| 多个账号 / 多把 Key | 添加到账号池，按轮换策略自动使用；单个 Key 失效或额度不足时自动跳过 |
| 账户切换后不想反复登录 | 每把 Key 各自保存会话 Cookie 与 `desktopToken`，每小时自动续期 |

---

## 三、能力一览

| 能力 | 说明 | 位置 / 接口 |
|---|---|---|
| 自动发现模型 | 启动 / 拉取时请求 `GET {base}/models` | `lib/index.js` |
| 选择显示模型 | `visible` 白名单 / `hidden` 黑名单 / `add` / `remove` | `~/.dsh/scnet-models.json` |
| 多 Key 池 | `keys[]`，支持名称、启停、状态与请求计数 | `~/.dsh/scnet-credentials.json` |
| Key 轮换 | `round-robin` / `fill-first` / `least-used` | `llm-pi-ai/request-headers` 钩子 |
| 失败自动换 Key | 401/403、402/余额不足、429 时冷却当前 Key，并在未输出内容前换下一个 Key 重试 | `llm/stream` 钩子 |
| 免费额度查询 | 按模型汇总免费额度（剩余 / 总量 / 到期） | 面板「查询余量」→ `POST /api/dsh-scnet/balance` |
| 预留余量 | 免费额度 Tokens ≤ `reserve` 的 Key 不再参与轮换 | 面板「预留余量」 |
| 平台会话绑定 | 每个账号可绑定一次控制台 Cookie | 面板「绑定会话」/「添加账号」 |
| 会话持久化 | Cookie + `desktopToken` 按 Key 写回；Cookie 过期自动重新换取 | `~/.dsh/scnet-credentials.json` |
| 自动续期 | 默认每 60 分钟续期一次（可配置） | 后台定时器 |
| 每日福利自动领取 | 启动 5 秒后检查，之后每 10 分钟检查；今日已领则跳过 | `POST /api/dsh-scnet/checkin` |
| 模型选择器名称 | provider `scnet`，显示名「曙光超算」 | `ctx.settings.mutate` |
| 设置面板 | 三块卡片：账号、轮换与预留、模型管理 | `client.js` → `settings.models.footer` |

**内置兜底模型**（平台清单请求失败时仍可显示）：

| 模型 ID | 显示名 | 上下文窗口 | 最大输出 | 输入 |
|---|---|---:|---:|---|
| `SCNet-Max` | SCNet-Max | 1048576 | 131072 | text / image |
| `GLM-5.4` | GLM-5.4 | 1048576 | 131072 | text / image |
| `DeepSeek-V4.1-Flash-261214` | DeepSeek-V4.1-Flash | 1048576 | 131072 | text / image |
| `Qwen4-Max` | Qwen4-Max | 1048576 | 131072 | text |
| `Kimi-K3` | Kimi-K3 | 1048576 | 65536 | text / image |
| `MiniMax-M4` | MiniMax-M4 | 1048576 | 65536 | text / image |

> 实际模型以平台 `GET /models` 返回为准；上面的列表只是兜底值。

---

## 四、设置面板

面板挂在 **设置 → 模型** 页面底部，同时也在侧边栏「设置」中有独立入口，名称「曙光模型管理」。

### 1. 账号卡片

- 右上角：`+ 添加账号`、`查询余量`、`立即领取`、`每日自动领取` 勾选框；
- 顶部显示已查询账号的**免费额度合计**（例如 `136.59M / 140.00M`）；
- 每个账号显示：头像首字母、名称、掩码 Key、状态标签、会话标签（已绑定 / 自动识别）、免费额度、今日领取状态、请求次数；
- 账号操作：`启用 / 停用`、`删除`；未绑定会话的账号额外提供 `绑定会话`。

### 2. 轮换与预留卡片

- 轮换方式：`轮转` / `顺序` / `最少使用`；
- 预留余量：免费额度 Tokens 低于该值的账号不参与轮换（0 = 不限制）；
- 保存后立即写入 `~/.dsh/scnet-credentials.json`。

### 3. 模型管理卡片

- `拉取模型`：重新请求平台 `/models` 并刷新 provider；
- **已显示的模型**：点 `删除` 移出白名单；
- **更多可选模型**：点 `添加` 加入白名单；
- **手动添加模型**：直接输入模型 ID，立即生效。

---

## 五、架构与原理

```mermaid
flowchart LR
  U[用户 / 模型选择器] --> DSH[DeepSeek Harness]
  DSH --> P[llm-pi-ai provider: scnet]
  P --> H1[llm-pi-ai/request-headers 钩子]
  H1 --> KP[多 Key 池 + 轮换策略]
  KP --> API[(api.scnet.cn<br/>/api/llm/v1)]
  DSH --> H2[llm/stream 钩子]
  H2 --> H1
  PANEL[client.js 设置面板] --> ROUTES[/api/dsh-scnet/*\nHost 插件路由/]
  ROUTES --> CFG[(~/.dsh/scnet-credentials.json\nscnet-models.json\nscnet-keys-state.json)]
  ROUTES --> CONSOLE[(www.scnet.cn/acx<br/>免费额度 / 活动)]
  CONSOLE --> TC[本机计算服务客户端会话\n或绑定的 Cookie]
```

### 关键实现

1. **provider 注入**：`cordis.patch.yml` 只做 `insert` 注册插件本体；插件运行时通过
   `ctx.settings.mutate('llm-pi-ai', ...)` 创建 / 更新 provider `scnet`，不受用户层 patch 覆盖影响。
2. **逐请求轮换**：监听 `llm-pi-ai/request-headers` 瀑布流，在真正发出推理请求时用当前选中的 Key
   覆盖 `Authorization: Bearer ...`，通过 `AsyncLocalStorage` 跟踪一次请求对应的 Key 与重试。
3. **失败感知**：监听 `llm/stream`，在流中识别终态 `finish` 错误（`AUTH` / `QUOTA` / `RATE_LIMIT`），
   对当前 Key 设置冷却时间；若本次还**没有输出可见内容**，自动选择下一个 Key 重新发起请求。
4. **免费额度查询**：
   - 控制台会话来源：Key 条目 `session.cookie` → `desktopToken` → 本机客户端自动识别；
   - `GET /acx/user/accounts/account-user-info` 取 `acctId`（不是登录用户 id）；
   - `POST /acx/charge/account/llmapi/resource/list/statistics` 返回每条免费额度；
   - 汇总 `totalBalance` / `totalPurchaseCount` / `totalUsed` 并生成按模型明细。
5. **会话自动续期**：`loginDesktopClientByToken.action` 用 `desktopToken` 换新的 Cookie + JWT，
   写入 Key 条目；每小时执行一次，顺便刷新免费额度。
6. **每日福利**：
   - `POST /acx/operation/market/activity/published/list` 找到 `clientActivity` 活动
     （「每日免费领 3000 万 Tokens」活动码 `8pL1aTrZ`）；
   - `POST /acx/market/coupon/redeem-status` 的 `status === 20` 表示今日已领取；
   - 未领取则 `POST /acx/market/coupon/claim-and-redeem` 领取；返回 1001 / 已试用视为已领取；
   - 状态写入 `~/.dsh/scnet-keys-state.json` 的 `checkin` 字段，按北京时区日切。

### 数据文件

| 文件 | 内容 |
|---|---|
| `~/.dsh/scnet-credentials.json` | Key 池、共享设置、每把 Key 的会话 / `desktopToken`（敏感，勿公开） |
| `~/.dsh/scnet-models.json` | 模型白名单 / 黑名单 / 手动添加 / 平台清单 |
| `~/.dsh/scnet-keys-state.json` | 请求计数、冷却状态、免费额度快照、签到结果 |
| `~/.dsh/.env` | 兼容旧配置的 `SCNET_API_KEY`（插件会同步第一把 Key） |
| `~/.dsh/scnet-client-ping.json` | 浏览器端自检心跳（确认面板代码已加载） |

---

## 六、安装

### 方式一：界面安装

DeepSeek Harness →「插件」→「添加插件」，填入：

```text
https://github.com/bjtintin1986/dsh-scnet-gateway/raw/main/dsh-scnet-gateway-1.6.0.tgz
```

或本地路径：`./dsh-scnet-gateway-1.6.0.tgz`。

### 方式二：命令行安装

```bash
# headless / web profile
dsh plugin --profile headless add /绝对路径/dsh-scnet-gateway-1.6.0.tgz

# desktop profile 由 Electron 独占，可在 profile 目录安装
cd ~/.dsh/profiles/desktop && pnpm add file:/绝对路径/dsh-scnet-gateway
```

### 方式三：源码目录安装

```bash
dsh plugin --profile headless add file:/绝对路径/dsh-scnet-gateway
```

---

## 七、快速开始

1. 安装并重启 DeepSeek Harness；
2. 打开 **设置 → 模型 → 曙光模型管理**；
3. 点 **+ 添加账号**：
   - 名称：可留空（自动生成）；
   - API Key：粘贴平台通用 API Key（`sk-...`）或 Token Plan Key（`sk-tp-...`）；
   - 平台会话 Cookie：可选。若本机「计算服务」客户端已登录且 Key 属于同一账号，会自动识别，不用填；
4. 添加后点 **查询余量**，查看免费额度总额与各模型到期时间；
5. 在模型选择器里选择 **曙光超算** 下的模型即可使用；
6. 如需保护小号额度：在「轮换与预留」里设置**预留余量**（单位 Tokens，例如 `5000000` = 预留 5M）。

### 绑定平台会话（仅有 API Key 时）

1. 浏览器登录 `https://www.scnet.cn/ui/console/index.html#/llm/free-credit`；
2. 按 `F12` → **Network（网络）** → 刷新页面；
3. 点任意 `/acx/...` 请求，复制请求头中的 `Cookie`（形如 `jsessionid=...; Token=...`）；
4. 在账号卡片点 **绑定会话**，把 Cookie 粘贴进去保存（Token 输入框一般留空）；
5. 点 **查询余量** 验证。

> Cookie 仅保存在本机 `~/.dsh/scnet-credentials.json` 的对应 Key 条目下，不会发送到除 `www.scnet.cn` 以外的任何地址。

---

## 八、配置说明

### `~/.dsh/scnet-credentials.json`

```json
{
  "provider": "scnet",
  "baseUrl": "https://api.scnet.cn/api/llm/v1",
  "apiKey": "sk-...（兼容旧版，等于 keys[0]）",
  "reserve": 0,
  "rotation": "round-robin",
  "autoCheckin": true,
  "keys": [
    {
      "id": "k_ab12cd34",
      "name": "主账号",
      "apiKey": "sk-...",
      "enabled": true,
      "session": {
        "cookie": "jsessionid=...; Token=...",
        "token": "",
        "updatedAt": 1798550000000
      },
      "desktopToken": "eyJ...（自动保存，用于静默续期）",
      "accountId": "2131360665875734529"
    }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `reserve` | 预留免费额度（Tokens），余量 ≤ 该值的 Key 不参与轮换；0 = 不限制 |
| `rotation` | `round-robin`（默认）/ `fill-first` / `least-used` |
| `autoCheckin` | 是否每日自动领取福利，默认 `true` |
| `keys[].session` | 手动绑定的平台控制台 Cookie / Token |
| `keys[].desktopToken` | 用于自动续期的客户端登录令牌；插件自动保存 |
| `keys[].accountId` | 平台 `acctId`（可选；不填会自动解析） |

### `~/.dsh/scnet-models.json`

```json
{
  "visible": ["SCNet-Max", "GLM-5.4"],
  "hidden": ["DeepSeek-V4-Pro-0813"],
  "add": [],
  "remove": [],
  "whitelist": true
}
```

- `whitelist: true` 时 `visible` 是权威白名单（空数组 = 一个模型都不显示）；
- 未设置 `whitelist` 时：先扣除 `hidden ∪ remove`，再与 `visible` 取交集。

### 环境变量

| 变量 | 作用 | 默认值 |
|---|---|---|
| `DSH_SCNET_BASE_URL` | 覆盖平台网关 base URL | `https://api.scnet.cn/api/llm/v1` |
| `DSH_SCNET_API_KEY_ENV` | 覆盖 API Key 环境变量名 | `SCNET_API_KEY` |
| `DSH_SCNET_RENEW_MS` | 会话自动续期间隔（毫秒） | `3600000`（1 小时） |
| `DSH_SCNET_CHECKIN_MS` | 每日福利检查间隔（毫秒） | `600000`（10 分钟） |

---

## 九、HTTP API

设置面板通过插件自己的同源路由 `/api/dsh-scnet/*` 访问宿主（需要登录态）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/dsh-scnet/state` | 完整状态：模型、账号池、免费额度快照、签到、设置 |
| POST | `/api/dsh-scnet/pull` | 拉取平台模型清单并刷新 provider |
| POST | `/api/dsh-scnet/key` | 添加 / 更新一个账号（`{apiKey, name?, session?}`） |
| POST | `/api/dsh-scnet/keys` | 管理账号池：`add` / `remove` / `toggle` / `rename` / `session` / `clear-cooldown` |
| POST | `/api/dsh-scnet/balance` | 查询所有账号（或指定 `id`）的免费额度 |
| POST | `/api/dsh-scnet/checkin` | 立即执行每日福利领取（可传 `id`、`force`） |
| POST | `/api/dsh-scnet/settings` | 更新 `reserve` / `rotation` / `autoCheckin` |
| POST | `/api/dsh-scnet/config` | 保存显示模型配置（`visible/add/hidden/remove`） |
| POST | `/api/dsh-scnet/ping` | 浏览器端心跳自检 |

所有 POST 请求体上限 64 KB；非 JSON 返回 400；未知路径返回 404。

---

## 十、自动续期与每日福利

### 自动续期（默认每小时）

- 每个账号用自己的 `desktopToken` 调 `loginDesktopClientByToken.action` 换新 Cookie/JWT；
- 若 Cookie 过期，查询时会自动用 `desktopToken` 重新换取并重试；
- 续期后刷新免费额度快照；
- 多账号切换后每个账号保留自己的会话状态，不需要重新登录。

### 每日福利自动领取

- 默认开启（面板「每日自动领取」勾选）；
- 启动 5 秒后检查一次，之后每 10 分钟检查一次；
- 北京时区日切；今日已领取（服务端 `status === 20` 或本地状态已成功）则跳过；
- 未领取时自动调用领取接口，成功后刷新免费额度；
- 无平台会话的账号不会发起上游请求，状态显示「未绑定平台会话」。

---

## 十一、限制与安全说明

- **平台没有 API Key 鉴权的免费额度接口**。只有平台会话（Cookie / 桌面客户端登录态）能查免费额度和领福利；
  纯 API Key 账号仍可推理和参与轮换（失败自动切换），但免费额度显示「未知」，且不受预留余量限制。
- 本插件依赖 SCNet 控制台的内部接口（`/acx/...`），上游可能随时调整；若接口变化需要适配。
- **敏感信息存储**：API Key、平台 Cookie、`desktopToken` 均以明文保存在本机 `~/.dsh/scnet-credentials.json`。
  请不要提交 / 分享该文件或任何截图。仓库内不包含任何真实凭据。
- 免费模型与计费规则以 SCNet 官方页面为准；请合理使用，避免影响他人或违反平台条款。
- 本项目与超算互联网 / 曙光智算官方无关。

---

## 十二、开发与构建

需要 Node.js `^22.19.0 || >=24.0.0`，以及支持插件 bundle patch 的 DeepSeek Harness `>=0.2.1-rc.2`。

```
dsh-scnet-gateway/
├── package.json        # dsh.bundle.patch / client / exports
├── cordis.patch.yml    # provider 声明 + 插件注册
├── lib/index.js        # 宿主半（Cordis 插件）
├── client.js           # 浏览器半（设置面板，React + createElement）
├── locale/             # 插件元信息的中英文
├── README.md
└── LICENSE
```

```bash
node --check lib/index.js
node --check client.js
npm pack          # 生成 dsh-scnet-gateway-1.6.0.tgz
```

---

## 十三、更新日志

### v1.6.0

- 新增：设置页点「添加账号」弹出 SCNet 登录窗口，登录后自动创建 API Key 并绑定平台会话，不再需要手动粘贴 Key / Cookie；
- 新增：Windows 登录助手 `lib/scnet-login-helper.exe`，非 Windows 环境回退到 Python + pywebview；
- 优化：登录窗口显式置顶显示，避免子进程窗口被系统隐藏；
- 优化：分发包去掉个人路径和手动 Key 依赖，其他用户登录自己的 SCNet 账号即可使用。

### v1.5.3

- 新增：设置页「插件更新」卡片，直接从 GitHub 检查并安装最新版本；
- 修复：旧会话或长上下文切换模型时，压缩请求使用 `GLM-5.3-Flash` 会超过 200k 上下文的问题；现在会保守裁剪压缩输入；
- 修复：scnet 压缩请求统一走 `GLM-5.3-Flash`，避免沿用额度耗尽的旧模型触发 434；
- 同步源码与 desktop / headless / web 三个 profile 安装副本。

### v1.5.2

- 修复：切换模型时上下文压缩沿用旧模型导致 `434 免费额度耗尽`，现在 scnet 的压缩请求统一走 `GLM-5.3-Flash`；
- 修复：旧会话切换模型时触发 `MODEL_SWITCH_COMPACTION_FAILED`；
- 同步源码与 desktop / headless / web 三个 profile 安装副本。

### v1.5.1

- 发布完整项目主页 README 与三重许可 LICENSE（GPL-3.0-or-later / Apache-2.0 / MIT）；
- 打包并同步 1.5.1 安装包；
- 文档补充：多 Key、免费额度、自动续期、每日福利、HTTP API 与常见问题。

### v1.5.0

- 新增：多 Key 池（添加 / 删除 / 启停）、三种轮换策略；
- 新增：401 / 402 / 429 失败自动冷却并在输出前换 Key 重试；
- 新增：查询控制台「免费额度」页数据（按模型剩余 / 总量 / 到期）；
- 新增：预留余量过滤（Tokens）；
- 新增：平台会话绑定（Cookie）与 `desktopToken` 持久化；
- 新增：每小时自动续期、Cookie 过期自动用 `desktopToken` 恢复；
- 新增：每日福利自动领取（`每日免费领 3000 万 Tokens`）；
- 重构：设置面板改为「账号 / 轮换与预留 / 模型管理」三块卡片。

### v1.4.0

- 设置面板、API Key 保存与验证、模型白名单管理、拉取模型。

---

## 十四、许可

本项目采用三重许可，你可以任选以下之一使用、修改和分发：

- GNU General Public License v3.0 or later（`GPL-3.0-or-later`）
- Apache License 2.0
- MIT License

完整许可见 [LICENSE](LICENSE)、[LICENSE-GPL-3.0](LICENSE-GPL-3.0)、[LICENSE-APACHE-2.0](LICENSE-APACHE-2.0)、[LICENSE-MIT](LICENSE-MIT)。

SPDX-License-Identifier: `GPL-3.0-or-later OR Apache-2.0 OR MIT`

---

## 十五、免责声明

本项目按「现状」提供，不提供任何明示或暗示担保。使用本插件产生的任何费用、账号风险（包括但不限于限流、封禁、额度扣减）与数据影响由使用者自行承担。插件依赖的 SCNet 内部接口并非官方开放 API，可能随时变更；请自行评估合规性并遵守平台条款。本项目与曙光智算 / 超算互联网官方无关。
