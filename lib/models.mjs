// What the gateway's model list leaves out: /v1/models gives only ids, and
// OneAPI spells them as it likes ("Opus 5.5", "Kimi K2.6", "gpt-6.1-sol").
// Their limits, efforts and inputs are kept here, one row a model:
//   [id, name, context, efforts, input, output]
// Rows are the gateway's list of 2026-11-26, and Claude Haiku 4.5, Claude
// Sonnet 4.6 and Grok-4.5, which it no longer lists, each filled from the model
// maker's own entry in models.dev (anthropic, openai, zai, deepseek,
// moonshotai, minimax, xai, google): limit.context, limit.output,
// modalities.input, and the "effort" values of reasoning_options. GLM-5.4 is
// from zai-coding-plan, the ERNIE rows from openrouter's baidu/ entries, as
// their makers have none there. A model that only switches thinking on and off, or takes
// a token budget, has no efforts: magpie shows no picker for it. models.dev
// says what the maker ships; the gateway may serve less.

export const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"]
export const INPUTS = ["text", "image", "video", "audio", "pdf"]

export const MODELS = [
  // Claude
  ["Claude Haiku 5.5", "Claude Haiku 5.5", 1000000, [], ["text", "image", "pdf"], 128000],
  ["Claude Haiku 4.5", "Claude Haiku 4.5", 200000, [], ["text", "image", "pdf"], 64000],

  ["Claude Sonnet 5.5", "Claude Sonnet 5.5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Claude Sonnet 5", "Claude Sonnet 5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Claude Sonnet 4.6", "Claude Sonnet 4.6", 1000000, ["low", "medium", "high", "max"], ["text", "image", "pdf"], 128000],

  ["Opus 5.5", "Claude Opus 5.5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Opus 5", "Claude Opus 5", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Opus 4.8", "Claude Opus 4.8", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],

  ["Fable 5.2 尝鲜", "Claude Fable 5.2 尝鲜", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["Fable 5.1", "Claude Fable 5.1", 1000000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],

  // GPT
  ["gpt-6.3-astra-低风控", "gpt-6.3-astra-低风控", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "audio", "pdf"], 128000],
  ["gpt-6.3-astra", "gpt-6.3-astra", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "audio", "pdf"], 128000],
  ["gpt-6.2-sol-低风控", "gpt-6.2-sol-低风控", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.2-sol", "gpt-6.2-sol", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.2-astra-低风控", "gpt-6.2-astra-低风控", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.2-astra", "gpt-6.2-astra", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6.1-sol", "gpt-6.1-sol", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6-astra", "gpt-6-astra", 1050000, ["low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-6-luna", "gpt-6-luna", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-5.6-sol", "gpt-5.6-sol", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-5.6-terra", "gpt-5.6-terra", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],
  ["gpt-5.6-luna", "gpt-5.6-luna", 1050000, ["none", "low", "medium", "high", "xhigh", "max"], ["text", "image", "pdf"], 128000],

  // Gemini
  ["Gemini 4 Carbon", "Gemini 4 Carbon", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 32768],
  ["Gemini 4 Neon", "Gemini 4 Neon", 1048576, ["low", "medium", "high", "xhigh"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 4 Argon", "Gemini 4 Argon", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 32768],
  ["Gemini 4 Hydrogen", "Gemini 4 Hydrogen", 1048576, ["low", "medium", "high", "xhigh"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 3.8 Flash", "Gemini 3.8 Flash", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 65536],
  ["Gemini 3.7 Flash", "Gemini 3.7 Flash", 1048576, ["low", "medium", "high"], ["text", "image", "video", "audio", "pdf"], 65536],

  // Grok
  ["Grok-4.7", "Grok-4.7", 500000, ["low", "medium", "high", "xhigh"], ["text", "image", "pdf"], 500000],
  ["Grok-4.6", "Grok-4.6", 500000, ["low", "medium", "high", "xhigh"], ["text", "image", "pdf"], 500000],
  ["Grok-4.5", "Grok-4.5", 500000, ["low", "medium", "high"], ["text", "image", "pdf"], 500000],

  // DeepSeek
  ["DeepSeek-V4.1-Flash-1214", "DeepSeek-V4.1-Flash-1214", 1048576, ["low", "high", "max"], ["text", "image"], 393216],
  ["DeepSeek-V4.1-Flash", "DeepSeek-V4.1-Flash", 1000000, ["low", "high", "max"], ["text", "image"], 393216],
  ["DeepSeek-V4-Pro", "DeepSeek-V4-Pro", 1000000, ["low", "high", "max"], ["text"], 393216],
  ["DeepSeek-V4-Flash", "DeepSeek-V4-Flash", 1000000, ["low", "high", "max"], ["text", "image"], 393216],

  // GLM
  ["GLM-5.4", "GLM-5.4", 1000000, ["low", "high", "max"], ["text", "image", "video", "pdf"], 131072],
  ["GLM-5.3", "GLM-5.3", 1000000, ["low", "high", "max"], ["text"], 131072],
  ["GLM-5.3-Flash", "GLM-5.3-Flash", 1000000, ["low", "high", "max"], ["text", "image", "video", "pdf"], 131072],
  ["GLM-5.2", "GLM-5.2", 1000000, ["high", "max"], ["text"], 131072],

  // Kimi
  ["Kimi K3.1 Pro", "Kimi K3.1 Pro", 1048576, ["low", "high", "max"], ["text", "image", "video"], 1048576],
  ["Kimi K3", "Kimi K3", 1048576, ["low", "high", "max"], ["text", "image", "video"], 1048576],
  ["Kimi-K2.7-Code", "Kimi-K2.7-Code", 262144, [], ["text", "image", "video"], 262144],
  ["Kimi K2.6", "Kimi K2.6", 262144, [], ["text", "image", "video"], 262144],

  // MiniMax
  // The gateway refuses MiniMax-M4 with a max_tokens over 262144 (HTTP 400, tried
  // 2026-12-11), where models.dev says 512000: models:diff reports this row for it.
  ["MiniMax-M4", "MiniMax-M4", 1000000, [], ["text", "image", "video"], 262144],
  ["MiniMax-M3", "MiniMax-M3", 1000000, [], ["text", "image", "video"], 512000],

  // ERNIE
  ["ERNIE-5.5-Flash-Preview", "ERNIE-5.5-Flash-Preview", 1024000, ["high"], ["text"], 921600],
  ["ERNIE-Light-DT-1.0", "ERNIE-Light-DT-1.0", 1024000, ["none", "low", "high", "max"], ["text"], 131072],
]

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

// specOf is the row for an id, however it is spelled, under the id as given
export function specOf(id) {
  const row = byId.get(id) ?? byKey.get(squash(id))
  return row ? { ...row, id } : { ...UNKNOWN, id, name: id }
}

const variantsOf = (efforts) => Object.fromEntries(efforts.map((e) => [e, {}]))

// configModel is the model as the config hook declares it (models.dev's shape)
export function configModel(id) {
  const { name, context, output, efforts, input } = specOf(id)
  return {
    name,
    limit: { context, output },
    tool_call: true,
    reasoning: true,
    modalities: { input: [...input] },
    ...(efforts.length && { variants: variantsOf(efforts) }),
  }
}

// providerModel is the model as provider.models returns it (OpenCode's
// shape), from tpl, a model already known, for what the table doesn't say
export function providerModel(id, { tpl, name, url, npm }) {
  const spec = specOf(id)
  return {
    ...tpl,
    id,
    name: name || spec.name,
    api: { ...tpl?.api, id, url, npm },
    limit: { ...tpl?.limit, context: spec.context, output: spec.output },
    capabilities: {
      ...tpl?.capabilities,
      reasoning: true,
      attachment: spec.input.some((i) => i !== "text"),
      input: Object.fromEntries(INPUTS.map((i) => [i, spec.input.includes(i)])),
    },
    variants: variantsOf(spec.efforts),
  }
}
