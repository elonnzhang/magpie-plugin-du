import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { DECISION_MODELS, IMAGE_MODELS, MODELS } from "../lib/models.mjs"
import { MODEL_HEADER, readSignerCreds, saveSignerCred } from "../lib/model-sources.mjs"
import { SESSION_HEADER } from "../lib/message-session.mjs"
import { readCookies, writeCookies } from "../lib/cookies.mjs"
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
const GENERATED_VERSION = { ducc: "2.1.76", ducx: "10.168.0.1", dush: "0.1.1-rc.3", dupi: "11.7.0" }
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
  for (const a of Object.keys(GENERATED_VERSION)) generated(a)
  return path
}
// a fake ego-browser: it prints on stderr, as the real one does, the cookies
// the test left in ego-cookies (a JSON array), that ego lite refuses to give
// them ("ego-refused") or isn't signed in ("ego-signed-out")
const EGO_JAR = [
  { name: "UUAP_P_TOKEN", value: "p", domain: ".baidu-int.com", path: "/" },
  { name: "session", value: "new", domain: "oneapi.baidu-int.com", path: "/" },
  { name: "_ga", value: "x", domain: ".google.com", path: "/" },
]
function fakeEgo(jar = EGO_JAR, { running = true } = {}) {
  const path = join(dir, "ego-browser")
  set("ego-cookies", JSON.stringify(jar))
  writeFileSync(
    path,
    `#!/bin/bash
d="${dir}"
echo "ego" >> "$d/runs"
[ "$1" = nodejs ] && [ "$2" = -e ] || exit 2
if [ -e "$d/ego-refused" ]; then echo '@@magpie-oneapi {"refused":true}' >&2; exit 0; fi
if [ -e "$d/ego-signed-out" ]; then echo '@@magpie-oneapi {"signedOut":true}' >&2; exit 0; fi
printf '@@magpie-oneapi {"cookies":%s}\\n' "$(cat "$d/ego-cookies")" >&2
echo '[1 "space" closed]' >&2
`,
  )
  chmodSync(path, 0o700)
  process.env.MAGPIE_ONEAPI_EGO = path
  process.env.MAGPIE_ONEAPI_HOME = dir
  if (process.platform === "win32") {
    const sys = join(dir, "System32")
    mkdirSync(sys, { recursive: true })
    const tasklist = join(sys, "tasklist.exe")
    writeFileSync(tasklist, running ? `#!/bin/sh\necho '"ego.exe","${process.pid}","Console","1","100,000 K"'\n` : "#!/bin/sh\necho 'INFO: No tasks'\n")
    chmodSync(tasklist, 0o700)
    process.env.SystemRoot = dir
  } else {
    const lock =
      process.platform === "darwin"
        ? join(dir, "Library", "Application Support", "Citro Labs", "ego lite", "SingletonLock")
        : join(process.env.XDG_CONFIG_HOME || join(dir, ".config"), "Citro Labs", "ego lite", "SingletonLock")
    rmSync(lock, { force: true })
    if (running) {
      mkdirSync(dirname(lock), { recursive: true })
      symlinkSync(`test-host-${process.pid}`, lock)
      const bin = join(dir, "ego-bin")
      mkdirSync(bin, { recursive: true })
      const ps = join(bin, "ps")
      writeFileSync(ps, `#!/bin/sh\necho "/Applications/ego lite.app/Contents/MacOS/ego lite"\n`)
      chmodSync(ps, 0o700)
      if (!String(process.env.PATH ?? "").startsWith(`${bin}${delimiter}`)) process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`
    }
  }
  return path
}
const egoRuns = () => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").split("\n").filter((l) => l === "ego").length : 0)
// the cookies of EGO_JAR the jar keeps: the panel's and the SSO's
const EGO_KEPT = EGO_JAR.slice(0, 2)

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
async function plugin(options, extraInput = {}) {
  const { BaiduOneAPIPlugin } = await import(`../index.mjs?copy=${++n}`)
  const stored = { auth: undefined, saves: [] }
  const client = { auth: { set: async ({ path, body }) => (stored.saves.push({ path, body }), (stored.auth = body)) } }
  return { hooks: await BaiduOneAPIPlugin({ client, ...extraInput }, options), stored, getAuth: async () => stored.auth }
}
const env = {}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oneapi-plugin-test-"))
  for (const k of ["MAGPIE_DUCC_PATH", "MAGPIE_DUCX_PATH", "MAGPIE_GENERATE_AUTH_PATH", "MAGPIE_ONEAPI_BASE", "MAGPIE_ONEAPI_HOME", "MAGPIE_ONEAPI_BROWSER", "MAGPIE_ONEAPI_EGO", "MAGPIE_ONEAPI_DATA_DIR", "XDG_CONFIG_HOME", "PATH", "SystemRoot"]) env[k] = process.env[k]
  process.env.MAGPIE_ONEAPI_DATA_DIR = join(dir, "xdg", "magpie", "plugin", "baidu-oneapi")
  process.env.MAGPIE_DUCC_PATH = fakeDucc()
  // only ducc is faked; point ducx at nothing so sign-in doesn't run a real one
  process.env.MAGPIE_DUCX_PATH = join(dir, "no-ducx")
  // likewise du-generate-auth: the real one would ask the auth server
  process.env.MAGPIE_GENERATE_AUTH_PATH = join(dir, "no-generate")
  process.env.MAGPIE_ONEAPI_BASE = `http://127.0.0.1:${server.port}/v1`
  // no browser in tests: capture fails fast, so a sign-in gets no quota cookies
  process.env.MAGPIE_ONEAPI_BROWSER = join(dir, "no-browser")
  // nor ego lite: the real one would ask the panel; fakeEgo stands in for it
  process.env.MAGPIE_ONEAPI_EGO = join(dir, "no-ego")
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
  test("one method; an account is one source: its token and its header, good for 7 days", async () => {
    const p = await plugin()
    expect(p.hooks.auth.methods.map((m) => [m.type, m.label])).toEqual([["oauth", "Baidu OneAPI"]])
    const issued = Date.parse(readFileSync(join(dir, "ts"), "utf8"))
    const r = await signIn(p)
    expect(r).toMatchObject({ type: "success", accountId: "u - ducc", source: "ducc", signer: "ducc", access: "token-1", expires: issued + 7 * DAY })
    expect(r).not.toHaveProperty("sources")
    expect(JSON.parse(r.header)).toMatchObject({ source: "ducc", repo: "", "x-source-auth-timestamp": minute(issued) })
    expect(p.hooks.auth.refreshLead).toBe(DAY)
  })

  test("each source is an account of its own, named by the source; the same source again is the same account", async () => {
    const a = await plugin()
    const b = await plugin()
    const ducc = await signIn(a)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const ducx = await signIn(b, "ducx")
    expect([ducc.accountId, ducx.accountId]).toEqual(["u - ducc", "u - ducx"])
    expect(ducx).toMatchObject({ source: "ducx", signer: "ducx", access: "token-x" })
    expect((await signIn(a)).accountId).toBe(ducc.accountId) // what magpie replaces an account by
  })

  test("a billed-as source is an account on a header ducc signed, its source overwritten", async () => {
    const p = await plugin()
    const r = await signIn(p, "hermes")
    expect(r).toMatchObject({ type: "success", accountId: "u - hermes", source: "hermes", signer: "ducc", access: "token-1" })
    expect(JSON.parse(r.header).source).toBe("hermes")
    expect(runs()).toBe(1)
  })

  test("a billed-as source is signed through ducx when ducc can't", async () => {
    const p = await plugin()
    set("fail", "")
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    expect(await signIn(p, "hermes")).toMatchObject({ type: "success", source: "hermes", signer: "ducx", access: "token-x" })
  })

  test("a header that names no source is filled in for its own agent, and can't be borrowed", async () => {
    const path = join(dir, "ducc")
    writeFileSync(
      path,
      String.raw`#!/bin/sh
ts=$(cat "${dir}/ts"); tok=$(cat "${dir}/token")
printf '%s\n' "[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to $tok" >&2
printf '%s\n' "  ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:{\\\"username\\\":\\\"u\\\",\\\"x-source-auth-timestamp\\\":\\\"$ts\\\",\\\"x-source-auth-signature\\\":\\\"sig-$ts\\\"}" >&2
exit 1
`,
    )
    chmodSync(path, 0o700)
    process.env.MAGPIE_DUCC_PATH = path
    const p = await plugin()
    expect(JSON.parse((await signIn(p)).header).source).toBe("ducc")
    expect(await signIn(p, "hermes")).toMatchObject({ type: "failed", error: "ducc signed a header with no source; it can't be billed as hermes" })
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

  test("the quota choice takes ego lite's cookies when it has them, and opens no browser", async () => {
    // the panel's own host: ego lite's session cookie is kept only for it
    process.env.MAGPIE_ONEAPI_BASE = "https://oneapi.baidu-int.com/v1"
    fakeEgo()
    const p = await plugin()
    expect(await signIn(p, "__quota__")).toMatchObject({ type: "success", accountId: "u - ducc" })
    expect(egoRuns()).toBe(1)
    expect(await readCookies()).toEqual(EGO_KEPT)
  })

  test("the quota choice that fails says why ego lite gave none, beside the browser's failure", async () => {
    fakeEgo()
    set("ego-refused", "")
    const r = await signIn(await plugin(), "__quota__")
    // read before toMatchObject, which leaves its matcher in place of the field it matched
    expect(r.error).toContain("allow-ego-node-cdp-cookie-reads")
    expect(r).toMatchObject({ type: "failed", error: expect.stringContaining("MAGPIE_ONEAPI_BROWSER") })
    // no ego lite at all: the browser's failure alone
    process.env.MAGPIE_ONEAPI_EGO = join(dir, "no-ego")
    expect((await signIn(await plugin(), "__quota__")).error).not.toContain("ego lite")

    // ego-browser installed, but ego lite is not running: never invoke ego-browser
    fakeEgo(EGO_JAR, { running: false })
    const stopped = await signIn(await plugin(), "__quota__")
    expect(stopped.error).toContain("ego lite is not running")
    expect(stopped).toMatchObject({ type: "failed", error: expect.stringContaining("MAGPIE_ONEAPI_BROWSER") })
    expect(egoRuns()).toBe(1)

    // egoLiteImport: "off" skips ego lite even when running, and omits ego lite from errors
    fakeEgo(EGO_JAR, { running: true })
    const disabled = await signIn(await plugin({ egoLiteImport: "off" }), "__quota__")
    expect(disabled.error).not.toContain("ego lite")
    expect(disabled).toMatchObject({ type: "failed", error: expect.stringContaining("MAGPIE_ONEAPI_BROWSER") })
    expect(egoRuns()).toBe(1)
  })

  test("the quota choice opens the browser when ego lite gives no cookies", async () => {
    for (const why of ["ego-refused", "ego-signed-out"]) {
      fakeEgo()
      set(why, "")
      expect(await signIn(await plugin(), "__quota__")).toMatchObject({ type: "failed", error: expect.stringContaining("MAGPIE_ONEAPI_BROWSER") })
      rmSync(join(dir, why))
    }
    // and when its cookies don't sign in (no SSO cookie)
    fakeEgo([{ name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" }])
    expect(await signIn(await plugin(), "__quota__")).toMatchObject({ type: "failed", error: expect.stringContaining("MAGPIE_ONEAPI_BROWSER") })
    expect(egoRuns()).toBe(3)
    expect(await readCookies()).toBeNull()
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
  test("rejects a changed local identity without blocking another user's renewal", async () => {
    const instance = await plugin()
    await signIn(instance)
    const auth = instance.stored.auth
    const other = { ...auth, accountId: "other - ducc", header: JSON.stringify({ username: "other", source: "ducc" }) }
    set("ts", minute(Date.now()))
    await expect(instance.hooks.auth.refresh(other)).rejects.toThrow("another user")
    expect(await instance.hooks.auth.refresh(auth)).toHaveProperty("expires")
    expect(instance.stored.saves).toHaveLength(0)
  })

  test("each concurrent renewal checks the signing time against its own credential", async () => {
    const instance = await plugin()
    await signIn(instance)
    const auth = instance.stored.auth
    const older = { ...auth, expires: Date.now() + DAY }
    set("ts", minute(Date.now() - 2 * 3600e3))
    const results = await Promise.allSettled([older, auth].map((stored) => instance.hooks.auth.refresh(stored)))
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"])
    expect(results[1].reason.message).toContain("no newer")
  })

  test("disabled routing never renews another cached signer", async () => {
    const instance = await plugin({ modelSources: {} })
    await signIn(instance)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    await saveSignerCred("u\0ducx", { access: "fixture", header: JSON.stringify({ source: "ducx", username: "u" }), expires: Date.now() + 1000 })
    set("ts", minute(Date.now()))
    const before = runs()
    await instance.hooks.auth.refresh(instance.stored.auth)
    expect(runs() - before).toBe(1)
  })

  test("signs the account's source anew and gives what changed; one no newer is a failure, not run again for a while", async () => {
    const p = await plugin()
    await signIn(p)
    const was = p.stored.auth
    set("token", "token-2")
    set("ts", minute(Date.now()))
    const got = await p.hooks.auth.refresh(structuredClone(was))
    expect(got).toMatchObject({ access: "token-2", expires: Date.parse(minute(Date.now())) + 7 * DAY })
    expect(got).not.toHaveProperty("accountId") // it merges into the account, which keeps its name
    expect(got.refresh).not.toBe(was.refresh)
    expect(JSON.parse(got.header)["x-source-auth-timestamp"]).toBe(minute(Date.now()))

    // the client's cache, its auth server down: no newer header → thrown, so magpie sees it
    const merged = { ...was, ...got }
    const before = runs()
    await expect(p.hooks.auth.refresh(merged)).rejects.toThrow("no newer")
    expect(runs()).toBe(before + 1)
    expect(await p.hooks.auth.refresh(merged)).toBeUndefined()
    expect(runs()).toBe(before + 1)
  })

  test("each account is signed through its own source: ducc's can't while ducx's can", async () => {
    const a = await plugin()
    const b = await plugin()
    await signIn(a)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    await signIn(b, "ducx")
    set("fail", "") // ducc can't sign; ducx still can
    set("ts", minute(Date.now()))
    await expect(a.hooks.auth.refresh(structuredClone(a.stored.auth))).rejects.toThrow("did not return COMATE_CUSTOM_HEADER")
    const got = await b.hooks.auth.refresh(structuredClone(b.stored.auth))
    expect(got).toMatchObject({ access: "token-x", expires: Date.parse(minute(Date.now())) + 7 * DAY })
  })

  test("a billed-as account renews through its signer, and is still billed as its source", async () => {
    const p = await plugin()
    await signIn(p, "hermes")
    set("token", "token-2")
    set("ts", minute(Date.now()))
    const got = await p.hooks.auth.refresh(structuredClone(p.stored.auth))
    expect(got.access).toBe("token-2")
    expect(JSON.parse(got.header).source).toBe("hermes")
  })

  test("is thrown when nothing could sign, and quiet inside the backoff", async () => {
    const p = await plugin()
    await signIn(p)
    set("fail", "")
    await expect(p.hooks.auth.refresh(structuredClone(p.stored.auth))).rejects.toThrow("did not return COMATE_CUSTOM_HEADER")
    expect(await p.hooks.auth.refresh(structuredClone(p.stored.auth))).toBeUndefined()
  })

  test("leaves an account it didn't sign in alone", async () => {
    const p = await plugin()
    expect(await p.hooks.auth.refresh({ type: "oauth", access: "x", expires: 1 })).toBeUndefined()
    expect(runs()).toBe(0)
  })
})

describe("auth.usage", () => {
  const withCookies = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: JSON.stringify({ username: "u" }), expires: Date.now() + DAY } }, cookies: [{ name: "session", value: "s" }] }
  // an account whose header names no user: its quota is the cookies' to tell
  const noUsername = { ...withCookies, accountId: "me", sources: { ducc: { access: "t", header: "{}", expires: Date.now() + DAY } } }
  const OPEN = "/openapi/v3/user/quota"
  const open = { code: 200, success: true, message: "", data: { username: "u", month_quota_limit: 9000, used_quota: 4500, remaining_quota: 4500, is_unlimited: false, request_count: 1 } }
  const quota = { data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 4500, monthly_remaining_quota: 4500 } }
  const month = { name: "本月额度已用", used: 50, display: "¥4500 / ¥9000", amount: 4500, limit: 9000, unit: "¥" }

  test("shows the month's quota from the open API by username, with no cookies and no sign-in", async () => {
    const p = await plugin()
    p.stored.auth = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: JSON.stringify({ username: "u" }), expires: Date.now() + DAY } } }
    answer = (req) => (new URL(req.url).pathname === OPEN ? Response.json(open) : new Response("no", { status: 404 }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toEqual({ user: "u - ducc", signIn: "kept", windows: [month] })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ path: OPEN, search: "?username=u" })
    expect(seen[0].headers.authorization).toBe("Bearer t")
  })

  test("an account with cookies takes the month's quota from the open API too, not quota_info", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = panel(() => Response.json({ data: { daily_model_stats: [] } }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({
      user: "u - ducc", // the account's own name, not the panel's
      signIn: "kept",
      windows: [month, { name: "今日已用" }, { name: "本周已用" }],
    })
    expect(seen.find((r) => r.path === OPEN)).toBeTruthy()
    expect(seen.find((r) => r.path === "/api/mine/quota_info")).toBeUndefined()
  })

  const stat = (day) => ({ day, model_name: "claude-opus-5-5", source: "ducc", request_count: 1, quota: 500_000, prompt_tokens: 1000, completion_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 })
  const panel = (usage) => (req) => {
    const path = new URL(req.url).pathname
    if (path === OPEN) return Response.json(open)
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
    p.stored.auth = noUsername
    answer = panel(() => Response.json({ data: { daily_model_stats: [] } }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u.windows[0]).toEqual(month)
    const q = seen.find((r) => r.path === "/api/mine/quota_info")
    const s = seen.find((r) => r.path === "/api/mine/usage_statistics")
    expect(q.search).not.toContain("username") // not literally ?username=me
    expect(s.search).not.toContain("username")
    expect(seen.find((r) => r.path === OPEN)).toBeUndefined()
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

  test("lapsed cookies leave the month's quota alone on the card, with no error", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = panel(() => new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } }))
    expect(await p.hooks.auth.usage(p.getAuth)).toEqual({ user: "u - ducc", signIn: "kept", windows: [month] })
  })

  test("asks to sign in again when the cookies lapsed and no username is known", async () => {
    const p = await plugin()
    p.stored.auth = noUsername
    answer = (req) => (new URL(req.url).pathname === "/api/mine/quota_info" ? Response.json(quota) : new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } }))
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "kept" })
  })

  test("without cookies or a username it asks to sign in (which opens the browser)", async () => {
    const p = await plugin()
    p.stored.auth = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: "{}", expires: Date.now() + DAY } } }
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("登录"), signIn: "kept" })
    expect(seen).toHaveLength(0)
  })

  test("the open API's own reason is the error when it gives no quota", async () => {
    const p = await plugin()
    p.stored.auth = withCookies
    answer = () => Response.json({ code: 400, success: false, message: "参数 username 缺失", data: null }, { status: 400 })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: "user/quota: 参数 username 缺失", signIn: "kept" })
  })

  test("an account with no sources shows no quota card", async () => {
    const p = await plugin()
    p.stored.auth = { type: "oauth", access: "x" }
    expect(await p.hooks.auth.usage(p.getAuth)).toEqual({})
  })

  test("asks to sign in again when the panel gives a 401, or a 200 whose body says 401", async () => {
    const p = await plugin()
    p.stored.auth = noUsername
    answer = () => new Response("unauthorized", { status: 401 })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "kept" })
    answer = () => Response.json({ code: 401, message: "login required", data: null })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "kept" })
  })

  test("an error page from a failing panel is an error, not an expired sign-in", async () => {
    const p = await plugin()
    p.stored.auth = noUsername
    answer = () => new Response("<html><body>Bad Gateway</body></html>", { status: 502 })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: "quota_info: HTTP 502", signIn: "kept" })
  })

  test("asks to sign in again when the cookies the quota takes have lapsed (SSO login page)", async () => {
    const p = await plugin()
    p.stored.auth = noUsername
    answer = () => new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } })
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("过期"), signIn: "kept" })
  })
})

