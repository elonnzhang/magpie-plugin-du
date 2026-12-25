// What the gateway's model list leaves out: /v1/models gives only ids, and
// OneAPI spells them as it likes ("Opus 5.5", "Kimi K2.6", "gpt-6.1-sol").
// Their limits, efforts and inputs are kept here, one row a model:
//   [id, name, context, efforts, input, output]
// Rows are the gateway's list of 2026-12-25, and the models it listed before
// and no longer does (kept, as it may list them again), each filled from the
// model maker's own entry in models.dev (anthropic, openai, zai, deepseek,
// moonshotai, minimax, xai, google): limit.context, limit.output,
// modalities.input, and the "effort" values of reasoning_options. GLM-5.4 is
// from zai-coding-plan, Kimi K3.2 Flash from kimi-code-plan-global, the ERNIE
// rows from openrouter's baidu/ entries, as their makers have none there. A model that only switches thinking on and off, or takes
// a token budget, has no efforts: magpie shows no picker for it. models.dev
// says what the maker ships; the gateway may serve less.

export const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"]
export const INPUTS = ["text", "image", "video", "audio", "pdf"]

// get info use https://models.dev/api.json
export const MODELS = [
  // Claude Fable>Opus>Sonnet>Haiku
  ["Claude Haiku 5.5", "Claude Haiku 5.5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Claude Haiku 4.5", "Claude Haiku 4.5", 200000, [], ["text", "image", "pdf"], 64000],

  ["Claude Sonnet 5.5", "Claude Sonnet 5.5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Claude Sonnet 5", "Claude Sonnet 5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Claude Sonnet 4.6", "Claude Sonnet 4.6", 1000000, ["low", "medium", "high", "max"], ["text", "image", "pdf"], 128000],

  ["Opus 5.5", "Claude Opus 5.5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Opus 5", "Claude Opus 5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Opus 4.8", "Claude Opus 4.8", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],

  ["Fable 5.2 尝鲜", "Claude Fable 5.2 尝鲜", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Fable 5.1", "Claude Fable 5.1", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],

  // GPT astra>sol>terra>luna
  ["gpt-6.3-astra-低风控", "gpt-6.3-astra-低风控", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "audio", "pdf"], 128000],
  ["gpt-6.3-astra", "gpt-6.3-astra", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "audio", "pdf"], 128000],
  ["gpt-6.2-sol-低风控", "gpt-6.2-sol-低风控", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.2-sol", "gpt-6.2-sol", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.2-astra-低风控", "gpt-6.2-astra-低风控", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.2-astra", "gpt-6.2-astra", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.1-sol", "gpt-6.1-sol", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.1-terra", "gpt-6.1-terra", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6-astra", "gpt-6-astra", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6-luna", "gpt-6-luna", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-5.6-sol", "gpt-5.6-sol", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-5.6-terra", "gpt-5.6-terra", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-5.6-luna", "gpt-5.6-luna", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],

  // Gemini Carbon>Neon
  ["Gemini 4 Carbon", "Gemini 4 Carbon", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 4 Neon", "Gemini 4 Neon", 1048576, ["low", "medium", "high", "xhigh"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 4 Argon", "Gemini 4 Argon", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 32768],
  ["Gemini 4 Hydrogen", "Gemini 4 Hydrogen", 1048576, ["low", "medium", "high", "xhigh"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 3.8 Flash", "Gemini 3.8 Flash", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 3.7 Flash", "Gemini 3.7 Flash", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 65536],

  // Grok
  ["Grok-4.7", "Grok-4.7", 500000, ["low", "medium", "high", "xhigh"], ["text", "image", "pdf"], 500000],
  ["Grok-4.6", "Grok-4.6", 500000, ["low", "medium", "high", "xhigh"], ["text", "image", "pdf"], 500000],
  ["Grok-4.5", "Grok-4.5", 500000, ["low", "medium", "high", "xhigh"], ["text", "image", "pdf"], 500000],

  // DeepSeek
  ["DeepSeek-V4.1-Flash-1214", "DeepSeek-V4.1-Flash-1214", 1048576, ["low", "high", "max"], ["text", "image"], 393216],
  ["DeepSeek-V4.1-Flash", "DeepSeek-V4.1-Flash", 1000000, ["low", "high", "max"], ["text", "image"], 393216],
  ["DeepSeek-V4-Pro", "DeepSeek-V4-Pro", 1048576, ["low", "high", "max"], ["text"], 393216],
  ["DeepSeek-V4-Flash", "DeepSeek-V4-Flash", 1048576, ["low", "high", "max"], ["text", "image"], 393216],

  // GLM
  ["GLM-5.4", "GLM-5.4", 1000000, ["low", "high", "max"], ["text", "image", "video", "pdf"], 131072],
  ["GLM-5.3", "GLM-5.3", 1000000, ["low", "high", "max"], ["text"], 131072],
  ["GLM-5.3-Flash", "GLM-5.3-Flash", 1000000, ["low", "high", "max"], ["text", "image", "video", "pdf"], 131072],
  ["GLM-5.2", "GLM-5.2", 1000000, ["high", "max"], ["text"], 131072],

  // Kimi
  ["Kimi K3.2 Flash", "Kimi K3.2 Flash", 1048576, ["low", "high", "max"], ["text", "image", "video"], 1048576],
  ["Kimi K3.1 Pro", "Kimi K3.1 Pro", 1048576, ["low", "high", "max"], ["text", "image", "video"], 1048576],
  ["Kimi K3", "Kimi K3", 1048576, ["low", "high", "max"], ["text", "image", "video"], 1048576],
  ["Kimi-K2.7-Code", "Kimi-K2.7-Code", 262144, [], ["text", "image", "video"], 262144],
  ["Kimi K2.6", "Kimi K2.6", 262144, [], ["text", "image", "video"], 262144],

  // MiniMax
  // The gateway refuses MiniMax-M4 with a max_tokens over 262144 (HTTP 400, tried
  // 2026-12-11); minimax's models.dev entry has said 262144 too since then.
  ["MiniMax-M4", "MiniMax-M4", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "video"], 262144],
  ["MiniMax-M3", "MiniMax-M3", 1000000, [], ["text", "image", "video"], 524288],

  // ERNIE
  ["ERNIE-5.5-Flash-Preview", "ERNIE-5.5-Flash-Preview", 1024000, ["none", "low", "medium", "high"], ["text"], 921600],
  ["ERNIE-Light-DT-1.0", "ERNIE-Light-DT-1.0", 1024000, ["none", "low", "high", "max"], ["text"], 131072],
]

