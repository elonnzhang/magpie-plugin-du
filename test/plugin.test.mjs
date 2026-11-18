import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MODELS } from "../lib/models.mjs"
import { dayRange } from "../lib/quota.mjs"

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

// a fake ducx: a different source and token, same user
function fakeDucx() {
  const path = join(dir, "ducx")
  writeFileSync(
    path,
    String.raw`#!/bin/sh
d="${dir}"
echo run >> "$d/runs"
[ "$BAIDU_CC_DEBUG" = 1 ] || exit 1
ts=$(cat "$d/ts")
printf '%s\n' "[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to token-x" >&2
printf '%s\n' "  ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:{\\\"source\\\":\\\"ducx\\\",\\\"username\\\":\\\"u\\\",\\\"x-source-auth-timestamp\\\":\\\"$ts\\\",\\\"x-source-auth-signature\\\":\\\"sig\\\"}" >&2
exit 1
`,
  )
  chmodSync(path, 0o700)
  return path
}

// a fake du-generate-auth: for the agent it is asked for, it prints what the
// real one does — the token and a header with that agent as its source, at
// the version the real script reports for it
const GENERATED_VERSION = { ducc: "2.1.76", ducx: "10.168.0.1", dush: "0.1.1-rc.3" }
const generated = (agent, { token = `gen-${agent}`, ts = minute(Date.now() - 3600e3), os = "linux" } = {}) =>
  set(
    `gen-${agent}.json`,
    JSON.stringify({
      username: "u",
      modelToken: token,
      sessionKey: "k",
      header: JSON.stringify({ agentId: `${agent}:user:u`, username: "u", source: agent, sourceVersion: GENERATED_VERSION[agent], os, repo: "r", "x-source-auth-timestamp": ts, "x-source-auth-signature": `sig-${agent}-${ts}` }),
    }),
  )
function fakeGenerate() {
  const path = join(dir, "du-generate-auth")
  writeFileSync(
    path,
    `#!/bin/bash
d="${dir}"
echo "gen $2" >> "$d/runs"
[ -e "$d/fail-gen" ] && { echo 'du-generate-auth: jwt/model returned {"code":401}' >&2; exit 1; }
cat "$d/gen-$2.json"
`,
  )
  for (const a of ["ducc", "ducx", "dush"]) generated(a)
  return path
}
const generatedRuns = () => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").split("\n").filter((l) => l.startsWith("gen ")) : [])

// the gateway: what each request carried, answered as the test says
const seen = []
let answer = () => Response.json({ ok: true })
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const headers = Object.fromEntries(req.headers)
    seen.push({ method: req.method, path: new URL(req.url).pathname, search: new URL(req.url).search, headers, body: await req.text() })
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
  for (const k of ["MAGPIE_DUCC_PATH", "MAGPIE_DUCX_PATH", "MAGPIE_GENERATE_AUTH_PATH", "MAGPIE_ONEAPI_BASE", "MAGPIE_ONEAPI_HOME", "MAGPIE_ONEAPI_BROWSER", "XDG_CONFIG_HOME"]) env[k] = process.env[k]
  process.env.MAGPIE_DUCC_PATH = fakeDucc()
  // only ducc is faked; point ducx at nothing so sign-in doesn't run a real one
  process.env.MAGPIE_DUCX_PATH = join(dir, "no-ducx")
  // likewise du-generate-auth: the real one would ask the auth server
  process.env.MAGPIE_GENERATE_AUTH_PATH = join(dir, "no-generate")
  process.env.MAGPIE_ONEAPI_BASE = `http://127.0.0.1:${server.port}/v1`
  // no browser in tests: capture fails fast, so a sign-in gets no quota cookies
  process.env.MAGPIE_ONEAPI_BROWSER = join(dir, "no-browser")
  delete process.env.MAGPIE_ONEAPI_HOME
  // magpie's settings (Used or Left) are looked for here: none
  process.env.XDG_CONFIG_HOME = join(dir, "xdg")
  set("token", "token-1")
  set("ts", minute(Date.now() - 3600e3))
  seen.length = 0
  answer = () => Response.json({ ok: true })
})
afterEach(() => {
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  rmSync(dir, { recursive: true, force: true })
})

