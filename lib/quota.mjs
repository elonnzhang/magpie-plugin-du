// The account's monthly quota, which the open API (fetchMonthQuota) tells
// without a sign-in, and its spend, which only the "我的额度" page's api
// (/api/mine/*) tells. That page is behind UUAP SSO, so it takes the browser's
// cookies, not the API token: the plugin opens a browser once for the user to sign in,
// reads the cookies back over the DevTools protocol, and keeps them. A short
// session cookie among them lapses in days, but the longer-lived UUAP ones
// mint a new one on their own — fetchQuota follows the redirects that do it,
// so no second sign-in is needed until the UUAP cookies themselves expire.

import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { configDir } from "./paths.mjs"
import { clientHome, runnable, stopProcessTree } from "./probe.mjs"
import { CLIENT_UA } from "./user-agent.mjs"

// gatewayBase is the gateway the plugin talks to, /v1 and all.
export function gatewayBase(env = process.env) {
  return (env.MAGPIE_ONEAPI_BASE?.trim() || "https://oneapi-comate.baidu-int.com/v1").replace(/\/+$/, "")
}

// panelBase is the OneAPI host without the /v1 the gateway requests use.
export function panelBase(env = process.env) {
  return gatewayBase(env).replace(/\/v\d+$/, "")
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// a browser we drive with --remote-debugging-port: ego lite, Chrome, Edge,
// Brave or Chromium. $MAGPIE_ONEAPI_BROWSER names one by path when set.
export const BROWSERS = {
  darwin: [
    // its installer falls back to ~/Applications
    "/Applications/ego lite.app/Contents/MacOS/ego lite",
    "~/Applications/ego lite.app/Contents/MacOS/ego lite",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    // TODO Arc、Dia
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser"],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    "C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ],
}

// findBrowser is the Chromium-family browser to drive, or throws saying none
// was found and how to point at one.
export async function findBrowser(env = process.env) {
  const raw = (env.MAGPIE_ONEAPI_BROWSER ?? "").trim()
  const named = /^~[\\/]/.test(raw) ? join(clientHome(env), raw.slice(2)) : raw
  if (named) {
    if (await runnable(named)) return named
    throw new Error(`MAGPIE_ONEAPI_BROWSER (${named}) is not an executable`)
  }
  for (const listed of BROWSERS[process.platform] ?? []) {
    const path = listed.startsWith("~/") ? join(clientHome(env), listed.slice(2)) : listed
    if (await runnable(path)) return path
  }
  throw new Error("no ego lite/Chrome/Edge/Brave/Chromium found; install one or set MAGPIE_ONEAPI_BROWSER to its path")
}

// cdp opens the browser's DevTools websocket and returns call(method, params).
// Calls in flight reject when the window is closed, so a sign-in abandoned by
// closing the browser ends at once instead of waiting out the timeout.
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.onopen = () => res()
    ws.onerror = () => rej(new Error("could not reach the browser's DevTools"))
  })
  let closed = false
  ws.addEventListener("close", () => (closed = true))
  let id = 0
  const call = (method, params = {}) =>
    new Promise((res, rej) => {
      if (closed) return rej(new Error("the browser was closed"))
      const mine = ++id
      const onClose = () => {
        ws.removeEventListener("message", on)
        rej(new Error("the browser was closed"))
      }
      const on = (e) => {
        let m
        try {
          m = JSON.parse(e.data)
        } catch {
          return
        }
        if (m.id !== mine) return
        ws.removeEventListener("message", on)
        ws.removeEventListener("close", onClose)
        m.error ? rej(new Error(m.error.message || "DevTools error")) : res(m.result)
      }
      ws.addEventListener("message", on)
      ws.addEventListener("close", onClose)
      ws.send(JSON.stringify({ id: mine, method, params }))
    })
  return { call, close: () => ws.close() }
}

