// dsh-scnet —— 独立插件：把「计算服务」(曙光智算平台) 直连模型接入 dsh。
//
// 独立性：不依赖 OFM(our-free-model)、不依赖 ai-router(10001) 网关、不依赖「计算服务」客户端进程。
//
// 能力：
//   1) 自动发现模型：GET {base}/models
//   2) 选择显示哪些模型：~/.dsh/scnet-models.json 的 visible（白名单）/ hidden（黑名单）
//   3) 手动增删：同文件的 add / remove
//   4) 注入 dsh：ctx.settings.mutate('llm-pi-ai', ...) 运行时创建/更新 provider「scnet」
//      （provider 不存在时整体创建，因此不受用户层 patch 覆盖影响）
//   5) 多 Key 池：~/.dsh/scnet-credentials.json 里的 keys[]，按 llm-pi-ai/request-headers
//      逐请求轮换 Authorization；失败自动冷却并切换下一个 Key
//   6) 余量查询 / 预留余量：读取平台控制台会话（Cookie/Token、客户端 accessToken 自动导入）
//      查余额与 Token Plan 剩余 Credits，低于预留余量的 Key 不再参与轮换
//   7) 设置页「模型」里的管理面板（client.js）通过 /api/dsh-scnet/* 拉取、增删显示模型、
//      管理 Key 池、查询余量与设置预留余量
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import net from "node:net";
import https from "node:https";
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const PLUGIN = "dsh-scnet";
const NS = "llm-pi-ai";
const PROVIDER = "scnet";
const DEFAULT_BASE = "https://api.scnet.cn/api/llm/v1";
const DEFAULT_KEY_ENV = "SCNET_API_KEY";
const HOME = homedir();
const DSH_DIR = join(HOME, ".dsh");
const LIST_PATH = join(DSH_DIR, "scnet-models.json");
const CRED_PATH = join(DSH_DIR, "scnet-credentials.json");
const STATE_PATH = join(DSH_DIR, "scnet-keys-state.json");
const ENV_PATH = join(DSH_DIR, ".env");
const LOGIN_RESULT_PATH = join(DSH_DIR, "scnet-login-result.json");
const API_PREFIX = "/api/dsh-scnet";
/** 模型选择器里显示的 provider 名称（「自定义模型」分组标题）。 */
const DISPLAY_NAME = "曙光超算";
const MAX_BODY_BYTES = 64 * 1024;
const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = dirname(LIB_DIR);
const UPDATE_REPO = "bjtintin1986/dsh-scnet-gateway";
const UPDATE_RAW = `https://raw.githubusercontent.com/${UPDATE_REPO}/main`;
const UPDATE_DOMESTIC = "https://muxone.hubgeek.top";
const execFileAsync = promisify(execFile);

const CONSOLE_ORIGIN = "https://www.scnet.cn";
const RENEW_INTERVAL_MS = Math.max(1000, Number(process.env.DSH_SCNET_RENEW_MS) || 60 * 60 * 1000);
const CHECKIN_ACTIVITY = "8pL1aTrZ";
const CHECKIN_INTERVAL_MS = Math.max(1000, Number(process.env.DSH_SCNET_CHECKIN_MS) || 10 * 60 * 1000);
const CONSOLE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";

export const name = PLUGIN;
export const inject = ["settings", "llm"];

const base = () => (process.env.DSH_SCNET_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
const keyEnv = () => process.env.DSH_SCNET_API_KEY_ENV || DEFAULT_KEY_ENV;

/** 曙光控制台「模型广场」返回的真实上下文长度（maxToken 单位 K）。 */
const SCNET_CONTEXT_WINDOWS = {
  "DeepSeek-V4-Flash-0731": 1048576,
  "DeepSeek-V4-Pro-0813": 1048576,
  "DeepSeek-V4.1-Flash": 1048576,
  "DeepSeek-V4.1-Flash-1017": 1048576,
  "DeepSeek-V4.1-Flash-261214": 1048576,
  "GLM-5": 204800,
  "GLM-5.1": 206848,
  "GLM-5.2": 1048576,
  "GLM-5.3": 1048576,
  "GLM-5.3-Flash": 1048576,
  "GLM-5.4": 1048576,
  "Kimi-K2.5": 262144,
  "Kimi-K2.6": 262144,
  "Kimi-K2.7-Code": 262144,
  "Kimi-K3": 1024000,
  "Kimi-K3.1-Pro": 1048576,
  "Kimi-K3.1-Pro-Highspeed": 1048576,
  "MiniMax-M2.5": 204800,
  "MiniMax-M2.7": 204800,
  "MiniMax-M3": 1048576,
  "MiniMax-M3.1-Flash": 1048576,
  "MiniMax-M4": 1048576,
  "Qwen3-Embedding-8B": 131072,
  "Qwen3.5-122B-A10B": 102400,
  "Qwen3.6-27B": 262144,
  "Qwen3.7-Max": 1014784,
  "Qwen3.7-Plus": 1014784,
  "Qwen3.8-Flash": 1048576,
  "Qwen3.8-Max": 1048576,
  "Qwen4-Max": 1048576,
  "SCNet-Max": 1048576,
  "Spark-X2.5": 262144,
};

/** 已通过 SCNet 接口验证的最大输出上限；其它模型沿用原有保守值。 */
const SCNET_MAX_OUTPUT = {
  "GLM-5.3-Flash": 131072,
};

const FALLBACK = [
  { id: "SCNet-Max", name: "SCNet-Max", contextWindow: 1048576, maxTokens: 131072, input: ["text", "image"] },
  { id: "GLM-5.4", name: "GLM-5.4", contextWindow: 1048576, maxTokens: 131072, input: ["text", "image"] },
  { id: "DeepSeek-V4.1-Flash-261214", name: "DeepSeek-V4.1-Flash", contextWindow: 1048576, maxTokens: 131072, input: ["text", "image"] },
  { id: "Qwen4-Max", name: "Qwen4-Max", contextWindow: 1048576, maxTokens: 131072, input: ["text"] },
  { id: "Kimi-K3", name: "Kimi-K3", contextWindow: 1048576, maxTokens: 65536, input: ["text", "image"] },
  { id: "MiniMax-M4", name: "MiniMax-M4", contextWindow: 1048576, maxTokens: 65536, input: ["text", "image"] },
];

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf-8"));
  } catch {
    return fallback;
  }
}

function readJsonSync(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return fallback;
  }
}

const strList = (value) =>
  Array.isArray(value) ? [...new Set(value.filter((x) => typeof x === "string" && x.trim() !== "").map((x) => x.trim()))] : [];

const addList = (value) => {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const id = typeof item === "string" ? item : item && typeof item.id === "string" ? item.id : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(typeof item === "string" ? item : { ...item, id });
  }
  return out;
};

const mask = (key) => (key.length <= 8 ? "已保存" : `${key.slice(0, 5)}…${key.slice(-4)}`);

/** 规范化 ~/.dsh/scnet-models.json 的读取结果（容忍旧版本/损坏字段）。 */
function normLocal(raw) {
  const local = raw && typeof raw === "object" ? raw : {};
  return {
    at: Number(local.at) || 0,
    base: typeof local.base === "string" ? local.base : base(),
    online: Number(local.online) || 0,
    whitelist: local.whitelist === true,
    visible: strList(local.visible),
    hidden: strList(local.hidden),
    add: addList(local.add),
    remove: strList(local.remove),
    remote: strList(local.remote),
    models: Array.isArray(local.models) ? local.models : [],
  };
}

async function readLocal() {
  return normLocal(await readJson(LIST_PATH, {}));
}

// ---------------------------------------------------------------------------
// 多 Key 池
// ---------------------------------------------------------------------------

const runtime = {
  keys: [],
  reserve: 0,
  rotation: "round-robin",
  autoCheckin: true,
  cursor: 0,
  state: {},
  loaded: false,
};
const als = new AsyncLocalStorage();
let saveTimer = null;

function normalizeSession(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const cookie = typeof raw.cookie === "string" ? raw.cookie.trim() : "";
  const token = typeof raw.token === "string" ? raw.token.trim() : "";
  if (!cookie && !token) return undefined;
  return {
    cookie,
    token,
    ...(Number(raw.updatedAt) ? { updatedAt: Number(raw.updatedAt) } : {}),
  };
}

function normalizePoolKey(raw, index) {
  if (!raw) return null;
  const src = typeof raw === "string" ? { apiKey: raw } : raw;
  const apiKey = String(src.apiKey ?? src.key ?? "").trim();
  if (!apiKey) return null;
  return {
    id: String(src.id || `k${index + 1}`),
    name: String(src.name || src.label || `Key ${index + 1}`).slice(0, 80),
    apiKey,
    enabled: src.enabled !== false,
    ...(normalizeSession(src.session) ? { session: normalizeSession(src.session) } : {}),
    ...(src.desktopToken ? { desktopToken: String(src.desktopToken) } : {}),
    ...(src.accountId ? { accountId: String(src.accountId) } : {}),
  };
}

