import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BROWSERS, captureCookies, dayRange, fetchMonthQuota, fetchQuota, fetchUsageStats, findBrowser, oneAPIJar, quotaLeft, shapeQuota } from "../lib/quota.mjs"

// a stand-in panel: records what it was asked, answers as the test says
const seen = []
let answer = () => Response.json({ data: {} })
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  seen.push({ path: new URL(req.url).pathname, search: new URL(req.url).search, cookie: req.headers.get("cookie"), ua: req.headers.get("user-agent") })
  return answer(req)
} })
afterAll(() => server.stop(true))

const env = () => ({ MAGPIE_ONEAPI_BASE: `http://127.0.0.1:${server.port}/v1` })
beforeEach(() => {
  seen.length = 0
  answer = () => Response.json({ data: {} })
})

describe("shapeQuota", () => {
  test("one ¥ window of the month, used in Used mode and remaining in Left", () => {
    expect(shapeQuota({ username: "u", monthly_quota_limit: 9000, monthly_used_quota: 4646.63, monthly_remaining_quota: 4353.37 })).toEqual({
      user: "u",
      windows: [{ name: "本月额度已用", used: (100 * 4646.63) / 9000, display: "¥4646.63 / ¥9000", amount: 4646.63, limit: 9000, unit: "¥" }],
    })
    // Left mode: same bar (magpie flips it), label and ¥ are the remaining side
    expect(shapeQuota({ username: "u", monthly_quota_limit: 9000, monthly_used_quota: 4646.63, monthly_remaining_quota: 4353.37 }, { left: true })).toEqual({
      user: "u",
      windows: [{ name: "本月额度剩余", used: (100 * 4646.63) / 9000, display: "¥4353.37 / ¥9000", amount: 4353.37, limit: 9000, unit: "¥" }],
    })
  })

  test("remaining falls back to limit minus used when the panel omits it", () => {
    expect(shapeQuota({ username: "u", monthly_quota_limit: 9000, monthly_used_quota: 4000 }, { left: true }).windows[0]).toMatchObject({ name: "本月额度剩余", display: "¥5000 / ¥9000", amount: 5000 })
  })

  test("no window when there is no limit", () => {
    expect(shapeQuota({ username: "u", monthly_quota_limit: 0 })).toEqual({ user: "u", windows: [] })
  })
})

describe("fetchQuota", () => {
  test("reads data.data from the panel", async () => {
    answer = (req) =>
      new URL(req.url).pathname === "/api/mine/quota_info"
        ? Response.json({ data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 1 }, success: true })
        : new Response("no", { status: 404 })
    const data = await fetchQuota([{ name: "session", value: "s" }], { username: "u", env: env() })
    expect(data).toMatchObject({ username: "u", monthly_quota_limit: 9000 })
    expect(seen[0].path).toBe("/api/mine/quota_info")
    // the panel is asked as ducc would ask it, not as the plugin
    expect(seen[0].ua).toBe("claude-cli/2.1.293 (external, sdk-cli)")
  })

  test("follows a redirect, carrying on, to the quota", async () => {
    const base = env().MAGPIE_ONEAPI_BASE.replace("/v1", "")
    let hits = 0
    answer = (req) => {
      const u = new URL(req.url)
      if (u.pathname === "/sso") return Response.redirect(`${base}/api/mine/quota_info`, 302)
      if (u.pathname === "/api/mine/quota_info") {
        return hits++ === 0 ? Response.redirect(`${base}/sso`, 302) : Response.json({ data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 1 } })
      }
      return new Response("no", { status: 404 })
    }
    const data = await fetchQuota([{ name: "session", value: "s" }], { env: env() })
    expect(data.monthly_quota_limit).toBe(9000)
    expect(seen.length).toBeGreaterThanOrEqual(3)
  })

  test("throws expired on the SSO login page", async () => {
    answer = () => new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } })
    await expect(fetchQuota([{ name: "session", value: "s" }], { env: env() })).rejects.toMatchObject({ expired: true })
  })
})