// an SSO host on the intranet, whose cookies a jar keeps beside the panel's.
// The panel sends a lapsed session to uuap.baidu.com, which jarFetch sends no
// cookies (trusted): what re-mints it is UUAP_P_TOKEN on .baidu-int.com, kept
// by forPanel whatever its host.
export const SSO_HOST = "uuap.baidu-int.com"
// forPanel is whether a cookie is one the browser sends the panel (its host's
// or a domain's above it) or the SSO: ego lite is the user's own browser, and
// its cookies of other intranet sites are none of the plugin's
// (the SSO's own UUAP_P_TOKEN on any intranet host it sets it on)
export const forPanel = (panelHost) => (c) =>
  cookieMatches(panelHost, c) || cookieMatches(SSO_HOST, c) || (c.name === "UUAP_P_TOKEN" && /(^|\.)baidu-int\.com$/.test(bare(c.domain ?? "")))
// forSignIn is a cookie the sign-in browser set on the intranet or the panel:
// its profile is the plugin's own, so all it holds is what the sign-in set,
// the SSO's hops through other intranet hosts among them
const forSignIn = (panelHost) => (c) => /(^|\.)baidu-int\.com$/.test(bare(c.domain ?? "")) || forPanel(panelHost)(c)
// the sign-in is done once the SSO cookie and the panel's own session are set,
// the session one the panel is sent (another intranet site's is no sign-in)
const signedIn = (jar, panelHost) =>
  jar.some((c) => c.name === "UUAP_P_TOKEN") && jar.some((c) => (c.name === "session" || c.name === "SECURE_ZT_GW_TOKEN") && cookieMatches(panelHost, c))

// oneAPIJar is a browser's cookies for the panel at panelHost as the jar keeps
// them: those keep takes (forPanel unless said), their name, value, domain and
// path. null when they don't sign in.
export function oneAPIJar(cookies, panelHost, keep = forPanel(panelHost)) {
  const jar = (cookies ?? []).filter((cookie) => liveCookie(cookie) && keep(cookie)).map(({ name, value, domain, path, secure, expires, hostOnly }) => ({
    name, value, domain, path, ...(secure && { secure: true }), ...(expires > 0 && { expires }), ...(hostOnly !== undefined && { hostOnly }),
  }))
  return signedIn(jar, panelHost) ? jar : null
}

// captureCookies opens a browser on its own profile at the panel's sign-in
// page and, once the user has signed in, reads the panel's cookies back over
// the DevTools protocol. The profile is the plugin's, thrown away after.
export async function captureCookies({ loginUrl = `${panelBase()}/mine`, timeoutMs = 180_000, env = process.env } = {}) {
  const bin = await findBrowser(env)
  const prof = await mkdtemp(join(tmpdir(), "magpie-oneapi-quota-"))
  const group = process.platform !== "win32"
  const child = spawn(bin, ["--no-first-run", "--no-default-browser-check", `--user-data-dir=${prof}`, "--remote-debugging-port=0", "--new-window", loginUrl], { stdio: "ignore", detached: group })
  // why the browser is gone, once it is: it died on its own or never started
  let gone = ""
  child.once("error", (e) => (gone ||= `could not start the browser (${e.message})`))
  child.once("exit", () => (gone ||= "the browser exited before the sign-in finished"))
  const exited = new Promise((res) => (child.once("exit", res), child.once("error", res)))
  const stop = async () => {
    stopProcessTree(child)
    // the profile is only removed once the browser has let go of it
    await Promise.race([exited, sleep(3000)])
  }
  try {
    const portFile = join(prof, "DevToolsActivePort")
    const deadline = Date.now() + timeoutMs
    while (!existsSync(portFile)) {
      if (gone) throw new Error(gone)
      if (Date.now() > deadline) throw new Error("the browser did not start")
      await sleep(150)
    }
    const port = readFileSync(portFile, "utf8").split("\n")[0].trim()
    const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`, { headers: { "user-agent": CLIENT_UA } })).json()
    const c = await cdp(ver.webSocketDebuggerUrl)
    try {
      while (Date.now() < deadline) {
        if (gone) throw new Error(gone)
        const { cookies } = await c.call("Storage.getCookies")
        const host = new URL(loginUrl).hostname
        const jar = oneAPIJar(cookies, host, forSignIn(host))
        if (jar) return jar
        await sleep(1000)
      }
      throw new Error("timed out waiting for the sign-in")
    } finally {
      c.close()
    }
  } finally {
    await stop()
    await rm(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((e) => console.error(`could not remove the sign-in browser's profile ${prof}: ${e?.code ?? e?.message}`))
  }
}

