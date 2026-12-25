const DEFAULT_MODEL_SOURCES = {
  "Claude*": "ducc",
  "Opus*": "ducc",
  "Fable*": "ducc",
  "gpt-*": "ducx",
  "deepseek-*": "dush",
}

const SOURCE_GROUPS = [
  {
    key: "groupReal",
    items: [
      { value: "ducc", label: "ducc" },
      { value: "ducx", label: "ducx" },
      { value: "generate-ducc", label: "generate-ducc" },
      { value: "generate-ducx", label: "generate-ducx" },
      { value: "generate-dush", label: "generate-dush" },
      { value: "generate-dupi", label: "generate-dupi" },
    ],
  },
  {
    key: "groupBorrowable",
    items: [
      { value: "dush", label: "dush" },
      { value: "duoc", label: "duoc" },
      { value: "dupi", label: "dupi" },
      { value: "ai-worker", label: "ai-worker" },
      { value: "ai-search", label: "ai-search" },
      { value: "ai-chat-box", label: "ai-chat-box" },
      { value: "hermes", label: "hermes" },
    ],
  },
]

const VALID_SOURCES = new Set(SOURCE_GROUPS.flatMap((g) => g.items.map((i) => i.value)))
const EGO_MODES = new Set(["running", "launch", "off"])

const MODEL_SUGGESTIONS = [
  "Claude*",
  "Opus*",
  "Fable*",
  "gpt-*",
  "Gemini*",
  "Grok-*",
  "DeepSeek-*",
  "GLM-*",
  "Kimi*",
  "MiniMax-*",
  "ERNIE-*",
  "grok-imagine-*",
  "gpt-image-*",
  "Opus 5.5",
  "Claude Sonnet 5.5",
  "Fable 5.2 exp",
  "gpt-6.3-astra",
  "gpt-6.3-astra-low-risk",
  "gpt-6.2-sol",
  "DeepSeek-V4.1-Flash",
  "GLM-5.4",
  "Kimi K3.1 Pro",
  "MiniMax-M4",
]