describe("auth.usage keeping the cookies the SSO re-mints", () => {
  const realFetch = globalThis.fetch
  afterEach(() => (globalThis.fetch = realFetch))
  const stale = { name: "session", value: "old", domain: "oneapi.baidu-int.com", path: "/" }
  const account = { type: "oauth", accountId: "u - ducc", source: "ducc", signer: "ducc", access: "t", header: JSON.stringify({ username: "u" }), expires: Date.now() + DAY }

  // a panel on a baidu-int.com host whose old session cookie redirects once to mint a new one
  function panel() {
    const asks = []
    process.env.MAGPIE_ONEAPI_BASE = "https://oneapi.baidu-int.com/v1"
    globalThis.fetch = async (url, init) => {
      const u = new URL(url)
      const cookie = init?.headers?.cookie ?? ""
      asks.push(`${u.pathname} ${cookie}`)
      if (u.pathname === "/openapi/v3/user/quota") return Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } })
      if (cookie.includes("session=old")) return new Response(null, { status: 302, headers: [["location", String(url)], ["set-cookie", "session=new; Path=/"]] })
      if (u.pathname === "/api/mine/quota_info") return Response.json({ data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 1 } })
      return Response.json({ data: { daily_model_stats: [] } })
    }
    return asks
  }

  test("an earlier usage request cannot replace a more recent quota sign-in", async () => {
    await writeCookies([stale])
    const instance = await plugin()
    instance.stored.auth = structuredClone(account)
    const latest = [{ ...stale, value: "recent" }]
    process.env.MAGPIE_ONEAPI_BASE = "https://oneapi.baidu-int.com/v1"
    globalThis.fetch = async (url) => {
      if (url.includes("/openapi/")) return Response.json({ data: { month_quota_limit: 100 } })
      await writeCookies(latest)
      return Response.json({ data: { daily_model_stats: [] } }, { headers: { "set-cookie": "session=rotated; Path=/" } })
    }
    await instance.hooks.auth.usage(instance.getAuth)
    expect(await readCookies()).toEqual(latest)
  })

  test("keeps the new cookie in the one place, once, and the next ask needs no redirect", async () => {
    await writeCookies([stale])
    const p = await plugin()
    p.stored.auth = structuredClone(account)
    const asks = panel()
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({ signIn: "kept" })
    expect(u.windows[0]).toMatchObject({ name: "本月额度已用" })
    // the open API takes no cookie; usage_statistics redirects once
    expect(asks).toEqual(["/openapi/v3/user/quota ", "/api/mine/usage_statistics session=old", "/api/mine/usage_statistics session=new"])
    expect(await readCookies()).toEqual([{ ...stale, value: "new" }])
    expect(p.stored.saves).toHaveLength(0) // the account holds no cookies, so nothing of it changes

    asks.length = 0
    await p.hooks.auth.usage(p.getAuth)
    expect(asks).toEqual(["/openapi/v3/user/quota ", "/api/mine/usage_statistics session=new"])
  })

  test("without a username the cookies' quota_info redirect is the one that re-mints", async () => {
    await writeCookies([stale])
    const p = await plugin()
    p.stored.auth = { ...structuredClone(account), header: "{}" }
    const asks = panel()
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u.windows[0]).toMatchObject({ name: "本月额度已用" })
    expect(asks).toEqual(["/api/mine/quota_info session=old", "/api/mine/quota_info session=new", "/api/mine/usage_statistics session=new"])
    expect(await readCookies()).toEqual([{ ...stale, value: "new" }])
  })

  test("the quota shows on the account magpie marks preferred only, and the one that becomes it reads the cookies the first re-minted", async () => {
    await writeCookies([stale])
    const a = await plugin()
    const b = await plugin()
    a.stored.auth = structuredClone(account)
    b.stored.auth = { ...structuredClone(account), accountId: "u - ducx", source: "ducx", signer: "ducx" }
    // magpie's own record of the plugin's accounts: 首选 is the one with first: true
    const marked = (first) => {
      mkdirSync(join(dir, "xdg", "magpie"), { recursive: true })
      const row = (user) => ({ agent: "plugin:baidu-oneapi", user, ...(user === first ? { first: true } : {}) })
      writeFileSync(join(dir, "xdg", "magpie", "logins.json"), JSON.stringify([row("u - ducc"), row("u - ducx"), { agent: "plugin:other", user: "u - ducx", first: true }]))
    }
    const asks = panel()
    marked("u - ducc")
    expect(await a.hooks.auth.usage(a.getAuth)).toMatchObject({ signIn: "kept" })
    expect(await b.hooks.auth.usage(b.getAuth)).toEqual({}) // the others have none
    marked("u - ducx") // 设为首选
    expect(await a.hooks.auth.usage(a.getAuth)).toEqual({})
    asks.length = 0
    const u = await b.hooks.auth.usage(b.getAuth)
    expect(u.windows[0]).toMatchObject({ name: "本月额度已用" })
    expect(asks).toEqual(["/openapi/v3/user/quota ", "/api/mine/usage_statistics session=new"])
  })

  test("with no cookies kept it shows the month's quota alone, asking the panel nothing", async () => {
    const p = await plugin()
    p.stored.auth = structuredClone(account)
    const asks = panel()
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({ signIn: "kept", windows: [{ name: "本月额度已用" }] })
    expect(u.windows).toHaveLength(1)
    expect(u).not.toHaveProperty("error")
    expect(asks).toEqual(["/openapi/v3/user/quota "])
    expect(await readCookies()).toBeNull()
  })

  test("without cookies or a username it asks for the 额度查询 sign-in", async () => {
    const p = await plugin()
    p.stored.auth = { ...structuredClone(account), header: "{}" }
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ error: expect.stringContaining("额度查询"), signIn: "kept" })
  })

  test("the cookies an older version left on its account are kept for every account, and the account saved without them", async () => {
    const p = await plugin()
    p.stored.auth = { type: "oauth", accountId: "u", active: "ducc", sources: { ducc: { access: "t", header: account.header, expires: account.expires } }, cookies: [stale], refresh: "r" }
    panel()
    expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ signIn: "kept" })
    expect(await readCookies()).toEqual([{ ...stale, value: "new" }])
    expect(p.stored.saves[0].body).toMatchObject({ accountId: "u - ducc", source: "ducc", signer: "ducc", refresh: "r" })
    expect(p.stored.saves[0].body).not.toHaveProperty("cookies")
    expect(p.stored.saves[0].body).not.toHaveProperty("sources")
  })

  test("a cookie file it can't write doesn't fail the usage", async () => {
    await writeCookies([stale])
    const data = join(dir, "xdg", "magpie", "plugin", "baidu-oneapi")
    const p = await plugin()
    p.stored.auth = structuredClone(account)
    panel()
    chmodSync(data, 0o500)
    try {
      const u = await p.hooks.auth.usage(p.getAuth)
      expect(u).toMatchObject({ signIn: "kept" })
      expect(u.windows[0]).toMatchObject({ name: "本月额度已用" })
    } finally {
      chmodSync(data, 0o700)
    }
  })
})