// a count as magpie says one: whole, else to two places without trailing zeros
const compact = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""))

// the SSO lives on baidu-int.com: only its hosts are sent cookies, and only
// its hosts may set them
const trusted = (host) => host === "baidu-int.com" || host.endsWith(".baidu-int.com")
const bare = (domain) => domain.replace(/^\./, "").toLowerCase()
const domainMatches = (host, domain) => host === bare(domain) || host.endsWith(`.${bare(domain)}`)
const cookieMatches = (host, cookie) => {
  const domain = cookie.domain ?? ""
  return (cookie.hostOnly ?? !domain.startsWith(".")) ? host === bare(domain) : domainMatches(host, domain)
}
const liveCookie = (cookie) => cookie.expires == null || cookie.expires === -1 || cookie.expires * 1000 > Date.now()
const pathMatches = (path, prefix) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)
const keyOf = (c) => `${bare(c.domain ?? "")}\0${c.path ?? "/"}\0${c.name}`

// parseSetCookie is a Set-Cookie as a cookie scoped to host (or its Domain),
// and whether it deletes the cookie; null when it isn't one host may set.
function parseSetCookie(line, host, pathname) {
  const [pair, ...attrs] = line.split(";")
  const eq = pair.indexOf("=")
  if (eq < 1) return null
  const cookie = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: host, path: pathname.slice(0, pathname.lastIndexOf("/")) || "/" }
  let maxAge
  let expires
  for (const a of attrs) {
    const i = a.indexOf("=")
    const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase()
    const v = i < 0 ? "" : a.slice(i + 1).trim()
    if (k === "domain" && v) cookie.domain = `.${bare(v)}`
    else if (k === "secure") cookie.secure = true
    else if (k === "path" && v.startsWith("/")) cookie.path = v
    else if (k === "max-age" && v !== "" && Number.isFinite(Number(v))) maxAge = Number(v)
    else if (k === "expires") expires = Date.parse(v)
  }
  if (!trusted(bare(cookie.domain)) || !domainMatches(host, cookie.domain)) return null
  if (maxAge !== undefined) cookie.expires = Date.now() / 1000 + maxAge
  else if (Number.isFinite(expires)) cookie.expires = expires / 1000
  return { cookie, deletes: !liveCookie(cookie) }
}

const askSignal = (ms, signal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms))

// jarFetch asks url with the jar's cookies, following the redirects the SSO
// uses to mint a fresh session, carrying each Set-Cookie on. It returns the
// final response, its body, and the jar grown (and trimmed) by what was set.
async function jarFetch(url, jar, maxHops = 8, signal) {
  const bag = new Map(jar.filter(liveCookie).map((c) => [keyOf(c), c]))
  let cur = url
  for (let hop = 0; hop <= maxHops; hop++) {
    const { hostname, pathname, protocol } = new URL(cur)
    const allowed = protocol === "https:" && trusted(hostname)
    const headers = { accept: "application/json", "user-agent": CLIENT_UA }
    if (allowed) {
      const mine = [...bag.values()].filter((c) => liveCookie(c) && cookieMatches(hostname, c) && pathMatches(pathname, c.path ?? "/"))
      mine.sort((a, b) => (b.path ?? "/").length - (a.path ?? "/").length)
      if (mine.length) headers.cookie = mine.map((c) => `${c.name}=${c.value}`).join("; ")
    }
    const res = await fetch(cur, { headers, redirect: "manual", signal: askSignal(20_000, signal) })
    if (allowed) {
      for (const line of res.headers.getSetCookie?.() ?? []) {
        const set = parseSetCookie(line, hostname, pathname)
        if (!set) continue
        set.deletes ? bag.delete(keyOf(set.cookie)) : bag.set(keyOf(set.cookie), set.cookie)
      }
    }
    const loc = res.headers.get("location")
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel().catch(() => {})
      const target = new URL(loc, cur)
      if (target.protocol !== "https:" && !(protocol === "http:" && target.origin === new URL(cur).origin)) throw new Error("unsafe quota redirect")
      cur = target.toString()
      continue
    }
    const body = await res.text()
    return { res, body, jar: [...bag.values()] }
  }
  throw new Error("too many redirects asking for the quota")
}