const STRINGS = {
  en: {
    lead: "Route Baidu OneAPI requests to a billing `source` per model or glob (`*`). Defaults: Claude (`Claude*`, `Opus*`, `Fable*`) → `ducc`, GPT (`gpt-*`) → `ducx`, DeepSeek (`deepseek-*`) → `dush`; unmatched models use the current account's own source.",
    egoTitle: "ego lite cookie import",
    egoDesc: "Import OneAPI quota cookies via `ego-browser` for usage breakdown and model rates",
    egoRunning: "Only when running",
    egoLaunch: "Auto-launch",
    egoOff: "Disabled",
    fallbackTitle: "When target signer is unavailable",
    fallbackDesc: "If a model targets `ducc` or `ducx` and that signer is not installed or fails to sign",
    fallbackAccount: "Fallback to account",
    fallbackError: "Return error",
    rulesTitle: "Model source rules",
    rulesDesc: "Exact model IDs win over `*` globs (case-insensitive); globs match top-to-bottom.",
    addRule: "+ Add rule",
    reset: "Reset defaults",
    emptyRules: "No rules configured — every model uses the current account's own source.",
    patternPlaceholder: "Model ID or glob, e.g. DeepSeek-*",
    accountDefault: "Account default (no override)",
    groupReal: "Own signer (no untrusted)",
    groupBorrowable: "Borrowable source",
    removeTitle: "Remove rule",
    save: "Save",
    dirty: "Unsaved changes",
    saving: "Saving…",
    saved: "Saved. Plugin host will reload and apply changes.",
    emptyPattern: "Fill in or remove empty model patterns before saving.",
    duplicatePattern: "Duplicate pattern",
    failed: "Save failed",
    loadFailed: "Could not read the plugin options. Your saved rules are unchanged.",
    retry: "Retry",
  },
  zh: {
    lead: "按模型 ID 或通配符（`*`）为 Baidu OneAPI 指定计费 `source`。默认 Claude 系列（`Claude*`、`Opus*`、`Fable*`）走 `ducc`，GPT 系列（`gpt-*`）走 `ducx`，DeepSeek 系列（`deepseek-*`）走 `dush`；未命中的模型沿用当前账号计费源。",
    egoTitle: "ego lite 导入 Cookie",
    egoDesc: "通过 `ego-browser` 导入 OneAPI 登录态以查看用量明细与模型倍率",
    egoRunning: "仅运行时",
    egoLaunch: "允许拉起",
    egoOff: "关闭",
    fallbackTitle: "目标签名方不可用时",
    fallbackDesc: "例如规则指向 `ducx` 或 `ducc`，但本机未安装或签发失败时的处理方式",
    fallbackAccount: "回退账号原源",
    fallbackError: "报错拦截",
    rulesTitle: "模型计费源规则",
    rulesDesc: "精确模型名优先于通配符 `*`（不区分大小写）；通配符按自上而下顺序匹配。",
    addRule: "+ 添加规则",
    reset: "恢复默认",
    emptyRules: "未配置规则，所有模型均使用当前账号自身的计费源。",
    patternPlaceholder: "模型 ID 或通配符，如 DeepSeek-*",
    accountDefault: "账号默认源（取消覆盖）",
    groupReal: "独立签名方",
    groupBorrowable: "可借用计费源",
    removeTitle: "删除规则",
    save: "保存",
    dirty: "有未保存的更改",
    saving: "正在保存…",
    saved: "已保存，插件宿主将重载并立即生效。",
    emptyPattern: "请填写或删除空白的模型匹配规则后再保存。",
    duplicatePattern: "存在重复的匹配规则",
    failed: "保存失败",
    loadFailed: "无法读取插件选项，已保留原有配置。",
    retry: "重试",
  },
  "zh-TW": {
    lead: "依模型 ID 或萬用字元（`*`）為 Baidu OneAPI 指定計費 `source`。預設 Claude 系列（`Claude*`、`Opus*`、`Fable*`）走 `ducc`，GPT 系列（`gpt-*`）走 `ducx`，DeepSeek 系列（`deepseek-*`）走 `dush`；未命中的模型沿用目前帳號計費源。",
    egoTitle: "ego lite 匯入 Cookie",
    egoDesc: "透過 `ego-browser` 匯入 OneAPI 登入狀態以檢視用量明細與模型倍率",
    egoRunning: "僅執行時",
    egoLaunch: "允許啟動",
    egoOff: "關閉",
    fallbackTitle: "目標簽署方無法使用時",
    fallbackDesc: "例如規則指向 `ducx` 或 `ducc`，但本機未安裝或簽署失敗時的處理方式",
    fallbackAccount: "退回帳號原源",
    fallbackError: "回傳錯誤",
    rulesTitle: "模型計費源規則",
    rulesDesc: "精確模型名稱優先於萬用字元 `*`（不分大小寫）；萬用字元由上而下依序比對。",
    addRule: "+ 新增規則",
    reset: "恢復預設",
    emptyRules: "未設定規則，所有模型均使用目前帳號本身的計費源。",
    patternPlaceholder: "模型 ID 或萬用字元，例如 DeepSeek-*",
    accountDefault: "帳號預設源（取消覆蓋）",
    groupReal: "獨立簽署方",
    groupBorrowable: "可借用計費源",
    removeTitle: "刪除規則",
    save: "儲存",
    dirty: "有未儲存的變更",
    saving: "儲存中…",
    saved: "已儲存，外掛宿主將重新載入並套用變更。",
    emptyPattern: "請填寫或刪除空白的模型規則後再儲存。",
    duplicatePattern: "存在重複的比對規則",
    failed: "儲存失敗",
    loadFailed: "無法讀取外掛選項，已保留原有設定。",
    retry: "重試",
  },
}

let langKey = "en"
let currentFallback = "account"
let currentEgoLite = "running"
let extraOptions = {}
let baselineSnapshot = ""
let statusState = "idle"
let lastError = ""

function pickLang(raw) {
  const s = String(raw || "en").toLowerCase().replaceAll("_", "-")
  if (s.startsWith("zh-tw") || s.startsWith("zh-hk") || s.includes("hant")) return "zh-TW"
  if (s.startsWith("zh")) return "zh"
  return "en"
}

function renderCodeText(el, text) {
  el.textContent = ""
  const parts = String(text || "").split("`")
  for (let i = 0; i < parts.length; i += 1) {
    if (!parts[i]) continue
    if (i % 2 === 1) {
      const code = document.createElement("code")
      code.textContent = parts[i]
      el.appendChild(code)
    } else {
      el.appendChild(document.createTextNode(parts[i]))
    }
  }
}

function renderStatus() {
  const el = document.getElementById("status")
  const dict = STRINGS[langKey] || STRINGS.en
  if (statusState === "dirty") {
    el.className = "status dirty"
    el.textContent = dict.dirty
  } else if (statusState === "saving") {
    el.className = "status"
    el.textContent = dict.saving
  } else if (statusState === "saved") {
    el.className = "status ok"
    el.textContent = dict.saved
  } else if (statusState === "loadFailed") {
    el.className = "status err"
    el.textContent = dict.loadFailed
  } else if (statusState === "failed") {
    el.className = "status err"
    el.textContent = lastError || dict.failed
  } else {
    el.className = "status"
    el.textContent = ""
  }
}

