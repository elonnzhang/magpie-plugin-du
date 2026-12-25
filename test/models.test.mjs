import { describe, expect, test } from "bun:test"
import { DECISION_MODELS, EFFORTS, GEMINI_NPM, IMAGE_MODELS, IMAGE_NPM, INPUTS, MODELS, RESPONSES_NPM, configModel, isDecisionId, isResponsesId, providerModel, publicModelId, specOf, upstreamModelId } from "../lib/models.mjs"

// what the gateway's /v1/models gave on 2026-12-25
const GATEWAY = [
  "DeepSeek-V4-Flash", "DeepSeek-V4-Pro", "DeepSeek-V4.1-Flash", "DeepSeek-V4.1-Flash-1214", "ERNIE-5.5-Flash-Preview", "ERNIE-Light-DT-1.0",
  "GLM-5.2", "GLM-5.3", "GLM-5.3-Flash", "GLM-5.4", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra", "Grok-4.6", "Grok-4.7",
  "Kimi K2.6", "Kimi K3", "Kimi K3.1 Pro", "Kimi K3.2 Flash", "MiniMax-M3", "MiniMax-M4", "Opus 5.5",
]
// gone from the gateway's list, kept in the table
const KEPT = [
  "Claude Haiku 5.5", "Claude Haiku 4.5", "Claude Sonnet 5.5", "Claude Sonnet 5", "Claude Sonnet 4.6", "Opus 5", "Opus 4.8", "Fable 5.2 尝鲜", "Fable 5.1",
  "gpt-6.3-astra-低风控", "gpt-6.2-sol-低风控", "gpt-6.2-astra-低风控", "gpt-6.2-astra", "gpt-6-astra", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
  "Gemini 4 Carbon", "Gemini 4 Neon", "Gemini 4 Argon", "Gemini 4 Hydrogen", "Gemini 3.8 Flash", "Gemini 3.7 Flash", "Grok-4.5", "Kimi-K2.7-Code",
]