// sameJar is whether two jars hold the same cookies, in any order.
export const sameJar = (a, b) => {
  const flat = (j) => (j ?? []).map((c) => JSON.stringify([keyOf(c), c.value, c.domain, c.hostOnly, c.secure, c.expires])).sort().join("\n")
  return flat(a) === flat(b)
}

// the SSO's own login page, as opposed to any html a failing panel might give
const ssoPage = (body) => /统一认证|uuapstatic/i.test(body)
const lapsed = (body) => /<!doctype html|<html/i.test(body) || ssoPage(body)
const expiredError = () => Object.assign(new Error("the quota sign-in has expired"), { expired: true })

// panelData is the data of what the panel's api answers at url. It throws
// with { expired } when the cookies no longer sign in, so the caller can ask
// for a new sign-in. onJar is given the jar the redirects grew, after an
// answer that took, so the caller can keep the cookies the SSO re-minted.
async function panelData(url, jar, what, gave, onJar, signal) {
  const { res, body, jar: grown } = await jarFetch(url, jar, 8, signal)
  if (res.status === 401 || res.status === 403) throw expiredError()
  if (!res.ok) {
    if (ssoPage(body)) throw expiredError()
    throw new Error(`${what}: HTTP ${res.status}`)
  }
  let json
  try {
    json = JSON.parse(body)
  } catch {}
  const data = json?.data
  if ([401, 403].includes(Number(json?.code))) throw expiredError()
  if (!data || typeof data !== "object" || Array.isArray(data) || json.success === false || Number(json.code) >= 400) {
    if (lapsed(body)) throw expiredError()
    throw new Error(`${what} gave no ${gave}`)
  }
  onJar?.(grown)
  return data
}

// fetchMonthQuota reads username's monthly quota from the gateway's open API,
// which takes no cookies, in the fields quota_info gives so shapeQuota reads
// either. The API asks for no token yet; the account's is sent all the same.
export async function fetchMonthQuota({ username, token = "", env = process.env, signal } = {}) {
  const headers = { accept: "application/json", "user-agent": CLIENT_UA, ...(token ? { authorization: `Bearer ${token}` } : {}) }
  const res = await fetch(`${panelBase(env)}/openapi/v3/user/quota?username=${encodeURIComponent(username)}`, { headers, signal: askSignal(20_000, signal) })
  const body = await res.text()
  let json
  try {
    json = JSON.parse(body)
  } catch {}
  const d = json?.data
  if (!res.ok || Number(json?.code) >= 400 || !d || typeof d !== "object" || Array.isArray(d)) {
    const why = typeof json?.message === "string" && json.message ? json.message.slice(0, 200) : `HTTP ${res.status}`
    throw new Error(`user/quota: ${why}`)
  }
  return { username: d.username, monthly_quota_limit: d.month_quota_limit, monthly_used_quota: d.used_quota, monthly_remaining_quota: d.remaining_quota }
}

// fetchQuota reads the account's monthly quota with the 额度查询 cookies, for
// an account whose header names no user to ask fetchMonthQuota by.
export function fetchQuota(jar, { username = "", env = process.env, onJar, signal } = {}) {
  return panelData(`${panelBase(env)}/api/mine/quota_info${username ? `?username=${encodeURIComponent(username)}` : ""}`, jar, "quota_info", "quota", onJar, signal)
}

// fetchUsageStats reads what the account used from day `from` to day `to`
// (YYYY-MM-DD, Beijing's): { daily_model_stats: a row for each day, model and
// client, model_stats: the same added up by model }.
export function fetchUsageStats(jar, { username = "", from, to, env = process.env, onJar, signal } = {}) {
  const q = `start_time=${from}&end_time=${to}${username ? `&username=${encodeURIComponent(username)}` : ""}`
  return panelData(`${panelBase(env)}/api/mine/usage_statistics?${q}`, jar, "usage_statistics", "usage", onJar, signal)
}