describe("fetchMonthQuota", () => {
  test("asks the open API by username with the token, and gives quota_info's fields", async () => {
    let auth
    answer = (req) => {
      auth = req.headers.get("authorization")
      return Response.json({ code: 200, success: true, message: "", data: { username: "a b", month_quota_limit: 26000, used_quota: 3997.17, remaining_quota: 22002.83, is_unlimited: false } })
    }
    const data = await fetchMonthQuota({ username: "a b", token: "tok", env: env() })
    expect(data).toEqual({ username: "a b", monthly_quota_limit: 26000, monthly_used_quota: 3997.17, monthly_remaining_quota: 22002.83 })
    expect(seen[0]).toMatchObject({ path: "/openapi/v3/user/quota", search: "?username=a%20b", cookie: null, ua: "claude-cli/2.1.293 (external, sdk-cli)" })
    expect(auth).toBe("Bearer tok")
    expect(shapeQuota(data).windows[0]).toMatchObject({ name: "本月额度已用", display: "¥3997.17 / ¥26000" })
  })

  test("throws the API's message, or the status, when it gives no quota", async () => {
    answer = () => Response.json({ code: 400, success: false, message: "参数 username 缺失", data: null }, { status: 400 })
    await expect(fetchMonthQuota({ username: "", env: env() })).rejects.toThrow("user/quota: 参数 username 缺失")
    // an unknown route is the front end's page
    answer = () => new Response("<!doctype html><html></html>", { headers: { "content-type": "text/html" } })
    await expect(fetchMonthQuota({ username: "u", env: env() })).rejects.toThrow("user/quota: HTTP 200")
  })
})

describe("dayRange", () => {
  test("Beijing's today, the Monday its week began, and the first of its month", () => {
    // Sunday 11:00 in Beijing
    expect(dayRange(Date.parse("2026-10-11T03:00:00Z"))).toMatchObject({
      today: "2026-10-11",
      weekStart: "2026-10-05",
      monthStart: "2026-10-01",
      from: "2026-10-01",
      todayEnds: Date.parse("2026-10-11T16:00:00Z"),
      weekEnds: Date.parse("2026-10-11T16:00:00Z"),
    })
  })

  test("a day ahead of UTC's: 01:00 in Beijing is still the 10th in London", () => {
    const r = dayRange(Date.parse("2026-10-10T17:00:00Z"))
    expect(r.today).toBe("2026-10-11")
    expect(r.todayEnds).toBe(Date.parse("2026-10-11T16:00:00Z"))
  })

  test("a week that began in the month before is fetched from its Monday", () => {
    // Friday the 2nd: the week began Monday September 28th
    expect(dayRange(Date.parse("2026-10-02T04:00:00Z"))).toMatchObject({ today: "2026-10-02", weekStart: "2026-09-28", monthStart: "2026-10-01", from: "2026-09-28" })
  })
})

describe("fetchUsageStats", () => {
  test("asks for the days and the user, and reads data from the panel", async () => {
    answer = () => Response.json({ data: { daily_model_stats: [], model_stats: [] }, success: true })
    const data = await fetchUsageStats([{ name: "session", value: "s" }], { username: "a b", from: "2026-10-01", to: "2026-10-11", env: env() })
    expect(data).toEqual({ daily_model_stats: [], model_stats: [] })
    expect(seen[0].path).toBe("/api/mine/usage_statistics")
    expect(seen[0].search).toBe("?start_time=2026-10-01&end_time=2026-10-11&username=a%20b")
  })

  test("throws expired on the SSO login page, and a plain error on an answer without data", async () => {
    answer = () => new Response("<!DOCTYPE html><title>统一认证中心</title>", { headers: { "content-type": "text/html" } })
    await expect(fetchUsageStats([{ name: "session", value: "s" }], { env: env() })).rejects.toMatchObject({ expired: true })
    answer = () => Response.json({ data: null, message: "结束时间格式错误", success: false })
    await expect(fetchUsageStats([{ name: "session", value: "s" }], { env: env() })).rejects.toThrow("usage_statistics gave no usage")
  })
})

