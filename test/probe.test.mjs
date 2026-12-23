import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { findClient, probe, QUICK } from "../lib/probe.mjs"
import { configDir } from "../lib/paths.mjs"

const dirs = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "oneapi-probe-test-"))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const header = (source, extra = "") =>
  `{\\"source\\":\\"${source}\\",\\"repo\\":\\"private\\",\\"branch\\":\\"b\\",\\"commitId\\":\\"c\\",\\"username\\":\\"u\\",\\"x-source-auth-timestamp\\":\\"2026-10-11T00:57Z\\"${extra}}`
const lines = {
  ducc: (token) => [`[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to ${token}`, `  ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:${header("ducc")}`],
  ducx: (token) => [`[DEBUG] ONEAPI_AUTH_TOKEN: ${token}`, `[DEBUG] COMATE_CUSTOM_HEADER: ${header("ducx")}`],
}

// client writes a fake ducc/ducx: it logs each run's arguments to log,
// prints its credentials (to stderr, as the clients do) only with
// BAIDU_CC_DEBUG=1 and, when quick is false, only for the full run
function client(path, source, { token = "token", quick = true, body = "" } = {}) {
  mkdirSync(dirname(path), { recursive: true })
  const print = lines[source](token).map((l) => `'${l}'`).join(" ")
  const gate = quick ? "" : `[ "$1" = "${QUICK[0]}" ] && { echo "error: unknown option '$1'" >&2; exit 1; }\n`
  writeFileSync(
    path,
    `#!/bin/sh\necho "$*" >> "${path}.log"\n[ "$BAIDU_CC_DEBUG" = 1 ] || exit 1\n${gate}${body}printf '%s\\n' ${print} >&2\nexit 3\n`,
  )
  chmodSync(path, 0o700)
  return path
}
const runs = (path) => (existsSync(`${path}.log`) ? readFileSync(`${path}.log`, "utf8").trim().split("\n") : [])
// a PATH of its own first, then the system's for the fakes' sleep and ls
const env = (extra) => ({ PATH: [temp(), "/usr/bin", "/bin"].join(delimiter), HOME: temp(), MAGPIE_DUCC_PATH: "", MAGPIE_DUCX_PATH: "", ...extra })
const binOf = (e) => e.PATH.split(delimiter)[0]