// fetchModelRates reads each model's credit rate from the 模型状态 page's api,
// as the page writes it ("0.2x"), by the gateway's model id. An hour of status
// is the least it answers with, and the rate comes with every model alike.
export async function fetchModelRates(jar, { env = process.env, onJar, signal } = {}) {
  const data = await panelData(`${panelBase(env)}/api/mine/model_status?hours=1&granularity=1h`, jar, "model_status", "models", onJar, signal)
  const rates = new Map()
  for (const [id, m] of Object.entries(data)) {
    const r = m?.ratio
    if ((typeof r === "string" && r.trim()) || (typeof r === "number" && r > 0)) rates.set(id, r)
  }
  return rates
}

const DAY = 86_400e3
const BEIJING = 8 * 3600e3

// dayRange is the days the panel counts in, Beijing's whatever the machine's
// clock: today, the Monday this week began, the first of this month, the
// earliest of those (the one range to ask for), and when today and this week
// end (ms).
export function dayRange(now = Date.now()) {
  const b = new Date(now + BEIJING) // read with the UTC getters, it is Beijing's clock
  const midnight = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate())
  const weekStart = midnight - ((b.getUTCDay() + 6) % 7) * DAY
  const monthStart = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 1)
  const ymd = (t) => new Date(t).toISOString().slice(0, 10)
  return {
    today: ymd(midnight),
    weekStart: ymd(weekStart),
    monthStart: ymd(monthStart),
    from: ymd(Math.min(weekStart, monthStart)),
    todayEnds: midnight + DAY - BEIJING,
    weekEnds: weekStart + 7 * DAY - BEIJING,
  }
}

// usage_statistics counts spend in quota; a month of it (1183896996) against
// quota_info's ¥ for the same month (4735.59) is 250000 to the yuan
const QUOTA_PER_YUAN = 250_000

const tokenText = (n) => `${n >= 1e9 ? `${compact(n / 1e9)}B` : n >= 1e6 ? `${compact(n / 1e6)}M` : n >= 1e3 ? `${compact(n / 1e3)}K` : n} tokens`
const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : 0
const tokensOf = (r) => finite(r.prompt_tokens) + finite(r.completion_tokens) + finite(r.cache_read_tokens) + finite(r.cache_write_tokens)

// spend adds up rows: ¥ and every token in them (input, output and cache)
function spend(rows) {
  let quota = 0
  let tokens = 0
  for (const r of rows) {
    quota += finite(r.quota)
    tokens += tokensOf(r)
  }
  return { yuan: quota / QUOTA_PER_YUAN, tokens }
}

const CLIENTS_SHOWN = 5

// magpie turns every bar to its other side when Used is switched to Left, and
// tells the plugin nothing of it nor lets a window keep out of it. Its setting
// is in its settings file, though: quotaLeft reads it, so the bars that mustn't
// move (today's and the week's spend, each client's, the blank one) are given
// the other way round when it is Left, and magpie's turning puts them back.
// Only the month's quota is let turn: it alone has a remaining side to show. A
// switch made in the page turns them until the page asks for the usage again
// (about a minute on the Usage page).
export function quotaLeft(env = process.env) {
  try {
    return JSON.parse(readFileSync(join(configDir(env), "settings.json"), "utf8")).quotaLeft === true
  } catch {
    return false
  }
}

const money = (yuan) => `¥${yuan.toFixed(2)}`

// magpie has no group or divider for a card's windows: they fill a grid two to
// a row, in order. A window with no name, no bar worth the name and a text of
// only " · " (the UI cuts a text at its " · "s and shows the first two parts,
// and the % used that follows isn't one) fills a cell and shows nothing, which
// is all a divider can be: it pads the first group to a whole row.
const BLANK = { name: "", used: 0, display: " · ", aside: true }