// signIn signs in as the GUI does: the method's authorize (with the chosen
// source, if any), then its callback
async function signIn(p, source) {
  const [m] = p.hooks.auth.methods
  const a = await m.authorize(source ? { source } : undefined)
  expect(a).toMatchObject({ url: "", method: "auto" })
  const r = await a.callback()
  if (r.type === "success") {
    const { type: _t, ...fields } = r
    p.stored.auth = { type: "oauth", ...fields }
  }
  return r
}

describe("sign-in", () => {
  test("one method; the header it reads is good for 7 days", async () => {
    const p = await plugin()
    expect(p.hooks.auth.methods.map((m) => [m.type, m.label])).toEqual([["oauth", "Baidu OneAPI"]])
    const issued = Date.parse(readFileSync(join(dir, "ts"), "utf8"))
    const r = await signIn(p)
    expect(r).toMatchObject({ type: "success", accountId: "u", active: "ducc", access: "token-1" })
    expect(r.sources.ducc).toMatchObject({ access: "token-1", expires: issued + 7 * DAY })
    expect(r.sources.ducx).toBeUndefined()
    expect(JSON.parse(r.header)).toMatchObject({ source: "ducc", repo: "", "x-source-auth-timestamp": minute(issued) })
    expect(p.hooks.auth.refreshLead).toBe(DAY)
  })

  test("picking another source folds it onto the one account", async () => {
    const p = await plugin()
    await signIn(p) // ducc
    await p.hooks.auth.loader(p.getAuth) // the plugin remembers the account
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const r = await signIn(p, "ducx")
    expect(r).toMatchObject({ type: "success", accountId: "u", active: "ducx" })
    expect(Object.keys(r.sources).sort()).toEqual(["ducc", "ducx"])
    expect(r.sources.ducx.access).toBe("token-x")
  })

  test("a billed-as source reuses ducc's header with its source overwritten", async () => {
    const p = await plugin()
    await signIn(p) // ducc
    await p.hooks.auth.loader(p.getAuth)
    const r = await signIn(p, "hermes")
    expect(r).toMatchObject({ type: "success", active: "hermes", access: "token-1" })
    expect(JSON.parse(r.header).source).toBe("hermes")
    expect(Object.keys(r.sources)).toEqual(["ducc"]) // no new client run
  })

  test("a sign-in keeps what this process just signed in, with no hook between", async () => {
    const p = await plugin()
    await signIn(p) // ducc
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const r = await signIn(p, "ducx")
    expect(Object.keys(r.sources).sort()).toEqual(["ducc", "ducx"])
  })

  test("a sign-in after the account was signed out starts from nothing", async () => {
    const p = await plugin()
    await signIn(p) // ducc
    await p.hooks.auth.loader(p.getAuth)
    p.stored.auth = undefined // logged out; the next hook finds no account
    await p.hooks.auth.loader(p.getAuth)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const r = await signIn(p, "ducx")
    expect(Object.keys(r.sources)).toEqual(["ducx"])
  })

  test("two instances of the same module keep separate accounts (per-instance known)", async () => {
    const { BaiduOneAPIPlugin } = await import(`../index.mjs?copy=iso-${++n}`)
    const inst = async () => {
      const stored = { auth: undefined }
      const hooks = await BaiduOneAPIPlugin({ client: { auth: { set: async ({ body }) => (stored.auth = body) } } })
      return { stored, hooks, getAuth: async () => stored.auth }
    }
    const run = async ({ hooks, stored }, source) => {
      const r = await (await hooks.auth.methods[0].authorize(source ? { source } : undefined)).callback()
      if (r.type === "success") stored.auth = { type: "oauth", ...(({ type: _t, ...f }) => f)(r) }
      return r
    }
    const a = await inst()
    const b = await inst()
    await run(a) // instance A signs in ducc
    await a.hooks.auth.loader(a.getAuth) // and remembers account u
    // B is a different instance: a billed-as sign-in with no prior sign-in must
    // sign its own header (run the client), never reuse A's remembered sources
    const before = runs()
    const r = await run(b, "hermes")
    expect(r).toMatchObject({ type: "success", active: "hermes" })
    expect(Object.keys(r.sources)).toEqual(["ducc"])
    expect(runs()).toBe(before + 1)
  })

  test("keeps the quota cookies when another source is picked", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth.cookies = [{ name: "session", value: "s" }]
    await p.hooks.auth.loader(p.getAuth)
    expect((await signIn(p, "hermes")).cookies).toEqual([{ name: "session", value: "s" }])
  })

  test("refuses a source that nothing bills as", async () => {
    const p = await plugin()
    expect(await signIn(p, "not-a-source")).toMatchObject({ type: "failed", error: expect.stringContaining("unknown source") })
    expect(runs()).toBe(0)
  })

  test("the quota choice signs a header first, so the account has a user, and fails on its own when there is no browser", async () => {
    const p = await plugin()
    const r = await signIn(p, "__quota__")
    expect(r).toMatchObject({ type: "failed", error: expect.stringContaining("MAGPIE_ONEAPI_BROWSER") })
    expect(runs()).toBe(1) // ducc signed before the browser was looked for
  })

  test("fails, saying why, when no client gives a usable header", async () => {
    const p = await plugin()
    set("fail", "")
    expect(await signIn(p)).toMatchObject({ type: "failed", error: expect.stringContaining("did not return COMATE_CUSTOM_HEADER") })
    rmSync(join(dir, "fail"))
    set("ts", minute(Date.now() - 8 * DAY))
    expect(await signIn(p)).toMatchObject({ type: "failed", error: expect.stringContaining("past its 7 days") })
  })
})
describe("auth.refresh", () => {
  test("each signed client signs anew; one no newer is a failure, not run again for a while", async () => {
    const p = await plugin()
    await signIn(p)
    const was = p.stored.auth
    set("token", "token-2")
    set("ts", minute(Date.now()))
    const got = await p.hooks.auth.refresh(structuredClone(was))
    expect(got).toMatchObject({ active: "ducc", access: "token-2" })
    expect(got.sources.ducc).toMatchObject({ access: "token-2", expires: Date.parse(minute(Date.now())) + 7 * DAY })
    expect(got.refresh).not.toBe(was.refresh)
    expect(JSON.parse(got.header)["x-source-auth-timestamp"]).toBe(minute(Date.now()))

    // the client's cache, its auth server down: no newer header → thrown, so magpie sees it
    const before = runs()
    await expect(p.hooks.auth.refresh({ ...was, ...got })).rejects.toThrow("no newer")
    expect(runs()).toBe(before + 1)
    expect(await p.hooks.auth.refresh({ ...was, ...got })).toBeUndefined()
    expect(runs()).toBe(before + 1)
  })

  test("a source that can't sign is kept while another does, and the account renews before the soonest to run out", async () => {
    const p = await plugin()
    await signIn(p)
    await p.hooks.auth.loader(p.getAuth)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    await signIn(p, "ducx")
    const was = structuredClone(p.stored.auth)
    expect(was.expires).toBe(Math.min(was.sources.ducc.expires, was.sources.ducx.expires))
    set("fail", "") // ducc can't sign; ducx still can
    set("ts", minute(Date.now()))
    const got = await p.hooks.auth.refresh(structuredClone(was))
    expect(got.sources.ducc).toEqual(was.sources.ducc)
    expect(got.sources.ducx.expires).toBe(Date.parse(minute(Date.now())) + 7 * DAY)
    expect(got.expires).toBe(Math.min(got.sources.ducc.expires, got.sources.ducx.expires))
    expect(got.expires).toBe(was.sources.ducc.expires) // ducc's, the soonest, not the active ducx's
  })

  test("is thrown when nothing could sign, and quiet inside the backoff", async () => {
    const p = await plugin()
    await signIn(p)
    set("fail", "")
    await expect(p.hooks.auth.refresh(structuredClone(p.stored.auth))).rejects.toThrow("did not return COMATE_CUSTOM_HEADER")
    expect(await p.hooks.auth.refresh(structuredClone(p.stored.auth))).toBeUndefined()
  })

  test("renews an account the single-client version saved, into the new shape", async () => {
    const p = await plugin()
    await signIn(p)
    const { sources, active: _a, cookies: _c, ...rest } = p.stored.auth
    const old = { ...rest, refresh: "ducc:old", source: "ducc", expires: sources.ducc.expires }
    set("ts", minute(Date.now()))
    const got = await p.hooks.auth.refresh(old)
    expect(got).toMatchObject({ type: "oauth", active: "ducc", accountId: "u" })
    expect(Object.keys(got.sources)).toEqual(["ducc"])
    expect(got.expires).toBe(Date.parse(minute(Date.now())) + 7 * DAY)
  })

  test("leaves an account it didn't sign in alone", async () => {
    const p = await plugin()
    expect(await p.hooks.auth.refresh({ type: "oauth", access: "x", expires: 1 })).toBeUndefined()
    expect(runs()).toBe(0)
  })
})