function normalizePool(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const keys = [];
  const seen = new Set();
  if (Array.isArray(src.keys)) {
    for (const item of src.keys) {
      const key = normalizePoolKey(item, keys.length);
      if (!key || seen.has(key.id)) continue;
      seen.add(key.id);
      keys.push(key);
    }
  }
  if (keys.length === 0) {
    const legacy = String(src.apiKey || process.env[keyEnv()] || "").trim();
    if (legacy) keys.push({ id: "default", name: "默认 Key", apiKey: legacy, enabled: true });
  }
  return {
    keys,
    reserve: Math.max(0, Number(src.reserve) || 0),
    rotation: src.rotation === "fill-first" ? "fill-first" : src.rotation === "least-used" ? "least-used" : "round-robin",
    autoCheckin: src.autoCheckin !== false,
  };
}

function loadPoolSync() {
  const pool = normalizePool(readJsonSync(CRED_PATH, {}));
  const state = readJsonSync(STATE_PATH, {});
  runtime.keys = pool.keys;
  runtime.reserve = pool.reserve;
  runtime.rotation = pool.rotation;
  runtime.autoCheckin = pool.autoCheckin;
  runtime.state = state && typeof state.keys === "object" && state.keys ? state.keys : {};
  runtime.cursor = Number(state && state.cursor) || 0;
  runtime.loaded = true;
  if (runtime.keys.length > 0) process.env[keyEnv()] = runtime.keys[0].apiKey;
  return runtime;
}

function ensurePool() {
  return runtime.loaded ? runtime : loadPoolSync();
}

function stateOf(id) {
  ensurePool();
  if (!runtime.state[id] || typeof runtime.state[id] !== "object") runtime.state[id] = {};
  return runtime.state[id];
}

function pruneState() {
  const ids = new Set(runtime.keys.map((k) => k.id));
  for (const id of Object.keys(runtime.state)) {
    if (!ids.has(id)) delete runtime.state[id];
  }
}

function scheduleStateSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const payload = JSON.stringify({ cursor: runtime.cursor, keys: runtime.state }, null, 1);
    mkdir(DSH_DIR, { recursive: true })
      .then(() => writeFile(STATE_PATH, payload, "utf-8"))
      .catch(() => {});
  }, 1200);
  saveTimer.unref?.();
}

async function savePool() {
  await mkdir(DSH_DIR, { recursive: true }).catch(() => {});
  const payload = {
    provider: PROVIDER,
    baseUrl: base(),
    apiKey: runtime.keys[0]?.apiKey || "",
    keys: runtime.keys,
    reserve: runtime.reserve,
    rotation: runtime.rotation,
    autoCheckin: runtime.autoCheckin,
    at: Date.now(),
  };
  await writeFile(CRED_PATH, JSON.stringify(payload, null, 1), "utf-8").catch(() => {});
  if (runtime.keys.length > 0) process.env[keyEnv()] = runtime.keys[0].apiKey;
}

function findByKey(id) {
  ensurePool();
  return runtime.keys.find((k) => k.id === id) || null;
}

function findByApiKey(apiKey) {
  ensurePool();
  return runtime.keys.find((k) => k.apiKey === apiKey) || null;
}

function reserveBlocked(key) {
  if (runtime.reserve <= 0) return false;
  const st = stateOf(key.id);
  return Boolean(st.balance && st.balance.ok && Number.isFinite(st.balance.remain) && st.balance.remain <= runtime.reserve);
}

function cooling(key, now = Date.now()) {
  const st = stateOf(key.id);
  return Boolean((st.cooldownUntil && st.cooldownUntil > now) || (st.exhaustedUntil && st.exhaustedUntil > now));
}

/** 选择下一个可用 Key；tried 用于一次请求内的失败重试。 */
function selectKey(exclude) {
  ensurePool();
  const pool = runtime.keys;
  if (pool.length === 0) return null;
  const now = Date.now();
  const excluded = exclude || new Set();
  const enabled = pool.filter((k) => k.enabled && k.apiKey && !excluded.has(k.id));
  if (enabled.length === 0) return null;
  const allowed = enabled.filter((k) => !reserveBlocked(k));
  if (allowed.length === 0) return null;
  const usable = allowed.filter((k) => !cooling(k, now));
  const candidates = usable.length > 0 ? usable : allowed;
  let chosen = null;
  if (runtime.rotation === "fill-first") {
    chosen = candidates[0];
  } else if (runtime.rotation === "least-used") {
    chosen = candidates
      .slice()
      .sort((a, b) => (Number(stateOf(a.id).requests) || 0) - (Number(stateOf(b.id).requests) || 0))[0];
  } else {
    const n = pool.length;
    for (let i = 0; i < n; i += 1) {
      const idx = (runtime.cursor + i) % n;
      const candidate = pool[idx];
      if (candidates.includes(candidate)) {
        chosen = candidate;
        runtime.cursor = (idx + 1) % n;
        scheduleStateSave();
        break;
      }
    }
    if (!chosen) chosen = candidates[0];
  }
  return chosen;
}

function recordUse(key) {
  const st = stateOf(key.id);
  st.requests = (Number(st.requests) || 0) + 1;
  st.lastUsedAt = Date.now();
  st.lastError = "";
  scheduleStateSave();
}

function markFailure(keyId, kind, message, retryAfterMs) {
  if (!keyId) return;
  const st = stateOf(keyId);
  const now = Date.now();
  st.failures = (Number(st.failures) || 0) + 1;
  st.lastError = String(message || kind || "").slice(0, 200);
  st.lastErrorAt = now;
  if (kind === "AUTH") st.cooldownUntil = now + 6 * 60 * 60 * 1000;
  else if (kind === "QUOTA") st.exhaustedUntil = now + 10 * 60 * 1000;
  else if (kind === "RATE_LIMIT") {
    const wait = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 60 * 1000;
    st.cooldownUntil = now + Math.max(20000, Math.min(wait, 10 * 60 * 1000));
  }
  scheduleStateSave();
}

function classifyFailure(failure) {
  if (!failure) return "";
  const code = String(failure.code || "");
  if (code === "AUTH") return "AUTH";
  if (code === "QUOTA" || code === "ACCOUNT_QUOTA") return "QUOTA";
  if (code === "RATE_LIMIT") return "RATE_LIMIT";
  const status = Number(failure.status) || 0;
  if (status === 401 || status === 403) return "AUTH";
  if (status === 402) return "QUOTA";
  if (status === 429) return "RATE_LIMIT";
  const message = String(failure.message || "");
  if (/\b(?:401|403)\b/.test(message)) return "AUTH";
  if (/\b402\b|insufficient[\s_-]+(?:balance|quota|credits?)/i.test(message)) return "QUOTA";
  if (/\b429\b|rate.?limit/i.test(message)) return "RATE_LIMIT";
  return "";
}

function finishFailure(chunk) {
  if (!chunk || chunk.type !== "finish") return null;
  const reason = chunk.reason;
  if (!reason || reason.kind !== "error") return null;
  return reason.failure || { code: "UNKNOWN", message: "" };
}

const VISIBLE_CHUNK_TYPES = new Set([
  "text-delta",
  "reasoning-delta",
  "tool-call-delta",
  "text",
  "reasoning",
  "tool-call",
  "image",
]);

/** 包裹一次推理流：用池里的 Key 发请求；认证/余额/限流失败时自动换 Key 重试。 */
function wrapStream(next) {
  return (async function* () {
    ensurePool();
    const tried = new Set();
    let entry = selectKey(tried);
    if (!entry) {
      if (runtime.keys.length > 0) {
        yield {
          type: "finish",
          reason: {
            kind: "error",
            failure: {
              code: "NO_KEY",
              message:
                runtime.reserve > 0
                  ? `所有 API Key 均低于预留余量（${runtime.reserve}）或已停用`
                  : "没有可用的 API Key（均已停用）",
            },
          },
        };
        return;
      }
      for await (const chunk of next()) yield chunk;
      return;
    }
    while (entry) {
      tried.add(entry.id);
      const store = { entry };
      const iterator = als.run(store, () => next()[Symbol.asyncIterator]());
      let emitted = false;
      let failureChunk = null;
      let failureKind = "";
      let failure = null;
      try {
        while (true) {
          const step = await als.run(store, () => iterator.next());
          if (step.done) break;
          const chunk = step.value;
          const f = finishFailure(chunk);
          if (f) {
            const kind = classifyFailure(f);
            if (kind) {
              markFailure(entry.id, kind, f.message, f.providerRetryAfterMs);
              failureChunk = chunk;
              failureKind = kind;
              failure = f;
              break;
            }
          }
          if (chunk && VISIBLE_CHUNK_TYPES.has(chunk.type)) {
            emitted = true;
          }
          yield chunk;
        }
      } finally {
        if (failureChunk) {
          try {
            await iterator.return?.();
          } catch {
            /* 关闭旧流失败不影响换 Key */
          }
        }
      }
      if (!failureChunk) return;
      if (emitted) {
        yield failureChunk;
        return;
      }
      const nextEntry = selectKey(tried);
      if (!nextEntry) {
        yield failureChunk;
        return;
      }
      entry = nextEntry;
    }
  })();
}

// ---------------------------------------------------------------------------
// 余量查询（平台控制台会话）
// ---------------------------------------------------------------------------

const consoleSessions = new Map();