// usageWindows are windows that only tell: what was spent today and this
// week, and by each client (a line each). They are aside, so using up the
// month's quota is the only thing that stops the account, and carry no limit:
// a ¥ figure of a day set against the month's would read as a quota. Their
// bar is a share of the month's limit (today, the week) or of the month's
// spend (the clients'). None of them has a remaining side — they are spends,
// not quotas — so all are given the other way round when `left`, and magpie's
// turning puts them back, keeping each bar with its 已用/share label.
function usageWindows(stats, range, limit, left) {
  const first = limit > 0 ? 1 : 0 // the month's quota, before these in the grid
  const rows = Array.isArray(stats?.daily_model_stats) ? stats.daily_model_stats : []
  const share = (yuan) => (limit > 0 ? (100 * yuan) / limit : 0)
  const still = (used) => (left ? 100 - used : used)
  const window = (name, { yuan, tokens }, used, extra = {}) => ({ name, used, display: `${money(yuan)} · ${tokenText(tokens)}`, amount: yuan, unit: "¥", aside: true, ...extra })
  const today = spend(rows.filter((r) => r.day === range.today))
  const week = spend(rows.filter((r) => r.day >= range.weekStart))
  const out = [
    window("今日已用", today, still(share(today.yuan)), { resetsAt: new Date(range.todayEnds).toISOString() }),
    window("本周已用", week, still(share(week.yuan)), { resetsAt: new Date(range.weekEnds).toISOString() }),
  ]

  // the month's spend added up by client, the most spent first
  const monthRows = rows.filter((r) => r.day >= range.monthStart)
  const spread = (keyOf) => {
    const groups = new Map()
    for (const r of monthRows) {
      const key = keyOf(r)
      let g = groups.get(key)
      if (!g) groups.set(key, (g = { quota: 0, tokens: 0 }))
      g.quota += finite(r.quota)
      g.tokens += tokensOf(r)
    }
    return [...groups].map(([name, g]) => ({ name, yuan: g.quota / QUOTA_PER_YUAN, tokens: g.tokens })).sort((a, b) => b.yuan - a.yuan)
  }

  const clients = spread((r) => r.source || "unknown")
  const total = clients.reduce((s, c) => s + c.yuan, 0)
  if (clients.length && (first + out.length) % 2) out.push({ ...BLANK, used: still(BLANK.used) })
  const line = (name, c) => window(name, c, still(total > 0 ? (100 * c.yuan) / total : 0))
  for (const c of clients.slice(0, CLIENTS_SHOWN)) out.push(line(`客户端 ${c.name}`, c))
  const rest = clients.slice(CLIENTS_SHOWN)
  if (rest.length) {
    const all = { yuan: rest.reduce((s, c) => s + c.yuan, 0), tokens: rest.reduce((s, c) => s + c.tokens, 0) }
    out.push(line(`客户端 其他 (${rest.length} 个)`, all))
  }
  return out
}

// shapeQuota turns the panel's reply into magpie's auth.usage shape: a
// window of the month's quota (in ¥) against its limit — used or remaining,
// whichever magpie's Used/Left toggle shows — and, when the usage statistics
// of a dayRange come with it, today's and the week's spend and each client's.
export function shapeQuota(data, usage) {
  const limit = finite(data.monthly_quota_limit)
  const used = finite(data.monthly_used_quota)
  const left = usage?.left === true
  const out = { user: typeof data.username === "string" ? data.username : "", windows: [] }
  if (limit > 0) {
    const raw = Number(data.monthly_remaining_quota)
    const remaining = data.monthly_remaining_quota != null && Number.isFinite(raw) ? raw : Math.max(0, limit - used)
    // magpie flips the bar with its Used/Left toggle; the label and the ¥ follow
    // it, so the number always matches the bar (used when Used, remaining when Left)
    const amount = left ? remaining : used
    out.windows.push({ name: left ? "本月额度剩余" : "本月额度已用", used: (100 * used) / limit, display: `¥${compact(amount)} / ¥${compact(limit)}`, amount, limit, unit: "¥" })
  }
  if (usage?.stats) out.windows.push(...usageWindows(usage.stats, usage.range, limit, left))
  return out
}