describe("auth.usage", () => {
  const withCookies = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: JSON.stringify({ username: "u" }), expires: Date.now() + DAY } }, cookies: [{ name: "session", value: "s" }] }
  const quota = { data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 4500, monthly_remaining_quota: 4500 } }

  test("an account with cookies shows the month's quota as one ¥ window", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = (req) => (new URL(req.url).pathname === "/api/mine/quota_info" ? Response.json(quota) : Response.json({ ok: true }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({
      user: "u",
      signIn: "kept",
      windows: [{ name: "本月额度已用", used: 50, display: "¥4500 / ¥9000", amount: 4500, limit: 9000, unit: "¥" }],
    })
    expect(seen.find((r) => r.path === "/api/mine/quota_info")).toBeTruthy()
  })

  const stat = (day) => ({ day, model_name: "claude-opus-5-5", source: "ducc", request_count: 1, quota: 500_000, prompt_tokens: 1000, completion_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 })
  const panel = (usage) => (req) => {
    const path = new URL(req.url).pathname
    if (path === "/api/mine/quota_info") return Response.json(quota)
    if (path === "/api/mine/usage_statistics") return usage(req)
    return new Response("no", { status: 404 })
  }

  test("adds today's and the week's spend and each client's, from one ask of the usage statistics", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    const r = dayRange()
    answer = panel(() => Response.json({ data: { daily_model_stats: [stat(r.today)] } }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u.windows.map((w) => [w.name, w.display])).toEqual([
      ["本月额度已用", "¥4500 / ¥9000"],
      ["今日已用", "¥2.00 · 1K tokens"],
      ["本周已用", "¥2.00 · 1K tokens"],
      ["", " · "],
      ["客户端 ducc", "¥2.00 · 1K tokens"],
    ])
    expect(u).not.toHaveProperty("balance")
    const asks = seen.filter((x) => x.path === "/api/mine/usage_statistics")
    expect(asks).toHaveLength(1)
    expect(asks[0].search).toBe(`?start_time=${r.from}&end_time=${r.today}&username=u`)
  })

  test("asks the panel by cookie alone when no username is known", async () => {
    const p = await plugin()
    p.stored.auth = { ...withCookies, accountId: "me", sources: { ducc: { access: "t", header: "{}", expires: Date.now() + DAY } } }
    answer = panel(() => Response.json({ data: { daily_model_stats: [] } }))
    await p.hooks.auth.usage(p.getAuth)
    const q = seen.find((r) => r.path === "/api/mine/quota_info")
    const s = seen.find((r) => r.path === "/api/mine/usage_statistics")
    expect(q.search).not.toContain("username") // not literally ?username=me
    expect(s.search).not.toContain("username")
  })

  test("with magpie set to show Left, the clients and the blank window are given the other way round", async () => {
    mkdirSync(join(dir, "xdg", "magpie"), { recursive: true })
    writeFileSync(join(dir, "xdg", "magpie", "settings.json"), '{"quotaLeft":true}')
    const p = await plugin()
    p.stored.auth = withCookies
    answer = panel(() => Response.json({ data: { daily_model_stats: [stat(dayRange().today)] } }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u.windows.map((w) => [w.name, w.used])).toEqual([
      ["本月额度剩余", 50],
      ["今日已用", expect.any(Number)],
      ["本周已用", expect.any(Number)],
      ["", 100],
      ["客户端 ducc", 0],
    ])
  })

  test("still shows the month's quota when the usage statistics fail", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = panel(() => new Response("down", { status: 500 }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({ signIn: "kept", windows: [{ name: "本月额度已用" }] })
    expect(u.windows).toHaveLength(1)
    expect(u).not.toHaveProperty("error")
  })

  test("asks to sign in again when only the usage statistics find the cookies lapsed", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = panel(() => new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } }))
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "expired" })
  })

  test("without cookies it asks to sign in (which opens the browser)", async () => {
    const p = await plugin()
    p.stored.auth = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: "{}", expires: Date.now() + DAY } } }
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("登录"), signIn: "expired" })
  })

  test("an account with no sources shows no quota card", async () => {
    const p = await plugin()
    p.stored.auth = { type: "oauth", access: "x" }
    expect(await p.hooks.auth.usage(p.getAuth)).toEqual({})
  })

  test("asks to sign in again on a 401, and on a 200 whose body says 401", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = () => new Response("unauthorized", { status: 401 })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "expired" })
    answer = () => Response.json({ code: 401, message: "login required", data: null })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "expired" })
  })

  test("an error page from a failing panel is an error, not an expired sign-in", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = () => new Response("<html><body>Bad Gateway</body></html>", { status: 502 })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: "quota_info: HTTP 502", signIn: "kept" })
  })

  test("asks to sign in again when the cookies have lapsed (SSO login page)", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = () => new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "expired" })
  })
})

