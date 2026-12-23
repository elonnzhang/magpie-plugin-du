import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DECISION_MODELS, IMAGE_MODELS, MODELS } from "../lib/models.mjs"
import { DEFAULT_MODEL_SOURCES, parseModelOptions, readSignerCreds, readUserModels, requestModelId, resolveModelSource, saveSignerCred } from "../lib/model-sources.mjs"

const BILLABLE = [
  "ducc",
  "ducx",
  "generate-ducc",
  "generate-ducx",
  "generate-dush",
  "generate-dupi",
  "dush",
  "duoc",
  "dupi",
  "ai-worker",
  "ai-search",
  "ai-chat-box",
  "hermes",
]

describe("parseModelOptions and resolveModelSource", () => {
  test("defaults route Claude/Opus/Fable to ducc, GPT to ducx, DeepSeek to dush, leaving other families untouched", () => {
    const rules = parseModelOptions(undefined, BILLABLE)
    expect(rules.fallback).toBe("account")

    const claudeIds = MODELS.map(([id]) => id).filter((id) => /^(Claude|Opus|Fable)\b/i.test(id))
    const gptIds = [...MODELS, ...IMAGE_MODELS].map(([id]) => id).filter((id) => /^gpt-/i.test(id))
    const deepseekIds = MODELS.map(([id]) => id).filter((id) => /^deepseek-/i.test(id))
    const otherIds = [...MODELS, ...IMAGE_MODELS, ...DECISION_MODELS]
      .map(([id]) => id)
      .filter((id) => !claudeIds.includes(id) && !gptIds.includes(id) && !deepseekIds.includes(id))

    expect(claudeIds.length).toBeGreaterThan(0)
    expect(gptIds.length).toBeGreaterThan(0)
    expect(deepseekIds.length).toBeGreaterThan(0)
    for (const id of claudeIds) expect(resolveModelSource(id, rules), id).toBe("ducc")
    for (const id of gptIds) expect(resolveModelSource(id, rules), id).toBe("ducx")
    for (const id of deepseekIds) expect(resolveModelSource(id, rules), id).toBe("dush")
    for (const id of otherIds) expect(resolveModelSource(id, rules), id).toBeNull()
  })

  test("exact rules beat globs regardless of order, globs match in order case-insensitively, and empty value cancels later globs", () => {
    const warnings = []
    const rules = parseModelOptions(
      {
        modelSources: {
          "gpt-*": "ducx",
          "gpt-image-2": "ducc",
          "Opus 5.5": "",
          "Opus*": "ducc",
          "DeepSeek-*": "dush",
          "*": "hermes",
          "Bad*": "zulu",
        },
        modelSourceFallback: "error",
      },
      BILLABLE,
      { warn: (m) => warnings.push(m) },
    )
    expect(rules.fallback).toBe("error")
    expect(warnings).toHaveLength(1)
    expect(resolveModelSource("gpt-6.3-astra", rules)).toBe("ducx")
    expect(resolveModelSource("gpt-image-2", rules)).toBe("ducc")
    expect(resolveModelSource("GPT-IMAGE-2", rules)).toBe("ducc")
    expect(resolveModelSource("Opus 5.5", rules)).toBeNull()
    expect(resolveModelSource("Opus 5", rules)).toBe("ducc")
    expect(resolveModelSource("deepseek-v4.1-flash", rules)).toBe("dush")
    expect(resolveModelSource("GLM-5.3", rules)).toBe("hermes")
  })

  test("passing an empty modelSources object disables the defaults", () => {
    const rules = parseModelOptions({ modelSources: {} }, BILLABLE)
    expect(resolveModelSource("Opus 5.5", rules)).toBeNull()
    expect(resolveModelSource("gpt-6.3-astra", rules)).toBeNull()
    expect(DEFAULT_MODEL_SOURCES).toEqual({
      "Claude*": "ducc",
      "Opus*": "ducc",
      "Fable*": "ducc",
      "gpt-*": "ducx",
      "deepseek-*": "dush",
    })
  })
})

