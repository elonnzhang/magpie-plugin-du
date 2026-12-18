import { afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { egoCookies, findEgo } from "../lib/ego.mjs"

let dir
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "oneapi-ego-test-"))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ORIGIN = "https://oneapi.baidu-int.com"

// an ego-browser that runs body (a shell script) for `nodejs -e <script>`
function ego(body, at = join(dir, "ego-browser")) {
  writeFileSync(at, `#!/bin/sh\n${body}\n`)
  chmodSync(at, 0o700)
  return { MAGPIE_ONEAPI_EGO: at, PATH: "/bin:/usr/bin" }
}
const answer = (out) => `echo '@@magpie-oneapi ${JSON.stringify(out)}' >&2\necho '[1 "x" closed]' >&2`

test("findEgo takes MAGPIE_ONEAPI_EGO, else PATH, else ~/.local/bin, and none is empty", async () => {
  const named = ego("exit 0")
  expect(await findEgo(named)).toBe(named.MAGPIE_ONEAPI_EGO)
  expect(await findEgo({ MAGPIE_ONEAPI_EGO: join(dir, "nothing"), PATH: dir })).toBe("")
  expect(await findEgo({ PATH: dir, HOME: "/nowhere" })).toBe(join(dir, "ego-browser"))
  mkdirSync(join(dir, ".local", "bin"), { recursive: true })
  ego("exit 0", join(dir, ".local", "bin", "ego-browser"))
  expect(await findEgo({ PATH: "", HOME: dir })).toBe(join(dir, ".local", "bin", "ego-browser"))
  expect(await findEgo({ PATH: "", HOME: "/nowhere" })).toBe("")
})

test("egoCookies keeps the panel's and the SSO's cookies ego-browser prints on stderr, and opens the panel's origin", async () => {
  const cookies = [
    { name: "UUAP_P_TOKEN", value: "p", domain: ".baidu-int.com", path: "/", httpOnly: true },
    { name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" },
    { name: "other", value: "o", domain: ".example.com", path: "/" },
  ]
  const env = ego(`printf '%s' "$3" > "${dir}/script"\n${answer({ cookies })}`)
  expect(await egoCookies(ORIGIN, { env })).toEqual([
    { name: "UUAP_P_TOKEN", value: "p", domain: ".baidu-int.com", path: "/" },
    { name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" },
  ])
  const script = await Bun.file(join(dir, "script")).text()
  expect(script).toContain(`"${ORIGIN}/api/status"`)
  expect(script).toContain("Network.getAllCookies")
})

test("only the panel's and the SSO's cookies leave ego lite, and its session is the panel's own", async () => {
  const cookies = [
    { name: "UUAP_P_TOKEN", value: "p", domain: ".baidu-int.com", path: "/" },
    { name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" },
    { name: "sid", value: "u", domain: "uuap.baidu-int.com", path: "/" },
    { name: "session", value: "erp", domain: "erp.baidu-int.com", path: "/" },
    { name: "SECURE_ZT_GW_TOKEN", value: "z", domain: "icode.baidu-int.com", path: "/" },
    { name: "x", value: "y", domain: "oneapi-comate.example.com", path: "/" },
  ]
  // the script itself keeps only those: run it on the cookies as ego lite would give them
  const env = ego(`printf '%s' "$3" > "${dir}/script"\n${answer({ cookies: [] })}`)
  await egoCookies(`${ORIGIN}/v1`, { env }).catch(() => {})
  const script = await Bun.file(join(dir, "script")).text()
  const keep = new Function(`${script.split("\n").slice(1, 5).join("\n")}; return keep`)()
  expect(cookies.filter(keep).map((c) => `${c.domain} ${c.name}`)).toEqual([".baidu-int.com UUAP_P_TOKEN", "oneapi.baidu-int.com session", "uuap.baidu-int.com sid"])
  // the panel's origin, from a base with a path
  expect(script).toContain(`"${ORIGIN}/api/status"`)

  // a session of another intranet site is no sign-in to the panel
  const other = [cookies[0], cookies[3], cookies[4]]
  await expect(egoCookies(ORIGIN, { env: ego(answer({ cookies: other })) })).rejects.toThrow("not signed in")
})

test("ego-browser runs with MAGPIE_ONEAPI_HOME as its HOME", async () => {
  const env = { ...ego(`printf '%s' "$HOME" > "${dir}/home"\n${answer({ signedOut: true })}`), MAGPIE_ONEAPI_HOME: "/real/home", HOME: "/sandbox" }
  await egoCookies(ORIGIN, { env }).catch(() => {})
  expect(await Bun.file(join(dir, "home")).text()).toBe("/real/home")
})

test("egoCookies says why when ego lite gives none", async () => {
  const ask = (body) => egoCookies(ORIGIN, { env: ego(body) })
  await expect(ask(answer({ refused: true }))).rejects.toThrow("allow-ego-node-cdp-cookie-reads")
  await expect(ask(answer({ signedOut: true }))).rejects.toThrow("not signed in")
  await expect(ask(answer({ error: "Target closed" }))).rejects.toThrow("ego-browser: Target closed")
  // cookies with no SSO one don't sign in
  await expect(ask(answer({ cookies: [{ name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" }] }))).rejects.toThrow("not signed in")
  await expect(ask("echo 'Error: ego lite is not running' >&2; exit 1")).rejects.toThrow("ego-browser failed (exit 1)")
  await expect(egoCookies(ORIGIN, { env: { MAGPIE_ONEAPI_EGO: join(dir, "nothing") } })).rejects.toThrow("ego-browser not found")
})

test("egoCookies ends the run when its caller gives up, or its time is up", async () => {
  const env = ego("sleep 30")
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 100)
  let t = Date.now()
  await expect(egoCookies(ORIGIN, { env, signal: ctl.signal })).rejects.toThrow("timed out")
  expect(Date.now() - t).toBeLessThan(3000)
  t = Date.now()
  await expect(egoCookies(ORIGIN, { env, timeoutMs: 100 })).rejects.toThrow("timed out")
  expect(Date.now() - t).toBeLessThan(3000)
})