describe("auth.usage keeping the cookies the SSO re-mints", () => {
  const realFetch = globalThis.fetch
  afterEach(() => (globalThis.fetch = realFetch))
  const stale = { name: "session", value: "old", domain: "oneapi.baidu-int.com", path: "/" }
  const account = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: JSON.stringify({ username: "u" }), expires: Date.now() + DAY } }, cookies: [stale] }

  // a panel on a baidu-int.com host whose old session cookie redirects once to mint a new one
  function panel() {
    const asks = []
    process.env.MAGPIE_ONEAPI_BASE = "https://oneapi.baidu-int.com/v1"
    globalThis.fetch = async (url, init) => {
      const u = new URL(url)
      const cookie = init?.headers?.cookie ?? ""
      asks.push(`${u.pathname} ${cookie}`)
      if (cookie.includes("session=old")) return new Response(null, { status: 302, headers: [["location", String(url)], ["set-cookie", "session=new; Path=/"]] })
      if (u.pathname === "/api/mine/quota_info") return Response.json({ data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 1 } })
      return Response.json({ data: { daily_model_stats: [] } })
    }
    return asks
  }

  test("saves the new cookie once, and the next ask needs no redirect", async () => {
    const p = await plugin()
    p.stored.auth = structuredClone(account)
    const asks = panel()
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({ signIn: "kept" })
    expect(u.windows[0]).toMatchObject({ name: "本月额度已用" })
    // quota_info redirects once; usage_statistics already carries the new cookie
    expect(asks).toEqual(["/api/mine/quota_info session=old", "/api/mine/quota_info session=new", "/api/mine/usage_statistics session=new"])
    expect(p.stored.saves).toHaveLength(1)
    expect(p.stored.saves[0].body.cookies).toEqual([{ ...stale, value: "new" }])
    expect(p.stored.saves[0].body).toMatchObject({ accountId: "u", active: "ducc" })

    asks.length = 0
    await p.hooks.auth.usage(p.getAuth)
    expect(asks).toEqual(["/api/mine/quota_info session=new", "/api/mine/usage_statistics session=new"])
    expect(p.stored.saves).toHaveLength(1)
  })

  test("a failed save doesn't fail the usage", async () => {
    const p = await plugin()
    p.stored.auth = structuredClone(account)
    panel()
    const hooks = await (await import(`../index.mjs?copy=save-fails`)).BaiduOneAPIPlugin({ client: { auth: { set: async () => Promise.reject(new Error("disk full")) } } })
    const u = await hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({ signIn: "kept" })
    expect(u.windows[0]).toMatchObject({ name: "本月额度已用" })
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
      // what magpie's gateway sends: its own User-Agent, and the Bun default
      // behind it. Both are replaced by ducc's.
      headers: new Headers({ "anthropic-version": "2023-06-01", authorization: "Bearer magpie", "content-type": "application/json", "user-agent": "magpie/0.1.1290" }),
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
      "user-agent": "claude-cli/2.1.293 (external, sdk-cli)",
    })
  })
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })

  test("carry ducc's User-Agent when the gateway sets none, never Bun's", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen[0].headers["user-agent"]).toBe("claude-cli/2.1.293 (external, sdk-cli)")
  })

  test("carry claude-cli/<sourceVersion> of the header they are signed with", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth.sources.ducc.header = JSON.stringify({ ...JSON.parse(p.stored.auth.sources.ducc.header), sourceVersion: "2.1.300" })
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.headers["user-agent"]).toBe("claude-cli/2.1.300 (external, sdk-cli)")
    expect((await post(o)).status).toBe(200)
    expect(seen[0].headers["user-agent"]).toBe("claude-cli/2.1.300 (external, sdk-cli)")
  })

  test("a header past its 7 days is renewed before it is sent, and kept", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth.sources.ducc.expires = Date.now() - 1000
    set("ts", minute(Date.now()))
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.saves).toHaveLength(1)
    expect(p.stored.saves[0].path).toEqual({ id: "baidu-oneapi" })
    expect(p.stored.saves[0].body).toMatchObject({ type: "oauth", accountId: "u", active: "ducc" })
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
    expect(JSON.parse(seen[0].headers.comate_custom_header)["x-source-auth-timestamp"]).toBe(minute(Date.now()))
  })

  test("is refused, never sent, when its header expired and can't be renewed", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth.sources.ducc.expires = Date.now() - 1000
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
describe("requests with two clients", () => {
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })
  // ducc and ducx both signed; the account's active source is ducc
  async function both() {
    const p = await plugin()
    await signIn(p)
    await p.hooks.auth.loader(p.getAuth)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    await signIn(p, "ducx")
    p.stored.auth.active = "ducc"
    return p
  }

  test("an active client that can't renew hands the request to the other client's header, never its expired own", async () => {
    const p = await both()
    p.stored.auth.sources.ducc.expires = Date.now() - 1000
    set("fail", "") // ducc can't sign
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0].headers["x-api-key"]).toBe("token-x")
  })

  test("after a 401 it tries the other client's header when the active one can't sign", async () => {
    const p = await both()
    const first = p.stored.auth.sources.ducc.header
    answer = (_req, h) => (h.comate_custom_header === first ? Response.json({ error: "bad header" }, { status: 401 }) : Response.json({ ok: true }))
    set("fail", "")
    set("ts", minute(Date.now())) // ducx signs a newer header
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["token-1", "token-x"])
  })

  test("the retry through the other client is still billed as the active source the user chose", async () => {
    const p = await both() // active ducc
    const first = p.stored.auth.sources.ducc.header
    answer = (_req, h) => (h.comate_custom_header === first ? Response.json({ error: "bad header" }, { status: 401 }) : Response.json({ ok: true }))
    set("fail", "") // ducc can't re-sign
    set("ts", minute(Date.now())) // ducx signs
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    // the retry carries ducx's token but bills as ducc, not ducx
    expect(seen[1].headers["x-api-key"]).toBe("token-x")
    expect(JSON.parse(seen[1].headers.comate_custom_header).source).toBe("ducc")
  })

  test("claude-cli is only ducc's: ducx's own header, billed as itself or another source, goes out with codex's User-Agent", async () => {
    const p = await both() // active ducc
    const claude = "claude-cli/2.1.293 (external, sdk-cli)"
    const codex = "codex_exec/0.168.0 (CentOS 7.0.0; x86_64), originator: codex_exec"
    const agent = async () => {
      const o = await p.hooks.auth.loader(p.getAuth)
      seen.length = 0
      await post(o)
      expect(seen[0].headers["user-agent"]).toBe(o.headers["user-agent"])
      return o.headers["user-agent"]
    }
    expect(await agent()).toBe(claude)
    p.stored.auth.active = "ducx"
    expect(await agent()).toBe(codex)
    const { ducc, ducx } = p.stored.auth.sources
    p.stored.auth.active = "hermes"
    p.stored.auth.sources = { ducx }
    expect(await agent()).toBe(codex)
    p.stored.auth.sources = { ducc }
    expect(await agent()).toBe(claude)
  })

  test("never resends the header the gateway just turned away", async () => {
    const p = await both()
    answer = () => Response.json({ error: "no" }, { status: 401 })
    set("fail", "")
    process.env.MAGPIE_DUCX_PATH = join(dir, "no-ducx") // ducx can't sign either
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(401)
    // ducc's header, then ducx's kept one; neither is sent twice
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["token-1", "token-x"])
  })
})

