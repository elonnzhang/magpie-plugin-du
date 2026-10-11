// comate_custom_header and the API token as ducc and ducx print them with
// BAIDU_CC_DEBUG=1. Ported from du-magpie's internal/provider/baidu_oneapi.go
// (parseBaiduOneAPIHeader, comateHeaderForSave): the same lines decode and
// the same header is kept.

// KNOWN are the header's own fields. One the output names in another case
// is kept under this name, and every one is present, as du-magpie kept them.
const KNOWN = [
  "agentId",
  "branch",
  "commitId",
  "os",
  "repo",
  "source",
  "username",
  "x-source-auth-signature",
  "x-source-auth-timestamp",
  "x-source-auth-version",
]
// where the client ran: a header kept for days names no repository
const LOCAL = ["repo", "commitId", "branch"]

// [^\n] as Go's "." is: a line's stray \r is part of it, then trimmed
const HEADER_LINE = /COMATE_CUSTOM_HEADER(?:\s*[:=]\s*|\s+)([^\n]*)$/i
const HEADER_PREFIX = /^comate_custom_header\s*[:=]\s*/i
const TOKEN_LINE = /(?:Setting\s+DUCC_AUTH_TOKEN\s+environment variable to\s+|ONEAPI_AUTH_TOKEN\s*:\s*)(\S+)\s*$/i

// sanitizeHeader is the header to keep and send: a JSON object of strings,
// its known fields under their own names, repo, commitId and branch
// emptied, fields it doesn't know kept, keys sorted. null when value isn't
// such an object.
export function sanitizeHeader(value) {
  let fields
  try {
    fields = JSON.parse(value)
  } catch {
    return null
  }
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null
  const entries = Object.entries(fields)
  if (entries.length === 0 || entries.some(([, v]) => typeof v !== "string")) return null
  const out = Object.fromEntries(KNOWN.map((k) => [k, ""]))
  for (const [k, v] of entries) {
    const known = KNOWN.find((x) => x.toLowerCase() === k.toLowerCase())
    out[known ?? k] = v
  }
  for (const k of LOCAL) out[k] = ""
  const keys = Object.keys(out).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify(Object.fromEntries(keys.map((k) => [k, out[k]])))
}

// parseHeader finds the last line of output naming COMATE_CUSTOM_HEADER
// whose value decodes to a header, through the quoting and escaping each
// client prints it with (ducx: {\"…\"}; ducc: comate_custom_header:{\"…\"}).
export function parseHeader(output) {
  const lines = String(output ?? "").split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = HEADER_LINE.exec(lines[i])
    if (!m) continue
    const queue = [m[1].trim().replace(/,$/, "")]
    const seen = new Set()
    while (queue.length > 0) {
      let value = queue.shift().trim()
      if (!value || seen.has(value)) continue
      seen.add(value)
      value = value.replace(HEADER_PREFIX, "").trim()
      if (value.length >= 2 && ((value[0] === "'" && value.at(-1) === "'") || (value[0] === '"' && value.at(-1) === '"'))) {
        queue.push(value.slice(1, -1))
      }
      const header = sanitizeHeader(value)
      if (header) return header
      const decoded = jsonString(value)
      if (decoded !== null && decoded !== value) queue.push(decoded)
      if (value.includes('\\"') || value.startsWith("{\\")) {
        for (const escaped of [value, value.replaceAll("\\\\", "\\")]) {
          const d = jsonString(`"${escaped}"`)
          if (d !== null) queue.push(d)
        }
      }
    }
  }
  return null
}

function jsonString(s) {
  try {
    const v = JSON.parse(s)
    return typeof v === "string" ? v : null
  } catch {
    return null
  }
}

// parseToken is the API token the last such line of output names.
export function parseToken(output) {
  const lines = String(output ?? "").split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = TOKEN_LINE.exec(lines[i])
    if (m) return m[1]
  }
  return null
}

// fieldOf is one field of a kept header, "" when it has none.
export function fieldOf(header, name) {
  try {
    const v = JSON.parse(header)?.[name]
    return typeof v === "string" ? v : ""
  } catch {
    return ""
  }
}

// issuedAt is when the header was signed (x-source-auth-timestamp, UTC to
// the minute: 2026-10-11T00:57Z) in ms, 0 when it doesn't say.
export function issuedAt(header) {
  const v = fieldOf(header, "x-source-auth-timestamp")
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/.exec(v)
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0))
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : 0
}
