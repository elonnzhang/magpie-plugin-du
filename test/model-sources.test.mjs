import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DECISION_MODELS, IMAGE_MODELS, MODELS } from "../lib/models.mjs"
import { DEFAULT_MODEL_SOURCES, parseModelOptions, readSignerCreds, readUserModels, requestModelId, resolveModelSource, rewriteRequestModel, saveSignerCred } from "../lib/model-sources.mjs"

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

  test("modelSourceRules preserves wildcard order after options are serialized", () => {
    const rules = parseModelOptions({ modelSourceRules: [{ pattern: "gpt-*", source: "ducx" }, { pattern: "*", source: "ducc" }] }, BILLABLE)
    expect(resolveModelSource("gpt-6.3-astra", rules)).toBe("ducx")
    expect(resolveModelSource("GLM-5.3", rules)).toBe("ducc")
  })

  test("resolves exact and glob rules across both ASCII public IDs and upstream non-ASCII IDs", () => {
    const rules = parseModelOptions(
      {
        modelSources: {
          "gpt-6.3-astra-低风控": "ducc",
          "gpt-6.2-sol-low-risk": "",
          "*-低风控": "dush",
          "gpt-*": "ducx",
        },
      },
      BILLABLE,
    )
    expect(resolveModelSource("gpt-6.3-astra-low-risk", rules)).toBe("ducc")
    expect(resolveModelSource("gpt-6.3-astra-低风控", rules)).toBe("ducc")
    expect(resolveModelSource("gpt-6.2-sol-low-risk", rules)).toBeNull()
    expect(resolveModelSource("gpt-6.2-sol-低风控", rules)).toBeNull()
    expect(resolveModelSource("gpt-6.2-astra-low-risk", rules)).toBe("dush")
    expect(resolveModelSource("gpt-6.3-astra", rules)).toBe("ducx")
  })

  test("the public exact rule wins even when the host already substituted the upstream ID", () => {
    const rules = parseModelOptions({ modelSources: { "gpt-6.3-astra-低风控": "ducc", "gpt-6.3-astra-low-risk": null, "gpt-*": "ducx" } }, BILLABLE)
    for (const id of ["gpt-6.3-astra-低风控", "gpt-6.3-astra-low-risk", "GPT-6.3-ASTRA-LOW-RISK"]) {
      expect(resolveModelSource(id, rules), id).toBeNull()
    }
    const legacy = parseModelOptions({ modelSources: { "gpt-6.3-astra-低风控": "ducc", "gpt-*": "ducx" } }, BILLABLE)
    expect(resolveModelSource("GPT-6.3-ASTRA-LOW-RISK", legacy)).toBe("ducc")
  })
})

describe("rewriteRequestModel", () => {
  test("only the effective top-level key is replaced, including JSON escapes and quotes inside strings", () => {
    const raw = String.raw`{"model":"first","nested":{"model":"keep"},"text":"\"model\": \"keep\"", "\u006dodel" : "Fable 5.2 \u0065xp"}`
    expect(rewriteRequestModel(raw)).toBe(raw.replace(/"Fable.*"}/, '"Fable 5.2 尝鲜"}'))
    expect(rewriteRequestModel(raw.slice(0, -1))).toBe(raw.slice(0, -1))
  })

  test("leaves unrelated native ASCII models alone, even when their suffix resembles an alias", () => {
    for (const model of ["odd-low-risk", "gpt-custom-low-risk", "Fable custom exp", "custom%20model"]) {
      const body = JSON.stringify({ model })
      expect(rewriteRequestModel(body)).toBe(body)
    }
  })

  test("rewrites top-level ASCII alias back to upstream model ID without touching nested fields or numeric formatting", () => {
    const raw = '{"model":"gpt-6.3-astra-low-risk","temperature":0.0,"big":9007199254740993,"input":[{"role":"user","model":"gpt-6.3-astra-low-risk"}]}'
    const rewritten = rewriteRequestModel(raw)
    expect(rewritten).toBe('{"model":"gpt-6.3-astra-低风控","temperature":0.0,"big":9007199254740993,"input":[{"role":"user","model":"gpt-6.3-astra-low-risk"}]}')

    const fable = rewriteRequestModel(new TextEncoder().encode('{"model":"Fable 5.2 exp","max_tokens":16}'))
    expect(fable).toBe('{"model":"Fable 5.2 尝鲜","max_tokens":16}')

    const already = '{"model":"gpt-6.3-astra-低风控","input":"hi"}'
    expect(rewriteRequestModel(already)).toBe(already)

    const plain = '{"model":"gpt-6.3-astra","input":"hi"}'
    expect(rewriteRequestModel(plain)).toBe(plain)

    const binary = new Uint8Array([0xff, 0xfe, 0x00, 0x01])
    expect(rewriteRequestModel(binary)).toBe(binary)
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

  test("independent processes merge their signer records without rolling back newer writes", async () => {
    const env = { MAGPIE_ONEAPI_DATA_DIR: dir }
    const moduleUrl = new URL("../lib/model-sources.mjs", import.meta.url).href
    const names = ["ducc", "ducx", "generate-ducc", "generate-ducx"]
    const children = names.map((name) => Bun.spawn([process.execPath, "--no-env-file", "-e", `
      import { saveSignerCred } from ${JSON.stringify(moduleUrl)}
      await saveSignerCred(${JSON.stringify(name)}, { access: "fixture", header: "{}", expires: 200 })
    `], { env, cwd: dir, stdout: "ignore", stderr: "pipe" }))
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0, 0, 0])
    await saveSignerCred("ducc", { access: "old", header: "{}", expires: 100 }, env)
    const records = await readSignerCreds(env)
    expect(Object.keys(records).sort()).toEqual(names.sort())
    expect(records.ducc.expires).toBe(200)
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

  test("a custom provider with its own endpoint cannot inject models into the plugin", async () => {
    const env = { XDG_CONFIG_HOME: dir }
    mkdirSync(join(dir, "magpie"), { recursive: true })
    const providers = [{ id: "baidu-oneapi", responses: "https://example.invalid/v1", models: ["private"] }, { id: "baidu-oneapi-plugin", models: ["kept"] }]
    writeFileSync(join(dir, "magpie", "providers.json"), JSON.stringify({ providers }))
    for (const id of ["baidu-oneapi", "baidu-oneapi-plugin", "baidu-oneapi-plugin#2"]) expect(await readUserModels(id, env)).toEqual(["kept"])
  })
})
