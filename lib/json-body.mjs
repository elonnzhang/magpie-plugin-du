// Edit selected fields in the original JSON. Re-serializing the whole body
// would round large integer arguments in tool calls.
export function parseJsonBody(body) {
  try {
    const text = typeof body === "string" ? body
      : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? new TextDecoder("utf-8", { fatal: true }).decode(body)
      : null
    if (text != null) return { text, data: JSON.parse(text) }
  } catch {}
  return null
}

function afterWhitespace(text, offset) {
  while (offset < text.length && " \t\r\n".includes(text[offset])) offset++
  return offset
}

export function jsonStringEnd(text, start) {
  let i = start + 1
  while (i < text.length && text[i] !== '"') {
    if (text[i] === "\\") i++
    i++
  }
  return i
}

// Only called on valid JSON. Like JSON.parse, take the last matching key.
export function fieldStart(text, key) {
  let depth = 0
  let valueStart
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      const start = i
      i = jsonStringEnd(text, start)
      if (depth === 1) {
        const colon = afterWhitespace(text, i + 1)
        if (text[colon] === ":" && JSON.parse(text.slice(start, i + 1)) === key) {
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
