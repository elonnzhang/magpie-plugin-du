import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const DAY = 24 * 3600e3
const minute = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`

// a fake ducc whose token, header timestamp and failure the test sets
let dir
const set = (name, value) => writeFileSync(join(dir, name), value)
const runs = () => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").trim().split("\n").length : 0)
function fakeDucc() {
  const path = join(dir, "ducc")
  writeFileSync(
    path,
    String.raw`#!/bin/sh
d="${dir}"
echo run >> "$d/runs"
[ "$BAIDU_CC_DEBUG" = 1 ] || exit 1
[ -e "$d/fail" ] && exit 1
ts=$(cat "$d/ts"); tok=$(cat "$d/token")
printf '%s\n' "[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to $tok" >&2
printf '%s\n' "  ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:{\\\"source\\\":\\\"ducc\\\",\\\"username\\\":\\\"u\\\",\\\"repo\\\":\\\"r\\\",\\\"x-source-auth-timestamp\\\":\\\"$ts\\\",\\\"x-source-auth-signature\\\":\\\"sig-$ts\\\"}" >&2
exit 1
`,
  )
  chmodSync(path, 0o700)
  return path
}

// the gateway: what each request carried, answered as the test says
const seen = []
let answer = () => Response.json({ ok: true })
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const headers = Object.fromEntries(req.headers)
    seen.push({ method: req.method, path: new URL(req.url).pathname, headers, body: await req.text() })
    return answer(req, headers)
  },
})
afterAll(() => server.stop(true))

let n = 0
// each test its own copy of the plugin: what it remembers (a failed run's
// backoff) doesn't reach the next
async function plugin() {
  const { BaiduOneAPIPlugin } = await import(`../index.mjs?copy=${++n}`)
  const stored = { auth: undefined, saves: [] }
  const client = { auth: { set: async ({ path, body }) => (stored.saves.push({ path, body }), (stored.auth = body)) } }
  return { hooks: await BaiduOneAPIPlugin({ client }), stored, getAuth: async () => stored.auth }
}
const env = {}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oneapi-plugin-test-"))
  for (const k of ["MAGPIE_DUCC_PATH", "MAGPIE_ONEAPI_BASE", "MAGPIE_ONEAPI_HOME"]) env[k] = process.env[k]
  process.env.MAGPIE_DUCC_PATH = fakeDucc()
  process.env.MAGPIE_ONEAPI_BASE = `http://127.0.0.1:${server.port}/v1`
  delete process.env.MAGPIE_ONEAPI_HOME
  set("token", "token-1")
  set("ts", minute(Date.now() - 3600e3))
  seen.length = 0
  answer = () => Response.json({ ok: true })
})
afterEach(() => {
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  rmSync(dir, { recursive: true, force: true })
})

// signIn signs in as the GUI does: the method's authorize, then its callback
async function signIn(p, label = "ducc") {
  const m = p.hooks.auth.methods.find((x) => x.label === label)
  const a = await m.authorize()
  expect(a).toMatchObject({ url: "", method: "auto" })
  const r = await a.callback()
  if (r.type === "success") {
    const { type: _t, ...fields } = r
    p.stored.auth = { type: "oauth", ...fields }
  }
  return r
}

describe("sign-in", () => {
  test("a method for each client, its header good for 7 days", async () => {
    const p = await plugin()
    expect(p.hooks.auth.methods.map((m) => [m.type, m.label])).toEqual([["oauth", "ducc"], ["oauth", "ducx"]])
    const issued = Date.parse(readFileSync(join(dir, "ts"), "utf8"))
    const r = await signIn(p)
    expect(r).toMatchObject({ type: "success", access: "token-1", source: "ducc", accountId: "u", expires: issued + 7 * DAY })
    expect(JSON.parse(r.header)).toMatchObject({ source: "ducc", repo: "", "x-source-auth-timestamp": minute(issued) })
    expect(r.refresh).toStartWith("ducc:")
    expect(p.hooks.auth.refreshLead).toBe(DAY)
  })

  test("fails, saying why, when the client gives nothing or a header past its days", async () => {
    const p = await plugin()
    set("fail", "")
    expect(await signIn(p)).toMatchObject({ type: "failed", error: expect.stringContaining("did not return COMATE_CUSTOM_HEADER") })
    rmSync(join(dir, "fail"))
    set("ts", minute(Date.now() - 8 * DAY))
    expect(await signIn(p)).toMatchObject({ type: "failed", error: expect.stringContaining("past its 7 days") })
  })
})
describe("auth.refresh", () => {
  test("the client signs anew; one no newer is a failure, not run again for a while", async () => {
    const p = await plugin()
    await signIn(p)
    const was = p.stored.auth
    set("token", "token-2")
    set("ts", minute(Date.now()))
    const got = await p.hooks.auth.refresh(structuredClone(was))
    expect(got).toMatchObject({ access: "token-2", source: "ducc", expires: Date.parse(minute(Date.now())) + 7 * DAY })
    expect(got.refresh).not.toBe(was.refresh)
    expect(JSON.parse(got.header)["x-source-auth-timestamp"]).toBe(minute(Date.now()))

    // the client's cache, its auth server down: the same header again
    const before = runs()
    await expect(p.hooks.auth.refresh({ ...was, ...got })).rejects.toThrow("no newer")
    expect(runs()).toBe(before + 1)
    expect(await p.hooks.auth.refresh({ ...was, ...got })).toBeUndefined()
    expect(runs()).toBe(before + 1)
  })

  test("leaves an account it didn't sign in alone", async () => {
    const p = await plugin()
    expect(await p.hooks.auth.refresh({ type: "oauth", access: "x", expires: 1 })).toBeUndefined()
    expect(runs()).toBe(0)
  })
})

