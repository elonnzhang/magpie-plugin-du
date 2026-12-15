import { createHash, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "./paths.mjs"

export const SESSION_HEADER = "x-magpie-session"

const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
const transient = randomBytes(32).toString("hex")

let cachedInstall

function installation() {
  const path = join(configDir(), "install-id")
  if (cachedInstall?.path === path) return cachedInstall.id
  try {
    const id = readFileSync(path, "utf8").trim()
    if (id) {
      cachedInstall = { path, id }
      return id
    }
  } catch {}
  return transient
}

function uuid(id) {
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-8${id.slice(13, 16)}-${((parseInt(id[16], 16) & 3) | 8).toString(16)}${id.slice(17, 20)}-${id.slice(20, 32)}`
}

function userId(session, account) {
  const id = hash("ducc-oneapi-account", installation(), account)
  const sessionId = uuid(hash("ducc-oneapi-session", id, session))
  return `user_${id.slice(0, 16)}_account_${uuid(id)}_session_${sessionId}`
}

function afterWhitespace(text, offset) {
  while (" \t\r\n".includes(text[offset])) offset++
  return offset
}

// The input is already valid JSON. Locate the last top-level metadata value
// so the request's other values never pass through JSON serialization.
function metadataStart(text) {
  let depth = 0
  let valueStart
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      const start = i++
      while (text[i] !== '"') {
        if (text[i] === "\\") i++
        i++
      }
      if (depth === 1) {
        const colon = afterWhitespace(text, i + 1)
        if (text[colon] === ":" && JSON.parse(text.slice(start, i + 1)) === "metadata") {
          valueStart = afterWhitespace(text, colon + 1)
        }
      }
    } else if (char === "{" || char === "[") {
      depth++
    } else if (char === "}" || char === "]") {
      depth--
    }
  }
  return valueStart
}

export function messageSessionBody(body, session, account) {
  let text
  let parsed
  try {
    text = typeof body === "string" ? body
      : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? new TextDecoder("utf-8", { fatal: true }).decode(body)
      : ""
    parsed = JSON.parse(text)
  } catch {
    return body
  }
  if (typeof parsed?.model !== "string" || !parsed.model) return body
  const meta = parsed.metadata
  if (meta != null && (typeof meta !== "object" || Array.isArray(meta) || Object.hasOwn(meta, "user_id"))) return body
  const field = `"user_id":${JSON.stringify(userId(session, account))}`
  if (meta === undefined) {
    const end = text.lastIndexOf("}")
    return `${text.slice(0, end)},"metadata":{${field}}${text.slice(end)}`
  }
  const start = metadataStart(text)
  if (meta === null) return `${text.slice(0, start)}{${field}}${text.slice(start + 4)}`
  const comma = Object.keys(meta).length ? "," : ""
  return `${text.slice(0, start + 1)}${field}${comma}${text.slice(start + 1)}`
}