async function loginByDesktopToken(desktopToken, force = false) {
  const cacheKey = `desk:${desktopToken}`;
  const cached = consoleSessions.get(cacheKey);
  if (!force && cached && cached.expiresAt > Date.now()) return cached;
  const res = await fetch(`${CONSOLE_ORIGIN}/ac/api/auth/loginDesktopClientByToken.action`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": CONSOLE_UA, accept: "application/json" },
    body: new URLSearchParams({ desktopToken }),
    signal: AbortSignal.timeout(20000),
  });
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const cookie = setCookies.map((line) => String(line).split(";")[0]).filter(Boolean).join("; ");
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || !cookie) {
    const msg = body?.msg || `HTTP ${res.status}`;
    throw new Error(`平台会话登录失败：${msg}`);
  }
  const data = body?.data && typeof body.data === "object" ? body.data : {};
  const accountId = String(data.id || "");
  const jwt = String(data["X-Jwt-Access-Token"] || "");
  const session = {
    cookie,
    token: jwt,
    accountId,
    expiresAt: Date.now() + 20 * 60 * 1000,
  };
  consoleSessions.set(cacheKey, session);
  return session;
}

function readLocalClientInfo() {
  const dirs = [];
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "scnet-client"));
  dirs.push(join(HOME, "AppData", "Roaming", "scnet-client"), join(HOME, ".config", "scnet-client"));
  let config = null;
  for (const dir of dirs) {
    const file = join(dir, "config.json");
    if (existsSync(file)) {
      config = readJsonSync(file, null);
      if (config) break;
    }
  }
  const accessToken = config && typeof config.accessToken === "string" ? config.accessToken : "";
  const accountId = config && config.userInfo && config.userInfo.id ? String(config.userInfo.id) : "";
  let apiKey = "";
  const credDirs = [
    join(HOME, ".sclaw", "agent", "scnet-credentials"),
    join(HOME, ".sclaw", "scnet-credentials"),
  ];
  for (const dir of credDirs) {
    if (apiKey || !existsSync(dir)) continue;
    try {
      const names = readdirSync(dir).filter((n) => n.endsWith(".json"));
      for (const name of names) {
        const parsed = readJsonSync(join(dir, name), null);
        if (parsed && parsed.scnet && typeof parsed.scnet.key === "string") {
          apiKey = parsed.scnet.key;
          break;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return { accessToken, accountId, apiKey };
}

function numberField(obj, names) {
  for (const name of names) {
    if (obj && obj[name] !== undefined && obj[name] !== null && obj[name] !== "") {
      const n = Number(obj[name]);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function listOf(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  for (const key of ["records", "list", "data", "rows", "items"]) {
    if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

async function consoleRequest(session, method, path, body, timeoutMs = 20000) {
  const headers = {
    "user-agent": CONSOLE_UA,
    accept: "application/json, text/plain, */*",
    referer: `${CONSOLE_ORIGIN}/ui/console/index.html`,
    version: "2.9.2",
    cookie: session.cookie || "",
  };
  if (session.token) headers.token = session.token;
  let payload;
  if (method === "POST") {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body || {});
  }
  const res = await fetch(`${CONSOLE_ORIGIN}${path}`, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(`平台接口 HTTP ${res.status}`);
  if (data && data.code !== undefined && String(data.code) !== "0") {
    const error = new Error(String(data.msg || `平台返回 code=${data.code}`));
    error.code = String(data.code);
    throw error;
  }
  return data ? data.data : null;
}

function computeCredits(data) {
  const rows = listOf(data);
  let total = 0;
  let used = 0;
  let remain = 0;
  let found = false;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const t = numberField(row, ["totalAmount", "All", "totalCredits", "monthlyCredits", "planCredits", "creditQuota", "quota", "limit", "total"]);
    const u = numberField(row, ["usedAmount", "used", "usedCredits", "consumeCredits", "consumedCredits", "consume", "usage"]);
    let r = numberField(row, ["remainingCredits", "remainCredits", "leftCredits", "remaining", "remain"]);
    if (r === null && t !== null) r = t - (u || 0);
    if (t !== null) total += t;
    if (u !== null) used += u;
    if (r !== null) {
      remain += r;
      found = true;
    }
  }
  return found ? { total, used, remain } : null;
}

/** 平台控制台里的账户 id（acctId）与登录用户 id 不同，免费额度接口要的是 acctId。 */
async function resolveAcctId(session) {
  try {
    const info = await consoleRequest(session, "GET", "/acx/user/accounts/account-user-info");
    const rows = listOf(info);
    const row =
      rows.find((r) => String(r.acctRole || "").toLowerCase() === "leader" && (r.acctId || r.accountId)) ||
      rows.find((r) => r.acctId || r.accountId);
    if (row) return String(row.acctId || row.accountId);
  } catch {
    /* 回退到登录返回的账户信息 */
  }
  return session.accountId || "";
}

/** 查询控制台「免费额度」页的数据：/acx/charge/account/llmapi/resource/list/statistics。 */
async function fetchFreeCredits(session, acctId) {
  if (!acctId) throw new Error("未找到平台账户 ID");
  const records = [];
  let pages = 1;
  let summary = null;
  for (let page = 1; page <= Math.min(pages, 10); page += 1) {
    const data = await consoleRequest(session, "POST", "/acx/charge/account/llmapi/resource/list/statistics", {
      accountId: acctId,
      page,
      size: 100,
    });
    records.push(...listOf(data));
    if (page === 1 && data && typeof data === "object") {
      summary = {
        totalBalance: Number(data.totalBalance) || 0,
        totalPurchaseCount: Number(data.totalPurchaseCount) || 0,
        totalUsed: Number(data.totalUsed) || 0,
      };
      pages = Number(data.pages) || 1;
    }
  }
  const items = records
    .map((r) => ({
      model: String((r && (r.resourceId || r.model)) || ""),
      total: Number((r && (r.purchaseCount ?? r.total)) || 0) || 0,
      remain: Number((r && (r.balance ?? r.remain)) || 0) || 0,
      unit: (r && r.unit) || "MTOKENS",
      validTime: (r && r.validTime) || "",
      expireTime: (r && r.expireTime) || "",
      status: (r && r.status) || "enable",
    }))
    .filter((r) => r.model);
  const active = items.filter((r) => !r.status || r.status === "enable");
  return {
    remain: summary && summary.totalBalance > 0 ? summary.totalBalance : active.reduce((sum, r) => sum + r.remain, 0),
    total: summary && summary.totalPurchaseCount > 0 ? summary.totalPurchaseCount : active.reduce((sum, r) => sum + r.total, 0),
    used: summary ? summary.totalUsed : Math.max(0, active.reduce((sum, r) => sum + r.total - r.remain, 0)),
    records: items,
  };
}

/** 把生成的会话写回 Key 条目，避免每次查询 / 账号切换后反复登录。 */
async function rememberSession(key, session, desktopToken) {
  let changed = false;
  if (desktopToken && key.desktopToken !== desktopToken) {
    key.desktopToken = desktopToken;
    changed = true;
  }
  if (session && session.cookie) {
    const token = session.token || "";
    const prev = key.session;
    if (!prev || prev.cookie !== session.cookie || (prev.token || "") !== token) {
      key.session = { cookie: session.cookie, token, updatedAt: Date.now() };
      changed = true;
    }
  }
  if (changed) await savePool();
}

async function openPlatformSession(key, local) {
  if (key.session && (key.session.cookie || key.session.token)) {
    return {
      session: { cookie: key.session.cookie || "", token: key.session.token || "", accountId: key.accountId || "" },
      source: "session",
    };
  }
  if (key.desktopToken) {
    const session = await loginByDesktopToken(key.desktopToken);
    await rememberSession(key, session, key.desktopToken);
    return { session, source: "desktopToken" };
  }
  if (local.accessToken && local.apiKey && local.apiKey === key.apiKey) {
    const session = await loginByDesktopToken(local.accessToken);
    await rememberSession(key, session, local.accessToken);
    return { session, source: "local", desktopToken: local.accessToken };
  }
  return null;
}

async function queryKeyBalance(key) {
  ensurePool();
  const local = readLocalClientInfo();
  let active = null;
  try {
    active = await openPlatformSession(key, local);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), checkedAt: Date.now() };
  }
  if (!active) {
    return {
      ok: false,
      error: "该 Key 未绑定平台会话（纯 API Key 无法查平台免费额度；可用本机计算服务会话或填写 Cookie/Token）",
      checkedAt: Date.now(),
    };
  }
  try {
    let acctId = key.accountId || (await resolveAcctId(active.session));
    let free;
    try {
      free = await fetchFreeCredits(active.session, acctId);
    } catch (err) {
      // 保存的 Cookie 过期时，用同一 Key 保存的桌面登录令牌重新换取会话并重试。
      if (!key.desktopToken || active.source === "desktopToken") throw err;
      const refreshed = await loginByDesktopToken(key.desktopToken);
      await rememberSession(key, refreshed, key.desktopToken);
      active = { session: refreshed, source: "desktopToken" };
      acctId = key.accountId || (await resolveAcctId(active.session));
      free = await fetchFreeCredits(active.session, acctId);
    }
    let credits = null;
    try {
      const plans = await consoleRequest(active.session, "GET", "/acx/charge/account/currentuser/tokenplan/list");
      credits = computeCredits(plans);
    } catch {
      credits = null;
    }
    let cash = null;
    try {
      const balanceData = await consoleRequest(active.session, "POST", "/acx/charge/flow/current-user-balance", {});
      cash = numberField(balanceData, ["balance", "walletBalance"]);
    } catch {
      cash = null;
    }
    let modelStatus = null;
    if (acctId) {
      try {
        modelStatus = await consoleRequest(active.session, "GET", `/acx/llm/account/config/status?accountId=${encodeURIComponent(acctId)}`);
      } catch {
        modelStatus = null;
      }
    }
    return {
      ok: true,
      checkedAt: Date.now(),
      source: active.source,
      unit: "tokens",
      remain: free.remain,
      total: free.total,
      used: free.used,
      records: free.records,
      credits,
      cash,
      accountId: acctId,
      modelServiceEnabled: modelStatus ? Number(modelStatus.modelServiceEnabled) : null,
      unpaidStatus: modelStatus ? Number(modelStatus.unpaidStatus) : null,
      error: "",
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), checkedAt: Date.now() };
  }
}

async function refreshBalances(onlyId) {
  ensurePool();
  const targets = onlyId ? runtime.keys.filter((k) => k.id === onlyId) : runtime.keys.slice();
  const results = [];
  for (const key of targets) {
    const balance = await queryKeyBalance(key);
    const st = stateOf(key.id);
    st.balance = balance;
    if (balance.ok) delete st.exhaustedUntil;
    results.push({ id: key.id, ok: balance.ok, error: balance.error || "" });
  }
  scheduleStateSave();
  return results;
}

/** 每小时自动续期各 Key 的平台会话，并顺便刷新免费额度。 */
let renewingSessions = false;
async function renewSessions(ctx) {
  ensurePool();
  if (renewingSessions) return;
  renewingSessions = true;
  try {
    for (const key of runtime.keys.slice()) {
      if (!key.enabled) continue;
      try {
        const local = readLocalClientInfo();
        if (key.desktopToken) {
          const refreshed = await loginByDesktopToken(key.desktopToken, true);
          await rememberSession(key, refreshed, key.desktopToken);
        } else if (local.accessToken && local.apiKey && local.apiKey === key.apiKey) {
          const refreshed = await loginByDesktopToken(local.accessToken, true);
          await rememberSession(key, refreshed, local.accessToken);
        }
        if (key.session || key.desktopToken) {
          const balance = await queryKeyBalance(key);
          const st = stateOf(key.id);
          st.balance = balance;
          if (balance.ok) delete st.exhaustedUntil;
        }
      } catch (err) {
        ctx?.logger?.warn?.(`[${PLUGIN}] 平台会话自动续期失败（${key.name}）：${err?.message || err}`);
      }
    }
    scheduleStateSave();
  } finally {
    renewingSessions = false;
  }
}

// ---------------------------------------------------------------------------
// 每日福利自动领取（每日免费领 3000 万 Tokens · SCNet-Max）
// ---------------------------------------------------------------------------

function beijingDay(ts = Date.now()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
}

function pickDailyActivity(rows) {
  if (!Array.isArray(rows)) return null;
  const fixed = rows.find((r) => r && String(r.marketActivityId) === CHECKIN_ACTIVITY);
  if (fixed) return fixed;
  const textOf = (r) => `${r?.activityName || ""} ${r?.activityGoals || ""}`;
  return (
    rows.find((r) => r && /每日/.test(textOf(r)) && /token/i.test(textOf(r))) ||
    rows.find((r) => r && /3000\s*万/.test(textOf(r))) ||
    null
  );
}

async function performCheckin(session) {
  const today = beijingDay();
  const data = await consoleRequest(session, "POST", "/acx/operation/market/activity/published/list", {
    activityType: "clientActivity",
    status: "enable",
    page: 1,
    size: 20,
  });
  const activity = pickDailyActivity(listOf(data));
  if (!activity) {
    return { day: today, ok: false, status: "no-activity", message: "未找到可领取的每日 Token 活动", at: Date.now() };
  }
  const code = String(activity.marketActivityId);
  let status = null;
  try {
    const info = await consoleRequest(session, "POST", "/acx/market/coupon/redeem-status", { activityCode: code });
    status = info && info.status;
  } catch {
    status = null;
  }
  if (Number(status) === 20) {
    return { day: today, ok: true, status: "already", message: "今日已领取", activityCode: code, activityName: activity.activityName || "", at: Date.now() };
  }
  try {
    await consoleRequest(session, "POST", "/acx/market/coupon/claim-and-redeem", { activityCode: code });
    return { day: today, ok: true, status: "claimed", message: "领取成功", activityCode: code, activityName: activity.activityName || "", at: Date.now() };
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (err && (String(err.code) === "1001" || /已领|已试用|已领取/.test(msg))) {
      return { day: today, ok: true, status: "already", message: "今日已领取", activityCode: code, activityName: activity.activityName || "", at: Date.now() };
    }
    throw err;
  }
}

async function checkinKey(key, force = false) {
  ensurePool();
  const today = beijingDay();
  const st = stateOf(key.id);
  if (!force && st.checkin && st.checkin.day === today && st.checkin.ok) return st.checkin;
  try {
    const local = readLocalClientInfo();
    let active = await openPlatformSession(key, local);
    if (!active) {
      st.checkin = { day: today, ok: false, status: "no-session", message: "未绑定平台会话", at: Date.now() };
    } else {
      try {
        st.checkin = await performCheckin(active.session);
      } catch (err) {
        if (key.desktopToken && active.source !== "desktopToken") {
          const refreshed = await loginByDesktopToken(key.desktopToken, true);
          await rememberSession(key, refreshed, key.desktopToken);
          active = { session: refreshed, source: "desktopToken" };
          st.checkin = await performCheckin(active.session);
        } else {
          throw err;
        }
      }
    }
  } catch (err) {
    st.checkin = { day: today, ok: false, status: "failed", message: String((err && err.message) || err), at: Date.now() };
  }
  if (st.checkin && st.checkin.ok && st.checkin.status === "claimed") {
    try {
      const balance = await queryKeyBalance(key);
      st.balance = balance;
      if (balance.ok) delete st.exhaustedUntil;
    } catch {
      /* 领取成功后的额度刷新失败不影响签到结果 */
    }
  }
  scheduleStateSave();
  return st.checkin;
}

let checkingIn = false;
async function checkinDue(ctx) {
  ensurePool();
  if (!runtime.autoCheckin || checkingIn) return;
  checkingIn = true;
  try {
    const today = beijingDay();
    for (const key of runtime.keys.slice()) {
      if (!key.enabled) continue;
      const st = stateOf(key.id);
      if (st.checkin && st.checkin.day === today && st.checkin.ok) continue;
      try {
        await checkinKey(key, false);
      } catch (err) {
        ctx?.logger?.warn?.(`[${PLUGIN}] 每日福利领取失败（${key.name}）：${err?.message || err}`);
      }
    }
  } finally {
    checkingIn = false;
  }
}

async function checkinNow(onlyId, force) {
  ensurePool();
  const targets = onlyId ? runtime.keys.filter((k) => k.id === onlyId) : runtime.keys.slice();
  for (const key of targets) {
    if (!key.enabled && !onlyId) continue;
    await checkinKey(key, Boolean(force));
  }
  return await snapshot();
}

// ---------------------------------------------------------------------------
// Key 读取辅助（供给拉取模型 / 校验使用）
// ---------------------------------------------------------------------------

/** 按优先级返回当前可用的全部 Key（池为空时退回旧单 Key/环境变量）。 */
function allApiKeys() {
  ensurePool();
  const keys = runtime.keys.filter((k) => k.enabled && k.apiKey);
  if (keys.length > 0) return keys.map((k) => ({ id: k.id, apiKey: k.apiKey }));
  const legacy = String(process.env[keyEnv()] || "").trim();
  return legacy ? [{ id: "env", apiKey: legacy }] : [];
}

async function fileKey() {
  ensurePool();
  return runtime.keys.find((k) => k.enabled)?.apiKey || "";
}

async function apiKey() {
  const selected = selectKey();
  if (selected) return selected.apiKey;
  return (await fileKey()) || String(process.env[keyEnv()] || "").trim();
}

/** 向平台请求模型清单。返回 { ids, status, error }。 */
async function fetchRemote(key) {
  if (!key) return { ids: [], status: 0, error: "尚未配置 API Key" };
  try {
    const res = await fetch(`${base()}/models`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let detail = "";
      try {
        const body = JSON.parse(text);
        detail = body?.error?.message || body?.message || body?.error || "";
      } catch {
        detail = text.slice(0, 160);
      }
      const hint = res.status === 401 || res.status === 403 ? "API Key 无效或没有权限" : `平台返回 HTTP ${res.status}`;
      return { ids: [], status: res.status, error: detail ? `${hint}：${detail}` : hint };
    }
    const body = await res.json();
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    const ids = strList(list.map((m) => (typeof m === "string" ? m : m && m.id)));
    return { ids, status: res.status, error: "" };
  } catch (err) {
    const message = err && err.name === "TimeoutError" ? "请求平台超时（15 秒）" : String((err && err.message) || err);
    return { ids: [], status: 0, error: `无法连接模型平台：${message}` };
  }
}

/** 用池里的 Key 依次尝试拉取；401/403 会把对应 Key 标记为冷却。 */
async function fetchRemoteWithPool(keyOverride) {
  if (keyOverride) return fetchRemote(keyOverride);
  const candidates = allApiKeys();
  if (candidates.length === 0) return fetchRemote("");
  let last = null;
  for (const item of candidates) {
    const result = await fetchRemote(item.apiKey);
    if (!result.error) return result;
    last = result;
    if (result.status === 401 || result.status === 403) markFailure(item.id, "AUTH", result.error);
    else if (result.status === 429) markFailure(item.id, "RATE_LIMIT", result.error);
    else if (result.status === 402) markFailure(item.id, "QUOTA", result.error);
  }
  return last || fetchRemote("");
}

/** 旧接口：只要 id 列表。 */
async function remoteModels() {
  const result = await fetchRemoteWithPool();
  return result.error ? [] : result.ids;
}

/** 已知模型全集（平台清单 ∪ 内置 ∪ 手动添加 ∪ 已显示过的），按出现顺序去重。 */
function catalogOf(local) {
  const out = [];
  const seen = new Set();
  const push = (id, extra) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const src = extra || FALLBACK.find((m) => m.id === id) || null;
    const contextWindow = SCNET_CONTEXT_WINDOWS[id] ?? ((src && src.contextWindow) || 1048576);
    out.push({
      id,
      name: (src && src.name) || id,
      contextWindow,
      maxTokens: SCNET_MAX_OUTPUT[id] ?? ((src && src.maxTokens) || 32768),
      input: (src && src.input) || ["text"],
    });
  };
  for (const m of FALLBACK) push(m.id, m);
  for (const id of local.remote) push(id, null);
  for (const m of local.add) push(typeof m === "string" ? m : m && m.id, typeof m === "string" ? null : m);
  for (const m of local.models) push(m && m.id, typeof m === "string" ? null : m);
  for (const id of local.visible) push(id, null);
  return out;
}

/** 依据配置决定「显示哪些模型」。 */
function selectModels(catalog, local) {
  // 界面保存过之后：visible 是权威白名单（空数组 = 一个都不显示）。
  if (local.whitelist === true) {
    const allow = new Set(local.visible);
    return catalog.filter((m) => allow.has(m.id));
  }
  const removed = new Set([...local.remove, ...local.hidden]);
  let list = catalog.filter((m) => !removed.has(m.id));
  if (local.visible.length > 0) {
    const allow = new Set(local.visible);
    list = list.filter((m) => allow.has(m.id));
  }
  return list;
}

/** 兼容旧调用：由平台清单 + 本地配置算出显示模型。 */
function buildModels(remote, local) {
  const merged = { ...normLocal(local), remote: strList(remote) };
  return selectModels(catalogOf(merged), merged);
}

async function saveLocal(local) {
  await mkdir(DSH_DIR, { recursive: true }).catch(() => {});
  await writeFile(LIST_PATH, JSON.stringify(local, null, 1), "utf-8").catch(() => {});
}

async function writeProvider(ctx, models) {
  const doc = ctx.settings.describe().find((d) => d.ns === NS);
  if (!doc) return false;
  const provs = (doc.user && doc.user.providers) || {};
  const existing = provs[PROVIDER];
  const ops = [];
  if (existing) {
    ops.push({ op: "set", path: ["providers", PROVIDER, "models"], value: models });
    if (existing.displayName !== DISPLAY_NAME) {
      ops.push({ op: "set", path: ["providers", PROVIDER, "displayName"], value: DISPLAY_NAME });
    }
    if (!existing.baseURL || existing.baseURL !== base()) {
      ops.push({ op: "set", path: ["providers", PROVIDER, "baseURL"], value: base() });
    }
    if (!existing.apiKeyEnv) {
      ops.push({ op: "set", path: ["providers", PROVIDER, "apiKeyEnv"], value: keyEnv() });
    }
  } else {
    ops.push({
      op: "set",
      path: ["providers", PROVIDER],
      value: {
        displayName: DISPLAY_NAME,
        apiKeyEnv: keyEnv(),
        api: "openai-completions",
        baseURL: base(),
        models,
        compat: { supportsDeveloperRole: false, supportsStore: false },
      },
    });
  }
  await ctx.settings.mutate(NS, ops, doc.revision);
  return true;
}

/** 写入 provider，文档未就绪时重试几轮。 */
async function pushProvider(ctx, models) {
  for (let i = 0; i < 5; i += 1) {
    try {
      if (await writeProvider(ctx, models)) return true;
    } catch (err) {
      ctx.logger?.warn?.(`[${PLUGIN}] 写入 provider 失败：${err?.message || err}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function keyStatus() {
  ensurePool();
  const first = runtime.keys[0];
  if (first) return { source: first.id === "default" ? "ui" : "ui", hint: mask(first.apiKey) };
  const fromEnv = (process.env[keyEnv()] || "").trim();
  if (fromEnv.length > 8) return { source: "env", hint: mask(fromEnv) };
  return { source: "none", hint: "" };
}

function keyView(key) {
  const st = stateOf(key.id);
  const now = Date.now();
  let status = "ok";
  if (!key.enabled) status = "disabled";
  else if (st.cooldownUntil && st.cooldownUntil > now) status = "cooldown";
  else if (st.exhaustedUntil && st.exhaustedUntil > now) status = "exhausted";
  else if (
    runtime.reserve > 0 &&
    st.balance &&
    st.balance.ok &&
    Number.isFinite(st.balance.remain) &&
    st.balance.remain <= runtime.reserve
  ) {
    status = "reserved";
  }
  return {
    id: key.id,
    name: key.name,
    hint: mask(key.apiKey),
    enabled: key.enabled,
    status,
    requests: Number(st.requests) || 0,
    failures: Number(st.failures) || 0,
    lastUsedAt: Number(st.lastUsedAt) || 0,
    lastError: st.lastError || "",
    lastErrorAt: Number(st.lastErrorAt) || 0,
    cooldownUntil: Number(st.cooldownUntil) || 0,
    exhaustedUntil: Number(st.exhaustedUntil) || 0,
    balance: st.balance || null,
    checkin: st.checkin || null,
    sessionBound: Boolean(key.session && (key.session.cookie || key.session.token)),
    desktopBound: Boolean(key.desktopToken),
    hasSession: Boolean(
      (key.session && (key.session.cookie || key.session.token)) ||
        key.desktopToken ||
        readLocalClientInfo().apiKey === key.apiKey,
    ),
  };
}

/** 界面展示用的完整状态。 */
/** 比较两个版本号（a > b 返回正数）。 */
function compareVersions(a, b) {
  const pa = String(a || "0").split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b || "0").split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

async function localPluginVersion() {
  try {
    const pkg = JSON.parse(await readFile(join(PLUGIN_DIR, "package.json"), "utf8"));
    return String(pkg.version || "");
  } catch {
    return "";
  }
}

function httpsGetBuffer(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        rejectUnauthorized: options.insecure === false,
        headers: { "user-agent": "dsh-scnet-gateway" },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(httpsGetBuffer(new URL(res.headers.location, url).toString(), options));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`国内线路 HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > 200 * 1024 * 1024) {
            req.destroy(new Error("安装包过大"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.setTimeout(20000, () => req.destroy(new Error("国内线路请求超时")));
  });
}

async function remoteDomesticVersion() {
  const buf = await httpsGetBuffer(`${UPDATE_DOMESTIC}/dsh-latest.json`);
  const meta = JSON.parse(buf.toString("utf8"));
  if (!meta || !meta.version) throw new Error("国内线路元数据缺少 version");
  const file = meta.file || `dsh-scnet-gateway-${meta.version}.tgz`;
  return {
    latest: String(meta.version),
    url: `${UPDATE_DOMESTIC}/${encodeURIComponent(file)}`,
    source: "domestic",
    sha256: meta.sha256 || "",
  };
}

async function remoteGitHubVersion() {
  const res = await fetch(`${UPDATE_RAW}/package.json?ts=${Date.now()}`, {
    headers: { "user-agent": "dsh-scnet-gateway", accept: "application/json" },
  });
  if (!res.ok) throw new Error(`GitHub 返回 HTTP ${res.status}`);
  const pkg = await res.json();
  if (!pkg || !pkg.version) throw new Error("GitHub package.json 缺少 version");
  return {
    latest: String(pkg.version),
    url: `${UPDATE_RAW}/dsh-scnet-gateway-${pkg.version}.tgz`,
    source: "github",
    sha256: "",
  };
}

async function checkPluginUpdate() {
  const current = await localPluginVersion();
  let remote;
  try {
    remote = await remoteDomesticVersion();
  } catch {
    remote = await remoteGitHubVersion();
  }
  return {
    ok: true,
    current,
    latest: remote.latest,
    updateAvailable: compareVersions(remote.latest, current) > 0,
    url: remote.url,
    source: remote.source,
    sha256: remote.sha256,
  };
}

async function pluginTargets() {
  const dirs = new Set([PLUGIN_DIR]);
  const linked = join(DSH_DIR, "plugins", "dsh-scnet-gateway");
  if (existsSync(linked)) dirs.add(linked);
  try {
    const entries = await readdir(join(DSH_DIR, "profiles"), { withFileTypes: true });
    for (const entry of entries) {
      const dir = join(DSH_DIR, "profiles", entry.name, "node_modules", "dsh-scnet-gateway");
      if (existsSync(dir)) dirs.add(dir);
    }
  } catch {}
  return [...dirs];
}

async function installPluginUpdate(force = false) {
  const check = await checkPluginUpdate();
  if (!check.latest) throw new Error("未能获取 GitHub 最新版本");
  if (!force && compareVersions(check.latest, check.current) <= 0) {
    return { ok: true, ...check, updated: false, message: `已是最新版本 v${check.current}` };
  }
  let buf;
  if (check.source === "domestic") {
    buf = await httpsGetBuffer(check.url);
  } else {
    const res = await fetch(`${check.url}?ts=${Date.now()}`, {
      headers: { "user-agent": "dsh-scnet-gateway" },
    });
    if (!res.ok) throw new Error(`下载安装包失败：HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  }
  if (check.sha256) {
    const got = createHash("sha256").update(buf).digest("hex");
    if (got !== check.sha256) throw new Error("安装包 SHA256 校验失败");
  }
  const tmp = await mkdtemp(join(tmpdir(), "dsh-scnet-update-"));
  try {
    const tgz = join(tmp, "dsh-scnet-gateway.tgz");
    await writeFile(tgz, buf);
    const out = join(tmp, "out");
    await mkdir(out, { recursive: true });
    await execFileAsync("tar", ["-xzf", tgz, "-C", out], { timeout: 60000, windowsHide: true }).catch((error) => {
      throw new Error(`解压安装包失败：${error?.message || error}`);
    });
    const root = join(out, "package");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    if (pkg.name !== "dsh-scnet-gateway") throw new Error("安装包不是 dsh-scnet-gateway");
    await readFile(join(root, "lib", "index.js"), "utf8");
    const targets = await pluginTargets();
    for (const dir of targets) {
      for (const sub of ["lib", "locale"]) {
        await rm(join(dir, sub), { recursive: true, force: true });
        await cp(join(root, sub), join(dir, sub), { recursive: true });
      }
      for (const file of ["client.js", "cordis.patch.yml", "README.md", "package.json"]) {
        await cp(join(root, file), join(dir, file));
      }
    }
    return {
      ok: true,
      ...check,
      current: String(pkg.version || check.latest),
      latest: String(pkg.version || check.latest),
      updateAvailable: false,
      updated: true,
      targets,
      message: `已更新到 v${pkg.version || check.latest}`,
    };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

function schedulePluginReload(ctx) {
  const attempt = async () => {
    try {
      const hmr = ctx.get?.("hmr") ?? ctx.hmr;
      if (hmr && typeof hmr.reconcileProfile === "function") {
        await hmr.reconcileProfile();
        return;
      }
    } catch {}
    try {
      const pm = ctx.get?.("pluginManager") ?? ctx.pluginManager;
      if (pm && typeof pm.reload === "function") {
        await pm.reload();
        return;
      }
    } catch {}
  };
  const timer = setTimeout(() => {
    void attempt();
  }, 800);
  timer.unref?.();
  return "scheduled";
}

async function snapshot() {
  ensurePool();
  const local = await readLocal();
  const catalog = catalogOf(local);
  const shown = selectModels(catalog, local);
  const shownIds = new Set(shown.map((m) => m.id));
  const addIds = new Set(local.add.map((m) => (typeof m === "string" ? m : m.id)));
  const remoteIds = new Set(local.remote);
  const key = await keyStatus();
  return {
    ok: true,
    version: await localPluginVersion(),
    base: base(),
    keyEnv: keyEnv(),
    keySource: key.source,
    keyHint: key.hint,
    online: local.online || local.remote.length,
    at: local.at,
    whitelist: local.whitelist,
    visible: local.visible,
    add: local.add,
    hidden: local.hidden,
    remove: local.remove,
    shownCount: shown.length,
    shown,
    catalog: catalog.map((m) => ({
      ...m,
      visible: shownIds.has(m.id),
      custom: addIds.has(m.id),
      remote: remoteIds.has(m.id),
    })),
    keys: runtime.keys.map(keyView),
    reserve: runtime.reserve,
    rotation: runtime.rotation,
    autoCheckin: runtime.autoCheckin,
  };
}

/** 重新计算并写入：本地文件 + dsh provider。 */
async function commit(ctx, local) {
  const catalog = catalogOf(local);
  const shown = selectModels(catalog, local);
  const next = { ...local, online: local.remote.length, shown: shown.length, models: shown };
  await saveLocal(next);
  const wrote = await pushProvider(ctx, shown);
  return { wrote, shown };
}

/** 拉取平台模型清单并刷新显示。 */
async function pull(ctx, keyOverride) {
  const remote = await fetchRemoteWithPool(keyOverride);
  if (remote.error) return { ok: false, error: remote.error, status: remote.status };
  const local = await readLocal();
  local.remote = remote.ids;
  local.at = Date.now();
  const { wrote } = await commit(ctx, local);
  const state = await snapshot();
  return { ...state, pulled: remote.ids.length, wrote };
}

/** 添加/更新池里的 Key（按 apiKey 去重）。 */
async function upsertKey(ctx, raw, name) {
  const key = String(raw ?? "").trim();
  if (key.length < 8) return { ok: false, error: "API Key 太短，请检查是否粘贴完整" };
  if (!/^[\x21-\x7e]+$/.test(key)) return { ok: false, error: "API Key 含有空格或非法字符" };
  ensurePool();
  const existing = findByApiKey(key);
  if (existing) {
    existing.enabled = true;
    if (name) existing.name = String(name).slice(0, 80);
    delete stateOf(existing.id).cooldownUntil;
    delete stateOf(existing.id).exhaustedUntil;
    await savePool();
    return { ok: true, item: existing };
  }
  const item = {
    id: `k_${randomUUID().slice(0, 8)}`,
    name: String(name || `Key ${runtime.keys.length + 1}`).slice(0, 80),
    apiKey: key,
    enabled: true,
  };
  runtime.keys.push(item);
  await savePool();
  return { ok: true, item };
}

/** 保存界面填写的 API Key（先验证，再落盘 + 写入 .env + 当前进程环境变量）。 */
async function saveKey(ctx, raw, name, extra = {}) {
  const key = String(raw ?? "").trim();
  if (key.length < 8) return { ok: false, error: "API Key 太短，请检查是否粘贴完整" };
  if (!/^[\x21-\x7e]+$/.test(key)) return { ok: false, error: "API Key 含有空格或非法字符" };
  const probe = await fetchRemote(key);
  if (probe.status === 401 || probe.status === 403) {
    return { ok: false, error: `平台拒绝了这把 Key（HTTP ${probe.status}），未保存` };
  }
  await mkdir(DSH_DIR, { recursive: true }).catch(() => {});
  const upserted = await upsertKey(ctx, key, name);
  if (!upserted.ok) return { ok: false, error: upserted.error };
  const item = upserted.item;
  let changed = false;
  const sess = normalizeSession(extra.session);
  if (sess) {
    item.session = { ...sess, updatedAt: Date.now() };
    changed = true;
  }
  if (extra.desktopToken) {
    item.desktopToken = String(extra.desktopToken).trim();
    changed = true;
  }
  if (extra.accountId) {
    item.accountId = String(extra.accountId).trim();
    changed = true;
  }
  if (changed) await savePool();
  process.env[keyEnv()] = runtime.keys[0].apiKey;
  let envNote = "";
  try {
    envNote = await updateEnvFile(runtime.keys[0].apiKey);
  } catch (err) {
    envNote = `写入 .env 失败（本次运行仍生效）：${err?.message || err}`;
  }
  const result = await pull(ctx, key);
  if (!result.ok) {
    const state = await snapshot();
    return { ...state, ok: true, warning: result.error, envNote };
  }
  return { ...result, envNote };
}

async function updateEnvFile(key) {
  let text = "";
  try {
    text = await readFile(ENV_PATH, "utf-8");
  } catch {
    text = "";
  }
  const line = `${keyEnv()}=${key}`;
  const pattern = new RegExp(`^${keyEnv().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=.*$`, "m");
  let next;
  if (pattern.test(text)) next = text.replace(pattern, line);
  else next = (text.endsWith("\n") || text === "" ? text : `${text}\n`) + line + "\n";
  if (next === text) return "";
  try {
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    await writeFile(`${ENV_PATH}.bak-scnet-ui-${stamp}`, text, "utf-8");
  } catch {
    /* 备份失败不阻塞保存 */
  }
  await writeFile(ENV_PATH, next, "utf-8");
  return "已同步写入 ~/.dsh/.env（重启后仍生效）";
}

/** 界面保存显示配置：visible / add / hidden / remove。 */
async function applyConfig(ctx, body) {
  const local = await readLocal();
  local.whitelist = true;
  if (Array.isArray(body.visible)) local.visible = strList(body.visible);
  if (Array.isArray(body.add)) local.add = addList(body.add);
  if (Array.isArray(body.hidden)) local.hidden = strList(body.hidden);
  if (Array.isArray(body.remove)) local.remove = strList(body.remove);
  // 把新增的自定义模型 id 并入白名单，保证「加了就显示」。
  if (Array.isArray(body.add)) {
    const ids = local.add.map((m) => (typeof m === "string" ? m : m.id));
    local.visible = strList([...local.visible, ...ids]);
  }
  const { wrote } = await commit(ctx, local);
  const state = await snapshot();
  return { ...state, wrote };
}

/** 更新全局设置：预留余量 / 轮换方式。 */
async function applySettings(body) {
  ensurePool();
  if (body.reserve !== undefined) {
    const value = Number(body.reserve);
    if (!Number.isFinite(value) || value < 0) return { ok: false, error: "预留余量必须是非负数字" };
    runtime.reserve = value;
  }
  if (typeof body.rotation === "string" && ["round-robin", "fill-first", "least-used"].includes(body.rotation)) {
    runtime.rotation = body.rotation;
  }
  if (body.autoCheckin !== undefined) runtime.autoCheckin = body.autoCheckin !== false;
  await savePool();
  return await snapshot();
}

/** 管理 Key 池：add / remove / toggle / rename / session / clear-cooldown。 */
async function manageKeys(ctx, body) {
  ensurePool();
  const action = String(body.action || "");
  if (action === "add") {
    return await saveKey(ctx, body.apiKey, body.name, {
      session: body.session,
      desktopToken: body.desktopToken,
      accountId: body.accountId,
    });
  }
  if (action === "remove") {
    const id = String(body.id || "");
    const idx = runtime.keys.findIndex((k) => k.id === id);
    if (idx < 0) return { ok: false, error: "找不到该 Key" };
    runtime.keys.splice(idx, 1);
    delete runtime.state[id];
    pruneState();
    await savePool();
    if (runtime.keys.length > 0) await updateEnvFile(runtime.keys[0].apiKey).catch(() => {});
    return await snapshot();
  }
  if (action === "toggle") {
    const key = findByKey(String(body.id || ""));
    if (!key) return { ok: false, error: "找不到该 Key" };
    key.enabled = body.enabled !== false;
    if (key.enabled) {
      delete stateOf(key.id).cooldownUntil;
      delete stateOf(key.id).exhaustedUntil;
      delete stateOf(key.id).lastError;
    }
    await savePool();
    return await snapshot();
  }
  if (action === "rename") {
    const key = findByKey(String(body.id || ""));
    if (!key) return { ok: false, error: "找不到该 Key" };
    key.name = String(body.name || key.name).slice(0, 80);
    await savePool();
    return await snapshot();
  }
  if (action === "clear-cooldown") {
    const key = findByKey(String(body.id || ""));
    if (!key) return { ok: false, error: "找不到该 Key" };
    const st = stateOf(key.id);
    delete st.cooldownUntil;
    delete st.exhaustedUntil;
    delete st.lastError;
    scheduleStateSave();
    return await snapshot();
  }
  if (action === "session") {
    const key = findByKey(String(body.id || ""));
    if (!key) return { ok: false, error: "找不到该 Key" };
    const session = normalizeSession(body.session);
    if (session) key.session = session;
    else delete key.session;
    if (body.desktopToken !== undefined) {
      if (String(body.desktopToken).trim()) key.desktopToken = String(body.desktopToken).trim();
      else delete key.desktopToken;
    }
    if (body.accountId !== undefined) {
      if (String(body.accountId).trim()) key.accountId = String(body.accountId).trim();
      else delete key.accountId;
    }
    await savePool();
    return await snapshot();
  }
  return { ok: false, error: "未知操作" };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("请求体过大"), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : {};
  } catch {
    throw Object.assign(new Error("请求体不是合法 JSON"), { status: 400 });
  }
}

/** 粗略估算文本的 token 数（偏保守），用于把压缩输入裁到 GLM-5.3-Flash 的上下文内。 */
function estimateTokens(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  let total = 0;
  for (let i = 0; i < text.length; i += 1) {
    total += text.charCodeAt(i) < 128 ? 0.28 : 1;
  }
  return Math.ceil(total);
}

function trimCompactionMessages(options) {
  const messages = Array.isArray(options.messages) ? options.messages : [];
  if (messages.length <= 1) return;
  const budget = 800000;
  const toolsTokens = options.tools === undefined ? 0 : estimateTokens(options.tools);
  let total = estimateTokens(messages) + toolsTokens;
  if (total <= budget) return;
  const head = messages[0] && (messages[0].role === "system" || messages[0].role === "developer") ? messages[0] : null;
  const kept = messages.slice(head ? 1 : 0);
  while (kept.length > 1 && total > budget) {
    total -= estimateTokens(kept.shift());
  }
  while (kept.length > 1 && kept[0] && kept[0].role !== "user") {
    total -= estimateTokens(kept.shift());
  }
  options.messages = head ? [head, ...kept] : kept;
}

let loginProc = null;

function loginPythonCandidates() {
  const candidates = [];
  if (process.env.DSH_SCNET_PYTHON) candidates.push(process.env.DSH_SCNET_PYTHON);
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(HOME, "AppData", "Local");
    candidates.push("python", "python3", "py");
    candidates.push(join(local, "Programs", "Python", "Python311", "python.exe"));
    candidates.push(join(local, "Programs", "Python", "Python313", "python.exe"));
    candidates.push(join(local, "Microsoft", "WindowsApps", "python.exe"));
    try {
      const versions = join(HOME, ".workbuddy", "binaries", "python", "versions");
      for (const ver of readdirSync(versions)) candidates.push(join(versions, ver, "python.exe"));
    } catch {}
  } else {
    candidates.push("python3", "python");
  }
  return [...new Set(candidates.filter(Boolean))];
}

async function findLoginPython() {
  for (const cmd of loginPythonCandidates()) {
    if ((cmd.includes("\\") || cmd.includes("/")) && !existsSync(cmd)) continue;
    try {
      await execFileAsync(cmd, ["-c", "import webview"], { windowsHide: true, timeout: 6000 });
      return cmd;
    } catch {}
  }
  return "";
}

const BROWSER_PROFILE_DIR = join(DSH_DIR, "scnet-browser-profile");

function findBrowser() {
  const local = process.env.LOCALAPPDATA || join(HOME, "AppData", "Local");
  const candidates =
    process.platform === "win32"
      ? [
          process.env.DSH_SCNET_BROWSER,
          join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
          join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
          join(process.env.ProgramFiles || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
          join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
          join(local, "Google", "Chrome", "Application", "chrome.exe"),
        ]
      : process.platform === "darwin"
        ? [
            process.env.DSH_SCNET_BROWSER,
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          ]
        : [process.env.DSH_SCNET_BROWSER, "/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.filter(Boolean).find((p) => existsSync(p)) || "";
}

function freeTcpPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cdpCommand(wsUrl, method, params = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error("CDP 超时"));
    }, 6000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method, params })));
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
        if (msg.id === 1) {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          if (msg.error) reject(new Error(msg.error.message || "CDP 调用失败"));
          else resolve(msg.result || {});
        }
      } catch {}
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("CDP 连接失败"));
    });
  });
}

async function createKeyFromBrowserSession(session) {
  const info = await consoleRequest(session, "GET", "/acx/user/accounts/account-user-info");
  const rows = listOf(info);
  const user = rows[0] || {};
  const result = await consoleRequest(session, "POST", "/acx/llm/api-key/create", {
    createUser: user.userId,
    apiKeyName: `SCNet2API Hub ${new Date().toLocaleString("zh-CN", { hour12: false })}`,
    serviceTypes: ["model"],
    accessibleModelScope: "ALL",
    accountId: user.acctId || user.accountId,
    groupId: user.groupId,
  });
  const apiKey = String(result?.apiKey || result?.key || "");
  if (!apiKey) throw new Error("平台未返回 API Key");
  return {
    apiKey,
    apiKeyId: String(result?.id || ""),
    userName: String(user.userName || "SCNet"),
    displayName: String(user.fullName || user.userName || "SCNet"),
  };
}

async function pollBrowserLogin(port, child) {
  const started = Date.now();
  let finished = false;
  while (!finished && Date.now() - started < 10 * 60 * 1000) {
    await sleep(1200);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) continue;
      const list = await res.json();
      const page = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
      if (!page) continue;
      let cookies = [];
      try {
        const result = await cdpCommand(page.webSocketDebuggerUrl, "Network.getAllCookies");
        cookies = Array.isArray(result.cookies) ? result.cookies : [];
      } catch {
        continue;
      }
      const scnetCookies = cookies.filter((c) => String(c.domain || "").includes("scnet.cn"));
      const cookie = scnetCookies.map((c) => `${c.name}=${c.value}`).join("; ");
      if (!cookie.toLowerCase().includes("token=")) continue;
      const session = { cookie, token: "" };
      const info = await consoleRequest(session, "GET", "/acx/user/accounts/account-user-info");
      if (!listOf(info).length) continue;
      const created = await createKeyFromBrowserSession(session);
      writeFileSync(
        LOGIN_RESULT_PATH,
        JSON.stringify({
          ok: true,
          cookie,
          token: "",
          apiKey: created.apiKey,
          apiKeyId: created.apiKeyId,
          name: created.userName,
          displayName: created.displayName,
        }),
        "utf8",
      );
      finished = true;
      try { child.kill(); } catch {}
      return;
    } catch {}
  }
  if (!finished) {
    try {
      writeFileSync(LOGIN_RESULT_PATH, JSON.stringify({ ok: false, error: "浏览器登录超时或已关闭" }), "utf8");
    } catch {}
    try { child.kill(); } catch {}
  }
}

async function startBrowserLogin() {
  const browser = findBrowser();
  if (!browser) return { ok: false, error: "未找到 Edge / Chrome 浏览器，已尝试回退到内嵌登录窗口" };
  try {
    await mkdir(BROWSER_PROFILE_DIR, { recursive: true });
    const port = await freeTcpPort();
    const child = spawn(
      browser,
      [
        `--remote-debugging-port=${port}`,
        "--remote-allow-origins=*",
        `--user-data-dir=${BROWSER_PROFILE_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
        `${CONSOLE_ORIGIN}/ui/console/index.html#/llm/free-credit`,
      ],
      { windowsHide: false, stdio: "ignore", detached: false },
    );
    loginProc = child;
    child.on("error", (err) => {
      try {
        writeFileSync(LOGIN_RESULT_PATH, JSON.stringify({ ok: false, error: `无法打开浏览器：${String(err?.message || err)}` }), "utf8");
      } catch {}
    });
    pollBrowserLogin(port, child);
    return { ok: true, status: "waiting" };
  } catch (err) {
    return { ok: false, error: `无法打开浏览器：${String(err?.message || err)}` };
  }
}

async function startLoginHelper() {
  try {
    unlinkSync(LOGIN_RESULT_PATH);
  } catch {}
  const browserResult = await startBrowserLogin();
  if (browserResult.ok) return browserResult;
  const bundled = join(LIB_DIR, process.platform === "win32" ? "scnet-login-helper.exe" : "scnet-login-helper");
  let command = bundled;
  let args = [LOGIN_RESULT_PATH];
  if (!existsSync(bundled)) {
    const python = await findLoginPython();
    if (!python) {
      try {
        writeFileSync(
          LOGIN_RESULT_PATH,
          JSON.stringify({ ok: false, error: "未找到登录组件。请安装 pywebview 或设置 DSH_SCNET_PYTHON" }),
          "utf8",
        );
      } catch {}
      return { ok: true, status: "waiting" };
    }
    command = python;
    args = [join(LIB_DIR, "scnet_login_helper.py"), LOGIN_RESULT_PATH];
  }
  try {
    const child = spawn(command, args, { windowsHide: true, stdio: "ignore" });
    loginProc = child;
    child.on("error", (err) => {
      try {
        writeFileSync(LOGIN_RESULT_PATH, JSON.stringify({ ok: false, error: `无法启动登录窗口：${String(err?.message || err)}` }), "utf8");
      } catch {}
    });
    return { ok: true, status: "waiting" };
  } catch (err) {
    return { ok: false, error: `无法启动登录窗口：${String(err?.message || err)}` };
  }
}

async function pollLoginResult(ctx) {
  if (!existsSync(LOGIN_RESULT_PATH)) return { ok: true, status: "waiting" };
  let result;
  try {
    result = JSON.parse(readFileSync(LOGIN_RESULT_PATH, "utf8"));
  } catch {
    return { ok: true, status: "waiting" };
  }
  try {
    unlinkSync(LOGIN_RESULT_PATH);
  } catch {}
  if (!result || !result.ok) {
    return { ok: false, status: "done", error: result?.error || "登录失败" };
  }
  const saved = await saveKey(ctx, result.apiKey, result.displayName || result.name || "SCNet", {
    session: { cookie: result.cookie, token: result.token || "" },
  });
  if (!saved || saved.ok === false) {
    return { ok: false, status: "done", error: saved?.error || "登录成功但保存账号失败" };
  }
  return { ok: true, status: "done", message: "登录成功，账号已添加", state: saved };
}

/** /api/dsh-scnet/* 路由入口。 */
function createApi(ctx) {
  return async function handler(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const at = url.pathname.indexOf(API_PREFIX);
    const routePath = (at >= 0 ? url.pathname.slice(at + API_PREFIX.length) : url.pathname).replace(/\/+$/, "") || "/";
    const method = String(req.method ?? "GET").toUpperCase();
    const send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(payload));
    };
    try {
      if (method === "GET" && routePath === "/state") return send(200, await snapshot());
      if (method === "POST" && routePath === "/pull") {
        const body = await readBody(req);
        const result = await pull(ctx, body.key ? String(body.key) : "");
        return send(result.ok ? 200 : 400, result);
      }
      if (method === "POST" && routePath === "/key") {
        const body = await readBody(req);
        const result = await saveKey(ctx, body.apiKey, body.name, {
          session: body.session,
          desktopToken: body.desktopToken,
          accountId: body.accountId,
        });
        return send(result.ok ? 200 : 400, result);
      }
      if (method === "POST" && routePath === "/config") {
        const body = await readBody(req);
        return send(200, await applyConfig(ctx, body));
      }
      if (method === "POST" && routePath === "/keys") {
        const body = await readBody(req);
        const result = await manageKeys(ctx, body);
        return send(result.ok === false ? 400 : 200, result);
      }
      if (method === "POST" && routePath === "/balance") {
        const body = await readBody(req);
        await refreshBalances(body.id ? String(body.id) : "");
        return send(200, await snapshot());
      }
      if (method === "POST" && routePath === "/checkin") {
        const body = await readBody(req);
        const result = await checkinNow(body.id ? String(body.id) : "", body.force === true);
        return send(200, result);
      }
      if (method === "POST" && routePath === "/settings") {
        const body = await readBody(req);
        const result = await applySettings(body);
        return send(result.ok === false ? 400 : 200, result);
      }
      if (method === "GET" && routePath === "/update") {
        return send(200, await checkPluginUpdate());
      }
      if (method === "POST" && routePath === "/update") {
        const body = await readBody(req);
        const result = await installPluginUpdate(body.force === true);
        if (result.updated) result.reload = schedulePluginReload(ctx);
        return send(200, result);
      }
      if (method === "POST" && routePath === "/login/start") {
        const result = await startLoginHelper();
        return send(result.ok === false ? 500 : 200, result);
      }
      if (method === "GET" && routePath === "/login/status") {
        return send(200, await pollLoginResult(ctx));
      }
      if (method === "POST" && routePath === "/ping") {
        // 浏览器半自检心跳：写 ~/.dsh/scnet-client-ping.json，用于确认设置页面板代码已加载。
        await writeFile(
          join(DSH_DIR, "scnet-client-ping.json"),
          JSON.stringify({ at: Date.now(), atText: new Date().toISOString(), userAgent: String(req.headers?.["user-agent"] || "") }, null, 1),
        ).catch(() => {});
        return send(200, { ok: true });
      }
      return send(404, { ok: false, error: "未知接口" });
    } catch (err) {
      return send(err?.status || 500, { ok: false, error: String(err?.message || err) });
    }
  };
}

export function apply(ctx) {
  loadPoolSync();
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const local = await readLocal();
      const remote = await remoteModels();
      local.remote = remote;
      if (remote.length > 0) local.at = Date.now();
      const { wrote, shown } = await commit(ctx, local);
      if (wrote) {
        ctx.logger?.info?.(
          `[${PLUGIN}] provider「${PROVIDER}」已就绪：显示 ${shown.length} 个模型（平台在线 ${remote.length}）`,
        );
      } else {
        ctx.logger?.warn?.(`[${PLUGIN}] provider「${PROVIDER}」未能写入：llm-pi-ai 设置文档尚未就绪`);
      }
    } finally {
      running = false;
    }
  };

  ctx.effect?.(async () => {
    await run();
  });
  const startRenewTimer = () => {
    const timer = setInterval(() => {
      void renewSessions(ctx);
    }, RENEW_INTERVAL_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  };
  if (typeof ctx.effect === "function") ctx.effect(startRenewTimer);
  else startRenewTimer();
  const startCheckinTimer = () => {
    const first = setTimeout(() => {
      void checkinDue(ctx);
    }, 5000);
    first.unref?.();
    const timer = setInterval(() => {
      void checkinDue(ctx);
    }, CHECKIN_INTERVAL_MS);
    timer.unref?.();
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  };
  if (typeof ctx.effect === "function") ctx.effect(startCheckinTimer);
  else startCheckinTimer();
  ctx.on?.("settings/document-updated", (ns) => {
    if (ns === NS) void run();
  });
  ctx.on?.("llm/adapters-updated", () => {
    void run();
  });

  // 多 Key 轮换：逐请求替换 Authorization（pi-ai 的默认头会被自定义头覆盖）。
  ctx.on?.("llm-pi-ai/request-headers", (request, headers, next) => {
    if (request && request.provider === PROVIDER) {
      const store = als.getStore();
      const entry = (store && store.entry) || selectKey();
      if (entry && entry.apiKey) {
        headers.set("authorization", `Bearer ${entry.apiKey}`);
        recordUse(entry);
      } else if (!store && runtime.keys.length > 0) {
        throw new Error(
          runtime.reserve > 0
            ? `所有 API Key 均低于预留余量（${runtime.reserve}）或已停用`
            : "没有可用的 API Key（均已停用）",
        );
      }
    }
    return next();
  });

  // 失败感知：认证/余额/限流失败时冷却该 Key，并在尚未输出内容时自动换 Key 重试。
  ctx.on?.("llm/stream", (options, next) => {
    if (!options || options.provider !== PROVIDER) return next();
    if (options.purpose === "compaction") {
      options.model = "GLM-5.3-Flash";
      if (options.maxTokens === undefined || options.maxTokens > 131072) options.maxTokens = 131072;
      trimCompactionMessages(options);
    }
    return wrapStream(next);
  });

  // 设置页「模型」面板的数据接口（webServer 缺失时静默跳过，不影响模型同步）。
  ctx.inject?.(['webServer'], (scoped) => {
    const server = scoped.webServer;
    if (!server || typeof server.register !== "function") return;
    scoped.effect(
      () => server.register({ kind: "prefix", path: API_PREFIX, auth: "required", handler: createApi(ctx) }),
      "dsh-scnet: api routes",
    );
  });
}