function populateSelect(select, selected) {
  const dict = STRINGS[langKey] || STRINGS.en
  select.textContent = ""

  const defOpt = document.createElement("option")
  defOpt.value = ""
  defOpt.textContent = dict.accountDefault
  select.appendChild(defOpt)

  for (const group of SOURCE_GROUPS) {
    const og = document.createElement("optgroup")
    og.label = dict[group.key] || group.key
    for (const item of group.items) {
      const opt = document.createElement("option")
      opt.value = item.value
      opt.textContent = item.label
      og.appendChild(opt)
    }
    select.appendChild(og)
  }

  select.value = selected && VALID_SOURCES.has(selected) ? selected : ""
}

function applyTheme(theme) {
  if (theme && typeof theme.dark === "boolean") {
    document.documentElement.dataset.theme = theme.dark ? "dark" : "light"
  }
  langKey = pickLang(theme?.lang)
  const dict = STRINGS[langKey] || STRINGS.en
  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n")
    if (key && dict[key]) el.textContent = dict[key]
  }
  for (const el of document.querySelectorAll("[data-i18n-code]")) {
    const key = el.getAttribute("data-i18n-code")
    if (key && dict[key]) renderCodeText(el, dict[key])
  }
  for (const input of document.querySelectorAll(".rule-input")) {
    input.placeholder = dict.patternPlaceholder
  }
  for (const select of document.querySelectorAll(".rule-select")) {
    const val = select.value
    populateSelect(select, val)
  }
  for (const btn of document.querySelectorAll(".remove-btn")) {
    btn.title = dict.removeTitle
    btn.setAttribute("aria-label", dict.removeTitle)
  }
  renderStatus()
}

function setFallback(mode) {
  currentFallback = mode === "error" ? "error" : "account"
  for (const btn of document.querySelectorAll("#fallbackSeg button")) {
    btn.setAttribute("aria-checked", String(btn.dataset.value === currentFallback))
  }
}

function setEgoLite(mode) {
  const normalized = typeof mode === "string" ? mode.trim().toLowerCase() : ""
  currentEgoLite = EGO_MODES.has(normalized) ? normalized : "running"
  for (const btn of document.querySelectorAll("#egoSeg button")) {
    btn.setAttribute("aria-checked", String(btn.dataset.value === currentEgoLite))
  }
}

function syncEmptyNote() {
  const list = document.getElementById("rulesList")
  document.getElementById("emptyNote").hidden = list.children.length > 0
}

function createRuleRow(pattern, source) {
  const dict = STRINGS[langKey] || STRINGS.en
  const row = document.createElement("div")
  row.className = "rule-row"

  const input = document.createElement("input")
  input.type = "text"
  input.className = "rule-input"
  input.value = pattern
  input.placeholder = dict.patternPlaceholder
  input.setAttribute("list", "modelSuggestions")
  input.spellcheck = false
  input.autocomplete = "off"
  input.addEventListener("input", () => {
    input.classList.remove("is-invalid")
    updateDirtyState()
  })

  const select = document.createElement("select")
  select.className = "rule-select"
  populateSelect(select, source)
  select.addEventListener("change", updateDirtyState)

  const remove = document.createElement("button")
  remove.type = "button"
  remove.className = "remove-btn"
  remove.textContent = "×"
  remove.title = dict.removeTitle
  remove.setAttribute("aria-label", dict.removeTitle)
  remove.addEventListener("click", () => {
    row.remove()
    syncEmptyNote()
    updateDirtyState()
  })

  row.append(input, select, remove)
  return row
}

function readRows() {
  const rows = []
  for (const row of document.querySelectorAll("#rulesList .rule-row")) {
    const input = row.querySelector(".rule-input")
    const select = row.querySelector(".rule-select")
    rows.push({ pattern: input.value.trim(), source: select.value, input })
  }
  return rows
}

function snapshot() {
  return JSON.stringify({
    egoLite: currentEgoLite,
    fallback: currentFallback,
    rows: readRows().map(({ pattern, source }) => [pattern, source]),
  })
}

function updateDirtyState() {
  const isDirty = snapshot() !== baselineSnapshot
  document.getElementById("saveBtn").classList.toggle("is-dirty", isDirty)
  if (isDirty) {
    statusState = "dirty"
    renderStatus()
  } else if (statusState === "dirty") {
    statusState = "idle"
    renderStatus()
  }
}

