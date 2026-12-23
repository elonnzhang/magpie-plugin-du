// Wire adaptation for OneAPI image models:
// - Grok Imagine (/v1/images/generations and /v1/images/edits): OneAPI limits
//   size to six values, rejects OpenAI-only options, and parses /images/edits
//   as multipart/form-data before converting upstream to xAI.
// - Gemini (/v1beta/models/{id}:generateContent): magpie sends @ai-sdk/google
//   requests to {loader.baseURL}/models/{id}:streamGenerateContent?alt=sse,
//   under /v1 instead of /v1beta, and expects an SSE stream back.

const GROK_MODEL = /^grok-imagine-image/i
const GROK_SIZES = [
  ["1024x1024", 1],
  ["1536x1024", 1536 / 1024],
  ["1024x1536", 1024 / 1536],
  ["1792x1024", 1792 / 1024],
  ["1024x1792", 1024 / 1792],
]
const GROK_UNSUPPORTED = ["quality", "background", "output_format", "complexity"]
const GEMINI_PATH = /\/models\/[^/?#]+:(streamGenerateContent|generateContent)\/?$/i
const GEMINI_V1 = /\/v1(\/models\/[^/?#]+:(?:stream)?generateContent)\/?$/i

// grokImageSize maps a requested size or aspect ratio onto the sizes OneAPI's
// Grok Imagine channel accepts: auto, 1024x1024, 1536x1024, 1024x1536,
// 1792x1024 or 1024x1792.
export function grokImageSize(size) {
  const s = String(size ?? "").trim().toLowerCase()
  if (!s) return ""
  if (s === "auto") return "auto"
  if (GROK_SIZES.some(([k]) => k === s)) return s
  const m = /^(\d+(?:\.\d+)?)\s*[x:]\s*(\d+(?:\.\d+)?)$/.exec(s)
  if (m) {
    const w = Number(m[1])
    const h = Number(m[2])
    if (w > 0 && h > 0) {
      const target = w / h
      let best = GROK_SIZES[0][0]
      let diff = Infinity
      for (const [key, ratio] of GROK_SIZES) {
        const d = Math.abs(Math.log(target / ratio))
        if (d < diff) {
          diff = d
          best = key
        }
      }
      return best
    }
  }
  return "auto"
}

// geminiV1BetaUrl rewrites a Gemini generateContent URL from /v1/models/... to
// /v1beta/models/..., and returns the non-streaming fallback URL when streaming.
export function geminiV1BetaUrl(rawUrl) {
  let u
  try {
    u = new URL(rawUrl)
  } catch {
    return null
  }
  if (!GEMINI_PATH.test(u.pathname)) return null
  u.pathname = u.pathname.replace(/\/$/, "")
  if (GEMINI_V1.test(u.pathname)) {
    u.pathname = u.pathname.replace(GEMINI_V1, "/v1beta$1")
  } else if (/^\/models\//i.test(u.pathname)) {
    u.pathname = `/v1beta${u.pathname}`
  }
  const stream = /:streamGenerateContent\/?$/i.test(u.pathname)
  let fallbackUrl = null
  if (stream) {
    const fb = new URL(u)
    fb.pathname = fb.pathname.replace(/:streamGenerateContent$/i, ":generateContent")
    fb.searchParams.delete("alt")
    fallbackUrl = fb.toString()
  }
  return { url: u.toString(), stream, fallbackUrl }
}

// jsonToSseResponse wraps a non-SSE JSON Gemini reply as text/event-stream so
// magpie's Gemini stream reader can consume inlineData and usageMetadata.
export async function jsonToSseResponse(res) {
  if (!res.ok) return res
  const ct = (res.headers.get("content-type") ?? "").toLowerCase()
  if (ct.includes("text/event-stream")) return res
  const text = await res.text()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const sse = items.map((item) => `data: ${JSON.stringify(item)}\n\n`).join("")
  const headers = new Headers(res.headers)
  headers.set("content-type", "text/event-stream; charset=utf-8")
  headers.delete("content-length")
  headers.delete("content-encoding")
  return new Response(sse, { status: res.status, statusText: res.statusText, headers })
}

function decodeText(body) {
  if (typeof body === "string") return body
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body)
  return null
}

function cleanGrokJson(data) {
  if (typeof data.size === "string") {
    const s = grokImageSize(data.size)
    if (s) data.size = s
    else delete data.size
  }
  for (const k of GROK_UNSUPPORTED) delete data[k]
}

async function encodeMultipart(form, headers) {
  const enc = new Response(form)
  const ct = enc.headers.get("content-type")
  const raw = await enc.arrayBuffer()
  const nextHeaders = new Headers(headers)
  nextHeaders.set("content-type", ct)
  nextHeaders.delete("content-length")
  return { headers: nextHeaders, body: raw }
}

function dataUrlToBlob(raw) {
  if (typeof raw !== "string") return null
  const m = /^data:([^;,]+)?;base64,(.+)$/i.exec(raw.trim())
  if (!m) return null
  return new Blob([Buffer.from(m[2], "base64")], { type: m[1] || "image/png" })
}

// prepareImageRequest adapts OneAPI image requests (Grok sizes & multipart
// edits, Gemini /v1beta routing) while leaving chat and GPT requests untouched.
export async function prepareImageRequest({ url, method, headers, body }) {
  if (method.toUpperCase() !== "POST") return { url, headers, body, gemini: null }
  const gemini = geminiV1BetaUrl(url)
  if (gemini) return { url: gemini.url, headers, body, gemini }

  const pathname = url.split(/[?#]/, 1)[0]
  const ct = (headers.get("content-type") ?? "").toLowerCase()

  if (/\/images\/generations\/?$/.test(pathname) && ct.includes("application/json") && body != null) {
    const text = decodeText(body)
    if (text != null) {
      try {
        const data = JSON.parse(text)
        if (typeof data?.model === "string" && GROK_MODEL.test(data.model)) {
          cleanGrokJson(data)
          const nextHeaders = new Headers(headers)
          nextHeaders.delete("content-length")
          return { url, headers: nextHeaders, body: JSON.stringify(data), gemini: null }
        }
      } catch {}
    }
    return { url, headers, body, gemini: null }
  }

  if (/\/images\/edits\/?$/.test(pathname) && body != null) {
    if (body instanceof FormData || ct.includes("multipart/form-data")) {
      try {
        const form = body instanceof FormData ? body : await new Response(body, { headers: { "content-type": headers.get("content-type") } }).formData()
        const model = String(form.get("model") ?? "").trim()
        if (!GROK_MODEL.test(model)) return { url, headers, body, gemini: null }
        const nextForm = new FormData()
        for (const [k, v] of form.entries()) {
          if (GROK_UNSUPPORTED.includes(k)) continue
          if (k === "size") {
            const s = grokImageSize(String(v ?? ""))
            if (s) nextForm.append("size", s)
            continue
          }
          if (v instanceof Blob) nextForm.append(k, v, v.name || "image.png")
          else nextForm.append(k, String(v))
        }
        const encoded = await encodeMultipart(nextForm, headers)
        return { url, headers: encoded.headers, body: encoded.body, gemini: null }
      } catch {
        return { url, headers, body, gemini: null }
      }
    }
    if (ct.includes("application/json")) {
      const text = decodeText(body)
      if (text != null) {
        try {
          const data = JSON.parse(text)
          if (typeof data?.model === "string" && GROK_MODEL.test(data.model)) {
            const input = data.image ?? data.images
            const items = Array.isArray(input) ? input : [input]
            const asImage = (item) => dataUrlToBlob(typeof item === "string" ? item : (item?.url ?? item?.image_url))
            const blobs = items.map(asImage)
            const mask = asImage(data.mask)
            if (blobs.length > 0 && blobs.every(Boolean) && (data.mask == null || mask)) {
              const nextForm = new FormData()
              nextForm.append("model", data.model)
              for (const key of ["prompt", "user", "response_format"]) {
                if (typeof data[key] === "string") nextForm.append(key, data[key])
              }
              if (mask) nextForm.append("mask", mask, "mask.png")
              if (Number.isInteger(data.n) && data.n > 1) nextForm.append("n", String(data.n))
              const size = typeof data.size === "string" ? grokImageSize(data.size) : ""
              if (size) nextForm.append("size", size)
              const field = blobs.length === 1 ? "image" : "image[]"
              blobs.forEach((blob, i) => nextForm.append(field, blob, `image${i}.png`))
              const encoded = await encodeMultipart(nextForm, headers)
              return { url, headers: encoded.headers, body: encoded.body, gemini: null }
            }
          }
        } catch {}
      }
    }
  }

  return { url, headers, body, gemini: null }
}