describe("findClient", () => {
  test("Windows uses the Magpie profile and finds one .exe suffix in Path, explicit and default locations", async () => {
    const profile = temp()
    const bin = join(profile, "program files")
    mkdirSync(bin)
    const named = join(bin, "ducc.exe")
    writeFileSync(named, "", { mode: 0o700 })
    const windows = { USERPROFILE: profile, HOME: temp(), APPDATA: temp(), Path: `;"${bin}"` }
    expect(configDir(windows, "win32")).toBe(join(profile, ".config", "magpie"))
    expect(configDir({ ...windows, XDG_CONFIG_HOME: bin }, "win32")).toBe(join(bin, "magpie"))
    expect(await findClient("ducc", windows, "win32")).toBe(named)
    expect(await findClient("ducc", { ...windows, MAGPIE_DUCC_PATH: named }, "win32")).toBe(named)
    const installed = join(profile, ".comate", "baidu-cc", "bin", "ducc.exe")
    mkdirSync(dirname(installed), { recursive: true })
    writeFileSync(installed, "", { mode: 0o700 })
    expect(await findClient("ducc", { ...windows, Path: "" }, "win32")).toBe(installed)
  })

  test("its env path, else PATH, else where Comate installs it", async () => {
    const e = env()
    const home = join(e.HOME, ".comate", ".baidu-cx", "baidu-cx", "bin", "ducx")
    await expect(findClient("ducx", e)).rejects.toThrow("MAGPIE_DUCX_PATH")
    client(home, "ducx")
    expect(await findClient("ducx", e)).toBe(home)
    const onPath = client(join(binOf(e), "ducx"), "ducx")
    expect(await findClient("ducx", e)).toBe(onPath)
    const own = client(join(temp(), "custom ducx"), "ducx")
    expect(await findClient("ducx", { ...e, MAGPIE_DUCX_PATH: own })).toBe(own)
    chmodSync(own, 0o600)
    await expect(findClient("ducx", { ...e, MAGPIE_DUCX_PATH: own })).rejects.toThrow("not executable")
    await expect(findClient("other", e)).rejects.toThrow("choose ducc or ducx")
  })

  test("MAGPIE_ONEAPI_HOME is where it looks, and ~/ in a path", async () => {
    const real = temp()
    const ducc = client(join(real, ".comate", "baidu-cc", "bin", "ducc"), "ducc")
    expect(await findClient("ducc", env({ MAGPIE_ONEAPI_HOME: real }))).toBe(ducc)
    expect(await findClient("ducc", env({ MAGPIE_ONEAPI_HOME: real, MAGPIE_DUCC_PATH: "~/.comate/baidu-cc/bin/ducc" }))).toBe(ducc)
  })
})
describe("probe", () => {
  test("the quick run, when it prints them, is the only one", async () => {
    const ducc = client(join(temp(), "ducc"), "ducc", { token: "ducc-token" })
    const got = await probe("ducc", { env: env({ MAGPIE_DUCC_PATH: ducc }) })
    expect(got.token).toBe("ducc-token")
    expect(got.issued).toBe(Date.UTC(2026, 9, 11, 0, 57))
    expect(JSON.parse(got.header)).toMatchObject({ source: "ducc", repo: "", branch: "", commitId: "", username: "u" })
    expect(runs(ducc)).toEqual([QUICK.join(" ")])
  })

  test("a client that refuses the quick run gets the full one", async () => {
    const ducc = client(join(temp(), "ducc"), "ducc", { quick: false })
    const ducx = client(join(temp(), "ducx"), "ducx", { quick: false, token: "ducx-token" })
    expect((await probe("ducc", { env: env({ MAGPIE_DUCC_PATH: ducc }) })).token).toBe("token")
    expect(runs(ducc)).toEqual([QUICK.join(" "), "--model DeepSeek-V4.1-Flash -p say OK"])
    expect((await probe("ducx", { env: env({ MAGPIE_DUCX_PATH: ducx }) })).token).toBe("ducx-token")
    expect(runs(ducx)).toEqual([QUICK.join(" "), "exec say OK"])
  })

  test("runs in an empty folder it removes, without updating or the host's proxy", async () => {
    const real = temp()
    const out = join(temp(), "seen")
    const body = `{ pwd -P; ls -A | wc -l; echo "$HOME|$DISABLE_BAIDU_CLAUDE_UPDATE|$DISABLE_BAIDU_CODEX_UPDATE|$DISABLE_DUCX_CLI_UPDATE|$HTTPS_PROXY|$https_proxy|$HTTP_PROXY"; } > "${out}"\n`
    const ducx = client(join(temp(), "ducx"), "ducx", { body })
    await probe("ducx", { env: env({ MAGPIE_DUCX_PATH: ducx, MAGPIE_ONEAPI_HOME: real, HTTPS_PROXY: "http://127.0.0.1:9" }) })
    const [cwd, entries, vars] = readFileSync(out, "utf8").trim().split("\n")
    expect(cwd).toContain("magpie-oneapi-")
    expect(entries.trim()).toBe("0")
    expect(existsSync(cwd)).toBe(false)
    expect(vars).toBe(`${real}|1|1|1|||`)
  })

  test("says what is missing, never what the client printed", async () => {
    const ducx = join(temp(), "ducx")
    writeFileSync(ducx, "#!/bin/sh\nprintf 'sensitive-debug-value'\nexit 1\n")
    chmodSync(ducx, 0o700)
    const e = await probe("ducx", { env: env({ MAGPIE_DUCX_PATH: ducx }) }).catch((x) => x)
    expect(e.message).toContain("did not return COMATE_CUSTOM_HEADER")
    expect(e.message).not.toContain("sensitive-debug-value")
    writeFileSync(ducx, `#!/bin/sh\necho 'COMATE_CUSTOM_HEADER: {"source":"ducx"}'\n`)
    const t = await probe("ducx", { env: env({ MAGPIE_DUCX_PATH: ducx }) }).catch((x) => x)
    expect(t.message).toContain("did not return its API token")
  })
  const alive = (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  test("a client past its time goes, with what it started", async () => {
    const pids = join(temp(), "pids")
    const ducc = client(join(temp(), "ducc"), "ducc", { body: `sleep 30 & echo $! > "${pids}"\nsleep 30\n` })
    const started = Date.now()
    const e = await probe("ducc", { env: env({ MAGPIE_DUCC_PATH: ducc }), timeoutMs: 500 }).catch((x) => x)
    expect(e.message).toContain("did not finish")
    expect(Date.now() - started).toBeLessThan(5000)
    await Bun.sleep(100)
    expect(alive(Number(readFileSync(pids, "utf8")))).toBe(false)
  })

  test("what a client leaves running when it exits doesn't hold the probe", async () => {
    const pids = join(temp(), "pids")
    const tail = `printf '%s\\n' ${lines.ducc("t").map((l) => `'${l}'`).join(" ")} >&2\nsleep 30 & echo $! > "${pids}"\nexit 0\n`
    const ducc = client(join(temp(), "ducc"), "ducc", { body: tail })
    const started = Date.now()
    expect((await probe("ducc", { env: env({ MAGPIE_DUCC_PATH: ducc }) })).token).toBe("t")
    expect(Date.now() - started).toBeLessThan(5000)
    await Bun.sleep(100)
    expect(alive(Number(readFileSync(pids, "utf8")))).toBe(false)
  })
})