describe("specOf", () => {
  test("finds a model whatever its spelling: case, spaces, hyphens", () => {
    const k = specOf("Kimi K2.6")
    expect(k).toMatchObject({ id: "Kimi K2.6", name: "Kimi K2.6", context: 262_144, output: 262_144, input: ["text", "image", "video"] })
    expect(specOf("kimi-k2.6")).toEqual({ ...k, id: "kimi-k2.6" })
    expect(specOf("KIMI_K2.6")).toEqual({ ...k, id: "KIMI_K2.6" })
  })

  test("keeps the efforts models.dev lists for a model, none for one that only switches thinking on or off", () => {
    expect(specOf("GLM-5.3")).toMatchObject({ context: 1_000_000, output: 131_072, efforts: ["low", "high", "max"], input: ["text"] })
    expect(specOf("DeepSeek-V4.1-Flash").efforts).toEqual(["low", "high", "max"])
    expect(specOf("gpt-5.6-sol").efforts).toEqual(["none", "low", "medium", "high", "xhigh", "max"])
    expect(specOf("Kimi K2.6").efforts).toEqual([])
    expect(specOf("MiniMax-M3").efforts).toEqual([])
    expect(specOf("Claude Haiku 5.5").efforts).toEqual(["low", "medium", "high", "xhigh", "max"])
  })

  test("Opus shows as a Claude model, found by the gateway's id", () => {
    expect(specOf("Opus 5.5")).toMatchObject({ id: "Opus 5.5", name: "Claude Opus 5.5" })
    expect(specOf("opus-4.8").name).toBe("Claude Opus 4.8")
    expect(configModel("Opus 5").name).toBe("Claude Opus 5")
    expect(MODELS.filter(([id]) => /^opus/i.test(id)).map(([, name]) => name)).toEqual(["Claude Opus 5.5", "Claude Opus 5", "Claude Opus 4.8"])
  })

  test("a model the table doesn't know gets the plain defaults, named by its id", () => {
    expect(specOf("Brand-New 1")).toEqual({ id: "Brand-New 1", name: "Brand-New 1", context: 200_000, output: 32_000, efforts: [], input: ["text"] })
  })

  test("MiniMax-M4's output is the gateway's limit, 262144", () => {
    expect(specOf("MiniMax-M4")).toMatchObject({ context: 1_000_000, output: 262_144 })
    expect(configModel("MiniMax-M4").limit).toEqual({ context: 1_000_000, output: 262_144 })
    expect(specOf("MiniMax-M3").output).toBe(524_288)
  })

  test("gpt-6.1-terra and Kimi K3.2 Flash have the limits, efforts and inputs models.dev lists", () => {
    expect(specOf("gpt-6.1-terra")).toMatchObject({ name: "gpt-6.1-terra", context: 1_050_000, output: 128_000, efforts: ["none", "low", "medium", "high", "xhigh", "max"], input: ["text", "image", "pdf"] })
    expect(configModel("gpt-6.1-terra").provider).toEqual({ npm: RESPONSES_NPM })
    expect(specOf("Kimi K3.2 Flash")).toMatchObject({ name: "Kimi K3.2 Flash", context: 1_048_576, output: 1_048_576, efforts: ["low", "high", "max"], input: ["text", "image", "video"] })
    expect(specOf("kimi-k3.2-flash").name).toBe("Kimi K3.2 Flash")
  })

  test("Fable 5.2 and gpt-6.2 have the limits, efforts and inputs their makers list, found by the gateway's id", () => {
    const efforts = ["low", "medium", "high", "xhigh", "max"]
    const input = ["text", "image", "pdf"]
    expect(specOf("Fable 5.2 尝鲜")).toMatchObject({ id: "Fable 5.2 尝鲜", name: "Claude Fable 5.2 尝鲜", context: 1_000_000, output: 128_000, efforts, input })
    expect(specOf("fable-5.2").name).toBe("Claude Fable 5.2 尝鲜")
    for (const id of ["gpt-6.2-sol", "gpt-6.2-astra"]) expect(specOf(id)).toMatchObject({ name: id, context: 1_050_000, output: 128_000, efforts, input })
    expect(configModel("gpt-6.2-sol").variants).toEqual({ low: {}, medium: {}, high: {}, xhigh: {}, max: {} })
  })

  test("gpt-6.1-sol is found however it is spelled", () => {
    expect(specOf("gpt-6.1-sol").name).toBe("gpt-6.1-sol")
    expect(specOf("GPT-6.1 Sol").name).toBe("gpt-6.1-sol")
  })

  test("DeepSeek-V4.1-Flash-1214, Kimi K3.1 Pro and gpt-6.3-astra have the limits, efforts and inputs their makers list", () => {
    expect(specOf("DeepSeek-V4.1-Flash-1214")).toEqual({
      id: "DeepSeek-V4.1-Flash-1214",
      name: "DeepSeek-V4.1-Flash-1214",
      context: 1_048_576,
      output: 393_216,
      efforts: ["low", "high", "max"],
      input: ["text", "image"],
    })
    expect(specOf("deepseek v4.1 flash 1214").name).toBe("DeepSeek-V4.1-Flash-1214")
    expect(specOf("DeepSeek-V4.1-Flash").context).toBe(1_000_000)
    expect(specOf("Kimi K3.1 Pro")).toEqual({
      id: "Kimi K3.1 Pro",
      name: "Kimi K3.1 Pro",
      context: 1_048_576,
      output: 1_048_576,
      efforts: ["low", "high", "max"],
      input: ["text", "image", "video"],
    })
    expect(specOf("gpt-6.3-astra")).toMatchObject({
      name: "gpt-6.3-astra",
      context: 1_050_000,
      output: 128_000,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      input: ["text", "image", "audio", "pdf"],
    })
    // squashed spellings pick the base model, not its -低风控 row; exact ids keep their own
    expect(specOf("GPT-6.3 Astra").name).toBe("gpt-6.3-astra")
    expect(specOf("GPT-6.2 Sol").name).toBe("gpt-6.2-sol")
    expect(specOf("gpt-6.2-astra-低风控").name).toBe("gpt-6.2-astra-低风控")
    expect(specOf("gpt-6.3-astra-低风控").name).toBe("gpt-6.3-astra-低风控")
    expect(specOf("gpt-6.2-sol-低风控").name).toBe("gpt-6.2-sol-低风控")
  })
})