describe("requests", () => {
  test("inserting session metadata preserves the original JSON numbers and escapes", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    const payload = String.raw`{ "model": "Opus 5.5", "messages": [{"role":"assistant","content":[{"type":"tool_use","input":{"order_id":9007199254740993,"metadata":{"user_id":"nested"}}}]}] }`
    // the key "metadata" spelled with a JSON escape, built so that no editor or
    // tool that decodes \u sequences in source can turn it back into plain letters
    const escaped = `${"\\"}u006detadata`
    const bodies = [
      payload,
      payload.replace(/}$/, `, "${escaped}" : { "count": 9007199254740993 } }`),
      payload.replace(/}$/, ', "metadata" : null }'),
    ]
    expect(bodies[1]).toContain('"\\u006detadata"')
    for (const body of bodies) {
      await o.fetch(`${o.baseURL}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-magpie-session": "one" },
        body,
      })
    }
    const field = /"user_id":"user_[^"]+"/
    expect(seen[0].body.replace(new RegExp(`,"metadata":\\{${field.source}\\}`), "")).toBe(bodies[0])
    expect(seen[1].body.replace(new RegExp(`${field.source},`), "")).toBe(bodies[1])
    expect(seen[2].body.replace(new RegExp(`\\{${field.source}\\}`), "null")).toBe(bodies[2])
  })

  test("Neon uses the same session ID as Opus and keeps cache markers and caller metadata", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    const system = [{ type: "text", text: "prefix", cache_control: { type: "ephemeral" } }]
    const body = JSON.stringify({ model: "Gemini 4 Neon", system, metadata: { other: "keep" } })
    const explicit = body.replace('"other":"keep"', '"user_id":"caller-owned"')
    const send = (body, session) => o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(session ? { "x-magpie-session": session } : {}) },
      body,
    })
    await send(body, "one")
    await send(new TextEncoder().encode(body), "one")
    await send(body, "two")
    await send(body)
    await send(explicit, "one")
    await send(JSON.stringify({ model: "Opus 5.5" }), "one")
    const [first, repeat, another, missing, supplied, opus] = seen
    const sent = JSON.parse(first.body)
    const id = JSON.parse(opus.body).metadata.user_id
    expect(sent.system).toEqual(system)
    expect(sent.metadata).toEqual({ other: "keep", user_id: id })
    expect(JSON.parse(repeat.body).metadata.user_id).toBe(id)
    expect(JSON.parse(another.body).metadata.user_id).not.toBe(id)
    // one sent with no session is given one of its own, on the same account
    const own = JSON.parse(missing.body).metadata.user_id
    expect(own.split("_session_")[0]).toBe(id.split("_session_")[0])
    expect(own).not.toBe(id)
    expect(supplied.body).toBe(explicit)
    expect(seen.every((r) => !("x-magpie-session" in r.headers))).toBe(true)
  })

  test("Opus gets a stable session ID from the Magpie hook and keeps caller metadata", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    const body = JSON.stringify({ model: "Opus 5.5", messages: [{ role: "user", content: "test" }], metadata: { other: "keep" } })
    const send = async (providerID, sessionID) => {
      const output = { headers: { "content-type": "application/json" } }
      await p.hooks["chat.headers"]({ model: { providerID }, sessionID }, output)
      return o.fetch(new Request(`${o.baseURL}/messages?beta=true`, { method: "POST", headers: output.headers, body }))
    }
    const first = p.stored.auth.header
    answer = (_req, headers) => new Response(null, { status: headers.comate_custom_header === first ? 401 : 200 })
    set("ts", minute(Date.now()))
    expect((await send("baidu-oneapi", "one")).status).toBe(200)
    await send("baidu-oneapi-plugin#account", "one")
    await send("baidu-oneapi", "two")
    await send("baidu-oneapi", "")
    await send("other-provider", "one")

    const [initial, retried, alias, next, missing, other] = seen.map((r) => JSON.parse(r.body))
    const id = initial.metadata.user_id
    expect(id).toMatch(/^user_[0-9a-f]{16}_account_[0-9a-f-]{36}_session_[0-9a-f-]{36}$/)
    expect(initial).toEqual({ ...JSON.parse(body), metadata: { other: "keep", user_id: id } })
    expect([retried, alias].map((r) => r.metadata.user_id)).toEqual([id, id])
    expect(next.metadata.user_id.split("_session_")[0]).toBe(id.split("_session_")[0])
    expect(next.metadata.user_id).not.toBe(id)
    // no session from the hook (none, or another provider's): each a session of its own
    const own = [missing, other].map((r) => r.metadata.user_id)
    expect(new Set([id, ...own]).size).toBe(3)
    expect(own.map((u) => u.split("_session_")[0])).toEqual([id.split("_session_")[0], id.split("_session_")[0]])
    expect([missing, other].map((r) => ({ ...r, metadata: { other: r.metadata.other } }))).toEqual([JSON.parse(body), JSON.parse(body)])
    expect(seen.every((r) => !("x-magpie-session" in r.headers))).toBe(true)
  })

  test("a Messages request magpie sends with no session (a model's test) gets one of its own, the same on its retry", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    const first = p.stored.auth.header
    answer = (_req, headers) => new Response(null, { status: headers.comate_custom_header === first ? 401 : 200 })
    set("ts", minute(Date.now()))
    const ask = () => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"model":"Opus 5.5","max_tokens":8}' })
    expect((await ask()).status).toBe(200)
    await ask()
    const [refused, retried, later] = seen.map((r) => JSON.parse(r.body).metadata.user_id)
    expect(refused).toMatch(/^user_[0-9a-f]{16}_account_[0-9a-f-]{36}_session_[0-9a-f-]{36}$/)
    expect(retried).toBe(refused)
    expect(later).not.toBe(refused)
    // the other endpoints are sent as they came
    seen.length = 0
    await o.fetch(`${o.baseURL}/messages/count_tokens`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"model":"Opus 5.5"}' })
    expect(seen[0].body).toBe('{"model":"Opus 5.5"}')
  })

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
    expect(r).toMatchObject({ method: "POST", path: "/v1/messages" })
    expect(JSON.parse(r.body)).toEqual({ model: "Opus 5.5", metadata: { user_id: expect.stringMatching(/^user_[0-9a-f]{16}_account_/) } })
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
    p.stored.auth.header = JSON.stringify({ ...JSON.parse(p.stored.auth.header), sourceVersion: "2.1.300" })
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.headers["user-agent"]).toBe("claude-cli/2.1.300 (external, sdk-cli)")
    expect((await post(o)).status).toBe(200)
    expect(seen[0].headers["user-agent"]).toBe("claude-cli/2.1.300 (external, sdk-cli)")
  })

  test("a header past its 7 days is renewed before it is sent, and kept", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth.expires = Date.now() - 1000
    set("ts", minute(Date.now()))
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.saves).toHaveLength(1)
    expect(p.stored.saves[0].path).toEqual({ id: "baidu-oneapi" })
    expect(p.stored.saves[0].body).toMatchObject({ type: "oauth", accountId: "u - ducc", source: "ducc" })
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
    expect(JSON.parse(seen[0].headers.comate_custom_header)["x-source-auth-timestamp"]).toBe(minute(Date.now()))
  })

  test("is refused, never sent, when its header expired and can't be renewed", async () => {
    const p = await plugin()
    await signIn(p)
    p.stored.auth.expires = Date.now() - 1000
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

  test("a Request or stream body without a session header still retries cleanly on a 401", async () => {
    const p = await plugin()
    await signIn(p)
    const first = p.stored.auth.header
    answer = (_req, h) => (h.comate_custom_header === first ? Response.json({ error: "bad" }, { status: 401 }) : Response.json({ ok: true }))
    set("ts", minute(Date.now()))
    set("token", "token-2")
    const o = await p.hooks.auth.loader(p.getAuth)
    const payload = JSON.stringify({ model: "gpt-6.3-astra", input: "hi" })
    const res1 = await o.fetch(new Request(`${o.baseURL}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: payload }))
    expect(res1.status).toBe(200)
    expect(seen.map((r) => [r.headers["x-api-key"], r.body])).toEqual([["token-1", payload], ["token-2", payload]])

    // ReadableStream body on a fresh 401 retry
    seen.length = 0
    const second = p.stored.auth.header
    p.stored.auth.expires = Date.now() + 6 * DAY // issued > 1m ago so a 401 may renew
    answer = (_req, h) => (h.comate_custom_header === second ? Response.json({ error: "bad" }, { status: 401 }) : Response.json({ ok: true }))
    set("ts", minute(Date.now() + 120e3))
    set("token", "token-3")
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(payload)); c.close() } })
    const res2 = await o.fetch(`${o.baseURL}/responses`, { method: "POST", body: stream, duplex: "half" })
    expect(res2.status).toBe(200)
    expect(seen.map((r) => [r.headers["x-api-key"], r.body])).toEqual([["token-2", payload], ["token-3", payload]])
  })

  test("a second in-flight 401 reuses credentials another request already renewed, without running the client again", async () => {
    const p = await plugin()
    await signIn(p)
    const stale = p.stored.auth.header
    let releaseFirst
    const holdFirst = new Promise((r) => (releaseFirst = r))
    let firstSeenResolve
    const firstSeen = new Promise((r) => (firstSeenResolve = r))
    let hits = 0
    answer = async (_req, h) => {
      if (h.comate_custom_header !== stale) return Response.json({ ok: true })
      if (++hits === 2) {
        firstSeenResolve()
        await holdFirst
      }
      return Response.json({ error: "revoked" }, { status: 401 })
    }
    set("ts", minute(Date.now()))
    set("token", "token-2")
    const o = await p.hooks.auth.loader(p.getAuth)
    const before = runs()
    const r1 = post(o)
    const r2 = post(o)
    await firstSeen
    expect((await r1).status).toBe(200) // r1 renewed and saved token-2
    releaseFirst()
    expect((await r2).status).toBe(200) // r2 sees token-2 already saved and reuses it
    expect(runs() - before).toBe(1)
  })

  test("a subagent group denial reaches the caller unchanged without re-signing", async () => {
    const instance = await plugin()
    await signIn(instance)
    const loader = await instance.hooks.auth.loader(instance.getAuth)
    const reason = "Collaborative subagents are not allowed by the API key's account groups."
    answer = () => Response.json({ error: { message: reason } }, { status: 403 })
    const before = runs()
    const result = await post(loader)
    expect(result.status).toBe(403)
    expect((await result.json()).error.message).toBe(reason)
    expect(seen).toHaveLength(1)
    expect(runs()).toBe(before)
  })

  test("a 403 that signing anew doesn't cure runs the client once, and leaves no backoff behind", async () => {
    const p = await plugin()
    await signIn(p)
    answer = () => Response.json({ error: "model not permitted" }, { status: 403 })
    set("ts", minute(Date.now()))
    const o = await p.hooks.auth.loader(p.getAuth)
    const before = runs()
    for (let i = 0; i < 3; i++) expect((await post(o)).status).toBe(403)
    expect(runs() - before).toBe(1)
    expect(seen).toHaveLength(4)
    // an expired header is still renewed at once: the 403s set no backoff
    p.stored.auth.expires = Date.now() - 1000
    answer = () => Response.json({ ok: true })
    set("ts", minute(Date.now() + 60e3))
    expect((await post(o)).status).toBe(200)
    expect(runs() - before).toBe(2)
  })
})
describe("requests with several accounts", () => {
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })
  // an account of ducc and one of ducx, each in a scope of its own, as magpie runs the hooks
  async function both() {
    const a = await plugin()
    await signIn(a)
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const b = await plugin()
    await signIn(b, "ducx")
    return [a, b]
  }

  test("each account sends its own source's token and header, and they are used at the same time", async () => {
    const [a, b] = await both()
    const [oa, ob] = [await a.hooks.auth.loader(a.getAuth), await b.hooks.auth.loader(b.getAuth)]
    const res = await Promise.all([post(oa), post(ob), post(oa), post(ob)])
    expect(res.map((r) => r.status)).toEqual([200, 200, 200, 200])
    const by = (key) => seen.filter((r) => r.headers["x-api-key"] === key).map((r) => JSON.parse(r.headers.comate_custom_header).source)
    expect(by("token-1")).toEqual(["ducc", "ducc"])
    expect(by("token-x")).toEqual(["ducx", "ducx"])
  })

  test("an account that can't renew is refused, never sent on another account's header; the other account is unaffected", async () => {
    const [a, b] = await both()
    a.stored.auth.expires = Date.now() - 1000
    set("fail", "") // ducc can't sign
    const [oa, ob] = [await a.hooks.auth.loader(a.getAuth), await b.hooks.auth.loader(b.getAuth)]
    const res = await post(oa)
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
    expect(seen).toHaveLength(0)
    expect((await post(ob)).status).toBe(200)
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["token-x"])
  })

  test("a 401 is tried once more with a header signed anew by the account's own source, billed as the same source", async () => {
    const [a] = await both()
    const first = a.stored.auth.header
    answer = (_req, h) => (h.comate_custom_header === first ? Response.json({ error: "bad header" }, { status: 401 }) : Response.json({ ok: true }))
    set("ts", minute(Date.now()))
    set("token", "token-2")
    const o = await a.hooks.auth.loader(a.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["token-1", "token-2"])
    expect(JSON.parse(seen[1].headers.comate_custom_header).source).toBe("ducc")
  })

  test("never resends the header the gateway just turned away, whether the source can't sign or gives it back", async () => {
    const [a] = await both()
    answer = () => Response.json({ error: "no" }, { status: 401 })
    set("fail", "")
    const o = await a.hooks.auth.loader(a.getAuth)
    expect((await post(o)).status).toBe(401)
    expect(seen).toHaveLength(1)
    rmSync(join(dir, "fail"))
    set("ts", readFileSync(join(dir, "ts"), "utf8")) // the client's cache: the same header
    const b = await plugin()
    b.stored.auth = structuredClone(a.stored.auth)
    seen.length = 0
    expect((await post(await b.hooks.auth.loader(b.getAuth))).status).toBe(401)
    expect(seen).toHaveLength(1)
  })

  test("claude-cli is only ducc's: ducx's header, billed as itself or another source, goes out with codex's User-Agent", async () => {
    const [a, b] = await both()
    const claude = "claude-cli/2.1.293 (external, sdk-cli)"
    const codex = "codex_exec/0.168.0 (CentOS 7.0.0; x86_64), originator: codex_exec"
    const agent = async (p) => {
      const o = await p.hooks.auth.loader(p.getAuth)
      seen.length = 0
      await post(o)
      expect(seen[0].headers["user-agent"]).toBe(o.headers["user-agent"])
      return o.headers["user-agent"]
    }
    expect(await agent(a)).toBe(claude)
    expect(await agent(b)).toBe(codex)
    // billed as hermes off ducx's header, or ducc's
    const viaDucx = await plugin()
    set("fail", "") // ducc can't sign, so hermes is signed through ducx
    await signIn(viaDucx, "hermes")
    expect(viaDucx.stored.auth).toMatchObject({ source: "hermes", signer: "ducx" })
    expect(await agent(viaDucx)).toBe(codex)
    rmSync(join(dir, "fail"))
    const viaDucc = await plugin()
    await signIn(viaDucc, "hermes")
    expect(viaDucc.stored.auth.signer).toBe("ducc")
    expect(await agent(viaDucc)).toBe(claude)
  })
})