describe("generate-* sources (du-generate-auth)", () => {
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })
  const useScript = () => (process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate())

  test("each source signs its own header as the agent it is named for, without running a client", async () => {
    useScript()
    const p = await plugin()
    const issued = Date.parse(minute(Date.now() - 3600e3))
    const r = await signIn(p, "generate-ducx")
    expect(r).toMatchObject({ type: "success", accountId: "u", active: "generate-ducx", access: "gen-ducx" })
    expect(Object.keys(r.sources)).toEqual(["generate-ducx"])
    expect(r.sources["generate-ducx"].expires).toBe(issued + 7 * DAY)
    expect(JSON.parse(r.header)).toMatchObject({ source: "ducx", repo: "" }) // billed as ducx, not "generate-ducx"
    expect((await signIn(p, "generate-dush")).header).toContain('"source":"dush"')
    expect((await signIn(p, "generate-ducc")).header).toContain('"source":"ducc"')
    expect(readFileSync(join(dir, "runs"), "utf8").trim().split("\n")).toEqual(["gen ducx", "gen dush", "gen ducc"])
  })

  test("is added beside the clients, which still sign as they did", async () => {
    useScript()
    const p = await plugin()
    await signIn(p) // ducc, by running it
    await p.hooks.auth.loader(p.getAuth)
    const r = await signIn(p, "generate-ducx")
    expect(Object.keys(r.sources).sort()).toEqual(["ducc", "generate-ducx"])
    expect(r.sources.ducc.access).toBe("token-1")
    expect(r).toMatchObject({ active: "generate-ducx", access: "gen-ducx" })
    expect(generatedRuns()).toEqual(["gen ducx"])
  })

  test("a billed-as source reuses its header with the source overwritten, and runs nothing more", async () => {
    useScript()
    const p = await plugin()
    await signIn(p, "generate-dush")
    await p.hooks.auth.loader(p.getAuth)
    const r = await signIn(p, "hermes")
    expect(r).toMatchObject({ active: "hermes", access: "gen-dush" })
    expect(JSON.parse(r.header).source).toBe("hermes")
    expect(Object.keys(r.sources)).toEqual(["generate-dush"])
    expect(runs()).toBe(1)
  })

  test("a request carries the generated token and header", async () => {
    useScript()
    const p = await plugin()
    await signIn(p, "generate-dush")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen[0].headers["x-api-key"]).toBe("gen-dush")
    expect(JSON.parse(seen[0].headers.comate_custom_header)).toMatchObject({ source: "dush", username: "u" })
  })

  test("a failed run says why, and signing in as another source never falls back to it", async () => {
    useScript()
    const p = await plugin()
    set("fail-gen", "")
    expect(await signIn(p, "generate-ducc")).toMatchObject({ type: "failed", error: "generate-ducc: jwt/model returned {\"code\":401}" })
    // ducc and ducx can't sign either; hermes still isn't signed through the script
    set("fail", "")
    rmSync(join(dir, "fail-gen"))
    expect(await signIn(p, "hermes")).toMatchObject({ type: "failed", error: expect.stringContaining("did not return COMATE_CUSTOM_HEADER") })
    expect(generatedRuns()).toHaveLength(1) // only the first, asked for
  })

  test("auth.refresh signs it anew, one no newer being a failure", async () => {
    useScript()
    const p = await plugin()
    await signIn(p, "generate-ducc")
    const was = structuredClone(p.stored.auth)
    generated("ducc", { token: "gen-2", ts: minute(Date.now()) })
    const got = await p.hooks.auth.refresh(structuredClone(was))
    expect(got).toMatchObject({ active: "generate-ducc", access: "gen-2" })
    expect(got.sources["generate-ducc"].expires).toBe(Date.parse(minute(Date.now())) + 7 * DAY)
    await expect(p.hooks.auth.refresh({ ...was, ...got })).rejects.toThrow("no newer")
  })

  test("when its header can't be renewed, another source's still-good header bills as the agent it names, not as 'generate-ducx'", async () => {
    useScript()
    const p = await plugin()
    await signIn(p) // ducc
    await p.hooks.auth.loader(p.getAuth)
    await signIn(p, "generate-ducx")
    p.stored.auth.sources["generate-ducx"].expires = Date.now() - 1000
    set("fail-gen", "")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")
    expect(seen[0].headers["user-agent"]).toBe("claude-cli/2.1.293 (external, sdk-cli)") // the header that signed it, ducc's, sets the User-Agent
  })

  const UA = {
    "generate-ducc": "claude-cli/2.1.76 (external, sdk-cli)",
    "generate-ducx": "codex_exec/0.168.0 (CentOS 7.0.0; x86_64), originator: codex_exec",
    "generate-dush": "Anthropic/JS 0.91.1",
  }

  test("each agent goes out with the User-Agent its client sends: ducc's claude-cli, ducx's codex, dush's Anthropic SDK", async () => {
    useScript()
    const p = await plugin()
    for (const [source, ua] of Object.entries(UA)) {
      const r = await signIn(p, source)
      expect(r.sources[source]).not.toHaveProperty("agent") // worked out when used, not kept
      const o = await p.hooks.auth.loader(p.getAuth)
      expect(o.headers["user-agent"]).toBe(ua)
      seen.length = 0
      expect((await post(o)).status).toBe(200)
      expect(seen[0].headers["user-agent"]).toBe(ua)
    }
  })

  test("ducx's system follows the os of the machine that signed: linux is CentOS, darwin the fixed Mac OS", async () => {
    useScript()
    generated("ducx", { os: "darwin" })
    const p = await plugin()
    await signIn(p, "generate-ducx")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.headers["user-agent"]).toBe("codex_exec/0.168.0 (Mac OS 15.3.1; aarch64), originator: codex_exec")
  })

  test("a billed-as source and the model list keep the User-Agent of the header that signed", async () => {
    useScript()
    const p = await plugin()
    await signIn(p, "generate-ducx")
    await p.hooks.auth.loader(p.getAuth)
    const r = await signIn(p, "hermes")
    expect(JSON.parse(r.header).source).toBe("hermes")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.headers["user-agent"]).toBe(UA["generate-ducx"])
    seen.length = 0
    await post(o)
    expect(seen[0].headers["user-agent"]).toBe(UA["generate-ducx"])
    seen.length = 0
    answer = () => Response.json({ data: [] })
    await p.hooks.provider.models({ models: {} }, { auth: p.stored.auth })
    expect(seen[0]).toMatchObject({ path: "/v1/models" })
    expect(seen[0].headers["user-agent"]).toBe(UA["generate-ducx"])
  })

  test("the sign-in offers them, after the clients", async () => {
    const p = await plugin()
    const [m] = p.hooks.auth.methods
    const values = m.prompts[0].options.map((o) => o.value)
    expect(values.slice(0, 6)).toEqual(["ducc", "ducx", "dush", "generate-ducc", "generate-ducx", "generate-dush"])
    expect(values.at(-1)).toBe("__quota__")
  })
})

