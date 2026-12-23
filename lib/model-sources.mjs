// Per-model billing source rules and cached signer credentials.
//
// Configured via package.json magpie.options (Settings → Plugins → Options, or
// `magpie plugin options`) and handed to the plugin as its second argument:
//   {
//     "modelSources": { "Claude*": "ducc", "Opus*": "ducc", "Fable*": "ducc", "gpt-*": "ducx" },
//     "modelSourceFallback": "account" // or "error"
//   }
// Exact patterns (no "*") beat glob patterns regardless of key order; glob
// patterns match in declaration order, case-insensitively. A value of "" or
// null cancels any later glob for that model, keeping the account's own source.

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { fieldStart, jsonStringEnd, parseJsonBody } from "./json-body.mjs"
import { publicModelId, upstreamModelId } from "./models.mjs"
import { configDir, dataDir, withFileLock, writeAtomic } from "./paths.mjs"

export const MODEL_HEADER = "x-baidu-oneapi-model"

export const DEFAULT_MODEL_SOURCES = Object.freeze({
  "Claude*": "ducc",
  "Opus*": "ducc",
  "Fable*": "ducc",
  "gpt-*": "ducx",
  "deepseek-*": "dush",
})

const GEMINI_MODEL = /\/models\/([^/?#:]+):(?:stream)?generateContent\/?$/i
const credsFile = (env = process.env) => join(dataDir(env), "signer-creds.json")

function globRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")
  return new RegExp(`^${escaped}$`, "i")
}

// parseModelOptions turns the plugin's options argument into ordered matching
// rules and a fallback mode ("account" | "error"). Passing options.modelSources
// (even {}) replaces DEFAULT_MODEL_SOURCES; omitting it keeps the defaults.
export function parseModelOptions(options, billable, { warn } = {}) {
  const rawMap = options?.modelSourceRules ?? options?.modelSources ?? DEFAULT_MODEL_SOURCES
  const exact = new Map()
  const exactLower = new Map()
  const globs = []
  const entries = Array.isArray(rawMap) ? rawMap.map((rule) => [rule?.pattern, rule?.source]) : Object.entries(rawMap)
  if (entries.length) {
    for (const [rawKey, rawVal] of entries) {
      const pattern = typeof rawKey === "string" ? rawKey.trim() : ""
      if (!pattern) continue
      let source
      if (rawVal === null || (typeof rawVal === "string" && rawVal.trim() === "")) {
        source = null
      } else if (typeof rawVal === "string" && billable.includes(rawVal.trim())) {
        source = rawVal.trim()
      } else {
        warn?.(`ignoring unknown modelSources target for "${pattern}"`)
        continue
      }
      if (pattern.includes("*")) {
        globs.push({ pattern, regex: globRegex(pattern), source })
      } else {
        exact.set(pattern, source)
        exactLower.set(pattern.toLowerCase(), source)
      }
    }
  }
  const fallback = options?.modelSourceFallback === "error" ? "error" : "account"
  return { exact, exactLower, globs, fallback }
}

// resolveModelSource is the configured billing source for modelId, or null when
// no rule applies (or an explicit empty rule keeps the account's own source).
export function resolveModelSource(modelId, rules, listed) {
  const id = String(modelId ?? "").trim()
  if (!id || !rules) return null
  const upstream = upstreamModelId(id, listed)
  const pub = publicModelId(upstream, listed)
  const candidates = pub === upstream ? [pub] : [pub, upstream]
  for (const candidate of candidates) {
    if (rules.exact.has(candidate)) return rules.exact.get(candidate)
    const lower = candidate.toLowerCase()
    if (rules.exactLower.has(lower)) return rules.exactLower.get(lower)
  }
  for (const g of rules.globs) {
    if (candidates.some((candidate) => g.regex.test(candidate))) return g.source
  }
  return null
}

export function rewriteRequestModel(body, listed) {
  const { text, data } = parseJsonBody(body) ?? {}
  if (typeof data?.model !== "string" || !data.model) return body
  const upstream = upstreamModelId(data.model, listed)
  if (upstream === data.model) return body
  const start = fieldStart(text, "model")
  return text.slice(0, start) + JSON.stringify(upstream) + text.slice(jsonStringEnd(text, start) + 1)
}

// requestModelId extracts the target model id from a Gemini path, a JSON body,
// or a multipart/form-data image edit body; "" when none is named.
export async function requestModelId({ url, headers, body }) {
  if (url) {
    try {
      const pathname = new URL(url).pathname
      const m = GEMINI_MODEL.exec(pathname)
      if (m) return decodeURIComponent(m[1]).trim()
    } catch {
      const pathname = String(url).split(/[?#]/, 1)[0]
      const m = GEMINI_MODEL.exec(pathname)
      if (m) return m[1].trim()
    }
  }
  if (body == null) return ""
  const ct = (headers?.get?.("content-type") ?? "").toLowerCase()
  if (body instanceof FormData) return String(body.get("model") ?? "").trim()
  if (ct.includes("multipart/form-data")) {
    try {
      const form = await new Response(body, { headers: { "content-type": headers.get("content-type") } }).formData()
      return String(form.get("model") ?? "").trim()
    } catch {
      return ""
    }
  }
  const model = parseJsonBody(body)?.data?.model
  return typeof model === "string" ? model.trim() : ""
}

const validCred = (c) =>
  c && typeof c === "object" && typeof c.access === "string" && c.access && typeof c.header === "string" && c.header && Number.isFinite(Number(c.expires))

// readSignerCreds reads the cached per-signer credentials from disk.
export async function readSignerCreds(env = process.env) {
  try {
    const raw = JSON.parse(await readFile(credsFile(env), "utf8"))
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
    const out = {}
    for (const [k, v] of Object.entries(raw)) {
      if (validCred(v)) out[k] = { access: v.access, header: v.header, expires: Number(v.expires) }
    }
    return out
  } catch {
    return {}
  }
}

export async function saveSignerCred(key, cred, env = process.env) {
  if (!key || !validCred(cred)) return
  const file = credsFile(env)
  return withFileLock(file, async () => {
    const current = await readSignerCreds(env)
    if (current[key]?.expires > Number(cred.expires)) return
    current[key] = { access: cred.access, header: cred.header, expires: Number(cred.expires) }
    await writeAtomic(file, JSON.stringify(current, null, 2))
  })
}

export async function removeSignerCred(keys, rejected, env = process.env) {
  const file = credsFile(env)
  return withFileLock(file, async () => {
    const current = await readSignerCreds(env)
    let changed = false
    for (const key of keys) {
      if (current[key]?.header !== rejected.header || current[key]?.access !== rejected.access) continue
      delete current[key]
      changed = true
    }
    if (changed) await writeAtomic(file, JSON.stringify(current, null, 2))
  })
}

// readUserModels reads the model IDs the user already kept for providerId in
// magpie's providers.json so plugin updates and model refreshes never drop
// manually added hidden models that the gateway's /v1/models omits.
export async function readUserModels(providerId, env = process.env) {
  try {
    const raw = JSON.parse(await readFile(join(configDir(env), "providers.json"), "utf8"))
    const list = Array.isArray(raw?.providers)
      ? raw.providers
      : raw?.providers && typeof raw.providers === "object"
        ? Object.entries(raw.providers).map(([id, v]) => ({ id, ...(v && typeof v === "object" ? v : {}) }))
        : []
    const baseId = String(providerId ?? "").split("#", 1)[0].replace(/-plugin$/, "")
    const custom = (entry) => [entry.chat, entry.responses, entry.anthropic, entry.gemini, entry.baseAPI, entry.mediaURL].some((url) => typeof url === "string" && url.trim())
    const ids = new Set()
    for (const p of list) {
      if (!p || (p.id !== baseId && p.id !== `${baseId}-plugin`) || custom(p)) continue
      if (!Array.isArray(p.models)) continue
      for (const m of p.models) {
        const id = typeof m === "string" ? m.trim() : typeof m?.id === "string" ? m.id.trim() : ""
        if (id) ids.add(id)
      }
    }
    return [...ids]
  } catch {
    return []
  }
}