describe("shapeQuota with the usage statistics", () => {
  // 250000 quota is ¥1
  const row = (day, model_name, yuan, prompt, completion = 0, cache_read = 0, cache_write = 0, source = "ducc") => ({
    day, model_name, source, request_count: 1, quota: yuan * 250_000, prompt_tokens: prompt, completion_tokens: completion, cache_read_tokens: cache_read, cache_write_tokens: cache_write,
  })
  const range = dayRange(Date.parse("2026-10-11T03:00:00Z"))
  const quota = { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 4 }
  test("numeric strings add up on every usage line, including clients", () => {
    const entry = { day: range.today, source: "ducc", quota: "250000", prompt_tokens: "10", completion_tokens: "2", cache_read_tokens: "Infinity" }
    const result = shapeQuota(quota, { range, stats: { daily_model_stats: [entry, entry] } })
    expect(result.windows.filter((item) => item.aside && item.name).map((item) => item.display)).toEqual(Array(3).fill("¥2.00 · 24 tokens"))
  })
  const stats = {
    daily_model_stats: [
      row("2026-10-11", "claude-opus-5-5", 2, 1000, 500, 200, 300),
      row("2026-10-06", "claude-sonnet-5", 1, 3000, 0, 0, 0, "ducx"),
      row("2026-10-02", "claude-opus-5-5", 1, 1_000_000),
    ],
  }

  test("today's and the week's spend in ¥ and tokens, and by client a line each", () => {
    const got = shapeQuota(quota, { stats, range })
    expect(got.windows.map((w) => w.name)).toEqual(["本月额度已用", "今日已用", "本周已用", "", "客户端 ducc", "客户端 ducx"])
    expect(got).not.toHaveProperty("balance")
    expect(got.windows[1]).toMatchObject({ display: "¥2.00 · 2K tokens", amount: 2, unit: "¥", used: (100 * 2) / 9000, aside: true, resetsAt: new Date(range.todayEnds).toISOString() })
    expect(got.windows[2]).toMatchObject({ display: "¥3.00 · 5K tokens", amount: 3, used: (100 * 3) / 9000, aside: true, resetsAt: new Date(range.weekEnds).toISOString() })
    expect(got.windows[4]).toMatchObject({ display: "¥3.00 · 1M tokens", used: 75, aside: true })
    expect(got.windows[5]).toMatchObject({ display: "¥1.00 · 3K tokens", used: 25, aside: true })
    // an informational window never carries a limit, or the card would show it as a quota
    for (const w of got.windows.slice(1)) expect(w).not.toHaveProperty("limit")
  })

  test("a day with no usage is ¥0.00 and no tokens, and nothing to spread", () => {
    const got = shapeQuota(quota, { stats: { daily_model_stats: [] }, range })
    expect(got.windows.map((w) => [w.name, w.display])).toEqual([["本月额度已用", "¥4 / ¥9000"], ["今日已用", "¥0.00 · 0 tokens"], ["本周已用", "¥0.00 · 0 tokens"]])
    expect(got).not.toHaveProperty("balance")
  })

  test("a blank window ends the first group when it would leave a row half empty, so the clients start on a row of their own", () => {
    const got = shapeQuota(quota, { stats, range })
    expect(got.windows[3]).toEqual({ name: "", used: 0, display: " · ", aside: true })
    // two windows already fill a row: no blank one
    const noLimit = shapeQuota({ username: "u", monthly_quota_limit: 0 }, { stats, range })
    expect(noLimit.windows.map((w) => w.name)).toEqual(["今日已用", "本周已用", "客户端 ducc", "客户端 ducx"])
  })

  test("with magpie showing what is Left, every window but the month's is given the other way round, so magpie's turning shows it as it was", () => {
    const used = shapeQuota(quota, { stats, range, left: false })
    const left = shapeQuota(quota, { stats, range, left: true })
    // only the month's label changes: it alone has a remaining side to show
    expect(used.windows.map((w) => w.name)).toEqual(["本月额度已用", "今日已用", "本周已用", "", "客户端 ducc", "客户端 ducx"])
    expect(left.windows.map((w) => w.name)).toEqual(["本月额度剩余", "今日已用", "本周已用", "", "客户端 ducc", "客户端 ducx"])
    // the month's bar is the same (magpie flips it); its ¥ is used vs remaining
    expect(left.windows[0].used).toBe(used.windows[0].used)
    expect(used.windows[0].amount).toBe(4)
    expect(left.windows[0].amount).toBe(9000 - 4)
    // today, the week, the clients and the blank one are pre-inverted, so
    // magpie's own 100 - that puts each bar back where it was
    for (const i of [1, 2, 3, 4, 5]) expect(100 - left.windows[i].used).toBeCloseTo(used.windows[i].used, 10)
    expect(left.windows[3]).toMatchObject({ name: "", used: 100 })
  })

  test("past five clients, the rest are one line", () => {
    const daily_model_stats = [7, 6, 5, 4, 3, 2, 1].map((yuan) => row("2026-10-11", "claude-opus-5-5", yuan, 1000, 0, 0, 0, `client-${yuan}`))
    const got = shapeQuota(quota, { stats: { daily_model_stats }, range })
    const lines = got.windows.filter((w) => w.name.startsWith("客户端"))
    expect(got.windows.filter((w) => w.name === "")).toHaveLength(1)
    expect(lines.map((w) => w.name)).toEqual(["客户端 client-7", "客户端 client-6", "客户端 client-5", "客户端 client-4", "客户端 client-3", "客户端 其他 (2 个)"])
    expect(lines[5]).toMatchObject({ display: "¥3.00 · 2K tokens", used: (100 * 3) / 28, aside: true })
  })

  test("a row that names no client counts under unknown", () => {
    const { source: _s, ...bare } = row("2026-10-11", "claude-opus-5-5", 1, 1000)
    const got = shapeQuota(quota, { stats: { daily_model_stats: [bare] }, range })
    expect(got.windows.map((w) => w.name)).toContain("客户端 unknown")
  })

  test("no windows beyond the month's quota when the statistics are missing", () => {
    expect(shapeQuota(quota).windows.map((w) => w.name)).toEqual(["本月额度已用"])
    expect(shapeQuota(quota, { stats: null, range }).windows.map((w) => w.name)).toEqual(["本月额度已用"])
  })

  test("with no monthly limit, the spend still shows, against nothing", () => {
    const got = shapeQuota({ username: "u", monthly_quota_limit: 0 }, { stats, range })
    expect(got.windows[0]).toMatchObject({ name: "今日已用", used: 0 })
  })
})