describe("an account the single-client version saved", () => {
  async function old() {
    const p = await plugin()
    await signIn(p)
    const { sources, active: _a, cookies: _c, ...rest } = p.stored.auth
    p.stored.auth = { ...rest, refresh: "ducc:old", source: "ducc", expires: sources.ducc.expires }
    return p
  }

  test("still serves requests, with the header it saved", async () => {
    const p = await old()
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.apiKey).toBe("token-1")
    expect((await o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })).status).toBe(200)
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
  })

  test("is renewed through the client when its header ran out, and saved in the new shape", async () => {
    const p = await old()
    p.stored.auth.expires = Date.now() - 1000
    set("ts", minute(Date.now()))
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })).status).toBe(200)
    expect(p.stored.saves[0].body).toMatchObject({ active: "ducc", sources: { ducc: { access: "token-1" } } })
  })

  test("asks for the quota sign-in, not for the whole sign-in again", async () => {
    const p = await old()
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("额度查询"), signIn: "expired" })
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
    // the hook's own fetch, not the gateway's: it has no User-Agent from
    // magpie, so Bun's would go out — ducc's goes instead
    expect(seen[0].headers["user-agent"]).toBe("claude-cli/2.1.293 (external, sdk-cli)")
  })

  test("the table's context, efforts and inputs, for the config models and for ones the gateway adds", async () => {
    const p = await plugin()
    const cfg = {}
    await p.hooks.config(cfg)
    const configured = cfg.provider["baidu-oneapi"].models
    expect(configured["GLM-5.3"]).toMatchObject({ limit: { context: 1_000_000, output: 131_072 }, variants: { low: {}, high: {}, max: {} } })
    expect(configured["Opus 5.5"].modalities.input).toContain("image")
    expect(Object.keys(configured)).toHaveLength(MODELS.length)

    await signIn(p)
    answer = () => Response.json({ data: [{ id: "kimi-k2.6" }, { id: "Brand-New 1" }] })
    const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
    expect(got["kimi-k2.6"]).toMatchObject({
      id: "kimi-k2.6",
      name: "Kimi K2.6",
      api: { id: "kimi-k2.6", npm: "@ai-sdk/anthropic" },
      limit: { context: 262_144, output: 262_144 },
      capabilities: { reasoning: true, attachment: true, input: { text: true, image: true, video: true, pdf: false, audio: false } },
    })
    expect(got["Brand-New 1"]).toMatchObject({
      name: "Brand-New 1",
      limit: { context: 200_000 },
      capabilities: { attachment: false, input: { text: true, image: false } },
    })
    expect(got["Brand-New 1"].variants).toEqual({})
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
