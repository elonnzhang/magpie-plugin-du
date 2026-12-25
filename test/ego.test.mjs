import { afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { egoCookies, egoRunning, findEgo, parseEgoMode } from "../lib/ego.mjs"

let dir
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "oneapi-ego-test-"))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ORIGIN = "https://oneapi.baidu-int.com"

function fakeRunning(root = dir, { platform = process.platform, pid = process.pid, comm = "/Applications/ego lite.app/Contents/MacOS/ego lite" } = {}) {
  if (platform === "win32") {
    const sys = join(root, "System32")
    mkdirSync(sys, { recursive: true })
    const tasklist = join(sys, "tasklist.exe")
    writeFileSync(tasklist, `#!/bin/sh\necho '"ego.exe","${pid}","Console","1","100,000 K"'\n`)
    chmodSync(tasklist, 0o700)
    return { SystemRoot: root }
  }
  const lock =
    platform === "darwin"
      ? join(root, "Library", "Application Support", "Citro Labs", "ego lite", "SingletonLock")
      : join(root, ".config", "Citro Labs", "ego lite", "SingletonLock")
  mkdirSync(dirname(lock), { recursive: true })
  rmSync(lock, { force: true })
  symlinkSync(`test-host-${pid}`, lock)
  const bin = join(root, "fake-bin")
  mkdirSync(bin, { recursive: true })
  const ps = join(bin, "ps")
  writeFileSync(ps, `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/ps-args"\nprintf '%s\\n' ${JSON.stringify(comm)}\n`)
  chmodSync(ps, 0o700)
  return { HOME: root, PATH: [bin, "/bin", "/usr/bin"].join(delimiter) }
}

// an ego-browser that runs body (a shell script) for `nodejs -e <script>`
function ego(body, at = join(dir, "ego-browser"), { running = true } = {}) {
  writeFileSync(at, `#!/bin/sh\n${body}\n`)
  chmodSync(at, 0o700)
  return { ...(running ? fakeRunning() : { HOME: dir, PATH: "/bin:/usr/bin", SystemRoot: join(dir, "no-sys") }), MAGPIE_ONEAPI_EGO: at }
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
  await egoCookies(ORIGIN, { env, isRunning: () => true }).catch(() => {})
  expect(await Bun.file(join(dir, "home")).text()).toBe("/real/home")
})

test("egoRunning detects a live ego lite process and ignores missing, stale, or unrelated locks", async () => {
  const empty = { HOME: dir, PATH: "/bin:/usr/bin" }
  expect(await egoRunning(empty, { platform: "darwin" })).toBe(false)

  // stale lock pointing to a dead PID
  const lock = join(dir, "Library", "Application Support", "Citro Labs", "ego lite", "SingletonLock")
  mkdirSync(dirname(lock), { recursive: true })
  const exited = Bun.spawnSync(["/bin/sh", "-c", "echo $$"])
  const deadPid = Number(exited.stdout.toString().trim())
  symlinkSync(`host-${deadPid}`, lock)
  expect(await egoRunning(empty, { platform: "darwin" })).toBe(false)

  // lock pointing to a live PID that is not ego lite (this bun test process)
  rmSync(lock, { force: true })
  symlinkSync(`host-${process.pid}`, lock)
  expect(await egoRunning(empty, { platform: "darwin" })).toBe(false)

  // live PID whose comm is ego lite, via MAGPIE_ONEAPI_HOME
  const home = join(dir, "real-home")
  const env = fakeRunning(home, { platform: "darwin", comm: `${home}/Applications/ego lite.app/Contents/MacOS/ego lite` })
  expect(await egoRunning({ ...env, HOME: "/sandbox", MAGPIE_ONEAPI_HOME: home }, { platform: "darwin" })).toBe(true)
  expect((await Bun.file(join(home, "ps-args")).text()).trim().split("\n")).toEqual(["-ww", "-o", "comm=", "-p", String(process.pid)])

  // Windows checks tasklist.exe for ego.exe
  const winRoot = join(dir, "win")
  const winEnv = fakeRunning(winRoot, { platform: "win32" })
  expect(await egoRunning(winEnv, { platform: "win32" })).toBe(true)
  writeFileSync(join(winRoot, "System32", "tasklist.exe"), "#!/bin/sh\necho 'INFO: No tasks are running which match the specified criteria.'\n")
  expect(await egoRunning(winEnv, { platform: "win32" })).toBe(false)
  expect(await egoRunning({ SystemRoot: join(dir, "missing") }, { platform: "win32" })).toBe(false)
})

test("parseEgoMode normalizes running, launch and off, defaulting unknown values to running", () => {
  const warnings = []
  const warn = (m) => warnings.push(m)
  expect(parseEgoMode(undefined, { warn })).toBe("running")
  expect(parseEgoMode({ egoLiteImport: "" }, { warn })).toBe("running")
  expect(parseEgoMode({ egoLiteImport: "running" }, { warn })).toBe("running")
  expect(parseEgoMode({ egoLiteImport: "LAUNCH" }, { warn })).toBe("launch")
  expect(parseEgoMode({ egoLiteImport: " off " }, { warn })).toBe("off")
  expect(warnings).toEqual([])
  expect(parseEgoMode({ egoLiteImport: "bogus" }, { warn })).toBe("running")
  expect(warnings).toEqual(['ignoring unknown egoLiteImport mode "bogus"'])
})

test("egoCookies respects mode: running checks first, launch runs anyway, off never runs ego-browser", async () => {
  const stopped = ego(`touch "${dir}/ran"\n${answer({ signedOut: true })}`, join(dir, "ego-browser"), { running: false })
  await expect(egoCookies(ORIGIN, { env: stopped })).rejects.toThrow("ego lite is not running")
  expect(existsSync(join(dir, "ran"))).toBe(false)

  // launch mode allows ego-browser to auto-launch ego lite when it is not running
  const cookies = [
    { name: "UUAP_P_TOKEN", value: "p", domain: ".baidu-int.com", path: "/" },
    { name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" },
  ]
  const launchEnv = ego(`touch "${dir}/launched"\n${answer({ cookies })}`, join(dir, "ego-browser"), { running: false })
  expect(await egoCookies(ORIGIN, { env: launchEnv, mode: "launch" })).toEqual(cookies)
  expect(existsSync(join(dir, "launched"))).toBe(true)

  // off mode skips ego-browser even when ego lite is running
  const runningEnv = ego(`touch "${dir}/ran-off"\n${answer({ cookies })}`, join(dir, "ego-browser"), { running: true })
  await expect(egoCookies(ORIGIN, { env: runningEnv, mode: "off" })).rejects.toThrow("disabled")
  expect(existsSync(join(dir, "ran-off"))).toBe(false)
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