export const RESPONSES_NPM = "@ai-sdk/openai"
export const IMAGE_NPM = "@ai-sdk/openai-compatible"
export const GEMINI_NPM = "@ai-sdk/google"

export const isResponsesId = (id) => /^gpt-/i.test(String(id ?? "").trim()) && !/^gpt-image-/i.test(String(id ?? "").trim())

// Image generation and editing models served on /v1/images/* (@ai-sdk/openai-compatible)
// or /v1beta/models/* (@ai-sdk/google):
//   [id, name, npm, input, outputs, context, output]
export const IMAGE_MODELS = [
  // Grok
  ["grok-imagine-image-2.0", "Grok Imagine Image 2.0", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],
  ["grok-imagine-image-quality", "Grok Imagine Image Quality", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],
  ["grok-imagine-image", "Grok Imagine Image", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],

  // GPT
  ["gpt-image-2.6-sunburst", "GPT Image 2.6 Sunburst", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],
  ["gpt-image-2.6-flare", "GPT Image 2.6 Flare", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],
  ["gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],
  ["gpt-image-2.5-flare", "GPT Image 2.5 Flare", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],
  ["gpt-image-2", "GPT Image 2", IMAGE_NPM, ["text", "image"], ["image"], 0, 0],

  // Gemini
  ["gemini-3.1-flash-image-preview", "Gemini 3.1 Flash Image Preview", GEMINI_NPM, ["text", "image"], ["text", "image"], 131072, 32768],
  ["gemini-3-pro-image-preview", "Gemini 3 Pro Image Preview", GEMINI_NPM, ["text", "image"], ["text", "image"], 131072, 32768],
]

// Decision models served on /v1/systemone (TypeSafe System One):
//   [id, name]
export const DECISION_MODELS = [
  ["jev-latest", "Jev Latest"],
  ["nimble-latest", "Nimble Latest"],
]

export const isDecisionId = (id) => /^(jev|nimble)(?:$|[-_])/i.test(String(id ?? "").trim())

// Codex puts the public ID in x-codex-routing-hint before the plugin runs.
// A real ASCII ID listed by this account takes precedence over a friendly alias.
const gptAlias = /^gpt-\d+(?:\.\d+)*-(?:astra|sol)-low-risk$/i
const fableAlias = /^Fable \d+(?:\.\d+)* exp$/i

export function publicModelId(id, listed) {
  const s = String(id ?? "").trim()
  if (!/[^\x20-\x7e]/.test(s)) return s
  const alias = s.replace(/低风控$/, "low-risk").replace(/ 尝鲜$/, " exp")
  if (alias !== s && upstreamAlias(alias) === s && !listed?.has(alias)) return alias
  let encoded = encodeURIComponent(s).replaceAll("~", "%7E")
  while (listed?.has(encoded)) encoded += "~"
  return encoded
}

function upstreamAlias(s) {
  if (gptAlias.test(s)) return s.replace(/low-risk$/i, "低风控")
  if (fableAlias.test(s)) return s.replace(/ exp$/i, " 尝鲜")
  return s
}

export function upstreamModelId(id, listed) {
  const s = String(id ?? "").trim()
  if (listed?.has(s)) return s
  if (s.includes("%")) {
    try {
      const raw = decodeURIComponent(s.replace(/~+$/, ""))
      if (publicModelId(raw, listed) === s) return raw
    } catch {}
  }
  return upstreamAlias(s)
}

// a model the table doesn't know: the gateway added it since the table was made
const UNKNOWN = { context: 200_000, output: 32_000, efforts: [], input: ["text"] }

// "Kimi K2.6", "kimi-k2.6" and "KIMI_K2.6" are one model
export const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "")