describe("quotaLeft", () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "oneapi-quota-left-"))
  })
  const settings = (text) => {
    mkdirSync(join(dir, "magpie"), { recursive: true })
    writeFileSync(join(dir, "magpie", "settings.json"), text)
    return { XDG_CONFIG_HOME: dir }
  }

  test("is what magpie's settings say about showing Left", () => {
    expect(quotaLeft(settings('{"quotaLeft":true,"lang":"zh"}'))).toBe(true)
    expect(quotaLeft(settings('{"quotaLeft":false}'))).toBe(false)
    expect(quotaLeft(settings("{}"))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  test("is Used when the settings are missing or unreadable", () => {
    expect(quotaLeft({ XDG_CONFIG_HOME: join(dir, "nowhere") })).toBe(false)
    expect(quotaLeft(settings("not json"))).toBe(false)
    expect(quotaLeft(settings('{"quotaLeft":"yes"}'))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("cookies across the SSO's hosts", () => {
  const realFetch = globalThis.fetch
  afterEach(() => (globalThis.fetch = realFetch))
  const panel = { MAGPIE_ONEAPI_BASE: "https://oneapi.baidu-int.com/v1" }
  const ok = () => Response.json({ data: { username: "u", monthly_quota_limit: 1 } })
  const redirect = (to, ...cookies) => new Response(null, { status: 302, headers: [["location", to], ...cookies.map((c) => ["set-cookie", c])] })
  // every ask: its url and the cookie it carried
  function serve(handler) {
    const asks = []
    globalThis.fetch = async (url, init) => {
      asks.push({ url: String(url), cookie: init?.headers?.cookie })
      return handler(new URL(url), init)
    }
    return asks
  }
  const jar = [
    { name: "UUAP_P_TOKEN", value: "t", domain: ".baidu-int.com", path: "/" },
    { name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" },
  ]

  test("sends them to baidu-int.com hosts and not to one that only ends in the same letters", async () => {
    const asks = serve((u) => (u.host === "oneapi.baidu-int.com" ? redirect("https://evilbaidu-int.com/x") : ok()))
    await fetchQuota(jar, { env: panel })
    expect(asks[0].cookie).toBe("UUAP_P_TOKEN=t; session=s")
    expect(asks[1]).toMatchObject({ url: "https://evilbaidu-int.com/x", cookie: undefined })
  })

  test("preserves browser cookie scope, rejects HTTPS downgrade and drops expired cookies", async () => {
    const cookies = oneAPIJar([...jar.map((item) => ({ ...item, secure: true })), { ...jar[1], name: "old", expires: 1 }], "oneapi.baidu-int.com")
    expect(cookies).toHaveLength(2)
    expect(cookies.every((item) => item.secure)).toBe(true)
    const asks = serve((url) => url.pathname === "/hop" ? ok() : redirect("https://sub.oneapi.baidu-int.com/hop", "exact=1; Secure; Path=/", "shared=2; Domain=oneapi.baidu-int.com; Path=/; Max-Age=600"))
    let grown
    await fetchQuota(cookies, { env: panel, onJar: (next) => (grown = next) })
    expect(asks[1].cookie).toBe("UUAP_P_TOKEN=t; shared=2")
    expect(grown.find((cookie) => cookie.name === "shared").expires).toBeGreaterThan(Date.now() / 1000)
    expect(grown.find((cookie) => cookie.name === "exact").secure).toBe(true)
    const downgrade = serve(() => redirect("http://oneapi.baidu-int.com/refresh"))
    await expect(fetchQuota(cookies, { env: panel })).rejects.toThrow("redirect")
    expect(downgrade).toHaveLength(1)
  })

  test("business auth errors with non-null data still expire the quota session", async () => {
    for (const data of [{}, []]) {
      serve(() => Response.json({ code: 401, data }))
      await expect(fetchQuota(jar, { env: panel })).rejects.toMatchObject({ expired: true })
    }
  })

  test("sends a cookie only to the hosts its domain covers", async () => {
    const asks = serve((u) => (u.host === "oneapi.baidu-int.com" ? redirect("https://uuap.baidu-int.com/login") : ok()))
    await fetchQuota(jar, { env: panel })
    expect(asks[1]).toMatchObject({ url: "https://uuap.baidu-int.com/login", cookie: "UUAP_P_TOKEN=t" })
  })

  test("a cookie the server clears is dropped, one it sets is carried on and handed back", async () => {
    const asks = serve((u) => (u.pathname === "/hop" ? ok() : redirect("https://oneapi.baidu-int.com/hop", "session=; Max-Age=0; Path=/", "fresh=1; Max-Age=not-a-number; Path=/", "old=1; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/")))
    let got
    await fetchQuota(jar, { env: panel, onJar: (j) => (got = j) })
    expect(asks[1].cookie).toBe("UUAP_P_TOKEN=t; fresh=1")
    expect(got.map((c) => c.name).sort()).toEqual(["UUAP_P_TOKEN", "fresh"])
    expect(got.find((c) => c.name === "UUAP_P_TOKEN")).toEqual(jar[0]) // as it was kept, domain and path too
  })

  test("same-named cookies of two domains stay two", async () => {
    const two = [
      { name: "sid", value: "a", domain: "oneapi.baidu-int.com", path: "/" },
      { name: "sid", value: "b", domain: "uuap.baidu-int.com", path: "/" },
    ]
    const asks = serve(() => ok())
    await fetchQuota(two, { env: panel })
    expect(asks[0].cookie).toBe("sid=a")
  })

  test("an answer that didn't take hands back no jar", async () => {
    serve(() => redirect("https://oneapi.baidu-int.com/x", "session=new; Path=/"))
    let handed = false
    await expect(fetchQuota(jar, { env: panel, onJar: () => (handed = true) })).rejects.toThrow()
    expect(handed).toBe(false)
  })

  test("401, 403, and a 200 whose body says 401 are an expired sign-in; a plain 500 is not", async () => {
    for (const status of [401, 403]) {
      serve(() => new Response("no", { status }))
      await expect(fetchQuota(jar, { env: panel })).rejects.toMatchObject({ expired: true })
    }
    serve(() => Response.json({ code: "401", data: null }))
    await expect(fetchQuota(jar, { env: panel })).rejects.toMatchObject({ expired: true })
    serve(() => new Response("<html>Bad Gateway</html>", { status: 502 }))
    await expect(fetchQuota(jar, { env: panel })).rejects.toThrow("quota_info: HTTP 502")
    serve(() => new Response("<html>统一认证</html>", { status: 500 }))
    await expect(fetchQuota(jar, { env: panel })).rejects.toMatchObject({ expired: true })
  })
})

describe("captureCookies", () => {
  let dir
  const realTmp = process.env.TMPDIR
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "oneapi-capture-test-"))
    process.env.TMPDIR = dir
  })
  afterEach(() => {
    realTmp === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = realTmp)
    rmSync(dir, { recursive: true, force: true })
  })
  const browser = (script) => {
    const path = join(dir, "browser")
    writeFileSync(path, script)
    chmodSync(path, 0o755)
    return { MAGPIE_ONEAPI_BROWSER: path }
  }
  const profiles = () => readdirSync(dir).filter((n) => n.startsWith("magpie-oneapi-quota-"))

  test("a browser that exits before the sign-in ends it at once and leaves no profile", async () => {
    const t = Date.now()
    await expect(captureCookies({ env: browser("#!/bin/sh\nexit 1\n"), timeoutMs: 60_000 })).rejects.toThrow("exited")
    expect(Date.now() - t).toBeLessThan(5000)
    expect(profiles()).toEqual([])
  })

  test("a browser that can't start is an error, not an uncaught exception", async () => {
    await expect(captureCookies({ env: browser("#!/nonexistent/interpreter\n"), timeoutMs: 60_000 })).rejects.toThrow("could not start the browser")
    expect(profiles()).toEqual([])
  })

  test("a browser that never opens DevTools times out, and its profile is gone too", async () => {
    await expect(captureCookies({ env: browser("#!/bin/sh\nsleep 30\n"), timeoutMs: 600 })).rejects.toThrow("did not start")
    expect(profiles()).toEqual([])
  })

  test("findBrowser expands ~/ against MAGPIE_ONEAPI_HOME or HOME", async () => {
    const b = browser("#!/bin/sh\nexit 0\n")
    expect(await findBrowser({ HOME: dir, MAGPIE_ONEAPI_BROWSER: "~/browser" })).toBe(b.MAGPIE_ONEAPI_BROWSER)
    expect(await findBrowser({ HOME: "/nowhere", MAGPIE_ONEAPI_HOME: dir, MAGPIE_ONEAPI_BROWSER: "~/browser" })).toBe(b.MAGPIE_ONEAPI_BROWSER)
  })

  test("a browser under ~/Applications is looked for in MAGPIE_ONEAPI_HOME's", async () => {
    if (process.platform !== "darwin") return
    const app = join(dir, "Applications", "ego lite.app", "Contents", "MacOS")
    mkdirSync(app, { recursive: true })
    writeFileSync(join(app, "ego lite"), "#!/bin/sh\n")
    chmodSync(join(app, "ego lite"), 0o700)
    const found = await findBrowser({ HOME: "/nowhere", MAGPIE_ONEAPI_HOME: dir })
    // /Applications/ego lite.app, when installed, comes first
    expect([join(app, "ego lite"), BROWSERS.darwin[0]]).toContain(found)
  })

  test("on macOS ego lite is looked for before Chrome, in /Applications then ~/Applications", () => {
    const at = (name) => BROWSERS.darwin.findIndex((p) => p.endsWith(`/MacOS/${name}`))
    expect(BROWSERS.darwin.slice(0, 2)).toEqual(["/Applications/ego lite.app/Contents/MacOS/ego lite", "~/Applications/ego lite.app/Contents/MacOS/ego lite"])
    expect(at("ego lite")).toBeLessThan(at("Google Chrome"))
  })
})
