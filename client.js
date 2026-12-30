/**
 * dsh-scnet-gateway — 浏览器半（设置页「模型」面板里的管理区）。
 *
 * 通过 settings.models.footer 列表插槽，把「计算服务·模型管理」面板挂到
 * 设置 → 模型 页面的底部（providers 列表与添加按钮之后）：
 *   1) 拉取模型：POST /api/dsh-scnet/pull，向平台重新取清单并刷新 provider；
 *   2) 增加 / 删除显示模型：POST /api/dsh-scnet/config，改 visible 白名单；
 *   3) 输入 API Key：POST /api/dsh-scnet/key，校验后落盘并写入 .env。
 *
 * 数据走插件自己的同源 /api/dsh-scnet/* 路由（host 半 lib/index.js 注册），
 * 不依赖 dsh 内部的 remote 契约，跨版本稳定。
 */
window.__ModuleLoader__.load({
  id: 'dsh-scnet-gateway',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { createElement: h, Fragment, useState, useEffect, useCallback, useRef } = React

    const NS = 'settings.scnet'
    const inject = ['slots', 'locale']
    const API = '/api/dsh-scnet'

    const ZH = {
      title: '曙光模型管理',
      desc: '从超算互联网拉取模型清单，勾选要显示的模型，或填写自己的 API Key。',
      keyLabel: 'API Key',
      keyPlaceholder: '粘贴 API Key（sk-…）',
      keySourceUi: '已保存（界面填写）：',
      keySourceEnv: '来自环境变量：',
      keySourceNone: '尚未配置 API Key',
      keySave: '保存并验证',
      keySaving: '验证中…',
      keyOk: 'API Key 已保存并生效',
      pull: '拉取模型',
      pulling: '拉取中…',
      online: '平台在线 {n} 个模型',
      shownTitle: '已显示的模型（{n}）',
      shownEmpty: '还没有显示任何模型：从下面的可选列表里点「添加」。',
      moreTitle: '更多可选模型（{n}）',
      moreEmpty: '没有更多可选模型，可在下方手动添加。',
      add: '添加',
      remove: '删除',
      addTitle: '手动添加模型',
      addPlaceholder: '模型 ID（如 DeepSeek-V4.1-Flash）',
      addBtn: '添加模型',
      addHint: 'ID 需与平台 /models 返回的 id 一致；手动添加的模型会立即显示。',
      loading: '加载中…',
      error: '出错：{msg}',
      retry: '重试',
      meta: '上下文 {ctx} · 输出 {out}',
      vision: '支持图片',
      custom: '手动添加',
      remote: '平台',
      pulled: '已拉取：平台在线 {n} 个模型',
      removed: '已删除：{id}',
      added: '已添加：{id}',
      needId: '请先填写模型 ID',
      dupId: '该模型已在显示列表中',
      busy: '处理中…',
      keysTitle: 'API Key 池（多 Key 轮换，{n} 个）',
      keysEmpty: '还没有配置 Key，可在上方粘贴一个。',
      keyEnable: '启用',
      keyDisable: '停用',
      keyDelete: '删除',
      keyDeleteConfirm: '确定删除这个 Key 吗？',
      keyStatusOk: '正常',
      keyStatusDisabled: '已停用',
      keyStatusCooldown: '冷却中',
      keyStatusExhausted: '额度用尽',
      keyStatusReserved: '低于预留余量',
      keyRequests: '已请求 {n} 次',
      keyBalanceUnknown: '余量未知（无平台会话）',
      keyBalanceError: '查询失败：{msg}',
      keyBalanceLocal: '本机会话',
      keyBalanceSession: '平台会话',
      keyBalanceFetch: '查询余量',
      keyBalanceFetching: '查询中…',
      keyBalanceDone: '余量已更新',
      reserveLabel: '预留余量',
      rotationLabel: '轮换方式',
      rotationRR: '轮转',
      rotationFF: '顺序（用尽再换）',
      rotationLU: '最少使用',
      reserveSave: '保存设置',
      reserveSaved: '设置已保存',
      reserveHint: '免费额度（Tokens）低于预留值的 Key 会跳过（0 = 不限制）。例如 5000000 = 预留 5M Tokens。',
      freeCredit: '免费额度',
      checkinAuto: '每日自动领取',
      checkinNow: '立即领取',
      checkinBusy: '领取中…',
      checkinClaimed: '今日已领取',
      checkinSuccess: '领取成功',
      checkinFailed: '领取失败',
      checkinHint: '每日自动领取「每日免费领 3000 万 Tokens」（SCNet-Max，领取后 7 天内有效）；需要平台会话。',
      accountsTitle: '账号',
      accountAdd: '添加账号',
      accountAdded: '账号已添加',
      accountName: '名称（可选）',
      accountNamePlaceholder: '例如：主账号',
      accountKey: 'API Key',
      accountCookie: '平台会话 Cookie（可选，用于查询免费额度）',
      accountLoginWaiting: '请在打开的 SCNet 登录窗口中完成登录，成功后会自动添加账号…',
      accountLoginDone: '登录成功，账号已添加',
      accountLoginFailed: '登录失败：{msg}',
      sessionBoundTag: '已绑定会话',
      sessionAutoTag: '自动识别会话',
      freeQuotaTotal: '免费额度合计',
      rotationCardTitle: '轮换与预留',
      modelsTitle: '模型管理',
      modelsOnline: '平台在线 {n} 个模型',
      keySessionBind: '绑定会话',
      keySessionEdit: '修改会话',
      keySessionSave: '保存会话',
      keySessionCancel: '取消',
      keySessionClear: '解绑会话',
      keySessionPlaceholder: '粘贴控制台 Cookie（登录 scnet.cn 后打开 #/llm/free-credit，按 F12 → 网络 → 刷新 → 点任意 acx 请求 → 复制请求头里的 Cookie）',
      keySessionTokenPlaceholder: 'Token（可选，通常不需要）',
      keySessionSaved: '平台会话已保存，可点击「查询余量」',
      keySessionCleared: '平台会话已解绑',
      keySessionHint: '查询免费额度需要平台会话（Cookie）。本机计算服务客户端已登录且 Key 属于同一账号时会自动识别，无需绑定。',
      creditsUnit: 'Credits',
      yuanUnit: '¥',
      updateTitle: '插件更新',
      updateCurrent: '当前版本',
      updateLatest: '最新版本',
      updateCheck: '检查更新',
      updateChecking: '检查中…',
      updateNow: '立即更新',
      updateUpdating: '更新中…',
      updateNone: '已是最新版本',
      updateAvailable: '发现新版本 v{version}',
      updateDone: '已更新到 v{version}，正在热加载…',
      updateHint: '直接从 GitHub 拉取最新安装包并覆盖当前插件，更新完成后会自动尝试热加载。',
      updateError: '更新失败：{msg}',
    }

    const EN = {
      title: 'Sugon Model Management',
      desc: 'Pull the model list from the SCNet platform, choose which models to show, and set your API key.',
      keyLabel: 'API Key',
      keyPlaceholder: 'Paste API key (sk-…)',
      keySourceUi: 'Saved (entered here): ',
      keySourceEnv: 'From environment: ',
      keySourceNone: 'No API key configured yet',
      keySave: 'Save & verify',
      keySaving: 'Verifying…',
      keyOk: 'API key saved and active',
      pull: 'Pull models',
      pulling: 'Pulling…',
      online: '{n} models online',
      shownTitle: 'Shown models ({n})',
      shownEmpty: 'No model is shown yet — click "Add" in the list below.',
      moreTitle: 'More available models ({n})',
      moreEmpty: 'No more available models. Add one manually below.',
      add: 'Add',
      remove: 'Remove',
      addTitle: 'Add a model manually',
      addPlaceholder: 'Model ID (e.g. DeepSeek-V4.1-Flash)',
      addBtn: 'Add model',
      addHint: 'The ID must match the id returned by the platform /models; a manual model shows immediately.',
      loading: 'Loading…',
      error: 'Error: {msg}',
      retry: 'Retry',
      meta: 'Context {ctx} · Output {out}',
      vision: 'Image input',
      custom: 'Manual',
      remote: 'Platform',
      pulled: 'Pulled: {n} models online',
      removed: 'Removed: {id}',
      added: 'Added: {id}',
      needId: 'Enter a model ID first',
      dupId: 'That model is already shown',
      busy: 'Working…',
      keysTitle: 'API key pool ({n} keys, rotated)',
      keysEmpty: 'No API key yet — paste one above.',
      keyEnable: 'Enable',
      keyDisable: 'Disable',
      keyDelete: 'Delete',
      keyDeleteConfirm: 'Delete this key?',
      keyStatusOk: 'Active',
      keyStatusDisabled: 'Disabled',
      keyStatusCooldown: 'Cooling down',
      keyStatusExhausted: 'Out of quota',
      keyStatusReserved: 'Below reserve',
      keyRequests: '{n} requests',
      keyBalanceUnknown: 'Balance unknown (no session)',
      keyBalanceError: 'Check failed: {msg}',
      keyBalanceLocal: 'Local session',
      keyBalanceSession: 'Platform session',
      keyBalanceFetch: 'Refresh balance',
      keyBalanceFetching: 'Fetching…',
      keyBalanceDone: 'Balances updated',
      reserveLabel: 'Reserve balance',
      rotationLabel: 'Rotation',
      rotationRR: 'Round-robin',
      rotationFF: 'Fill first',
      rotationLU: 'Least used',
      reserveSave: 'Save settings',
      reserveSaved: 'Settings saved',
      reserveHint: 'Keys whose free quota (tokens) is at or below the reserve are skipped (0 = off). Example: 5000000 reserves 5M tokens.',
      freeCredit: 'Free quota',
      checkinAuto: 'Daily auto-claim',
      checkinNow: 'Claim now',
      checkinBusy: 'Claiming…',
      checkinClaimed: 'Claimed today',
      checkinSuccess: 'Claimed',
      checkinFailed: 'Claim failed',
      checkinHint: 'Auto-claims "30M Tokens daily" (SCNet-Max, valid 7 days); requires a platform session.',
      accountsTitle: 'Accounts',
      accountAdd: 'Add account',
      accountAdded: 'Account added',
      accountName: 'Name (optional)',
      accountNamePlaceholder: 'e.g. Main account',
      accountKey: 'API Key',
      accountCookie: 'Platform Cookie (optional, for free quota)',
      accountLoginWaiting: 'Complete the sign-in in the SCNet login window; the account will be added automatically…',
      accountLoginDone: 'Signed in and account added',
      accountLoginFailed: 'Sign-in failed: {msg}',
      sessionBoundTag: 'Session bound',
      sessionAutoTag: 'Session auto-detected',
      freeQuotaTotal: 'Total free quota',
      rotationCardTitle: 'Rotation & reserve',
      modelsTitle: 'Models',
      modelsOnline: '{n} models online',
      keySessionBind: 'Bind session',
      keySessionEdit: 'Edit session',
      keySessionSave: 'Save session',
      keySessionCancel: 'Cancel',
      keySessionClear: 'Unbind',
      keySessionPlaceholder: 'Paste the console Cookie (sign in at scnet.cn, open #/llm/free-credit, F12 → Network → refresh → pick an acx request → copy its Cookie header)',
      keySessionTokenPlaceholder: 'Token (optional, usually not needed)',
      keySessionSaved: 'Platform session saved; click "Refresh balance"',
      keySessionCleared: 'Platform session removed',
      keySessionHint: 'Free-quota lookup needs a platform session (Cookie). It is auto-detected when the local SCNet client is signed in and the key belongs to that account.',
      creditsUnit: 'Credits',
      yuanUnit: '¥',
      updateTitle: 'Plugin update',
      updateCurrent: 'Current version',
      updateLatest: 'Latest version',
      updateCheck: 'Check for updates',
      updateChecking: 'Checking…',
      updateNow: 'Update now',
      updateUpdating: 'Updating…',
      updateNone: 'Already up to date',
      updateAvailable: 'New version v{version} available',
      updateDone: 'Updated to v{version}, hot-reloading…',
      updateHint: 'Fetches the latest package from GitHub, replaces the plugin files, and tries to hot-reload automatically.',
      updateError: 'Update failed: {msg}',
    }

    const DICT = { zh: ZH, en: EN, ja: EN, es: EN, fr: EN, de: EN, ru: EN, pt: EN }

    const CSS = `
.scn_panel{margin-top:20px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:16px 18px 18px;display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);box-sizing:border-box}
.scn_head{display:flex;flex-direction:column;gap:4px}
.scn_title{font-size:15px;font-weight:600;margin:0}
.scn_desc{font-size:12px;color:var(--dsw-alias-label-tertiary);margin:0}
.scn_row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.scn_label{font-size:12px;color:var(--dsw-alias-label-secondary);min-width:56px}
.scn_input{flex:1;min-width:220px;height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;outline:none;box-sizing:border-box}
.scn_input:focus{border-color:var(--dsw-alias-state-business-primary)}
.scn_btn{height:32px;padding:0 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;cursor:pointer;white-space:nowrap}
.scn_btn:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary)}
.scn_btn:disabled{opacity:.5;cursor:not-allowed}
.scn_primary{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:#fff}
.scn_danger{color:var(--dsw-alias-state-error-primary)}
.scn_hint{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.scn_err{font-size:12px;color:var(--dsw-alias-state-error-primary);word-break:break-word}
.scn_ok{font-size:12px;color:var(--dsw-alias-state-success-primary)}
.scn_list{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.scn_item{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
.scn_textarea{height:auto;min-height:72px;padding:8px 10px;resize:vertical;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;line-height:1.45}
.scn_sessionBox{width:100%;display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px dashed var(--dsw-alias-border-l1)}
.scn_card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-2);padding:14px 16px;display:flex;flex-direction:column;gap:12px}
.scn_cardHead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.scn_cardTitle{font-size:14px;font-weight:600;margin:0}
.scn_toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.scn_acctList{display:flex;flex-direction:column;gap:8px}
.scn_acct{display:flex;flex-direction:column;gap:6px;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.scn_acctTop{display:flex;align-items:flex-start;gap:10px}
.scn_avatar{width:34px;height:34px;border-radius:9px;background:var(--dsw-alias-state-business-primary);color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:600;flex:none}
.scn_acctMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.scn_acctTitle{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.scn_acctName{font-size:13px;font-weight:600}
.scn_acctKey{font-size:11px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,Consolas,monospace}
.scn_acctMeta{font-size:12px;color:var(--dsw-alias-label-secondary)}
.scn_acctDetails{display:flex;flex-direction:column;gap:2px;padding-left:44px}
.scn_pill{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.scn_pillOk{color:var(--dsw-alias-state-success-primary);border-color:currentColor}
.scn_pillWarn{color:var(--dsw-alias-state-error-primary);border-color:currentColor}
.scn_addForm{display:flex;flex-direction:column;gap:10px;padding:12px;border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.scn_field{display:flex;flex-direction:column;gap:4px}
.scn_fieldLabel{font-size:12px;color:var(--dsw-alias-label-secondary)}
.scn_grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.scn_summary{font-size:12px;color:var(--dsw-alias-label-secondary)}
@media (max-width:640px){.scn_grid2{grid-template-columns:1fr}}
.scn_itemMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.scn_itemName{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.scn_itemId{font-size:12px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.scn_meta{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.scn_tag{font-size:11px;padding:1px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);margin-left:6px;font-weight:400}
.scn_groupTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:2px 0 0}
`

    const fill = (text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && params[k] !== undefined ? String(params[k]) : m))

    const kilo = (n) => {
      const v = Number(n) || 0
      if (v >= 1048576) return `${Math.round(v / 1048576)}M`
      if (v >= 1024) return `${Math.round(v / 1024)}K`
      return String(v)
    }

    async function api(path, options) {
      const res = await fetch(`${API}${path}`, {
        method: 'GET',
        ...options,
        headers: { 'content-type': 'application/json', ...((options && options.headers) || {}) },
      })
      const text = await res.text()
      let data
      try {
        data = text === '' ? {} : JSON.parse(text)
      } catch {
        data = { ok: false, error: text.slice(0, 200) }
      }
      if (!res.ok || data.ok === false) {
        const error = new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`)
        error.payload = data
        throw error
      }
      return data
    }

    function ModelRow({ t, model, actionLabel, onAction, busy, danger }) {
      return h(
        'li',
        { className: 'scn_item' },
        h(
          'span',
          { className: 'scn_itemMain' },
          h(
            'span',
            { className: 'scn_itemName' },
            model.name || model.id,
            model.custom ? h('span', { className: 'scn_tag' }, t('custom')) : null,
          ),
          h('span', { className: 'scn_itemId' }, model.id),
          h(
            'span',
            { className: 'scn_meta' },
            `${fill(t('meta'), { ctx: kilo(model.contextWindow), out: kilo(model.maxTokens) })}${Array.isArray(model.input) && model.input.includes('image') ? ` · ${t('vision')}` : ''}`,
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            className: `scn_btn${danger ? ' scn_danger' : ''}`,
            disabled: busy,
            onClick: onAction,
          },
          actionLabel,
        ),
      )
    }

    function ScnetPanel({ t }) {
      const [state, setState] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState('')
      const [addDraft, setAddDraft] = useState('')
      const [reserveDraft, setReserveDraft] = useState('0')
      const [rotationDraft, setRotationDraft] = useState('round-robin')
      const [sessionFor, setSessionFor] = useState('')
      const [sessionDraft, setSessionDraft] = useState('')
      const [tokenDraft, setTokenDraft] = useState('')
      const [showAdd, setShowAdd] = useState(false)
      const [loginWaiting, setLoginWaiting] = useState(false)
      const [addName, setAddName] = useState('')
      const [addKey, setAddKey] = useState('')
      const [addCookie, setAddCookie] = useState('')
      const [updateInfo, setUpdateInfo] = useState(null)
      const [updateBusy, setUpdateBusy] = useState('')
      const alive = useRef(true)
      const loginTimer = useRef(null)

      const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          const s = await api('/state')
          if (alive.current) setState(s)
        } catch (e) {
          if (alive.current) setError(String((e && e.message) || e))
        } finally {
          if (alive.current) setLoading(false)
        }
      }, [])

      useEffect(() => {
        alive.current = true
        load()
        return () => {
          alive.current = false
          if (loginTimer.current) {
            clearInterval(loginTimer.current)
            loginTimer.current = null
          }
        }
      }, [load])

      useEffect(() => {
        if (!state) return
        setReserveDraft(String(state.reserve ?? 0))
        setRotationDraft(state.rotation || 'round-robin')
      }, [state && state.reserve, state && state.rotation])

      const run = useCallback(async (kind, fn) => {
        setBusy(kind)
        setError('')
        setNotice('')
        try {
          const s = await fn()
          if (alive.current && s) setState(s)
          return s
        } catch (e) {
          if (alive.current) setError(String((e && e.message) || e))
          return null
        } finally {
          if (alive.current) setBusy('')
        }
      }, [])

      const postConfig = (body) => api('/config', { method: 'POST', body: JSON.stringify(body) })
      const postKeys = (body) => api('/keys', { method: 'POST', body: JSON.stringify(body) })

      const onPull = () =>
        run('pull', async () => {
          const s = await api('/pull', { method: 'POST', body: '{}' })
          setNotice(fill(t('pulled'), { n: s.pulled ?? s.online ?? 0 }))
          return s
        })

      const onAddAccount = () =>
        run('key', async () => {
          const session = addCookie.trim() ? { cookie: addCookie.trim() } : undefined
          const s = await api('/key', {
            method: 'POST',
            body: JSON.stringify({ apiKey: addKey, name: addName, session }),
          })
          setAddName('')
          setAddKey('')
          setAddCookie('')
          setShowAdd(false)
          setNotice(s.warning ? `${t('accountAdded')}（${s.warning}）` : t('accountAdded'))
          return s
        })

      const onStartLogin = () => {
        setError('')
        setNotice(t('accountLoginWaiting'))
        setBusy('login')
        api('/login/start', { method: 'POST', body: '{}' })
          .then(() => {
            if (alive.current) setLoginWaiting(true)
            if (loginTimer.current) clearInterval(loginTimer.current)
            loginTimer.current = setInterval(async () => {
              try {
                const r = await api('/login/status')
                if (r.status === 'waiting') return
                if (loginTimer.current) {
                  clearInterval(loginTimer.current)
                  loginTimer.current = null
                }
                if (!alive.current) return
                setLoginWaiting(false)
                setBusy('')
                if (r.ok) {
                  if (r.state) setState(r.state)
                  setNotice(t('accountLoginDone'))
                } else {
                  setNotice('')
                  setError(fill(t('accountLoginFailed'), { msg: r.error || '' }))
                }
              } catch (e) {
                if (loginTimer.current) {
                  clearInterval(loginTimer.current)
                  loginTimer.current = null
                }
                if (alive.current) {
                  setLoginWaiting(false)
                  setBusy('')
                  setNotice('')
                  setError(String((e && e.message) || e))
                }
              }
            }, 1000)
          })
          .catch((e) => {
            if (!alive.current) return
            setBusy('')
            setNotice('')
            setError(String((e && e.message) || e))
          })
      }

      const onToggleKey = (k) =>
        run('keys', async () => await postKeys({ action: 'toggle', id: k.id, enabled: !k.enabled }))

      const onDeleteKey = (k) => {
        if (typeof window !== 'undefined' && window.confirm && !window.confirm(t('keyDeleteConfirm'))) return
        return run('keys', async () => await postKeys({ action: 'remove', id: k.id }))
      }

      const onSaveSession = (k) =>
        run('session', async () => {
          const s = await postKeys({
            action: 'session',
            id: k.id,
            session: { cookie: sessionDraft.trim(), token: tokenDraft.trim() },
          })
          setSessionFor('')
          setSessionDraft('')
          setTokenDraft('')
          setNotice(t('keySessionSaved'))
          return s
        })

      const onFetchBalance = () =>
        run('balance', async () => {
          const s = await api('/balance', { method: 'POST', body: '{}' })
          setNotice(t('keyBalanceDone'))
          return s
        })

      const onCheckin = () =>
        run('checkin', async () => await api('/checkin', { method: 'POST', body: '{}' }))

      const onCheckUpdate = async () => {
        setUpdateBusy('check')
        setError('')
        setNotice('')
        try {
          const res = await api('/update')
          if (!alive.current) return
          setUpdateInfo(res)
          setNotice(res.updateAvailable ? fill(t('updateAvailable'), { version: res.latest }) : t('updateNone'))
        } catch (e) {
          if (alive.current) setError(fill(t('updateError'), { msg: String((e && e.message) || e) }))
        } finally {
          if (alive.current) setUpdateBusy('')
        }
      }

      const onUpdatePlugin = async () => {
        setUpdateBusy('update')
        setError('')
        setNotice('')
        try {
          const res = await api('/update', { method: 'POST', body: JSON.stringify({ force: true }) })
          if (!alive.current) return
          setUpdateInfo(res)
          setNotice(fill(t('updateDone'), { version: res.current || res.latest || '' }))
        } catch (e) {
          if (alive.current) setError(fill(t('updateError'), { msg: String((e && e.message) || e) }))
        } finally {
          if (alive.current) setUpdateBusy('')
        }
      }

      const onToggleAutoCheckin = (checked) =>
        run('settings', async () =>
          await api('/settings', { method: 'POST', body: JSON.stringify({ autoCheckin: checked }) }),
        )

      const onSavePoolSettings = () =>
        run('settings', async () => {
          const s = await api('/settings', {
            method: 'POST',
            body: JSON.stringify({ reserve: Number(reserveDraft), rotation: rotationDraft }),
          })
          setNotice(t('reserveSaved'))
          return s
        })

      const onAdd = (id) => {
        const visible = ((state && state.visible) || []).slice()
        if (!visible.includes(id)) visible.push(id)
        return run('config', async () => {
          const s = await postConfig({ visible })
          setNotice(fill(t('added'), { id }))
          return s
        })
      }

      const onRemove = (id) => {
        const visible = ((state && state.visible) || []).filter(x => x !== id)
        return run('config', async () => {
          const s = await postConfig({ visible })
          setNotice(fill(t('removed'), { id }))
          return s
        })
      }

      const onAddManual = () => {
        const id = addDraft.trim()
        if (!id) {
          setError(t('needId'))
          return
        }
        if (state && state.catalog && state.catalog.some(m => m.id === id && m.visible)) {
          setError(t('dupId'))
          return
        }
        const visible = ((state && state.visible) || []).slice()
        if (!visible.includes(id)) visible.push(id)
        const add = ((state && state.add) || [])
          .map(m => (typeof m === 'string' ? m : m && m.id))
          .filter(Boolean)
        if (!add.includes(id)) add.push(id)
        return run('config', async () => {
          const s = await postConfig({ visible, add })
          setAddDraft('')
          setNotice(fill(t('added'), { id }))
          return s
        })
      }

      if (loading && !state) {
        return h('div', { className: 'scn_panel' }, h('p', { className: 'scn_hint' }, t('loading')))
      }

      const visible = (state && state.visible) || []
      const catalog = (state && state.catalog) || []
      const shown = catalog.filter(m => m.visible)
      const more = catalog.filter(m => !m.visible)
      const keys = (state && state.keys) || []
      const statusText = (k) =>
        ({
          ok: t('keyStatusOk'),
          disabled: t('keyStatusDisabled'),
          cooldown: t('keyStatusCooldown'),
          exhausted: t('keyStatusExhausted'),
          reserved: t('keyStatusReserved'),
        })[k.status] || k.status || ''
      const fmtTokens = (n) => {
        const v = Number(n) || 0
        if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`
        if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`
        if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`
        return String(v)
      }
      const balanceText = (k) => {
        const b = k.balance
        if (!b) return t('keyBalanceUnknown')
        if (!b.ok) return fill(t('keyBalanceError'), { msg: b.error || '' })
        if (b.unit === 'tokens') return `${t('freeCredit')} ${fmtTokens(b.remain)} / ${fmtTokens(b.total)}`
        if (b.unit === 'credits') return `${b.remain} ${t('creditsUnit')}`
        return `${t('yuanUnit')}${Number(b.remain || 0).toFixed(2)}`
      }
      const recordsText = (k) => {
        const b = k.balance
        if (!b || !b.ok || !Array.isArray(b.records) || b.records.length === 0) return ''
        return b.records
          .filter(r => !r.status || r.status === 'enable')
          .map(r => `${r.model} ${fmtTokens(r.remain)}/${fmtTokens(r.total)}${r.expireTime ? ` (${String(r.expireTime).slice(0, 10)})` : ''}`)
          .join(' · ')
      }
      const todayKey = () => {
        try {
          return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
        } catch {
          return new Date().toISOString().slice(0, 10)
        }
      }
      const checkinText = (k) => {
        const c = k.checkin
        if (!c || c.day !== todayKey()) return ''
        if (c.ok) return `✓ ${c.message || (c.status === 'claimed' ? t('checkinSuccess') : t('checkinClaimed'))}`
        return `${t('checkinFailed')}: ${c.message || ''}`
      }
      const okKeys = keys.filter(k => k.balance && k.balance.ok)
      const totalRemain = okKeys.reduce((sum, k) => sum + (Number(k.balance.remain) || 0), 0)
      const totalQuota = okKeys.reduce((sum, k) => sum + (Number(k.balance.total) || 0), 0)

      const sessionEditor = (k) =>
        h(
          'div',
          { className: 'scn_sessionBox' },
          h('textarea', {
            className: 'scn_input scn_textarea',
            rows: 3,
            spellCheck: false,
            placeholder: t('keySessionPlaceholder'),
            value: sessionDraft,
            disabled: busy !== '',
            onChange: e => setSessionDraft(e.target.value),
          }),
          h('input', {
            className: 'scn_input',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            placeholder: t('keySessionTokenPlaceholder'),
            value: tokenDraft,
            disabled: busy !== '',
            onChange: e => setTokenDraft(e.target.value),
          }),
          h(
            'div',
            { className: 'scn_row' },
            h(
              'button',
              {
                type: 'button',
                className: 'scn_btn scn_primary',
                disabled: busy !== '' || sessionDraft.trim() === '',
                onClick: () => onSaveSession(k),
              },
              t('keySessionSave'),
            ),
            h(
              'button',
              { type: 'button', className: 'scn_btn', disabled: busy !== '', onClick: () => setSessionFor('') },
              t('keySessionCancel'),
            ),
          ),
        )

      return h(
        'section',
        { className: 'scn_panel', 'aria-label': t('title') },
        h(
          'div',
          { className: 'scn_head' },
          h('h3', { className: 'scn_title' }, t('title')),
          h('p', { className: 'scn_desc' }, t('desc')),
        ),

        // 插件更新
        h(
          'div',
          { className: 'scn_card' },
          h(
            'div',
            { className: 'scn_cardHead' },
            h('h4', { className: 'scn_cardTitle' }, t('updateTitle')),
            h(
              'div',
              { className: 'scn_toolbar' },
              h(
                'button',
                { type: 'button', className: 'scn_btn', disabled: updateBusy !== '', onClick: onCheckUpdate },
                updateBusy === 'check' ? t('updateChecking') : t('updateCheck'),
              ),
              updateInfo && updateInfo.updateAvailable
                ? h(
                    'button',
                    { type: 'button', className: 'scn_btn scn_primary', disabled: updateBusy !== '', onClick: onUpdatePlugin },
                    updateBusy === 'update' ? t('updateUpdating') : t('updateNow'),
                  )
                : null,
            ),
          ),
          h(
            'p',
            { className: 'scn_hint', style: { margin: 0 } },
            `${t('updateCurrent')}: v${(state && state.version) || '?'}${updateInfo && updateInfo.latest ? ` · ${t('updateLatest')}: v${updateInfo.latest}` : ''}`,
          ),
          h('p', { className: 'scn_hint', style: { margin: 0 } }, t('updateHint')),
        ),

        // 账号
        h(
          'div',
          { className: 'scn_card' },
          h(
            'div',
            { className: 'scn_cardHead' },
            h('h4', { className: 'scn_cardTitle' }, `${t('accountsTitle')} · ${keys.length}`),
            h(
              'div',
              { className: 'scn_toolbar' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'scn_btn scn_primary',
                  disabled: busy !== '',
                  onClick: onStartLogin,
                },
                `+ ${t('accountAdd')}`,
              ),
              h(
                'button',
                { type: 'button', className: 'scn_btn', disabled: busy !== '' || keys.length === 0, onClick: onFetchBalance },
                busy === 'balance' ? t('keyBalanceFetching') : t('keyBalanceFetch'),
              ),
              h(
                'button',
                { type: 'button', className: 'scn_btn', disabled: busy !== '' || keys.length === 0, onClick: onCheckin },
                busy === 'checkin' ? t('checkinBusy') : t('checkinNow'),
              ),
              h(
                'label',
                { className: 'scn_hint', style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(state && state.autoCheckin),
                  disabled: busy !== '',
                  onChange: e => onToggleAutoCheckin(e.target.checked),
                }),
                t('checkinAuto'),
              ),
            ),
          ),
          h('p', { className: 'scn_hint', style: { margin: 0 } }, t('checkinHint')),
          okKeys.length > 0
            ? h('p', { className: 'scn_summary', style: { margin: 0 } }, `${t('freeQuotaTotal')}: ${fmtTokens(totalRemain)} / ${fmtTokens(totalQuota)}`)
            : null,

          showAdd
            ? h(
              'div',
              { className: 'scn_addForm' },
              h(
                'div',
                { className: 'scn_grid2' },
                h(
                  'label',
                  { className: 'scn_field' },
                  h('span', { className: 'scn_fieldLabel' }, t('accountName')),
                  h('input', {
                    className: 'scn_input',
                    type: 'text',
                    spellCheck: false,
                    placeholder: t('accountNamePlaceholder'),
                    value: addName,
                    disabled: busy !== '',
                    onChange: e => setAddName(e.target.value),
                  }),
                ),
                h(
                  'label',
                  { className: 'scn_field' },
                  h('span', { className: 'scn_fieldLabel' }, t('accountKey')),
                  h('input', {
                    className: 'scn_input',
                    type: 'password',
                    autoComplete: 'off',
                    spellCheck: false,
                    placeholder: t('keyPlaceholder'),
                    value: addKey,
                    disabled: busy !== '',
                    onChange: e => setAddKey(e.target.value),
                    onKeyDown: e => {
                      if (e.key === 'Enter' && addKey.trim()) onAddAccount()
                    },
                  }),
                ),
              ),
              h(
                'label',
                { className: 'scn_field' },
                h('span', { className: 'scn_fieldLabel' }, t('accountCookie')),
                h('textarea', {
                  className: 'scn_input scn_textarea',
                  rows: 2,
                  spellCheck: false,
                  placeholder: t('keySessionPlaceholder'),
                  value: addCookie,
                  disabled: busy !== '',
                  onChange: e => setAddCookie(e.target.value),
                }),
              ),
              h(
                'div',
                { className: 'scn_row' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'scn_btn scn_primary',
                    disabled: busy !== '' || addKey.trim().length < 8,
                    onClick: onAddAccount,
                  },
                  busy === 'key' ? t('keySaving') : t('keySave'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'scn_btn', disabled: busy !== '', onClick: () => setShowAdd(false) },
                  t('keySessionCancel'),
                ),
              ),
            )
            : null,

          keys.length === 0
            ? h('p', { className: 'scn_hint', style: { margin: 0 } }, t('keysEmpty'))
            : h(
              'div',
              { className: 'scn_acctList' },
              keys.map(k =>
                h(
                  'div',
                  { key: k.id, className: 'scn_acct' },
                  h(
                    'div',
                    { className: 'scn_acctTop' },
                    h('div', { className: 'scn_avatar' }, (k.name || 'K').trim().slice(0, 1).toUpperCase()),
                    h(
                      'div',
                      { className: 'scn_acctMain' },
                      h(
                        'div',
                        { className: 'scn_acctTitle' },
                        h('span', { className: 'scn_acctName' }, k.name),
                        h('span', { className: 'scn_acctKey' }, k.hint),
                        h(
                          'span',
                          { className: `scn_pill${k.status && k.status !== 'ok' ? ' scn_pillWarn' : ' scn_pillOk'}` },
                          statusText(k),
                        ),
                        k.sessionBound
                          ? h('span', { className: 'scn_pill' }, t('sessionBoundTag'))
                          : k.hasSession
                            ? h('span', { className: 'scn_pill' }, t('sessionAutoTag'))
                            : null,
                      ),
                      h(
                        'div',
                        { className: 'scn_acctMeta' },
                        `${balanceText(k)} · ${fill(t('keyRequests'), { n: k.requests || 0 })}`,
                      ),
                    ),
                    h(
                      'div',
                      { className: 'scn_toolbar' },
                      !k.sessionBound
                        ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'scn_btn',
                            disabled: busy !== '',
                            onClick: () => {
                              setSessionFor(sessionFor === k.id ? '' : k.id)
                              setSessionDraft('')
                              setTokenDraft('')
                            },
                          },
                          t('keySessionBind'),
                        )
                        : null,
                      h(
                        'button',
                        { type: 'button', className: 'scn_btn', disabled: busy !== '', onClick: () => onToggleKey(k) },
                        k.enabled ? t('keyDisable') : t('keyEnable'),
                      ),
                      h(
                        'button',
                        { type: 'button', className: 'scn_btn scn_danger', disabled: busy !== '', onClick: () => onDeleteKey(k) },
                        t('keyDelete'),
                      ),
                    ),
                  ),
                  recordsText(k) || checkinText(k) || k.lastError
                    ? h(
                      'div',
                      { className: 'scn_acctDetails' },
                      recordsText(k) ? h('span', { className: 'scn_meta' }, `${t('freeCredit')}: ${recordsText(k)}`) : null,
                      checkinText(k) ? h('span', { className: 'scn_meta' }, checkinText(k)) : null,
                      k.lastError ? h('span', { className: 'scn_meta' }, k.lastError) : null,
                    )
                    : null,
                  sessionFor === k.id ? sessionEditor(k) : null,
                ),
              ),
            ),
          h('p', { className: 'scn_hint', style: { margin: 0 } }, t('keySessionHint')),
        ),

        // 轮换与预留
        h(
          'div',
          { className: 'scn_card' },
          h('h4', { className: 'scn_cardTitle' }, t('rotationCardTitle')),
          h(
            'div',
            { className: 'scn_grid2' },
            h(
              'label',
              { className: 'scn_field' },
              h('span', { className: 'scn_fieldLabel' }, t('rotationLabel')),
              h(
                'select',
                {
                  className: 'scn_input',
                  value: rotationDraft,
                  disabled: busy !== '',
                  onChange: e => setRotationDraft(e.target.value),
                },
                h('option', { value: 'round-robin' }, t('rotationRR')),
                h('option', { value: 'fill-first' }, t('rotationFF')),
                h('option', { value: 'least-used' }, t('rotationLU')),
              ),
            ),
            h(
              'label',
              { className: 'scn_field' },
              h('span', { className: 'scn_fieldLabel' }, t('reserveLabel')),
              h('input', {
                className: 'scn_input',
                type: 'number',
                min: '0',
                step: '1',
                value: reserveDraft,
                disabled: busy !== '',
                onChange: e => setReserveDraft(e.target.value),
              }),
            ),
          ),
          h(
            'div',
            { className: 'scn_row' },
            h(
              'button',
              { type: 'button', className: 'scn_btn scn_primary', disabled: busy !== '', onClick: onSavePoolSettings },
              t('reserveSave'),
            ),
            h('span', { className: 'scn_hint' }, t('reserveHint')),
          ),
        ),

        // 模型
        h(
          'div',
          { className: 'scn_card' },
          h(
            'div',
            { className: 'scn_cardHead' },
            h(
              'div',
              { className: 'scn_row' },
              h('h4', { className: 'scn_cardTitle' }, t('modelsTitle')),
              h('span', { className: 'scn_hint' }, fill(t('modelsOnline'), { n: state ? state.online || 0 : 0 })),
            ),
            h(
              'button',
              { type: 'button', className: 'scn_btn scn_primary', disabled: busy !== '', onClick: onPull },
              busy === 'pull' ? t('pulling') : t('pull'),
            ),
          ),
          notice ? h('p', { className: 'scn_ok', style: { margin: 0 } }, notice) : null,
          error ? h('p', { className: 'scn_err', role: 'alert', style: { margin: 0 } }, fill(t('error'), { msg: error })) : null,

          h('h4', { className: 'scn_groupTitle' }, fill(t('shownTitle'), { n: shown.length })),
          shown.length === 0
            ? h('p', { className: 'scn_hint', style: { margin: 0 } }, t('shownEmpty'))
            : h(
              'ul',
              { className: 'scn_list' },
              shown.map(m =>
                h(ModelRow, {
                  key: m.id,
                  t,
                  model: m,
                  actionLabel: t('remove'),
                  danger: true,
                  busy: busy !== '',
                  onAction: () => onRemove(m.id),
                }),
              ),
            ),

          h('h4', { className: 'scn_groupTitle' }, fill(t('moreTitle'), { n: more.length })),
          more.length === 0
            ? h('p', { className: 'scn_hint', style: { margin: 0 } }, t('moreEmpty'))
            : h(
              'ul',
              { className: 'scn_list' },
              more.map(m =>
                h(ModelRow, {
                  key: m.id,
                  t,
                  model: m,
                  actionLabel: t('add'),
                  busy: busy !== '',
                  onAction: () => onAdd(m.id),
                }),
              ),
            ),

          h('h4', { className: 'scn_groupTitle' }, t('addTitle')),
          h(
            'div',
            { className: 'scn_row' },
            h('input', {
              className: 'scn_input',
              type: 'text',
              spellCheck: false,
              placeholder: t('addPlaceholder'),
              value: addDraft,
              disabled: busy !== '',
              onChange: e => setAddDraft(e.target.value),
              onKeyDown: e => {
                if (e.key === 'Enter' && addDraft.trim()) onAddManual()
              },
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'scn_btn',
                disabled: busy !== '' || addDraft.trim() === '',
                onClick: onAddManual,
              },
              t('addBtn'),
            ),
          ),
          h('p', { className: 'scn_hint', style: { margin: 0 } }, t('addHint')),
        ),
      )
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-scnet: dictionaries')
      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-plugin', 'dsh-scnet-gateway')
        style.textContent = CSS
        document.head.appendChild(style)
        return () => {
          style.remove()
        }
      }, 'dsh-scnet: styles')

      // 设置 → 模型 页面的底部扩展区（ModelsSection 在 providers 与添加按钮之后渲染它）。
      ctx.slots.inject('settings.models.footer', () =>
        ctx.slots.register(
          { name: 'settings.models.footer', id: 'dsh-scnet-models', order: 10, label: () => t('title') },
          () => h(ScnetPanel, { t }),
        ),
      )

      // 侧边栏「设置」里的独立条目（与「Our Free Model」「OpenCode-XD」并列），保证一眼能看到。
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          { name: 'settings.section', id: 'scnet', order: 40, label: () => t('title'), locale: NS },
          () => h(ScnetPanel, { t }),
        ),
      )

      // 客户端自检心跳：浏览器半一加载就通知宿主写 ~/.dsh/scnet-client-ping.json，
      // 用来确认设置页面板的代码确实被加载（失败也不影响面板）。
      try {
        fetch(`${API}/ping`, { method: 'POST', body: '{}' }).catch(() => {})
      } catch {
        /* ignore */
      }
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = 'dsh-scnet-gateway'

    return module.exports
  },
})