const rows = MODELS.map(([id, name, context, efforts, input, output]) => ({ id, name, context, output, efforts, input }))
const byId = new Map(rows.map((r) => [r.id, r]))
// "gpt-6.2-sol-低风控" squashes to gpt-6.2-sol's key: the shorter base id keeps
// it regardless of row order, and an id spelled as in the table hits byId first
const byKey = new Map()
for (const r of rows) {
  const k = squash(r.id)
  const prev = byKey.get(k)
  if (!prev || r.id.length < prev.id.length) byKey.set(k, r)
}

const imageRows = IMAGE_MODELS.map(([id, name, npm, input, outputs, context, output]) => ({ id, name, npm, context, output, efforts: [], input, outputs }))
const imageById = new Map(imageRows.map((r) => [r.id, r]))
const imageByKey = new Map()
for (const r of imageRows) {
  const k = squash(r.id)
  const prev = imageByKey.get(k)
  if (!prev || r.id.length < prev.id.length) imageByKey.set(k, r)
}

const decisionRows = DECISION_MODELS.map(([id, name]) => ({ id, name, decides: true, context: 0, output: 0, efforts: [], input: ["text"], outputs: [] }))
const decisionById = new Map(decisionRows.map((r) => [r.id, r]))
const decisionByKey = new Map()
for (const r of decisionRows) {
  const k = squash(r.id)
  const prev = decisionByKey.get(k)
  if (!prev || r.id.length < prev.id.length) decisionByKey.set(k, r)
}

