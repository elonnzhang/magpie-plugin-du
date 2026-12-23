import { describe, expect, test } from "bun:test"
import { geminiV1BetaUrl, grokImageSize, jsonToSseResponse, prepareImageRequest } from "../lib/images.mjs"

describe("grokImageSize", () => {
  test("keeps OneAPI's six documented sizes and snaps ratios or larger dimensions to the nearest one", () => {
    for (const valid of ["auto", "1024x1024", "1536x1024", "1024x1536", "1792x1024", "1024x1792"]) {
      expect(grokImageSize(valid)).toBe(valid)
    }
    expect(grokImageSize("AUTO")).toBe("auto")
    expect(grokImageSize("1024X1536")).toBe("1024x1536")
    expect(grokImageSize("")).toBe("")
    expect(grokImageSize("1:1")).toBe("1024x1024")
    expect(grokImageSize("2048x2048")).toBe("1024x1024")
    expect(grokImageSize("16:9")).toBe("1792x1024")
    expect(grokImageSize("2048x1152")).toBe("1792x1024")
    expect(grokImageSize("9:16")).toBe("1024x1792")
    expect(grokImageSize("3:2")).toBe("1536x1024")
    expect(grokImageSize("4:3")).toBe("1536x1024")
    expect(grokImageSize("2:3")).toBe("1024x1536")
    expect(grokImageSize("3:4")).toBe("1024x1536")
    expect(grokImageSize("2K")).toBe("auto")
  })
})

describe("geminiV1BetaUrl", () => {
  test("normalizes a trailing slash before building both Gemini endpoints", () => {
    for (const prefix of ["v1/", "v1beta/", ""]) {
      expect(geminiV1BetaUrl(`https://gw/${prefix}models/gemini:streamGenerateContent/?alt=sse`)).toEqual({
        url: "https://gw/v1beta/models/gemini:streamGenerateContent?alt=sse",
        stream: true,
        fallbackUrl: "https://gw/v1beta/models/gemini:generateContent",
      })
    }
  })

  test("rewrites /v1/models/:streamGenerateContent and :generateContent to /v1beta", () => {
    expect(geminiV1BetaUrl("https://oneapi-comate.baidu-int.com/v1/models/gemini-3.1-flash-image-preview:streamGenerateContent?alt=sse")).toEqual({
      url: "https://oneapi-comate.baidu-int.com/v1beta/models/gemini-3.1-flash-image-preview:streamGenerateContent?alt=sse",
      stream: true,
      fallbackUrl: "https://oneapi-comate.baidu-int.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent",
    })
    expect(geminiV1BetaUrl("https://oneapi-comate.baidu-int.com/v1/models/gemini-3-pro-image-preview:generateContent")).toEqual({
      url: "https://oneapi-comate.baidu-int.com/v1beta/models/gemini-3-pro-image-preview:generateContent",
      stream: false,
      fallbackUrl: null,
    })
    expect(geminiV1BetaUrl("https://oneapi-comate.baidu-int.com/v1/messages")).toBeNull()
  })
})

describe("jsonToSseResponse", () => {
  test("leaves real SSE and non-2xx responses untouched, and wraps JSON objects or arrays as SSE", async () => {
    const sseRes = new Response('data: {"ok":true}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } })
    expect(await jsonToSseResponse(sseRes)).toBe(sseRes)

    const errRes = Response.json({ error: "bad" }, { status: 400 })
    expect(await jsonToSseResponse(errRes)).toBe(errRes)

    const single = await jsonToSseResponse(Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }))
    expect(single.headers.get("content-type")).toStartWith("text/event-stream")
    expect(await single.text()).toBe('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n')

    const list = await jsonToSseResponse(Response.json([{ a: 1 }, { b: 2 }]))
    expect(await list.text()).toBe('data: {"a":1}\n\ndata: {"b":2}\n\n')
  })
})