describe("generate-* sources (du-generate-auth)", () => {
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })
  const useScript = () => (process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate())
  // one account, signed in to source, in a scope of its own
  const account = async (source) => {
    const p = await plugin()
    await signIn(p, source)
    return p
  }

  test("each source is an account of its own, signing its header as the agent it is named for, without running a client", async () => {
    useScript()
    const issued = Date.parse(minute(Date.now() - 3600e3))
    const x = (await account("generate-ducx")).stored.auth
    expect(x).toMatchObject({ type: "oauth", accountId: "u - generate-ducx", source: "generate-ducx", signer: "generate-ducx", access: "gen-ducx", expires: issued + 7 * DAY })
    expect(x).not.toHaveProperty("sources")
    expect(JSON.parse(x.header)).toMatchObject({ source: "ducx", repo: "" }) // billed as ducx, not "generate-ducx"
    expect((await account("generate-dush")).stored.auth.header).toContain('"source":"dush"')
    expect((await account("generate-ducc")).stored.auth.header).toContain('"source":"ducc"')
    const dupi = (await account("generate-dupi")).stored.auth
    expect(dupi).toMatchObject({ accountId: "u - generate-dupi", source: "generate-dupi", signer: "generate-dupi", access: "gen-dupi" })
    expect(JSON.parse(dupi.header)).toMatchObject({ source: "dupi", sourceVersion: "11.7.0" })
    expect(readFileSync(join(dir, "runs"), "utf8").trim().split("\n")).toEqual(["gen ducx", "gen dush", "gen ducc", "gen dupi"])
  })

  test("is added beside the clients, whose accounts sign as they did", async () => {
    useScript()
    const a = await account("ducc") // by running ducc
    const b = await account("generate-ducc")
    expect([a.stored.auth.accountId, b.stored.auth.accountId]).toEqual(["u - ducc", "u - generate-ducc"])
    expect([a.stored.auth.access, b.stored.auth.access]).toEqual(["token-1", "gen-ducc"])
    expect(generatedRuns()).toEqual(["gen ducc"])
  })

  test("a billed-as source is signed through a client, never through the script", async () => {
    useScript()
    const p = await account("hermes")
    expect(p.stored.auth).toMatchObject({ source: "hermes", signer: "ducc", access: "token-1" })
    expect(generatedRuns()).toEqual([])
  })

  test("a request carries the generated token and header", async () => {
    useScript()
    const p = await account("generate-dush")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(seen[0].headers["x-api-key"]).toBe("gen-dush")
    expect(JSON.parse(seen[0].headers.comate_custom_header)).toMatchObject({ source: "dush", username: "u" })
  })

  test("a failed run says why, and signing in to a billed-as source never falls back to it", async () => {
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
    const p = await account("generate-ducc")
    const was = structuredClone(p.stored.auth)
    generated("ducc", { token: "gen-2", ts: minute(Date.now()) })
    const got = await p.hooks.auth.refresh(structuredClone(was))
    expect(got).toMatchObject({ access: "gen-2", expires: Date.parse(minute(Date.now())) + 7 * DAY })
    await expect(p.hooks.auth.refresh({ ...was, ...got })).rejects.toThrow("no newer")
  })

  test("an account whose script fails is refused, billed as nothing else; the account of another source goes on", async () => {
    useScript()
    const a = await account("ducc")
    const x = await account("generate-ducx")
    x.stored.auth.expires = Date.now() - 1000
    set("fail-gen", "")
    const res = await post(await x.hooks.auth.loader(x.getAuth))
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
    expect(seen).toHaveLength(0)
    expect((await post(await a.hooks.auth.loader(a.getAuth))).status).toBe(200)
    expect(seen[0].headers["x-api-key"]).toBe("token-1")
  })

  test("an account billed as an agent that didn't sign its header is refused, never relabeled", async () => {
    useScript()
    const p = await plugin()
    // billed as ducc on a header du-generate-auth signed as dush: the gateway would log it as ducc-untrusted
    p.stored.auth = { type: "oauth", accountId: "u - ducc", source: "ducc", signer: "generate-dush", access: "old", header: JSON.stringify({ source: "dush", username: "u", "x-source-auth-timestamp": minute(Date.now() - 8 * DAY), "x-source-auth-signature": "sig" }), expires: Date.now() - 1000 }
    const res = await post(await p.hooks.auth.loader(p.getAuth))
    expect(res.status).toBe(401)
    expect((await res.json()).error.message).toContain("a header generate-dush signed can't be billed as ducc; the gateway logs it as ducc-untrusted")
    expect(seen).toHaveLength(0)
    expect(p.stored.saves).toHaveLength(0)
  })

  const UA = {
    "generate-ducc": "claude-cli/2.1.76 (external, sdk-cli)",
    "generate-ducx": "codex_exec/0.168.0 (CentOS 7.0.0; x86_64), originator: codex_exec",
    "generate-dush": "Anthropic/JS 0.91.1",
    "generate-dupi": "pi/1.7.0 (linux; node/v22.23.4; x64)",
  }

  test("each agent goes out with the User-Agent its client sends: ducc's claude-cli, ducx's codex, dush's Anthropic SDK, dupi's pi", async () => {
    useScript()
    for (const [source, ua] of Object.entries(UA)) {
      const p = await account(source)
      expect(p.stored.auth).not.toHaveProperty("agent") // worked out when used, not kept
      const o = await p.hooks.auth.loader(p.getAuth)
      expect(o.headers["user-agent"]).toBe(ua)
      seen.length = 0
      expect((await post(o)).status).toBe(200)
      expect(seen[0].headers["user-agent"]).toBe(ua)
    }
  })

  test("pi's own headers go with dupi alone", async () => {
    useScript()
    const pi = { "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }
    for (const [source, headers] of [["generate-dupi", pi], ["generate-ducc", {}]]) {
      const p = await account(source)
      const o = await p.hooks.auth.loader(p.getAuth)
      expect(o.headers).toMatchObject(headers)
      expect(o.headers["anthropic-dangerous-direct-browser-access"]).toBe(headers["anthropic-dangerous-direct-browser-access"]) // dupi only
      seen.length = 0
      expect((await post(o)).status).toBe(200)
      expect(seen[0].headers).toMatchObject(headers)
    }
  })

  test("ducx's system follows the os of the machine that signed: linux is CentOS, darwin the fixed Mac OS", async () => {
    useScript()
    generated("ducx", { os: "darwin" })
    const p = await account("generate-ducx")
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.headers["user-agent"]).toBe("codex_exec/0.168.0 (Mac OS 15.3.1; aarch64), originator: codex_exec")
  })

  test("the model list carries the User-Agent of the agent that signed", async () => {
    useScript()
    const p = await account("generate-ducx")
    answer = () => Response.json({ data: [] })
    await p.hooks.provider.models({ models: {} }, { auth: p.stored.auth })
    expect(seen[0]).toMatchObject({ path: "/v1/models" })
    expect(seen[0].headers["user-agent"]).toBe(UA["generate-ducx"])
  })

  test("the sign-in offers them, after the clients", async () => {
    const p = await plugin()
    const [m] = p.hooks.auth.methods
    const values = m.prompts[0].options.map((o) => o.value)
    expect(values.slice(0, 7)).toEqual(["ducc", "ducx", "generate-ducc", "generate-ducx", "generate-dush", "generate-dupi", "dush"])
    expect(values.at(-1)).toBe("__quota__")
    // each reads as the agent that signs for it, then the source the header bills as
    expect(m.prompts[0].options.map((o) => o.label)).toEqual([
      "ducc → ducc",
      "ducx → ducx",
      "gen/ducc → ducc",
      "gen/ducx → ducx",
      "gen/dush → dush",
      "gen/dupi → dupi",
      "ducc → dush",
      "ducc → duoc",
      "ducc → dupi",
      "ducc → ai-worker",
      "ducc → ai-search",
      "ducc → ai-chat-box",
      "ducc → hermes",
      "额度查询(浏览器登录)",
    ])
  })
})

describe("an account an older version saved", () => {
  // the first version kept one source's token and header on the account itself
  async function v1() {
    const p = await plugin()
    const r = await signIn(p)
    p.stored.auth = { type: "oauth", accountId: "u", refresh: "ducc:old", source: "ducc", access: r.access, header: r.header, expires: r.expires }
    return p
  }
  // the second kept every signed source, the one billed as, and the quota cookies, in one account
  async function v2(extra = {}) {
    const p = await plugin()
    const r = await signIn(p)
    const cookies = [{ name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" }]
    p.stored.auth = { type: "oauth", accountId: "u", refresh: "r", active: "ducc", sources: { ducc: { access: r.access, header: r.header, expires: r.expires } }, cookies, ...extra }
    return p
  }
  const post = (o) => o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: {}, body: "{}" })

  test("the first still serves requests with the header it saved, and is saved as its source's account", async () => {
    const p = await v1()
    const o = await p.hooks.auth.loader(p.getAuth)
    expect(o.apiKey).toBe("token-1")
    expect((await post(o)).status).toBe(200)
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
    expect(p.stored.auth).toMatchObject({ accountId: "u - ducc", source: "ducc", signer: "ducc", refresh: "ducc:old" })
  })

  test("the first is renewed through its client when its header ran out", async () => {
    const p = await v1()
    p.stored.auth.expires = Date.now() - 1000
    set("ts", minute(Date.now()))
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.auth).toMatchObject({ accountId: "u - ducc", source: "ducc", signer: "ducc", access: "token-1" })
    expect(p.stored.auth.expires).toBe(Date.parse(minute(Date.now())) + 7 * DAY)
  })

  test("the second keeps its active source as the account, its cookies for every account, and serves requests", async () => {
    const p = await v2()
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.auth).toMatchObject({ accountId: "u - ducc", source: "ducc", signer: "ducc", refresh: "r" })
    expect(p.stored.auth).not.toHaveProperty("sources")
    expect(p.stored.auth).not.toHaveProperty("cookies")
    expect(await readCookies()).toEqual([{ name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" }])
  })

  test("the second billed as another source becomes that source's account, on the client's header", async () => {
    const p = await v2({ active: "hermes" })
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.auth).toMatchObject({ accountId: "u - hermes", source: "hermes", signer: "ducc" })
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("hermes")
  })

  test("an account named \"<source> · <user>\" by the first of this version is renamed \"<user> - <source>\" when used", async () => {
    const p = await plugin()
    await signIn(p, "hermes")
    p.stored.auth = { ...p.stored.auth, accountId: "hermes · u" }
    const o = await p.hooks.auth.loader(p.getAuth)
    expect((await post(o)).status).toBe(200)
    expect(p.stored.auth).toMatchObject({ accountId: "u - hermes", source: "hermes", signer: "ducc" })
    p.stored.saves.length = 0
    await p.hooks.auth.loader(p.getAuth)
    expect(p.stored.saves).toHaveLength(0) // once
  })

  test("shows the month's quota by its header's username, not asking for the whole sign-in again", async () => {
    const p = await v1()
    answer = (req) => (new URL(req.url).pathname === "/openapi/v3/user/quota" ? Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } }) : Response.json({ ok: true }))
    const u = await p.hooks.auth.usage(p.getAuth)
    expect(u).toMatchObject({ signIn: "kept", windows: [{ name: "本月额度已用" }] })
    expect(u).not.toHaveProperty("error")
  })
})