// specOf is the row for an id, however it is spelled, under the id as given
export function specOf(id, upstream = upstreamModelId(id)) {
  const row =
    byId.get(id) ??
    byId.get(upstream) ??
    imageById.get(id) ??
    decisionById.get(id) ??
    byKey.get(squash(upstream)) ??
    imageByKey.get(squash(id)) ??
    decisionByKey.get(squash(id))
  if (row) return { ...row, id, name: row.id !== upstream && /[^\x20-\x7e]/.test(upstream) ? upstream : row.name }
  if (isDecisionId(id)) return { id, name: id, decides: true, context: 0, output: 0, efforts: [], input: ["text"], outputs: [] }
  return { ...UNKNOWN, id, name: upstream }
}

const variantsOf = (efforts) => Object.fromEntries(efforts.map((e) => [e, {}]))

// configModel is the model as the config hook declares it (models.dev's shape)
export function configModel(id) {
  const upstream = upstreamModelId(id)
  const spec = specOf(id, upstream)
  const alias = upstream !== id ? { id: upstream, former: [upstream] } : {}
  if (spec.decides) {
    return {
      ...alias,
      name: spec.name,
      decides: true,
      tool_call: false,
      reasoning: false,
      modalities: { input: ["text"], output: [] },
    }
  }
  if (spec.npm) {
    return {
      ...alias,
      name: spec.name,
      provider: { npm: spec.npm },
      ...(spec.context > 0 || spec.output > 0 ? { limit: { context: spec.context, output: spec.output } } : {}),
      tool_call: false,
      reasoning: false,
      modalities: { input: [...spec.input], output: [...spec.outputs] },
    }
  }
  const { name, context, output, efforts, input } = spec
  return {
    ...alias,
    name,
    ...(isResponsesId(id) ? { provider: { npm: RESPONSES_NPM } } : {}),
    limit: { context, output },
    tool_call: true,
    reasoning: true,
    modalities: { input: [...input] },
    ...(efforts.length && { variants: variantsOf(efforts) }),
  }
}

// providerModel is the model as provider.models returns it (OpenCode's
// shape), from tpl, a model already known, for what the table doesn't say
export function providerModel(id, { tpl, name, url, npm, upstream = upstreamModelId(id) }) {
  const spec = specOf(id, upstream)
  const { decides: _decides, rate: _rate, former: _former, ...base } = tpl ?? {}
  if (upstream !== id) base.former = [upstream]
  if (spec.decides) {
    return {
      ...base,
      id,
      name: name || spec.name,
      decides: true,
      api: { ...base.api, id: upstream, url, npm },
      limit: { ...base.limit, context: 0, output: 0 },
      capabilities: {
        ...base.capabilities,
        toolcall: false,
        reasoning: false,
        attachment: false,
        input: Object.fromEntries(INPUTS.map((i) => [i, i === "text"])),
        output: Object.fromEntries(INPUTS.map((i) => [i, false])),
      },
      variants: {},
    }
  }
  if (spec.npm) {
    return {
      ...base,
      id,
      name: name || spec.name,
      api: { ...base.api, id: upstream, url, npm: spec.npm },
      limit: { ...base.limit, context: spec.context, output: spec.output },
      capabilities: {
        ...base.capabilities,
        toolcall: false,
        reasoning: false,
        attachment: spec.input.some((i) => i !== "text"),
        input: Object.fromEntries(INPUTS.map((i) => [i, spec.input.includes(i)])),
        output: Object.fromEntries(INPUTS.map((i) => [i, spec.outputs.includes(i)])),
      },
      variants: {},
    }
  }
  return {
    ...base,
    id,
    name: name || spec.name,
    api: { ...base.api, id: upstream, url, npm: isResponsesId(id) ? RESPONSES_NPM : npm },
    limit: { ...base.limit, context: spec.context, output: spec.output },
    capabilities: {
      ...base.capabilities,
      toolcall: true,
      reasoning: true,
      attachment: spec.input.some((i) => i !== "text"),
      input: Object.fromEntries(INPUTS.map((i) => [i, spec.input.includes(i)])),
      output: Object.fromEntries(INPUTS.map((i) => [i, i === "text"])),
    },
    variants: variantsOf(spec.efforts),
  }
}
