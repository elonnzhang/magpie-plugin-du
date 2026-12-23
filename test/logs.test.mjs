import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeCookies } from "../lib/cookies.mjs"

const minute = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`
const SECRETS = ["tok-secret-1", "tok-secret-2", "sig-secret", "cookie-secret"]

let dir
const saved = {}
let chats = 0
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/openapi/v3/user/quota") return Response.json({ data: { username: "u", month_quota_limit: 9000, used_quota: 1 } })
    if (path === "/api/mine/quota_info") return Response.json({ data: { username: "u", monthly_quota_limit: 9000, monthly_used_quota: 1 } })
    if (path === "/api/mine/usage_statistics") return Response.json({ data: { daily_model_stats: [] } })
    // the first chat request is turned away, so the header is signed again
    return ++chats === 1 ? Response.json({ error: "no" }, { status: 401 }) : Response.json({ ok: true })
  },
})
afterAll(() => server.stop(true))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oneapi-logs-test-"))
  for (const k of ["MAGPIE_DUCC_PATH", "MAGPIE_DUCX_PATH", "MAGPIE_GENERATE_AUTH_PATH", "MAGPIE_ONEAPI_BASE", "MAGPIE_ONEAPI_BROWSER", "MAGPIE_ONEAPI_EGO", "MAGPIE_ONEAPI_DATA_DIR", "XDG_CONFIG_HOME"]) saved[k] = process.env[k]
  const ducc = join(dir, "ducc")
  writeFileSync(
    ducc,
    String.raw`#!/bin/sh
tok=$(cat "${dir}/token"); ts=$(cat "${dir}/ts")
printf '%s\n' "[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to $tok" >&2
printf '%s\n' "  ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:{\\\"source\\\":\\\"ducc\\\",\\\"username\\\":\\\"u\\\",\\\"x-source-auth-timestamp\\\":\\\"$ts\\\",\\\"x-source-auth-signature\\\":\\\"sig-secret\\\"}" >&2
exit 1
`,
  )
  chmodSync(ducc, 0o700)
  writeFileSync(join(dir, "token"), "tok-secret-1")
  writeFileSync(join(dir, "ts"), minute(Date.now() - 3600e3))
  Object.assign(process.env, {
    MAGPIE_DUCC_PATH: ducc,
    MAGPIE_DUCX_PATH: join(dir, "no-ducx"),
    MAGPIE_GENERATE_AUTH_PATH: join(dir, "no-generate"),
    MAGPIE_ONEAPI_BASE: `http://127.0.0.1:${server.port}/v1`,
    MAGPIE_ONEAPI_BROWSER: join(dir, "no-browser"),
    // no ego lite in tests: the real one would ask the panel
    MAGPIE_ONEAPI_EGO: join(dir, "no-ego"),
    MAGPIE_ONEAPI_DATA_DIR: dir,
    XDG_CONFIG_HOME: join(dir, "xdg"),
  })
})
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  rmSync(dir, { recursive: true, force: true })
})

test("what the plugin logs, through sign-in, requests, a 401, renewal and usage, carries no token, signature or cookie", async () => {
  const logged = []
  const keep = {}
  for (const k of ["log", "info", "warn", "error", "debug"]) {
    keep[k] = console[k]
    console[k] = (...args) => logged.push(args.map(String).join(" "))
  }
  try {
    const { BaiduOneAPIPlugin } = await import("../index.mjs?logs")
    let auth
    const client = { auth: { set: async ({ body }) => (auth = body) } }
    const hooks = await BaiduOneAPIPlugin({ client })
    const getAuth = async () => auth
    for (const source of ["ducc", "hermes"]) {
      const a = await hooks.auth.methods[0].authorize({ source })
      const { type, ...fields } = await a.callback()
      expect(type).toBe("success")
      auth = { type: "oauth", ...fields }
    }
    await writeCookies([{ name: "session", value: "cookie-secret", domain: "127.0.0.1", path: "/" }])
    writeFileSync(join(dir, "token"), "tok-secret-2")
    writeFileSync(join(dir, "ts"), minute(Date.now()))
    const o = await hooks.auth.loader(getAuth)
    expect((await o.fetch(`${o.baseURL}/messages`, { method: "POST", body: "{}" })).status).toBe(200)
    // Exercise cross-source routing (dush) and external-signer fallback warning (gpt -> ducx unavailable)
    expect((await o.fetch(`${o.baseURL}/messages`, { method: "POST", body: JSON.stringify({ model: "DeepSeek-V4.1-Flash" }) })).status).toBe(200)
    expect((await o.fetch(`${o.baseURL}/responses`, { method: "POST", body: JSON.stringify({ model: "gpt-6.3-astra" }) })).status).toBe(200)
    await hooks.auth.refresh({ ...auth, expires: Date.now() - 1 }).catch(() => {})
    await hooks.auth.usage(getAuth)
  } finally {
    Object.assign(console, keep)
  }
  expect(logged.length).toBeGreaterThan(0)
  for (const line of logged) for (const s of SECRETS) expect(line).not.toContain(s)
})

test("every source the sign-in offers is one the gateway bills (its /api/source/options)", async () => {
  const known = JSON.parse(readFileSync(new URL("./fixtures/source-options.json", import.meta.url), "utf8")).data.map((s) => s.source)
  const { BaiduOneAPIPlugin } = await import("../index.mjs?sources")
  const hooks = await BaiduOneAPIPlugin({ client: { auth: { set: async () => {} } } })
  const offered = hooks.auth.methods[0].prompts[0].options.map((o) => o.value).filter((v) => v !== "__quota__")
  for (const source of offered) expect(known, source).toContain(source.replace(/^generate-/, ""))
})