describe("requests", () => {
  test("carry the token both ways and the header, over what the gateway set", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.baseURL).toBe(process.env.MAGPIE_ONEAPI_BASE)
    expect(o.apiKey).toBe("token-1")
    const res = await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: new Headers({ "anthropic-version": "2023-06-01", authorization: "Bearer magpie", "content-type": "application/json" }),
      body: '{"model":"Opus 5.5"}',
    })
    expect(res.status).toBe(200)
    const [r] = seen
    expect(r).toMatchObject({ method: "POST", path: "/v1/messages", body: '{"model":"Opus 5.5"}' })
    expect(r.headers).toMatchObject({
      "x-api-key": "token-1",
      authorization: "Bearer token-1",
      comate_custom_header: p.stored.auth.header,
      "anthropic-version": "2023-06-01",
    })
  })
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })

  test("a header past its 7 days is renewed before it is sent, and kept", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth = { ...p.stored.auth, expires: Date.now() - 1000 }
    set("ts", minute(Date.now()))
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.saves).toHaveLength(1)
    expect(p.stored.saves[0].path).toEqual({ id: "baidu-oneapi" })
    expect(p.stored.saves[0].body).toMatchObject({ type: "oauth", source: "ducc", accountId: "u" })
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
    expect(JSON.parse(seen[0].headers.comate_custom_header)["x-source-auth-timestamp"]).toBe(minute(Date.now()))
  })

  test("is refused, never sent, when its header expired and can't be renewed", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth = { ...p.stored.auth, expires: Date.now() - 1000 }
    set("fail", "")
    const o = await p.hooks.auth.loader(p.getAuth)
    const res = await post(o)
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
    expect((await res.json()).error.message).toContain("did not return COMATE_CUSTOM_HEADER")
    expect(seen).toHaveLength(0)
    // a second request inside the backoff doesn't run the client again
    const before = runs()
    expect((await post(o)).status).toBe(401)
    expect(runs()).toBe(before)
  })

  test("a 401 is tried once more with credentials signed anew", async () => {
    const p = await plugin()
    await signIn(p)
    const first = p.stored.auth.header
    answer = (req, h) => (h.comate_custom_header === first ? Response.json({ error: "bad header" }, { status: 401 }) : Response.json({ ok: true }))
    set("ts", minute(Date.now()))
    set("token", "token-2")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["token-1", "token-2"])
    expect(p.stored.auth.access).toBe("token-2")
  })
})
describe("models", () => {
  // the list OpenCode's provider info gives the hook: config models built
  async function given(p) {
    const cfg = {}
    await p.hooks.config(cfg)
    const c = cfg.provider["baidu-oneapi"]
    expect(c).toMatchObject({ npm: "@ai-sdk/anthropic", api: process.env.MAGPIE_ONEAPI_BASE })
    const models = Object.fromEntries(
      Object.entries(c.models).map(([id, m]) => [id, { id, providerID: "baidu-oneapi", name: m.name, api: { id, url: c.api, npm: c.npm }, limit: m.limit }]),
    )
    return { id: "baidu-oneapi", models }
  }

  test("the gateway's list, without System One's jev, every model on Messages", async () => {
    const p = await plugin()
    await signIn(p)
    answer = (req) => Response.json({ data: [{ id: "Opus 5.5" }, { id: "jev-latest" }, { id: "GLM-9", name: "GLM 9" }] })
    const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
    expect(Object.keys(got)).toEqual(["Opus 5.5", "GLM-9"])
    expect(got["GLM-9"]).toMatchObject({ id: "GLM-9", name: "GLM 9", api: { id: "GLM-9", npm: "@ai-sdk/anthropic" } })
    expect(seen[0]).toMatchObject({ method: "GET", path: "/v1/models" })
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
  })

  test("the list it was given when the gateway's fails", async () => {
    const p = await plugin()
    await signIn(p)
    const g = await given(p)
    answer = () => new Response("down", { status: 502 })
    expect(await p.hooks.provider.models(g, { auth: p.stored.auth })).toBe(g.models)
    expect(await p.hooks.provider.models(g, {})).toBe(g.models)
  })
})