describe("configModel", () => {
  test("the limits, tool use, inputs and one variant per effort", () => {
    expect(configModel("GLM-5.3")).toEqual({
      name: "GLM-5.3",
      limit: { context: 1_000_000, output: 131_072 },
      tool_call: true,
      reasoning: true,
      modalities: { input: ["text"] },
      variants: { low: {}, high: {}, max: {} },
    })
  })

  test("no variants for a model without efforts; every input it reads", () => {
    expect(configModel("Kimi K2.6")).not.toHaveProperty("variants")
    expect(configModel("Opus 5.5").modalities.input).toEqual(["text", "image", "pdf"])
    expect(configModel("Gemini 3.7 Flash").modalities.input).toEqual(["text", "image", "video", "audio", "pdf"])
  })

  test("GPT chat models use @ai-sdk/openai (Responses), Claude and other chat models keep @ai-sdk/anthropic (Messages), and GPT image models keep @ai-sdk/openai-compatible", () => {
    const tpl = { id: "Opus 5.5", providerID: "baidu-oneapi", api: { id: "Opus 5.5", url: "https://gw/v1", npm: "@ai-sdk/anthropic" }, limit: { context: 1000000, output: 128000 } }
    for (const id of ["gpt-6.3-astra-低风控", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.4-preview"]) {
      expect(isResponsesId(id), id).toBe(true)
      expect(configModel(id).provider, id).toEqual({ npm: RESPONSES_NPM })
      expect(providerModel(id, { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" }).api.npm, id).toBe(RESPONSES_NPM)
    }
    for (const id of ["Opus 5.5", "Claude Sonnet 5.5", "Fable 5.2 尝鲜", "DeepSeek-V4.1-Flash", "GLM-5.3"]) {
      expect(isResponsesId(id), id).toBe(false)
      expect(configModel(id).provider, id).toBeUndefined()
      expect(providerModel(id, { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" }).api.npm, id).toBe("@ai-sdk/anthropic")
    }
    expect(isResponsesId("gpt-image-2")).toBe(false)
    expect(configModel("gpt-image-2").provider).toEqual({ npm: IMAGE_NPM })
  })

  test("a model the table doesn't know is 200K in and 32K out", () => {
    expect(configModel("Brand-New 1").limit).toEqual({ context: 200_000, output: 32_000 })
  })

  test("Magpie can match old model picks without inheriting the template's former IDs", () => {
    const tpl = { id: "Fable 5.2 exp", former: ["Fable 5.2 尝鲜"] }
    for (const [id] of MODELS) {
      const pub = publicModelId(id)
      const former = id === pub ? undefined : [id]
      expect(configModel(pub).former, pub).toEqual(former)
      expect(providerModel(pub, { tpl }).former, pub).toEqual(former)
    }
  })

  test("other non-ASCII model IDs also round-trip through a printable Codex routing hint", () => {
    for (const id of ["DeepSeek-V4-Flash-内部", "Fable 6 预览", "模型 100%", "gpt-6.3-astra-低风控", "gpt-6.3-astra-内部-低风控"]) {
      const pub = publicModelId(id)
      const hint = `model=baidu-oneapi/${pub};tier=priority`
      expect(hint).toMatch(/^[\x20-\x7e]+$/)
      expect(new Headers({ "x-codex-routing-hint": hint }).get("x-codex-routing-hint")).toBe(hint)
      expect(upstreamModelId(pub)).toBe(id)
    }
  })

  test("maps non-ASCII gateway IDs to pure-ASCII public IDs while preserving display name and upstream api.id", () => {
    const tpl = { id: "Opus 5.5", providerID: "baidu-oneapi", api: { id: "Opus 5.5", url: "https://gw/v1", npm: "@ai-sdk/anthropic" }, limit: { context: 1000000, output: 128000 } }
    for (const [upstream, pub] of [
      ["gpt-6.3-astra-低风控", "gpt-6.3-astra-low-risk"],
      ["gpt-6.2-sol-低风控", "gpt-6.2-sol-low-risk"],
      ["gpt-6.2-astra-低风控", "gpt-6.2-astra-low-risk"],
      ["gpt-6.4-astra-低风控", "gpt-6.4-astra-low-risk"],
      ["Fable 5.2 尝鲜", "Fable 5.2 exp"],
    ]) {
      expect(publicModelId(upstream)).toBe(pub)
      expect(upstreamModelId(pub)).toBe(upstream)
      expect(upstreamModelId(upstream)).toBe(upstream)
      expect(pub).toMatch(/^[\x20-\x7e]+$/)
    }

    // ASCII models (including -Preview/-preview/exp suffixes) pass through unchanged
    for (const id of ["Opus 5.5", "gpt-6.3-astra", "ERNIE-5.5-Flash-Preview", "gemini-3.1-flash-image-preview", "Some Model exp"]) {
      expect(publicModelId(id), id).toBe(id)
      expect(upstreamModelId(id), id).toBe(id)
    }

    // Every built-in model row produces a printable ASCII public ID (safe for HTTP/WS headers)
    for (const [id] of [...MODELS, ...IMAGE_MODELS, ...DECISION_MODELS]) {
      expect(publicModelId(id), id).toMatch(/^[\x20-\x7e]+$/)
    }

    expect(specOf("gpt-6.3-astra-low-risk")).toMatchObject({
      id: "gpt-6.3-astra-low-risk",
      name: "gpt-6.3-astra-低风控",
      context: 1_050_000,
      output: 128_000,
      input: ["text", "image", "audio", "pdf"],
    })
    expect(configModel("gpt-6.3-astra-low-risk")).toMatchObject({
      id: "gpt-6.3-astra-低风控",
      name: "gpt-6.3-astra-低风控",
      provider: { npm: RESPONSES_NPM },
    })
    expect(providerModel("gpt-6.3-astra-low-risk", { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })).toMatchObject({
      id: "gpt-6.3-astra-low-risk",
      name: "gpt-6.3-astra-低风控",
      api: { id: "gpt-6.3-astra-低风控", npm: RESPONSES_NPM },
    })

    expect(configModel("Fable 5.2 exp")).toMatchObject({
      id: "Fable 5.2 尝鲜",
      name: "Claude Fable 5.2 尝鲜",
    })
    expect(providerModel("Fable 5.2 exp", { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })).toMatchObject({
      id: "Fable 5.2 exp",
      name: "Claude Fable 5.2 尝鲜",
      api: { id: "Fable 5.2 尝鲜", npm: "@ai-sdk/anthropic" },
    })
  })
})

describe("the table", () => {
  test("is the gateway's list and the models kept, no more and no fewer", () => {
    expect(MODELS.map(([id]) => id).sort()).toEqual([...GATEWAY, ...KEPT].sort())
  })

  test("is grouped by maker: Claude, GPT, Gemini, Grok, DeepSeek, GLM, Kimi, MiniMax, ERNIE", () => {
    const maker = (id) => (/^(opus|claude|fable)/i.test(id) ? "Claude" : /^gpt/i.test(id) ? "GPT" : id.split(/[-\s]/)[0])
    const order = MODELS.map(([id]) => maker(id)).filter((m, i, all) => m !== all[i - 1])
    expect(order).toEqual(["Claude", "GPT", "Gemini", "Grok", "DeepSeek", "GLM", "Kimi", "MiniMax", "ERNIE"])
  })

  test("puts the newer of a line first: Opus 5.5 before Opus 5, gpt-6.2-sol before gpt-6.1-sol", () => {
    const version = (id) => /\d+(?:\.\d+)*/.exec(id)?.[0]
    const line = (id) => id.replace(version(id), "#")
    const newer = (a, b) => {
      const [x, y] = [a, b].map((v) => v.split(".").map(Number))
      for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
      return false
    }
    const last = new Map()
    for (const [id] of MODELS) {
      if (!version(id)) continue
      const before = last.get(line(id))
      if (before) expect(newer(version(before), version(id)), `${before} before ${id}`).toBe(true)
      last.set(line(id), id)
    }
  })

  test("each model once, with limits, known efforts, and text among its known inputs", () => {
    const ids = MODELS.map(([id]) => id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const [id, name, context, efforts = [], input = ["text"], output] of MODELS) {
      expect(specOf(id).name, id).toBe(name)
      expect(name, id).toBeString()
      expect(Number.isInteger(context) && context > 0, id).toBe(true)
      expect(Number.isInteger(output) && output > 0 && output <= context, id).toBe(true)
      for (const e of efforts) expect(EFFORTS, id).toContain(e)
      expect(input, id).toContain("text")
      for (const i of input) expect(INPUTS, id).toContain(i)
    }
  })
})

describe("image models", () => {
  test("lists Grok, GPT and Gemini image models once each with their protocol and output modalities", () => {
    const ids = IMAGE_MODELS.map(([id]) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual([
      "grok-imagine-image-2.0",
      "grok-imagine-image-quality",
      "grok-imagine-image",
      "gpt-image-2.6-sunburst",
      "gpt-image-2.6-flare",
      "gpt-image-2.5-sunburst",
      "gpt-image-2.5-flare",
      "gpt-image-2",
      "gemini-3.1-flash-image-preview",
      "gemini-3-pro-image-preview",
    ])
    for (const [id, name, npm, input, outputs] of IMAGE_MODELS) {
      expect(specOf(id)).toMatchObject({ id, name, npm, input, outputs })
      expect(input, id).toContain("text")
      expect(outputs, id).toContain("image")
    }
  })

  test("configModel and providerModel declare OpenAI-compatible image-only models for Grok/GPT and Google multimodal models for Gemini", () => {
    const tpl = { id: "Opus 5.5", providerID: "baidu-oneapi", api: { id: "Opus 5.5", url: "https://gw/v1", npm: "@ai-sdk/anthropic" }, limit: { context: 1000000, output: 128000 } }
    for (const id of ["grok-imagine-image", "gpt-image-2"]) {
      expect(configModel(id)).toEqual({
        name: specOf(id).name,
        provider: { npm: IMAGE_NPM },
        tool_call: false,
        reasoning: false,
        modalities: { input: ["text", "image"], output: ["image"] },
      })
      expect(providerModel(id, { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })).toMatchObject({
        id,
        api: { id, url: "https://gw/v1", npm: IMAGE_NPM },
        capabilities: {
          toolcall: false,
          reasoning: false,
          attachment: true,
          input: { text: true, image: true, video: false, audio: false, pdf: false },
          output: { text: false, image: true, video: false, audio: false, pdf: false },
        },
        variants: {},
      })
    }

    expect(configModel("gemini-3.1-flash-image-preview")).toEqual({
      name: "Gemini 3.1 Flash Image Preview",
      provider: { npm: GEMINI_NPM },
      limit: { context: 131_072, output: 32_768 },
      tool_call: false,
      reasoning: false,
      modalities: { input: ["text", "image"], output: ["text", "image"] },
    })
    expect(providerModel("gemini-3-pro-image-preview", { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })).toMatchObject({
      id: "gemini-3-pro-image-preview",
      api: { id: "gemini-3-pro-image-preview", url: "https://gw/v1", npm: GEMINI_NPM },
      limit: { context: 131_072, output: 32_768 },
      capabilities: {
        toolcall: false,
        reasoning: false,
        attachment: true,
        input: { text: true, image: true, video: false, audio: false, pdf: false },
        output: { text: true, image: true, video: false, audio: false, pdf: false },
      },
      variants: {},
    })
  })
})

describe("decision models", () => {
  test("lists jev-latest and nimble-latest and recognizes versioned decision ids", () => {
    expect(DECISION_MODELS.map(([id]) => id)).toEqual(["jev-latest", "nimble-latest"])
    expect(isDecisionId("jev-latest")).toBe(true)
    expect(isDecisionId("jev-1.13.0")).toBe(true)
    expect(isDecisionId("nimble-latest")).toBe(true)
    expect(isDecisionId("GLM-5.3")).toBe(false)
    expect(specOf("jev-1.13.0")).toMatchObject({ id: "jev-1.13.0", name: "jev-1.13.0", decides: true })
  })

  test("configModel and providerModel mark decision models with decides: true and no text output", () => {
    const tpl = { id: "Opus 5.5", providerID: "baidu-oneapi", api: { id: "Opus 5.5", url: "https://gw/v1", npm: "@ai-sdk/anthropic" }, limit: { context: 1000000, output: 128000 } }
    for (const [id, name] of DECISION_MODELS) {
      expect(configModel(id)).toEqual({
        name,
        decides: true,
        tool_call: false,
        reasoning: false,
        modalities: { input: ["text"], output: [] },
      })
      expect(providerModel(id, { tpl, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })).toMatchObject({
        id,
        name,
        decides: true,
        limit: { context: 0, output: 0 },
        capabilities: {
          toolcall: false,
          reasoning: false,
          attachment: false,
          input: { text: true, image: false, video: false, audio: false, pdf: false },
          output: { text: false, image: false, video: false, audio: false, pdf: false },
        },
        variants: {},
      })
    }
  })

  test("providerModel strips decides and rate from tpl and restores chat capabilities", () => {
    const polluted = {
      id: "jev-latest",
      providerID: "baidu-oneapi",
      decides: true,
      rate: "5x",
      options: { keep: true },
      api: { id: "jev-latest", url: "https://gw/v1", npm: "@ai-sdk/anthropic" },
      limit: { context: 0, output: 0 },
      capabilities: {
        toolcall: false,
        reasoning: false,
        attachment: false,
        input: { text: true, image: false, video: false, audio: false, pdf: false },
        output: { text: false, image: false, video: false, audio: false, pdf: false },
      },
    }
    const chat = providerModel("GLM-5.3", { tpl: polluted, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })
    expect(chat.decides).toBeUndefined()
    expect(chat.rate).toBeUndefined()
    expect(chat.options).toEqual({ keep: true })
    expect(chat.capabilities).toMatchObject({
      toolcall: true,
      reasoning: true,
      output: { text: true, image: false, video: false, audio: false, pdf: false },
    })

    const img = providerModel("grok-imagine-image", { tpl: polluted, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })
    expect(img.decides).toBeUndefined()
    expect(img.rate).toBeUndefined()

    const dec = providerModel("jev-latest", { tpl: polluted, url: "https://gw/v1", npm: "@ai-sdk/anthropic" })
    expect(dec.decides).toBe(true)
    expect(dec.rate).toBeUndefined()
  })
})