describe("models", () => {
  // the list OpenCode's provider info gives the hook: config models built
  async function given(p) {
    const cfg = {}
    await p.hooks.config(cfg)
    const c = cfg.provider["baidu-oneapi"]
    expect(c).toMatchObject({ npm: "@ai-sdk/anthropic", api: process.env.MAGPIE_ONEAPI_BASE, website: process.env.MAGPIE_ONEAPI_BASE.replace(/\/v1$/, ""), decide: true })
    const models = Object.fromEntries(
      Object.entries(c.models).map(([id, m]) => [id, { id, providerID: "baidu-oneapi", name: m.name, api: { id, url: c.api, npm: c.npm }, limit: m.limit }]),
    )
    return { id: "baidu-oneapi", models }
  }

  test("the gateway's list, with System One decision models and image models typed appropriately", async () => {
    const p = await plugin()
    await signIn(p)
    answer = (req) => Response.json({ data: [{ id: "Opus 5.5" }, { id: "jev-latest" }, { id: "jev-1.13.0" }, { id: "GLM-9", name: "GLM 9" }] })
    const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
    expect(Object.keys(got)).toEqual(["Opus 5.5", "jev-1.13.0", "GLM-9", ...IMAGE_MODELS.map(([id]) => id), ...DECISION_MODELS.map(([id]) => id)])
    expect(got["GLM-9"]).toMatchObject({ id: "GLM-9", name: "GLM 9", api: { id: "GLM-9", npm: "@ai-sdk/anthropic" } })
    expect(got["GLM-9"].decides).toBeUndefined()
    expect(got["jev-latest"]).toMatchObject({ id: "jev-latest", decides: true, capabilities: { output: { text: false, image: false } } })
    expect(got["nimble-latest"]).toMatchObject({ id: "nimble-latest", decides: true, capabilities: { output: { text: false, image: false } } })
    expect(got["jev-1.13.0"]).toMatchObject({ id: "jev-1.13.0", decides: true, capabilities: { output: { text: false, image: false } } })
    expect(got["grok-imagine-image"]).toMatchObject({
      id: "grok-imagine-image",
      api: { id: "grok-imagine-image", npm: "@ai-sdk/openai-compatible" },
      capabilities: { output: { text: false, image: true } },
    })
    expect(got["gpt-image-2"]).toMatchObject({
      id: "gpt-image-2",
      api: { id: "gpt-image-2", npm: "@ai-sdk/openai-compatible" },
      capabilities: { output: { text: false, image: true } },
    })
    expect(got["gemini-3.1-flash-image-preview"]).toMatchObject({
      id: "gemini-3.1-flash-image-preview",
      api: { id: "gemini-3.1-flash-image-preview", npm: "@ai-sdk/google" },
      capabilities: { output: { text: true, image: true } },
    })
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
    expect(configured["grok-imagine-image"]).toMatchObject({ provider: { npm: "@ai-sdk/openai-compatible" }, modalities: { input: ["text", "image"], output: ["image"] } })
    expect(configured["gemini-3.1-flash-image-preview"]).toMatchObject({ provider: { npm: "@ai-sdk/google" }, modalities: { input: ["text", "image"], output: ["text", "image"] } })
    expect(configured["jev-latest"]).toMatchObject({ decides: true, modalities: { input: ["text"], output: [] } })
    expect(configured["nimble-latest"]).toMatchObject({ decides: true, modalities: { input: ["text"], output: [] } })
    expect(Object.keys(configured)).toHaveLength(MODELS.length + IMAGE_MODELS.length + DECISION_MODELS.length)

    await signIn(p)
    answer = () => Response.json({ data: [{ id: "kimi-k2.6" }, { id: "grok-imagine-image" }, { id: "Brand-New 1" }] })
    const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
    expect(got["grok-imagine-image"]).toMatchObject({
      api: { id: "grok-imagine-image", npm: "@ai-sdk/openai-compatible" },
      capabilities: { output: { text: false, image: true } },
    })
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

  test("a table model magpie hands back with an older table's limits gets its row's; a model the table doesn't know keeps magpie's", async () => {
    const p = await plugin()
    await signIn(p)
    const g = await given(p)
    const stale = { limit: { context: 200_000, output: 32_000 }, capabilities: { input: { text: true } } }
    for (const id of ["Kimi K3.2 Flash", "DeepSeek-V4-Pro"]) g.models[id] = { ...g.models[id], ...stale }
    g.models["Brand-New 1"] = { id: "Brand-New 1", providerID: "baidu-oneapi", name: "Brand-New 1", api: { id: "Brand-New 1" }, limit: { context: 400_000, output: 64_000 } }
    answer = () => Response.json({ data: [{ id: "Kimi K3.2 Flash" }, { id: "DeepSeek-V4-Pro" }, { id: "Brand-New 1" }] })
    const got = await p.hooks.provider.models(g, { auth: p.stored.auth })
    expect(got["Kimi K3.2 Flash"]).toMatchObject({ limit: { context: 1_048_576, output: 1_048_576 }, capabilities: { input: { image: true, video: true } } })
    expect(Object.keys(got["Kimi K3.2 Flash"].variants)).toEqual(["low", "high", "max"])
    expect(got["DeepSeek-V4-Pro"].limit).toEqual({ context: 1_048_576, output: 393_216 })
    expect(got["Brand-New 1"].limit).toEqual({ context: 400_000, output: 64_000 })
  })

  test("refresh keeps a custom API mapping and links old Chinese picks to the new public IDs", async () => {
    const p = await plugin()
    await signIn(p)
    const g = await given(p)
    const custom = { id: "custom-model", api: { id: "backend-model", npm: "@ai-sdk/google" }, limit: { context: 12345, output: 512 } }
    g.models[custom.id] = custom
    answer = () => Response.json({ data: [custom.id, "odd-low-risk", "gpt-6.3-astra", "Fable 5.2 尝鲜", "DeepSeek-V4-Flash-内部"] })
    const got = await p.hooks.provider.models(g, { auth: p.stored.auth })
    expect(got[custom.id]).toEqual(custom)
    expect(got["odd-low-risk"].api.id).toBe("odd-low-risk")
    expect(got["gpt-6.3-astra-low-risk"].former).toEqual(["gpt-6.3-astra-低风控"])
    expect(got["Fable 5.2 exp"].former).toEqual(["Fable 5.2 尝鲜"])
    const internal = Object.values(got).find((m) => m.api.id === "DeepSeek-V4-Flash-内部")
    expect(internal.id).toMatch(/^[\x20-\x7e]+$/)
    expect(internal.former).toEqual([internal.api.id])
    expect(internal.name).toContain("内部")
  })

  test("an upstream ASCII ID that collides with an alias stays reachable alongside the Chinese model, scoped to the account", async () => {
    const p = await plugin({ modelSources: {} })
    await signIn(p)
    const g = await given(p)
    const ascii = "gpt-6.3-astra-low-risk"
    const original = "gpt-6.3-astra-低风控"
    const auth = p.stored.auth
    const other = { ...auth, accountId: "another" }
    for (const data of [[ascii, original], [original, ascii]]) {
      answer = () => Response.json({ data })
      const got = await p.hooks.provider.models(g, { auth })
      expect(got[ascii].api.id).toBe(ascii)
      expect(got[ascii].former).toBeUndefined()
      const variant = Object.values(got).find((m) => m.api.id === original)
      expect(variant.id).toMatch(/^[\x20-\x7e]+$/)
      expect(variant.former).toEqual([original])
      answer = () => Response.json({ data: [original] })
      expect((await p.hooks.provider.models(g, { auth: other }))[ascii].api.id).toBe(original)
      for (const [account, model, expected] of [[auth, ascii, ascii], [auth, variant.id, original], [other, ascii, original]]) {
        const o = await p.hooks.auth.loader(async () => account)
        await o.fetch(`${o.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model }) })
        expect(JSON.parse(seen.at(-1).body).model).toBe(expected)
      }
    }
  })

  test("the list it was given when the gateway's fails", async () => {
    const p = await plugin()
    await signIn(p)
    const g = await given(p)
    answer = () => new Response("down", { status: 502 })
    expect(await p.hooks.provider.models(g, { auth: p.stored.auth })).toBe(g.models)
    expect(await p.hooks.provider.models(g, {})).toBe(g.models)
    // an aborted caller asks the gateway nothing
    seen.length = 0
    const ctl = new AbortController()
    ctl.abort()
    expect(await p.hooks.provider.models(g, { auth: p.stored.auth, signal: ctl.signal })).toBe(g.models)
    expect(seen).toHaveLength(0)
  })

  test("auth.usage matches preferred accounts under baidu-oneapi-plugin and stops on an aborted signal", async () => {
    const a = await plugin()
    const b = await plugin()
    await signIn(a, "ducc")
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    await signIn(b, "ducx")
    mkdirSync(join(dir, "xdg", "magpie"), { recursive: true })
    writeFileSync(
      join(dir, "xdg", "magpie", "logins.json"),
      JSON.stringify([
        { agent: "plugin:baidu-oneapi-plugin", user: "u - ducc" },
        { agent: "plugin:baidu-oneapi-plugin", user: "u - ducx", first: true },
      ]),
    )
    answer = (req) => (new URL(req.url).pathname === "/openapi/v3/user/quota" ? Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 10 } }) : new Response("no", { status: 404 }))
    expect(await a.hooks.auth.usage(a.getAuth, { id: "baidu-oneapi-plugin" })).toEqual({})
    expect(await b.hooks.auth.usage(b.getAuth, { id: "baidu-oneapi-plugin" })).toMatchObject({ user: "u - ducx", signIn: "kept" })

    seen.length = 0
    const ctl = new AbortController()
    ctl.abort()
    const aborted = await b.hooks.auth.usage(b.getAuth, { id: "baidu-oneapi-plugin" }, { signal: ctl.signal })
    expect(aborted).toMatchObject({ signIn: "kept", error: expect.any(String) })
    expect(seen).toHaveLength(0)
  })

  describe("rates from the 模型状态 page", () => {
    const realFetch = globalThis.fetch
    afterEach(() => (globalThis.fetch = realFetch))
    const stale = { name: "session", value: "old", domain: "oneapi.baidu-int.com", path: "/" }
    const statuses = { "Opus 5.5": { ratio: "5x", current_status: "green" }, "Brand-New 1": { ratio: "1.5x" }, "DeepSeek-V4-Flash-内部": { ratio: "0.2x" }, "GLM-5.3": {} }

    // the gateway and the panel on a baidu-int.com host, whose old session cookie redirects once to mint a new one
    function gateway(status = () => Response.json({ success: true, data: statuses })) {
      const asks = []
      process.env.MAGPIE_ONEAPI_BASE = "https://oneapi.baidu-int.com/v1"
      globalThis.fetch = async (url, init) => {
        const u = new URL(url)
        const cookie = init?.headers?.cookie ?? ""
        asks.push(`${u.pathname}${u.search} ${cookie}`.trim())
        if (u.pathname === "/v1/models") return Response.json({ data: [{ id: "Opus 5.5" }, { id: "DeepSeek-V4-Flash" }, { id: "GLM-5.3" }, { id: "Brand-New 1" }] })
        if (cookie.includes("session=old")) return new Response(null, { status: 302, headers: [["location", String(url)], ["set-cookie", "session=new; Path=/"]] })
        return status(u, cookie)
      }
      return asks
    }

    test("each model the page lists gets its rate, by its exact id, and the re-minted cookie is kept", async () => {
      await writeCookies([stale])
      const p = await plugin()
      await signIn(p)
      const g = await given(p)
      const asks = gateway()
      const got = await p.hooks.provider.models(g, { auth: p.stored.auth })
      expect(got["Opus 5.5"]).toMatchObject({ id: "Opus 5.5", name: "Claude Opus 5.5", rate: "5x" })
      expect(got["Brand-New 1"]).toMatchObject({ name: "Brand-New 1", rate: "1.5x" })
      // the -内部 model is another one, and a status with no ratio gives none
      expect(got["DeepSeek-V4-Flash"]).not.toHaveProperty("rate")
      expect(got["GLM-5.3"]).not.toHaveProperty("rate")
      expect(got["grok-imagine-image"]).not.toHaveProperty("rate")
      expect(asks).toContain("/api/mine/model_status?hours=1&granularity=1h session=old")
      expect(asks).toContain("/api/mine/model_status?hours=1&granularity=1h session=new")
      expect(await readCookies()).toEqual([{ ...stale, value: "new" }])

      // another account's list within minutes asks the panel nothing
      asks.length = 0
      const again = await p.hooks.provider.models(g, { auth: p.stored.auth })
      expect(again["Opus 5.5"].rate).toBe("5x")
      expect(asks).toEqual(["/v1/models"])
    })

    test("with no cookies kept, ego lite's are taken once and kept, and the panel is asked with them alone after", async () => {
      fakeEgo()
      const p = await plugin()
      await signIn(p)
      const g = await given(p)
      const asks = gateway()
      expect((await p.hooks.provider.models(g, { auth: p.stored.auth }))["Opus 5.5"].rate).toBe("5x")
      expect(egoRuns()).toBe(1)
      expect(await readCookies()).toEqual(EGO_KEPT)
      expect(asks).toContain("/api/mine/model_status?hours=1&granularity=1h UUAP_P_TOKEN=p; session=new")

      // another copy of the plugin, its usage and its list: the cookies kept, never ego lite
      const q = await plugin()
      q.stored.auth = p.stored.auth
      globalThis.fetch = async (url) =>
        new URL(url).pathname === "/openapi/v3/user/quota" ? Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } }) : Response.json({ success: true, data: { daily_model_stats: [] } })
      expect(await q.hooks.auth.usage(q.getAuth)).toMatchObject({ signIn: "kept" })
      gateway()
      expect((await q.hooks.provider.models(g, { auth: q.stored.auth }))["Opus 5.5"].rate).toBe("5x")
      expect(egoRuns()).toBe(1)
    })

    test("a caller that gives up stops waiting for ego lite, without ending its run or counting it a failure", async () => {
      // an ego lite that answers after a while
      const path = fakeEgo()
      writeFileSync(path, readFileSync(path, "utf8").replace('echo "ego" >> "$d/runs"', 'echo "ego" >> "$d/runs"; sleep 0.5'))
      const p = await plugin()
      await signIn(p)
      gateway()
      const ctl = new AbortController()
      const usage = p.hooks.auth.usage(p.getAuth, undefined, { signal: ctl.signal })
      const rates = p.hooks.provider.models(await given(p), { auth: p.stored.auth })
      setTimeout(() => ctl.abort(), 50)
      await usage
      // the list waited on, and got, the same run the usage gave up on
      expect((await rates)["Opus 5.5"].rate).toBe("5x")
      expect(egoRuns()).toBe(1)
      expect(await readCookies()).toEqual(EGO_KEPT)
    })

    test("ego lite that gives no cookies is not asked again for an hour, and the list has no rates", async () => {
      fakeEgo()
      set("ego-refused", "")
      const p = await plugin()
      await signIn(p)
      const asks = gateway()
      const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
      expect(Object.values(got).some((m) => "rate" in m)).toBe(false)
      expect(asks).toEqual(["/v1/models"])
      globalThis.fetch = async () => Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } })
      expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ signIn: "kept", windows: [{ name: "本月额度已用" }] })
      expect(egoRuns()).toBe(1)
      expect(await readCookies()).toBeNull()
    })

    test("when ego lite is not running, neither models nor usage invokes ego-browser", async () => {
      fakeEgo(EGO_JAR, { running: false })
      const p = await plugin()
      await signIn(p)
      const asks = gateway()
      const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
      expect(Object.values(got).some((m) => "rate" in m)).toBe(false)
      expect(asks).toEqual(["/v1/models"])
      globalThis.fetch = async () => Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } })
      expect(await p.hooks.auth.usage(p.getAuth)).toMatchObject({ signIn: "kept", windows: [{ name: "本月额度已用" }] })
      expect(egoRuns()).toBe(0)
      expect(await readCookies()).toBeNull()
    })

    test("egoLiteImport option controls whether ego lite is skipped (off) or allowed to auto-launch (launch)", async () => {
      // off: never invokes ego-browser even when ego lite is running
      fakeEgo(EGO_JAR, { running: true })
      const off = await plugin({ egoLiteImport: "off" })
      await signIn(off)
      gateway()
      const gotOff = await off.hooks.provider.models(await given(off), { auth: off.stored.auth })
      expect(Object.values(gotOff).some((m) => "rate" in m)).toBe(false)
      globalThis.fetch = async () => Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } })
      expect(await off.hooks.auth.usage(off.getAuth)).toMatchObject({ signIn: "kept", windows: [{ name: "本月额度已用" }] })
      expect(egoRuns()).toBe(0)

      // launch: invokes ego-browser even when ego lite is not running
      fakeEgo(EGO_JAR, { running: false })
      const launch = await plugin({ egoLiteImport: "launch" })
      await signIn(launch)
      gateway()
      expect((await launch.hooks.provider.models(await given(launch), { auth: launch.stored.auth }))["Opus 5.5"].rate).toBe("5x")
      expect(egoRuns()).toBe(1)
      expect(await readCookies()).toEqual(EGO_KEPT)
    })

    // cookies whose UUAP sign-in lapsed: the panel answers them with the SSO's page
    const DEAD = [
      { name: "UUAP_P_TOKEN", value: "old-p", domain: ".baidu-int.com", path: "/" },
      { name: "session", value: "dead", domain: "oneapi.baidu-int.com", path: "/" },
    ]
    const lapsing = (u, cookie) =>
      cookie.includes("session=dead") ? new Response("<html>统一认证</html>")
      : u.pathname === "/api/mine/quota_info" ? Response.json({ data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 1 } })
      : u.pathname === "/api/mine/usage_statistics" ? Response.json({ data: { daily_model_stats: [] } })
      : Response.json({ success: true, data: statuses })

    test("cookies that lapsed are swapped for ego lite's, once, and the rates read again with them", async () => {
      await writeCookies(DEAD)
      fakeEgo()
      const p = await plugin()
      await signIn(p)
      const asks = gateway(lapsing)
      expect((await p.hooks.provider.models(await given(p), { auth: p.stored.auth }))["Opus 5.5"].rate).toBe("5x")
      expect(egoRuns()).toBe(1)
      expect(await readCookies()).toEqual(EGO_KEPT)
      expect(asks.filter((a) => a.startsWith("/api/mine/model_status"))).toEqual([
        "/api/mine/model_status?hours=1&granularity=1h UUAP_P_TOKEN=old-p; session=dead",
        "/api/mine/model_status?hours=1&granularity=1h UUAP_P_TOKEN=p; session=new",
      ])
    })

    test("the usage of cookies that lapsed is read with ego lite's, and ego lite that has only those asks for the sign-in, not again for an hour", async () => {
      await writeCookies(DEAD)
      fakeEgo()
      const p = await plugin()
      await signIn(p)
      p.stored.auth = { ...p.stored.auth, header: JSON.stringify({ source: "ducc" }) } // no username: quota_info is the cookies'
      gateway(lapsing)
      const u = await p.hooks.auth.usage(p.getAuth)
      expect(u).toMatchObject({ signIn: "kept" })
      expect(u.windows[0]).toMatchObject({ name: "本月额度已用", amount: 1 })
      expect(u.windows.map((w) => w.name)).toContain("今日已用") // the statistics too, with ego lite's cookies
      expect(u).not.toHaveProperty("error")
      expect(egoRuns()).toBe(1)
      expect(await readCookies()).toEqual(EGO_KEPT)

      // ego lite signed out too, holding the same lapsed cookies
      await writeCookies(DEAD)
      fakeEgo(DEAD)
      const q = await plugin()
      q.stored.auth = p.stored.auth
      expect(await q.hooks.auth.usage(q.getAuth)).toMatchObject({ error: expect.stringContaining("额度查询"), signIn: "kept" })
      expect(await q.hooks.auth.usage(q.getAuth)).toMatchObject({ error: expect.stringContaining("额度查询") })
      expect(egoRuns()).toBe(2)
      expect(await readCookies()).toEqual(DEAD)

      // without ego-browser installed, the expired error omits ego lite
      process.env.MAGPIE_ONEAPI_EGO = join(dir, "no-ego")
      const r = await plugin()
      r.stored.auth = p.stored.auth
      const noEgo = await r.hooks.auth.usage(r.getAuth)
      expect(noEgo.error).not.toContain("ego lite")
      expect(noEgo).toMatchObject({ error: expect.stringContaining("额度查询"), signIn: "kept" })
    })

    test("without the 额度查询 cookies the panel is not asked and no model has a rate", async () => {
      const p = await plugin()
      await signIn(p)
      const asks = gateway()
      const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
      expect(asks).toEqual(["/v1/models"])
      expect(Object.values(got).some((m) => "rate" in m)).toBe(false)
    })

    test("a panel that fails or sends the SSO page leaves the list without rates, and throws nothing", async () => {
      for (const status of [() => new Response("down", { status: 500 }), () => new Response("<html>统一认证</html>", { status: 200 })]) {
        await writeCookies([{ ...stale, value: "new" }])
        const p = await plugin()
        await signIn(p)
        const asks = gateway(status)
        const got = await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
        expect(Object.keys(got)).toContain("Opus 5.5")
        expect(Object.values(got).some((m) => "rate" in m)).toBe(false)
        // and is not asked again within minutes
        asks.length = 0
        await p.hooks.provider.models(await given(p), { auth: p.stored.auth })
        expect(asks).toEqual(["/v1/models"])
      }
    })

    test("refreshing a heterogeneous provider.models clears stale rates and preserves per-model options without leaking decides", async () => {
      await writeCookies([{ ...stale, value: "new" }])
      const q = await plugin()
      await signIn(q)
      const base = await given(q)
      const prev = {
        "jev-1.13.0": {
          ...base.models["jev-latest"],
          id: "jev-1.13.0",
          decides: true,
          rate: "2x",
          capabilities: {
            toolcall: false,
            reasoning: false,
            attachment: false,
            input: { text: true, image: false, video: false, audio: false, pdf: false },
            output: { text: false, image: false, video: false, audio: false, pdf: false },
          },
        },
        "Opus 5.5": { ...base.models["Opus 5.5"], rate: "5x" },
        "grok-imagine-image": { ...base.models["grok-imagine-image"], rate: "2x", options: { custom: true } },
      }
      gateway(() => Response.json({ success: true, data: {} }))
      const got = await q.hooks.provider.models({ id: "baidu-oneapi", models: prev }, { auth: q.stored.auth })
      expect(got["Opus 5.5"]).not.toHaveProperty("rate")
      expect(got["Opus 5.5"].decides).toBeUndefined()
      expect(got["Brand-New 1"]).not.toHaveProperty("rate")
      expect(got["Brand-New 1"].decides).toBeUndefined()
      expect(got["Brand-New 1"].capabilities).toMatchObject({ toolcall: true, output: { text: true, image: false } })
      expect(got["grok-imagine-image"]).toMatchObject({ options: { custom: true } })
      expect(got["grok-imagine-image"]).not.toHaveProperty("rate")
      expect(got["grok-imagine-image"].decides).toBeUndefined()
    })

    test("an in-flight modelRates failure does not clobber a concurrent 额度查询 sign-in reset", async () => {
      await writeCookies([{ ...stale, value: "bad" }])
      const p = await plugin()
      await signIn(p)
      const g = await given(p)
      let inFlightResolve
      const inFlight = new Promise((r) => (inFlightResolve = r))
      let releaseFirst
      const holdFirst = new Promise((r) => (releaseFirst = r))
      let statusCalls = 0
      process.env.MAGPIE_ONEAPI_BASE = "https://oneapi.baidu-int.com/v1"
      globalThis.fetch = async (url) => {
        const u = new URL(url)
        if (u.pathname === "/v1/models") return Response.json({ data: [{ id: "Opus 5.5" }] })
        if (++statusCalls === 1) {
          inFlightResolve()
          await holdFirst
          return new Response("down", { status: 500 })
        }
        return Response.json({ success: true, data: statuses })
      }

      const first = p.hooks.provider.models(g, { auth: p.stored.auth })
      await inFlight
      fakeEgo()
      expect((await signIn(p, "__quota__")).type).toBe("success")
      releaseFirst()
      expect((await first)["Opus 5.5"]).not.toHaveProperty("rate")

      const second = await p.hooks.provider.models(g, { auth: p.stored.auth })
      expect(second["Opus 5.5"].rate).toBe("5x")
    })
  })
})

describe("image generation and editing requests", () => {
  test("Grok generations go out as normalized JSON and edits go out as normalized multipart with auth headers, while GPT edits keep multipart untouched", async () => {
    const p = await plugin()
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    answer = () => Response.json({ data: [{ b64_json: "iVBORw0KGgo=" }] })

    const gen = await o.fetch(`${o.baseURL}/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "grok-imagine-image", prompt: "a cat", n: 1, size: "2048x1152", quality: "high" }),
    })
    expect(gen.status).toBe(200)
    expect(seen[0]).toMatchObject({ method: "POST", path: "/v1/images/generations" })
    expect(seen[0].headers.authorization).toBe("Bearer token-1")
    expect(seen[0].headers.comate_custom_header).toBe(p.stored.auth.header)
    expect(JSON.parse(seen[0].body)).toEqual({ model: "grok-imagine-image", prompt: "a cat", n: 1, size: "1792x1024" })

    const png = new Uint8Array([137, 80, 78, 71])
    const grokForm = new FormData()
    grokForm.append("model", "grok-imagine-image-2.0")
    grokForm.append("prompt", "sketch it")
    grokForm.append("size", "16:9")
    grokForm.append("quality", "high")
    grokForm.append("image", new Blob([png], { type: "image/png" }), "cat.png")
    const grokEditReq = new Request(`${o.baseURL}/images/edits`, { method: "POST", body: grokForm })
    const grokEdit = await o.fetch(grokEditReq)
    expect(grokEdit.status).toBe(200)
    expect(seen[1]).toMatchObject({ method: "POST", path: "/v1/images/edits" })
    expect(seen[1].headers["content-type"]).toStartWith("multipart/form-data; boundary=")
    expect(seen[1].body).toContain('name="model"')
    expect(seen[1].body).toContain("grok-imagine-image-2.0")
    expect(seen[1].body).toContain("1792x1024")
    expect(seen[1].body).not.toContain('name="quality"')

    const gptForm = new FormData()
    gptForm.append("model", "gpt-image-2")
    gptForm.append("prompt", "add a hat")
    gptForm.append("image[]", new Blob([png], { type: "image/png" }), "cat.png")
    const gptEditReq = new Request(`${o.baseURL}/images/edits`, { method: "POST", body: gptForm })
    const gptEdit = await o.fetch(gptEditReq)
    expect(gptEdit.status).toBe(200)
    expect(seen[2].headers["content-type"]).toStartWith("multipart/form-data")
    expect(seen[2].body).toContain('name="model"')
    expect(seen[2].body).toContain("gpt-image-2")
  })

  test("Gemini image requests rewrite /v1 to /v1beta, fall back to :generateContent as SSE, and retry on 401", async () => {
    const p = await plugin()
    await signIn(p)
    const firstHeader = p.stored.auth.header
    const o = await p.hooks.auth.loader(p.getAuth)
    const geminiReply = {
      candidates: [{ content: { role: "model", parts: [{ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1290 },
    }
    answer = (req, h) => {
      const path = new URL(req.url).pathname
      if (h.comate_custom_header === firstHeader || h["x-goog-api-key"] === "token-1") return Response.json({ error: "expired" }, { status: 401 })
      if (path.endsWith(":streamGenerateContent")) return new Response("not found", { status: 404 })
      if (path === "/v1beta/models/gemini-3.1-flash-image-preview:generateContent") return Response.json(geminiReply)
      return new Response("unexpected", { status: 500 })
    }
    set("ts", minute(Date.now()))
    set("token", "token-2")

    const req = new Request(`${o.baseURL}/models/gemini-3.1-flash-image-preview:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": "token-1" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "a cat" }] }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }),
    })
    const res = await o.fetch(req)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toStartWith("text/event-stream")
    expect(await res.text()).toBe(`data: ${JSON.stringify(geminiReply)}\n\n`)
    expect(seen.map((r) => [r.path, r.search, r.headers["x-api-key"]])).toEqual([
      ["/v1beta/models/gemini-3.1-flash-image-preview:streamGenerateContent", "?alt=sse", "token-1"],
      ["/v1beta/models/gemini-3.1-flash-image-preview:streamGenerateContent", "?alt=sse", "token-2"],
      ["/v1beta/models/gemini-3.1-flash-image-preview:generateContent", "", "token-2"],
    ])
    expect(seen.map((r) => r.headers["x-goog-api-key"])).toEqual(["token-1", "token-2", "token-2"])
  })
})

describe("decision requests (/systemone)", () => {
  test("forwards System One JSON untouched, maps session header to X-Oneapi-Session-ID, and retries on 401", async () => {
    const p = await plugin()
    await signIn(p)
    const firstHeader = p.stored.auth.header
    const o = await p.hooks.auth.loader(p.getAuth)
    const payload = JSON.stringify({
      model: "jev-latest",
      state: "我的付款连续失败三天，请尽快处理。",
      questions: { urgent: { type: "noul", instructions: "是否需要紧急处理？" } },
    })
    const reply = { model: "jev-1.13.0", answers: { urgent: { type: "noul", noul: 0.81 } }, usage: { input_tokens: 296, output_tokens: 20 } }
    answer = (_req, h) => (h.comate_custom_header === firstHeader ? Response.json({ error: "expired" }, { status: 401 }) : Response.json(reply))
    set("ts", minute(Date.now()))
    set("token", "token-2")

    const headers = { "content-type": "application/json" }
    await p.hooks["chat.headers"]({ model: { providerID: "baidu-oneapi" }, sessionID: "sess-decide-1" }, { headers })
    expect(headers[SESSION_HEADER]).toBe("sess-decide-1")

    const res = await o.fetch(`${o.baseURL}/systemone`, { method: "POST", headers, body: payload })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(reply)
    expect(seen).toHaveLength(2)
    expect(seen[1]).toMatchObject({ method: "POST", path: "/v1/systemone", body: payload })
    expect(seen[1].headers["x-oneapi-session-id"]).toBe("sess-decide-1")
    expect(seen[1].headers[SESSION_HEADER]).toBeUndefined()
    expect(seen[1].headers["x-api-key"]).toBe("token-2")
  })
})

describe("per-model source routing (plugin options)", () => {
  for (const fallback of ["account", "error"]) {
    test.each(["same minute", "second refusal", "signing failed"])(`external 401: ${fallback} fallback on %s clears only the rejected signer`, async (scenario) => {
      process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate()
      const instance = await plugin({ modelSources: { "gpt-*": "generate-ducx" }, modelSourceFallback: fallback })
      await signIn(instance)
      if (scenario === "same minute") generated("ducx", { ts: minute(Date.now()) })
      const loader = await instance.hooks.auth.loader(instance.getAuth)
      answer = (_request, headers) => {
        if (JSON.parse(headers.comate_custom_header).source === "ducc") return Response.json({ ok: true })
        if (scenario === "second refusal") generated("ducx", { token: "next", ts: minute(Date.now()) })
        if (scenario === "signing failed") set("fail-gen", "yes")
        return new Response(null, { status: 401 })
      }
      const response = await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "gpt-test" }) })
      expect(response.status).toBe(fallback === "error" ? 503 : 200)
      expect(response.headers.get("x-magpie-sign-in")).not.toBe("expired")
      const sources = seen.map((request) => JSON.parse(request.headers.comate_custom_header).source)
      expect(sources).toEqual(["ducx", ...(scenario === "second refusal" ? ["ducx"] : []), ...(fallback === "account" ? ["ducc"] : [])])
      expect(Object.keys(await readSignerCreds())).toEqual([])
      expect(instance.stored.saves).toHaveLength(0)
    })
  }

  test("an external permission denial is passed through without changing credentials or billing sources", async () => {
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const instance = await plugin()
    await signIn(instance)
    const loader = await instance.hooks.auth.loader(instance.getAuth)
    answer = () => Response.json({ error: { type: "permission_error", message: "Model unavailable" } }, { status: 403 })
    const response = await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "gpt-test" }) })
    expect(response.status).toBe(403)
    expect(seen).toHaveLength(1)
    expect(Object.keys(await readSignerCreds())).toEqual(["u\0ducx"])
  })

  test("an expired disk entry cannot hide a valid signed-in credential", async () => {
    const instance = await plugin({ modelSourceFallback: "error" })
    await signIn(instance)
    const external = { ...instance.stored.auth, source: "ducx", signer: "ducx", header: JSON.stringify({ username: "u", source: "ducx" }) }
    await saveSignerCred("u\0ducx", { ...external, expires: Date.now() - 1000 })
    await instance.hooks.auth.loader(async () => external)
    const loader = await instance.hooks.auth.loader(instance.getAuth)
    const response = await loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "gpt-test" }) })
    expect(response.status).toBe(200)
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")
  })

  test("strict routing refuses both unknown identity and already expired signed credentials", async () => {
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const instance = await plugin({ modelSourceFallback: "error" })
    await signIn(instance)
    const auth = instance.stored.auth
    const request = async (stored) => {
      const loader = await instance.hooks.auth.loader(async () => stored)
      return loader.fetch(`${loader.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "gpt-test" }) })
    }
    const before = runs()
    expect((await request({ ...auth, header: JSON.stringify({ source: "ducc" }) })).status).toBe(503)
    expect(runs()).toBe(before)
    set("ts", minute(Date.now() - 8 * DAY))
    expect((await request(auth)).status).toBe(503)
    expect(seen).toHaveLength(0)
    expect(await readSignerCreds()).toEqual({})
  })

  test("by default routes Claude models to ducc and GPT models to ducx, caching the secondary signer without touching the main account", async () => {
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const p = await plugin()
    await signIn(p, "ducc")
    const mainBefore = { ...p.stored.auth }
    const o = await p.hooks.auth.loader(p.getAuth)

    // Claude / Opus / Fable stay on ducc
    await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Claude Sonnet 5.5", max_tokens: 8 }),
    })
    expect(seen[0].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducc")
    expect(seen[0].headers["user-agent"]).toStartWith("claude-cli/")

    // GPT automatically signs with ducx, carries ducx's token/header/UA, and reuses the cached credentials on the next GPT call
    const runsBefore = runs()
    await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra", max_tokens: 8 }),
    })
    expect(runs()).toBe(runsBefore + 1)
    expect(seen[1].headers["x-api-key"]).toBe("token-x")
    expect(JSON.parse(seen[1].headers.comate_custom_header).source).toBe("ducx")
    expect(seen[1].headers["user-agent"]).toStartWith("codex_exec/")

    await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.2-sol", max_tokens: 8 }),
    })
    expect(runs()).toBe(runsBefore + 1)
    expect(seen[2].headers["x-api-key"]).toBe("token-x")
    expect(JSON.parse(seen[2].headers.comate_custom_header).source).toBe("ducx")

    // DeepSeek borrows dush on top of ducc's signature, and other unmatched models keep the account's own source
    await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "DeepSeek-V4.1-Flash", max_tokens: 8 }),
    })
    expect(seen[3].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[3].headers.comate_custom_header).source).toBe("dush")

    await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "GLM-5.3", max_tokens: 8 }),
    })
    expect(seen[4].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[4].headers.comate_custom_header).source).toBe("ducc")

    // Main account in plugin-auth was not overwritten by the secondary signer
    expect(p.stored.auth).toEqual(mainBefore)
  })

  test("a ducx account routes Claude models to ducc, and a generate-ducc account routes GPT models to generate-ducx", async () => {
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const p1 = await plugin()
    await signIn(p1, "ducx")
    const o1 = await p1.hooks.auth.loader(p1.getAuth)
    await o1.fetch(`${o1.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Opus 5.5", max_tokens: 8 }),
    })
    expect(seen[0].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducc")
    expect(seen[0].headers["user-agent"]).toStartWith("claude-cli/")

    seen.length = 0
    process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate()
    const p2 = await plugin()
    await signIn(p2, "generate-ducc")
    const o2 = await p2.hooks.auth.loader(p2.getAuth)
    await o2.fetch(`${o2.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra", max_tokens: 8 }),
    })
    expect(seen[0].headers["x-api-key"]).toBe("gen-ducx")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")
    expect(seen[0].headers["user-agent"]).toStartWith("codex_exec/")
  })

  test("a ducc account without local ducx falls back to generate-ducx and also reuses another signed-in account's credentials in the same plugin instance", async () => {
    // No local ducx binary, only du-generate-auth available: ducc account asking for GPT still signs via generate-ducx
    process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate()
    const p1 = await plugin()
    await signIn(p1, "ducc")
    const o1 = await p1.hooks.auth.loader(p1.getAuth)
    await o1.fetch(`${o1.baseURL}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra-低风控", input: "hi" }),
    })
    expect(seen[0].headers["x-api-key"]).toBe("gen-ducx")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")
    expect(seen[0].headers["user-agent"]).toStartWith("codex_exec/")

    // Two accounts in one plugin instance (ducc + generate-ducx), with no local ducx and no generate script runnable now:
    // once generate-ducx's loader/models runs, ducc's GPT test/request reuses generate-ducx's live credential with zero extra spawns
    seen.length = 0
    process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate()
    const p2 = await plugin()
    await signIn(p2, "generate-ducx")
    const ducxAuth = { ...p2.stored.auth }
    await signIn(p2, "ducc")
    const duccAuth = { ...p2.stored.auth }
    // Disable both ducx client and generate script after sign-in to prove live reuse without re-signing
    process.env.MAGPIE_DUCX_PATH = join(dir, "no-ducx")
    process.env.MAGPIE_GENERATE_AUTH_PATH = join(dir, "no-generate")
    const runsBefore = runs()
    await p2.hooks.auth.loader(async () => ducxAuth)
    const oDucc = await p2.hooks.auth.loader(async () => duccAuth)
    const res = await oDucc.fetch(`${oDucc.baseURL}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra-低风控", input: "hi" }),
    })
    expect(res.status).toBe(200)
    expect(runs()).toBe(runsBefore)
    expect(seen[0].headers["x-api-key"]).toBe("gen-ducx")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")
    expect(seen[0].headers["user-agent"]).toStartWith("codex_exec/")
  })

  test("custom options support borrowable sources, empty override to disable defaults, chat.headers model forwarding, and strict error fallback", async () => {
    const p = await plugin({
      modelSources: {
        "DeepSeek-*": "dush",
        "gpt-*": "ducx",
      },
      modelSourceFallback: "error",
    })
    await signIn(p, "ducc")
    const o = await p.hooks.auth.loader(p.getAuth)

    // Borrowable source reuses ducc's token & UA and overwrites header.source; MODEL_HEADER is stripped before upstream
    const headers = { "content-type": "application/json" }
    await p.hooks["chat.headers"]({ model: { id: "DeepSeek-V4.1-Flash", providerID: "baidu-oneapi" }, sessionID: "s-1" }, { headers })
    expect(headers[MODEL_HEADER]).toBe("DeepSeek-V4.1-Flash")
    const res1 = await o.fetch(`${o.baseURL}/messages`, { method: "POST", headers, body: JSON.stringify({ model: "DeepSeek-V4.1-Flash" }) })
    expect(res1.status).toBe(200)
    expect(seen[0].headers[MODEL_HEADER]).toBeUndefined()
    expect(seen[0].headers["x-api-key"]).toBe("token-1")
    expect(seen[0].headers["user-agent"]).toStartWith("claude-cli/")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("dush")

    // With modelSourceFallback: "error" and no ducx available, GPT returns 503 without marking the main account expired
    const res2 = await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra" }),
    })
    expect(res2.status).toBe(503)
    expect(res2.headers.get("x-magpie-sign-in")).toBeNull()
    expect(seen).toHaveLength(1)

    // Disabling defaults with {} keeps GPT on the account's own source even when ducx exists
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const pOff = await plugin({ modelSources: {} })
    await signIn(pOff, "ducc")
    const oOff = await pOff.hooks.auth.loader(pOff.getAuth)
    await oOff.fetch(`${oOff.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra" }),
    })
    expect(seen[1].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[1].headers.comate_custom_header).source).toBe("ducc")
  })

  test("401 on an external signer renews that signer alone without overwriting the main account", async () => {
    process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate()
    const p = await plugin({ modelSources: { "gpt-*": "generate-ducx" } })
    await signIn(p, "ducc")
    const mainBefore = { ...p.stored.auth }
    const o = await p.hooks.auth.loader(p.getAuth)

    let calls = 0
    answer = (_req, h) => {
      calls++
      if (h["x-api-key"] === "gen-ducx") {
        generated("ducx", { token: "gen-ducx-2", ts: minute(Date.now()) })
        return Response.json({ error: "stale" }, { status: 401 })
      }
      return Response.json({ ok: true })
    }
    const res = await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra" }),
    })
    expect(res.status).toBe(200)
    expect(calls).toBe(2)
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["gen-ducx", "gen-ducx-2"])
    expect(p.stored.auth).toEqual(mainBefore)
  })

  test("chat.headers percent-encodes non-ASCII model IDs so Headers accepts them and send() decodes them cleanly", async () => {
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const p = await plugin()
    await signIn(p, "ducc")
    const o = await p.hooks.auth.loader(p.getAuth)

    const headers = { "content-type": "application/json" }
    await p.hooks["chat.headers"]({ model: { id: "gpt-6.3-astra-低风控", providerID: "baidu-oneapi" }, sessionID: "s-utf8" }, { headers })
    expect(headers[MODEL_HEADER]).toBe(encodeURIComponent("gpt-6.3-astra-低风控"))
    // Must be valid ISO-8859-1 ByteString for Bun's Headers (same check magpie's host.js performs)
    const validated = new Headers(headers)
    expect(validated.get(MODEL_HEADER)).toBe(encodeURIComponent("gpt-6.3-astra-低风控"))

    const res = await o.fetch(`${o.baseURL}/responses`, {
      method: "POST",
      headers: validated,
      body: JSON.stringify({ model: "gpt-6.3-astra-低风控", input: "hi" }),
    })
    expect(res.status).toBe(200)
    expect(seen[0].headers[MODEL_HEADER]).toBeUndefined()
    expect(seen[0].headers["x-api-key"]).toBe("token-x")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")
    expect(seen[0].headers["user-agent"]).toStartWith("codex_exec/")

    const claudeHeaders = { "content-type": "application/json" }
    await p.hooks["chat.headers"]({ model: { id: "Fable 5.2 尝鲜", providerID: "baidu-oneapi" }, sessionID: "s-utf8-2" }, { headers: claudeHeaders })
    const res2 = await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: new Headers(claudeHeaders),
      body: JSON.stringify({ model: "Fable 5.2 尝鲜", max_tokens: 8 }),
    })
    expect(res2.status).toBe(200)
    expect(seen[1].headers[MODEL_HEADER]).toBeUndefined()
    expect(seen[1].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[1].headers.comate_custom_header).source).toBe("ducc")
  })

  test("config and provider.models expose each mapped model's target source as its tag, route GPT to @ai-sdk/openai, use pure-ASCII IDs for non-ASCII upstream models, keep user-added hidden models from providers.json, and drop the table's models the gateway no longer lists", async () => {
    const p = await plugin()
    const cfg = {}
    await p.hooks.config(cfg)
    const cfgModels = cfg.provider["baidu-oneapi"].models
    for (const id of Object.keys(cfgModels)) expect(id, id).toMatch(/^[\x20-\x7e]+$/)
    expect(cfgModels["Opus 5.5"].tag).toBe("ducc")
    expect(cfgModels["Opus 5.5"].provider).toBeUndefined()
    expect(cfgModels["Claude Sonnet 5.5"].tag).toBe("ducc")
    expect(cfgModels["Fable 5.2 exp"]).toMatchObject({ id: "Fable 5.2 尝鲜", name: "Claude Fable 5.2 尝鲜", tag: "ducc" })
    expect(cfgModels["Fable 5.2 尝鲜"]).toBeUndefined()
    expect(cfgModels["gpt-6.3-astra"].tag).toBe("ducx")
    expect(cfgModels["gpt-6.3-astra"].provider).toEqual({ npm: "@ai-sdk/openai" })
    expect(cfgModels["gpt-6.3-astra-low-risk"]).toMatchObject({
      id: "gpt-6.3-astra-低风控",
      name: "gpt-6.3-astra-低风控",
      tag: "ducx",
      provider: { npm: "@ai-sdk/openai" },
    })
    expect(cfgModels["gpt-6.3-astra-低风控"]).toBeUndefined()
    expect(cfgModels["gpt-image-2"].tag).toBe("ducx")
    expect(cfgModels["gpt-image-2"].provider).toEqual({ npm: "@ai-sdk/openai-compatible" })
    expect(cfgModels["GLM-5.3"].tag).toBeUndefined()

    mkdirSync(join(dir, "xdg", "magpie"), { recursive: true })
    writeFileSync(
      join(dir, "xdg", "magpie", "providers.json"),
      JSON.stringify({ providers: [{ id: "baidu-oneapi", models: ["Opus 5.5", "gpt-6.3-astra-低风控", "gpt-6.2-astra-低风控", "Claude Haiku 5.5", "gpt-6.4-secret", "custom-hidden-1"] }] }),
    )

    await signIn(p)
    const c = cfg.provider["baidu-oneapi"]
    const provider = {
      id: "baidu-oneapi",
      models: Object.fromEntries(
        Object.entries(c.models).map(([id, m]) => [id, { id, providerID: "baidu-oneapi", name: m.name, api: { id: m.id ?? id, url: c.api, npm: m.provider?.npm ?? c.npm }, limit: m.limit }]),
      ),
    }
    answer = () => Response.json({ data: [{ id: "Opus 5.5" }, { id: "Fable 5.2 尝鲜" }, { id: "gpt-6.3-astra" }, { id: "GLM-5.3" }] })
    const got = await p.hooks.provider.models(provider, { auth: p.stored.auth })
    for (const id of Object.keys(got)) expect(id, id).toMatch(/^[\x20-\x7e]+$/)
    expect(got["Opus 5.5"]).toMatchObject({ tag: "ducc", api: { id: "Opus 5.5", npm: "@ai-sdk/anthropic" } })
    expect(got["Fable 5.2 exp"]).toMatchObject({ id: "Fable 5.2 exp", name: "Claude Fable 5.2 尝鲜", tag: "ducc", api: { id: "Fable 5.2 尝鲜", npm: "@ai-sdk/anthropic" } })
    expect(got["Fable 5.2 尝鲜"]).toBeUndefined()
    expect(got["gpt-6.3-astra"]).toMatchObject({ tag: "ducx", api: { id: "gpt-6.3-astra", npm: "@ai-sdk/openai" } })
    expect(got["gpt-6.3-astra-low-risk"]).toMatchObject({
      id: "gpt-6.3-astra-low-risk",
      name: "gpt-6.3-astra-低风控",
      tag: "ducx",
      api: { id: "gpt-6.3-astra-低风控", npm: "@ai-sdk/openai" },
    })
    expect(got["gpt-6.3-astra-低风控"]).toBeUndefined()
    // in the table, kept by the user, but the gateway lists neither it nor gpt-6.2-astra
    expect(got["gpt-6.2-astra-low-risk"]).toBeUndefined()
    expect(got["gpt-6.2-astra-低风控"]).toBeUndefined()
    expect(got["Claude Haiku 5.5"]).toBeUndefined()
    expect(got["gpt-6.4-secret"]).toMatchObject({ tag: "ducx", api: { npm: "@ai-sdk/openai" } })
    expect(got["custom-hidden-1"]).toMatchObject({ api: { npm: "@ai-sdk/anthropic" } })
    expect(got["custom-hidden-1"].tag).toBeUndefined()
    expect(got["GLM-5.3"].tag).toBeUndefined()
    expect(got["GLM-5.3"].api.npm).toBe("@ai-sdk/anthropic")
  })

  test("send() rewrites ASCII model aliases in request bodies back to upstream Chinese IDs and routes them to the configured source", async () => {
    process.env.MAGPIE_DUCX_PATH = fakeDucx()
    const p = await plugin()
    await signIn(p, "ducc")
    const o = await p.hooks.auth.loader(p.getAuth)

    const gptBody = JSON.stringify({ model: "gpt-6.3-astra-low-risk", input: "hi" })
    const res1 = await o.fetch(`${o.baseURL}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(gptBody)) },
      body: gptBody,
    })
    expect(res1.status).toBe(200)
    expect(JSON.parse(seen[0].body)).toEqual({ model: "gpt-6.3-astra-低风控", input: "hi" })
    expect(seen[0].headers["x-api-key"]).toBe("token-x")
    expect(JSON.parse(seen[0].headers.comate_custom_header).source).toBe("ducx")

    const fableBody = JSON.stringify({ model: "Fable 5.2 exp", max_tokens: 8 })
    const res2 = await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(fableBody)) },
      body: fableBody,
    })
    expect(res2.status).toBe(200)
    const sent2 = JSON.parse(seen[1].body)
    expect(sent2.model).toBe("Fable 5.2 尝鲜")
    expect(sent2.metadata?.user_id).toBeString()
    expect(seen[1].headers["x-api-key"]).toBe("token-1")
    expect(JSON.parse(seen[1].headers.comate_custom_header).source).toBe("ducc")
  })

  test("a 401 retries the same translated model and a streamed subagent denial reaches the caller intact", async () => {
    const p = await plugin({ modelSources: {} })
    await signIn(p)
    const o = await p.hooks.auth.loader(p.getAuth)
    const model = "gpt-6.3-astra-low-risk"
    const body = JSON.stringify({ model, input: "hi", stream: true })
    const headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "x-openai-subagent": "collab_spawn", "x-codex-routing-hint": `model=baidu-oneapi/${model}` }
    await p.hooks["chat.headers"]({ model: { id: model, providerID: "baidu-oneapi" } }, { headers })
    const failure = 'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"message":"Collaborative subagents are not allowed"}}}\n\n'
    set("ts", minute(Date.now()))
    set("token", "token-2")
    answer = () => seen.length === 1 ? new Response(null, { status: 401 }) : new Response(failure, { headers: { "content-type": "text/event-stream" } })
    const res = await o.fetch(`${o.baseURL}/responses`, { method: "POST", headers, body })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(failure)
    expect(seen).toHaveLength(2)
    for (const req of seen) {
      expect(req.body).toBe(body.replace("low-risk", "低风控"))
      expect(req.headers["content-length"]).toBe(String(Buffer.byteLength(req.body)))
      expect(req.headers[MODEL_HEADER]).toBeUndefined()
      expect(req.headers["x-openai-subagent"]).toBe("collab_spawn")
    }
  })

  test("an expired account renewed before sending still renews again on 401 instead of resending the rejected credential", async () => {
    const p = await plugin({ modelSources: {} })
    await signIn(p, "ducc")
    // Force initial account to be expired so resolveRequestTarget renews it before go()
    p.stored.auth.expires = Date.now() - 1000
    // First renewal produces token-2 (signed 2 minutes ago so a 401 may renew again)
    set("ts", minute(Date.now() - 120e3))
    set("token", "token-2")
    let hits = 0
    answer = (_req, h) => {
      hits++
      if (h["x-api-key"] === "token-2") {
        set("ts", minute(Date.now()))
        set("token", "token-3")
        return Response.json({ error: "rejected" }, { status: 401 })
      }
      return Response.json({ ok: true })
    }
    const o = await p.hooks.auth.loader(p.getAuth)
    const res = await o.fetch(`${o.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "Opus 5.5", max_tokens: 8 }),
    })
    expect(res.status).toBe(200)
    expect(hits).toBe(2)
    expect(seen.map((r) => r.headers["x-api-key"])).toEqual(["token-2", "token-3"])
  })

  test("cross-signer cache never reuses another user's credentials and combines candidate failure reasons", async () => {
    // bob signs in as generate-ducx; alice signs in as ducc
    process.env.MAGPIE_GENERATE_AUTH_PATH = fakeGenerate()
    const p = await plugin({ modelSourceFallback: "error" })
    set(
      "gen-ducx.json",
      JSON.stringify({
        username: "bob",
        modelToken: "bob-ducx-tok",
        sessionKey: "k",
        header: JSON.stringify({
          agentId: "ducx:user:bob",
          username: "bob",
          source: "ducx",
          sourceVersion: GENERATED_VERSION.ducx,
          os: "linux",
          "x-source-auth-timestamp": minute(Date.now() - 3600e3),
          "x-source-auth-signature": "sig-bob",
        }),
      }),
    )
    await signIn(p, "generate-ducx")
    const bobDucx = { ...p.stored.auth }
    await signIn(p, "ducc") // user "u"
    const userDucc = { ...p.stored.auth }

    // Disable local ducx and fail generate-auth; load bob's account first so bob's cred is in state.accountCreds
    process.env.MAGPIE_DUCX_PATH = join(dir, "no-ducx")
    set("fail-gen", "1")
    await p.hooks.auth.loader(async () => bobDucx)
    const oUser = await p.hooks.auth.loader(async () => userDucc)

    const res = await oUser.fetch(`${oUser.baseURL}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-6.3-astra", input: "hi" }),
    })
    expect(res.status).toBe(503)
    const errBody = await res.json()
    // Must not use bob's token, and must surface both local ducx and generate-ducx failure reasons
    expect(seen).toHaveLength(0)
    expect(errBody.error.message).toContain("ducx")
    expect(errBody.error.message).toContain("generate-ducx")
  })
})