describe("requestModelId", () => {
  test("extracts model ids from JSON bodies, Gemini URLs, and multipart image edit bodies", async () => {
    expect(await requestModelId({ url: "https://gw/v1/messages", headers: new Headers({ "content-type": "application/json" }), body: JSON.stringify({ model: "Opus 5.5" }) })).toBe("Opus 5.5")
    expect(
      await requestModelId({
        url: "https://gw/v1/responses",
        headers: new Headers(),
        body: new TextEncoder().encode(JSON.stringify({ model: "gpt-6.3-astra" })),
      }),
    ).toBe("gpt-6.3-astra")
    expect(await requestModelId({ url: "https://gw/v1/models/gemini-3.1-flash-image-preview:streamGenerateContent?alt=sse", headers: new Headers(), body: "{}" })).toBe(
      "gemini-3.1-flash-image-preview",
    )
    expect(await requestModelId({ url: "https://gw/v1beta/models/gemini-3-pro-image-preview:generateContent", headers: new Headers(), body: null })).toBe(
      "gemini-3-pro-image-preview",
    )

    const form = new FormData()
    form.append("model", "gpt-image-2")
    form.append("prompt", "draw")
    expect(await requestModelId({ url: "https://gw/v1/images/edits", headers: new Headers(), body: form })).toBe("gpt-image-2")

    const enc = new Response(form)
    const ct = enc.headers.get("content-type")
    const raw = await enc.arrayBuffer()
    expect(await requestModelId({ url: "https://gw/v1/images/edits", headers: new Headers({ "content-type": ct }), body: raw })).toBe("gpt-image-2")

    expect(await requestModelId({ url: "https://gw/v1/models", headers: new Headers(), body: null })).toBe("")
  })
})

describe("signer credential cache", () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "oneapi-signer-creds-"))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  test("persists per-signer credentials atomically with mode 0600 and ignores malformed entries", async () => {
    const env = { MAGPIE_ONEAPI_DATA_DIR: dir }
    expect(await readSignerCreds(env)).toEqual({})

    await Promise.all([
      saveSignerCred("u\0ducx", { access: "tok-x", header: '{"source":"ducx","username":"u"}', expires: 12345 }, env),
      saveSignerCred("u\0ducc", { access: "tok-c", header: '{"source":"ducc","username":"u"}', expires: 67890 }, env),
    ])
    expect(await readSignerCreds(env)).toEqual({
      "u\0ducx": { access: "tok-x", header: '{"source":"ducx","username":"u"}', expires: 12345 },
      "u\0ducc": { access: "tok-c", header: '{"source":"ducc","username":"u"}', expires: 67890 },
    })
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "signer-creds.json")).mode & 0o777).toBe(0o600)
    }

    writeFileSync(join(dir, "signer-creds.json"), JSON.stringify({ ok: { access: "a", header: "h", expires: 1 }, bad: { access: "" } }))
    expect(await readSignerCreds(env)).toEqual({ ok: { access: "a", header: "h", expires: 1 } })
  })

  test("readUserModels preserves manually added models from magpie providers.json", async () => {
    const env = { XDG_CONFIG_HOME: dir }
    expect(await readUserModels("baidu-oneapi", env)).toEqual([])

    mkdirSync(join(dir, "magpie"), { recursive: true })
    writeFileSync(
      join(dir, "magpie", "providers.json"),
      JSON.stringify({
        providers: [
          { id: "other", models: ["ignore-me"] },
          { id: "baidu-oneapi", models: ["Opus 5.5", "gpt-6.3-astra-低风控", "custom-hidden-model"] },
          { id: "baidu-oneapi-plugin", models: ["plugin-hidden-model"] },
        ],
      }),
    )
    expect(await readUserModels("baidu-oneapi", env)).toEqual(["Opus 5.5", "gpt-6.3-astra-低风控", "custom-hidden-model", "plugin-hidden-model"])
  })
})