describe("prepareImageRequest", () => {
  test("Grok edits preserve the supplied mask and response options or leave the JSON intact", async () => {
    const image = "data:image/png;base64,QUJD"
    const input = { model: "grok-imagine-image", image, mask: { url: image }, user: "fixture", response_format: "b64_json" }
    const request = { url: "https://gw/v1/images/edits", method: "POST", headers: new Headers({ "content-type": "application/json" }) }
    const result = await prepareImageRequest({ ...request, body: JSON.stringify(input) })
    const form = await new Response(result.body, { headers: result.headers }).formData()
    expect(await form.get("mask").text()).toBe("ABC")
    expect(form.get("user")).toBe(input.user)
    expect(form.get("response_format")).toBe(input.response_format)
    const body = JSON.stringify({ ...input, mask: "https://example.invalid/mask.png" })
    expect((await prepareImageRequest({ ...request, body })).body).toBe(body)
  })

  test("normalizes Grok /images/generations size and drops unsupported OpenAI-only fields, leaving GPT untouched", async () => {
    const grok = await prepareImageRequest({
      url: "https://gw/v1/images/generations",
      method: "POST",
      headers: new Headers({ "content-type": "application/json", "content-length": "999" }),
      body: JSON.stringify({ model: "grok-imagine-image", prompt: "a cat", n: 1, size: "2048x1152", quality: "high", background: "opaque", output_format: "png", complexity: "high" }),
    })
    expect(grok.headers.has("content-length")).toBe(false)
    expect(JSON.parse(grok.body)).toEqual({ model: "grok-imagine-image", prompt: "a cat", n: 1, size: "1792x1024" })

    const gptBody = JSON.stringify({ model: "gpt-image-2", prompt: "a cat", size: "2048x1152", quality: "high" })
    const gpt = await prepareImageRequest({
      url: "https://gw/v1/images/generations",
      method: "POST",
      headers: new Headers({ "content-type": "application/json" }),
      body: gptBody,
    })
    expect(gpt.body).toBe(gptBody)
  })

  test("keeps /images/edits as multipart/form-data for Grok with normalized size and stripped unsupported fields, converts JSON data-URL edits to multipart, and leaves GPT untouched", async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const singleForm = new FormData()
    singleForm.append("model", "grok-imagine-image-2.0")
    singleForm.append("prompt", "pencil sketch")
    singleForm.append("size", "16:9")
    singleForm.append("quality", "high")
    singleForm.append("background", "opaque")
    singleForm.append("output_format", "png")
    singleForm.append("complexity", "high")
    singleForm.append("n", "1")
    singleForm.append("image", new Blob([png], { type: "image/png" }), "cat.png")
    const singleReq = new Request("https://gw/v1/images/edits", { method: "POST", body: singleForm })
    const singleHeaders = new Headers(singleReq.headers)
    singleHeaders.set("content-length", "999")
    const singleRaw = await singleReq.arrayBuffer()
    const singleOut = await prepareImageRequest({
      url: singleReq.url,
      method: "POST",
      headers: singleHeaders,
      body: singleRaw,
    })
    expect(singleOut.headers.get("content-type")).toStartWith("multipart/form-data; boundary=")
    expect(singleOut.headers.has("content-length")).toBe(false)
    const parsedSingle = await new Response(singleOut.body, { headers: singleOut.headers }).formData()
    expect(parsedSingle.get("model")).toBe("grok-imagine-image-2.0")
    expect(parsedSingle.get("prompt")).toBe("pencil sketch")
    expect(parsedSingle.get("size")).toBe("1792x1024")
    expect(parsedSingle.get("n")).toBe("1")
    for (const dropped of ["quality", "background", "output_format", "complexity"]) {
      expect(parsedSingle.get(dropped)).toBeNull()
    }
    expect(new Uint8Array(await parsedSingle.get("image").arrayBuffer())).toEqual(png)

    const multiForm = new FormData()
    multiForm.append("model", "grok-imagine-image")
    multiForm.append("prompt", "combine")
    multiForm.append("n", "2")
    multiForm.append("image[]", new Blob([png], { type: "image/png" }), "a.png")
    multiForm.append("image[]", new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }), "b.jpg")
    const multiReq = new Request("https://gw/v1/images/edits", { method: "POST", body: multiForm })
    const multiHeaders = new Headers(multiReq.headers)
    const multiOut = await prepareImageRequest({
      url: multiReq.url,
      method: "POST",
      headers: multiHeaders,
      body: await multiReq.arrayBuffer(),
    })
    expect(multiOut.headers.get("content-type")).toStartWith("multipart/form-data; boundary=")
    const parsedMulti = await new Response(multiOut.body, { headers: multiOut.headers }).formData()
    expect(parsedMulti.get("model")).toBe("grok-imagine-image")
    expect(parsedMulti.get("n")).toBe("2")
    const imgs = parsedMulti.getAll("image[]")
    expect(imgs).toHaveLength(2)
    expect(new Uint8Array(await imgs[0].arrayBuffer())).toEqual(png)
    expect(new Uint8Array(await imgs[1].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))

    const gptForm = new FormData()
    gptForm.append("model", "gpt-image-2")
    gptForm.append("prompt", "add a hat")
    gptForm.append("image[]", new Blob([png], { type: "image/png" }), "cat.png")
    const gptReq = new Request("https://gw/v1/images/edits", { method: "POST", body: gptForm })
    const gptHeaders = new Headers(gptReq.headers)
    const gptRaw = await gptReq.arrayBuffer()
    const gptOut = await prepareImageRequest({
      url: gptReq.url,
      method: "POST",
      headers: gptHeaders,
      body: gptRaw,
    })
    expect(gptOut.headers.get("content-type")).toStartWith("multipart/form-data")
    expect(gptOut.body).toBe(gptRaw)

    const directGrokForm = new FormData()
    directGrokForm.append("model", "grok-imagine-image-2.0")
    directGrokForm.append("prompt", "direct formdata")
    directGrokForm.append("size", "1:1")
    directGrokForm.append("quality", "high")
    directGrokForm.append("image", new Blob([png], { type: "image/png" }), "cat.png")
    const directGrokOut = await prepareImageRequest({
      url: "https://gw/v1/images/edits",
      method: "POST",
      headers: new Headers(),
      body: directGrokForm,
    })
    expect(directGrokOut.headers.get("content-type")).toStartWith("multipart/form-data; boundary=")
    const parsedDirect = await new Response(directGrokOut.body, { headers: directGrokOut.headers }).formData()
    expect(parsedDirect.get("model")).toBe("grok-imagine-image-2.0")
    expect(parsedDirect.get("size")).toBe("1024x1024")
    expect(parsedDirect.get("quality")).toBeNull()
    expect(new Uint8Array(await parsedDirect.get("image").arrayBuffer())).toEqual(png)

    const directGptOut = await prepareImageRequest({
      url: "https://gw/v1/images/edits",
      method: "POST",
      headers: new Headers(),
      body: gptForm,
    })
    expect(directGptOut.body).toBe(gptForm)

    const jsonOut = await prepareImageRequest({
      url: "https://gw/v1/images/edits",
      method: "POST",
      headers: new Headers({ "content-type": "application/json" }),
      body: JSON.stringify({
        model: "grok-imagine-image-2.0",
        prompt: "from json",
        size: "16:9",
        quality: "high",
        image: { url: `data:image/png;base64,${Buffer.from(png).toString("base64")}`, type: "image_url" },
      }),
    })
    expect(jsonOut.headers.get("content-type")).toStartWith("multipart/form-data; boundary=")
    const parsedJson = await new Response(jsonOut.body, { headers: jsonOut.headers }).formData()
    expect(parsedJson.get("model")).toBe("grok-imagine-image-2.0")
    expect(parsedJson.get("prompt")).toBe("from json")
    expect(parsedJson.get("size")).toBe("1792x1024")
    expect(parsedJson.get("quality")).toBeNull()
    expect(new Uint8Array(await parsedJson.get("image").arrayBuffer())).toEqual(png)
  })
})