function fillForm(opts) {
  const raw = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {}
  const { modelSources, modelSourceRules, modelSourceFallback, egoLiteImport, ...rest } = raw
  extraOptions = rest
  const rules = modelSourceRules ?? modelSources ?? DEFAULT_MODEL_SOURCES
  const sourceMap = Array.isArray(rules) ? rules.map((rule) => [rule?.pattern, rule?.source]) : Object.entries(rules)
  setFallback(modelSourceFallback)
  setEgoLite(egoLiteImport)

  const list = document.getElementById("rulesList")
  list.textContent = ""
  for (const [pattern, source] of sourceMap) {
    const key = typeof pattern === "string" ? pattern.trim() : ""
    if (!key) continue
    const val = typeof source === "string" && VALID_SOURCES.has(source.trim()) ? source.trim() : ""
    list.appendChild(createRuleRow(key, val))
  }
  syncEmptyNote()
  baselineSnapshot = snapshot()
  document.getElementById("saveBtn").classList.remove("is-dirty")
}

function buildPayload() {
  const dict = STRINGS[langKey] || STRINGS.en
  const rows = readRows()
  const seen = new Set()
  for (const { pattern, input } of rows) {
    if (!pattern) {
      input.classList.add("is-invalid")
      input.focus()
      return { error: dict.emptyPattern }
    }
    const lower = pattern.toLowerCase()
    if (seen.has(lower)) {
      input.classList.add("is-invalid")
      input.focus()
      return { error: `${dict.duplicatePattern}: ${pattern}` }
    }
    seen.add(lower)
  }
  const payload = { ...extraOptions, egoLiteImport: currentEgoLite, modelSourceRules: rows.map(({ pattern, source }) => ({ pattern, source: source || null })) }
  if (currentFallback === "error") payload.modelSourceFallback = "error"
  return { payload }
}

;(async () => {
  const datalist = document.getElementById("modelSuggestions")
  for (const item of MODEL_SUGGESTIONS) {
    const opt = document.createElement("option")
    opt.value = item
    datalist.appendChild(opt)
  }

  const saveBtn = document.getElementById("saveBtn")
  const retryBtn = document.getElementById("retryBtn")
  const editor = document.getElementById("editor")
  const load = async () => {
    saveBtn.disabled = true
    editor.inert = true
    retryBtn.hidden = true
    try {
      applyTheme(await window.magpie?.ready)
      const current = await window.magpie.options.get()
      if (!current || typeof current !== "object" || Array.isArray(current) || typeof window.magpie.options.set !== "function") throw new Error()
      fillForm(current)
      statusState = "idle"
      editor.inert = false
      saveBtn.disabled = false
    } catch {
      statusState = "loadFailed"
      retryBtn.hidden = false
    }
    renderStatus()
  }
  applyTheme({ lang: document.documentElement.lang })
  window.magpie?.onTheme?.(applyTheme)
  retryBtn.addEventListener("click", load)
  await load()

  const bindSeg = (selector, set) => {
    const segBtns = [...document.querySelectorAll(selector)]
    for (const btn of segBtns) {
      btn.addEventListener("click", () => {
        set(btn.dataset.value)
        updateDirtyState()
      })
      btn.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
        event.preventDefault()
        const idx = segBtns.indexOf(btn)
        const nextBtn = segBtns[(idx + (event.key === "ArrowRight" ? 1 : segBtns.length - 1)) % segBtns.length]
        set(nextBtn.dataset.value)
        updateDirtyState()
        nextBtn.focus()
      })
    }
  }
  bindSeg("#egoSeg button", setEgoLite)
  bindSeg("#fallbackSeg button", setFallback)

  document.getElementById("addBtn").addEventListener("click", () => {
    const list = document.getElementById("rulesList")
    const row = createRuleRow("", "ducc")
    list.appendChild(row)
    syncEmptyNote()
    row.querySelector(".rule-input").focus()
    updateDirtyState()
  })

  document.getElementById("resetBtn").addEventListener("click", () => {
    const list = document.getElementById("rulesList")
    list.textContent = ""
    for (const [pattern, source] of Object.entries(DEFAULT_MODEL_SOURCES)) {
      list.appendChild(createRuleRow(pattern, source))
    }
    setEgoLite("running")
    setFallback("account")
    syncEmptyNote()
    updateDirtyState()
  })

  const save = async () => {
    if (saveBtn.disabled || editor.inert) return
    const { payload, error } = buildPayload()
    if (error) {
      statusState = "failed"
      lastError = error
      renderStatus()
      return
    }
    saveBtn.disabled = true
    const submitted = snapshot()
    statusState = "saving"
    renderStatus()
    try {
      const saved = await window.magpie.options.set(payload)
      if (snapshot() === submitted) {
        fillForm(saved ?? payload)
        statusState = "saved"
      } else {
        baselineSnapshot = submitted
        updateDirtyState()
      }
      renderStatus()
    } catch (err) {
      const dict = STRINGS[langKey] || STRINGS.en
      statusState = "failed"
      lastError = `${dict.failed}: ${err?.message || String(err)}`
      renderStatus()
    } finally {
      saveBtn.disabled = false
    }
  }

  saveBtn.addEventListener("click", save)
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault()
      save()
    }
  })
})()
