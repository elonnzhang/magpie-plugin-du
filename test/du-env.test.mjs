import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { sanitizeHeader } from "../lib/header.mjs"
import { CLIENTS, QUICK, QUIET } from "../lib/probe.mjs"

const cli = fileURLToPath(new URL("../scripts/du-env", import.meta.url))
const runtime = [process.execPath, fileURLToPath(new URL("../scripts/du-env.mjs", import.meta.url))]
const shell = [cli]
const day = 24 * 3600e3
let home
let env
let runs

const timestamp = (age = 0) => new Date(Date.now() - age).toISOString().replace(/\.\d{3}/, "")
const header = (name, age) => ({ username: name, "x-source-auth-timestamp": timestamp(age) })
const setDush = (name, age) => writeFileSync(env.TEST_PAIR, JSON.stringify({ modelToken: `token-${name}`, header: header(name, age) }))
const signedRuns = () => readFileSync(runs, "utf8").trim().split("\n")
const cacheDir = () => join(home, ".cache", "du-env")
const cacheFile = () => join(cacheDir(), "credentials.dush.json")

async function run(program, command, source = "dush") {
  const child = Bun.spawn([...program, command, source], { env, stdout: "pipe", stderr: "pipe" })
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { status, stdout: stdout.trim(), stderr: stderr.trim() }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "du-env-test-"))
  runs = join(home, "runs")
  const bin = join(home, "bin")
  mkdirSync(bin)
  env = { ...process.env, HOME: home, TMPDIR: home, PATH: `${bin}${delimiter}${process.env.PATH}`, DU_ENV_HEADER_TTL: "604800",
    DUCC_AUTH_TOKEN: "inherited-token", TEST_RUNS: runs, TEST_PAIR: join(home, "signer.json") }
  writeFileSync(join(bin, "dush"), `#!/bin/sh
[ "$1" = bootstrap ] && [ -z "\${DUCC_AUTH_TOKEN-}" ] || exit 3
printf '%s\n' "$PWD" >> "$TEST_RUNS"
cat "$TEST_PAIR"
`, { mode: 0o700 })
})

afterEach(() => rmSync(home, { recursive: true, force: true }))

describe.each([["JavaScript", runtime], ["Bash", shell]])("%s CLI", (_name, program) => {
  const invoke = (command, source) => run(program, command, source)

  test("selecting another client home never returns the old home's cached pair", async () => {
    setDush("first")
    expect((await invoke("token")).stdout).toBe("token-first")
    env.MAGPIE_ONEAPI_HOME = mkdtempSync(join(home, "other-"))
    setDush("second")
    expect((await invoke("token")).stdout).toBe("token-second")
    expect(signedRuns()).toHaveLength(2)
  })

  test("concurrent cold reads share one signed pair, and refresh replaces both fields", async () => {
    setDush("old")
    const [token, hdr, pair] = await Promise.all([invoke("token"), invoke("header"), invoke("pair")])
    expect([token.status, hdr.status, pair.status]).toEqual([0, 0, 0])
    expect(JSON.parse(pair.stdout)).toEqual({ token: token.stdout, header: hdr.stdout })
    expect(token.stdout).toBe("token-old")
    expect(signedRuns()).toHaveLength(1)
    setDush("new")
    const refresh = { status: 0, stdout: "", stderr: "" }
    expect(await Promise.all([invoke("refresh"), invoke("refresh")])).toEqual([refresh, refresh])
    const next = JSON.parse((await invoke("pair")).stdout)
    expect(next.token).toBe("token-new")
    expect(JSON.parse(next.header).username).toBe("new")
    expect(statSync(cacheFile()).mode & 0o777).toBe(0o600)
    expect(readdirSync(cacheDir()).sort()).toEqual(["credentials.dush.json", "credentials.dush.json.lock"])
    const dirs = signedRuns()
    expect(new Set(dirs).size).toBe(3)
    expect(dirs.every((dir) => dir !== home && !existsSync(dir))).toBe(true)
  })

  test("expiry follows signature time and an expired signer result cannot overwrite the cache", async () => {
    mkdirSync(cacheDir(), { recursive: true })
    writeFileSync(cacheFile(), JSON.stringify({ token: "expired", header: JSON.stringify(header("expired", 8 * day)) }))
    setDush("valid")
    expect(await invoke("token")).toEqual({ status: 0, stdout: "token-valid", stderr: "" })
    const previous = readFileSync(cacheFile(), "utf8")
    setDush("expired", 8 * day)
    const failed = await invoke("refresh")
    expect(failed.status).toBe(1)
    expect(failed.stdout).toBe("")
    expect(failed.stderr).toContain("unexpired signed credential pair")
    expect(readFileSync(cacheFile(), "utf8")).toBe(previous)
  })

  test("debug probe waits for both complete lines and isolates its quick and full runs", async () => {
    const signer = join(home, "bin", "ducc")
    env.MAGPIE_DUCC_PATH = signer
    const escapedHeader = JSON.stringify(header("ducc")).replaceAll('"', '\\"')
    writeFileSync(signer, `#!/bin/sh
  printf '%s\n' "$PWD" >> "$TEST_RUNS"
  [ "$1" != --magpie-credential-probe ] || exit 0
printf '%s\n' 'ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:${escapedHeader}' >&2
  printf '%s' '[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to to' >&2
  sleep 0.05
  printf '%s\n' 'ken-full' >&2
  sleep 30
  `, { mode: 0o700 })
    expect(await invoke("token", "ducc")).toEqual({ status: 0, stdout: "token-full", stderr: "" })
    const dirs = signedRuns()
    expect(new Set(dirs).size).toBe(2)
    expect(dirs.every((dir) => !existsSync(dir))).toBe(true)
  })

  test.each(["ducc", "ducx"])("runs %s as lib/probe.mjs does and keeps the header sanitizeHeader keeps", async (source) => {
    const signer = join(home, ...CLIENTS[source].home)
    const record = join(home, "record")
    mkdirSync(dirname(signer), { recursive: true })
    const printed = JSON.stringify({ Source: source, username: "u", repo: "r", branch: "b", extra: "kept", "x-source-auth-timestamp": timestamp() })
    writeFileSync(signer, `#!/bin/sh
{ echo ARGS; printf '%s\\n' "$@"; echo ENV; env; echo END; } >> "${record}"
[ "$1" != ${QUICK[0]} ] || exit 0
printf '%s\\n' 'COMATE_CUSTOM_HEADER: ${printed}' >&2
printf '%s\\n' 'ONEAPI_AUTH_TOKEN: token-${source}' >&2
`, { mode: 0o700 })
    const inherited = ["DUCC_AUTH_TOKEN", "ONEAPI_AUTH_TOKEN", "COMATE_CUSTOM_HEADER", "COMATE_AUTH_TOKEN", "DUCC_SESSION_KEY", "BAIDU_CC_PLATFORM_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CONFIG_DIR"]
    for (const name of inherited) env[name] = "from-parent"
    for (const name of ["MAGPIE_DUCC_PATH", "MAGPIE_DUCX_PATH", "MAGPIE_ONEAPI_HOME"]) delete env[name]
    env.PATH = [join(home, "bin"), "/usr/bin", "/bin"].join(delimiter)
    env.HTTPS_PROXY = "http://proxy"

    const out = await invoke("pair", source)
    expect(out.status).toBe(0)
    expect(JSON.parse(out.stdout)).toEqual({ token: `token-${source}`, header: sanitizeHeader(printed) })
    const runs = readFileSync(record, "utf8").split("ARGS\n").slice(1).map((block) => {
      const [args, rest] = block.split("ENV\n")
      const seen = Object.fromEntries(rest.split("\nEND\n")[0].split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]))
      return { args: args.split("\n").slice(0, -1), seen }
    })
    expect(runs.map((r) => r.args)).toEqual([QUICK, CLIENTS[source].full])
    for (const { seen } of runs) {
      expect(seen).toMatchObject({ ...QUIET, BAIDU_CC_DEBUG: "1" })
      expect(inherited.filter((name) => name in seen)).toEqual([])
    }
  })

  test("honors MAGPIE_ONEAPI_HOME and keeps the last valid header when trailing debug output is malformed", async () => {
    const realHome = mkdtempSync(join(home, "real-home-"))
    const signer = join(realHome, ...CLIENTS.ducc.home)
    mkdirSync(dirname(signer), { recursive: true })
    const raw = JSON.stringify({ source: "ducc", username: "sandboxed", "x-source-auth-timestamp": timestamp() })
    const quoted = JSON.stringify(`comate_custom_header:${raw}`)
    writeFileSync(signer, `#!/bin/sh
printf '%s\\n' 'COMATE_CUSTOM_HEADER = ${quoted}' >&2
printf '%s\\n' 'COMATE_CUSTOM_HEADER: not-json' >&2
printf '%s\\n' 'ONEAPI_AUTH_TOKEN:   tok-sandbox   ' >&2
exit 1
`, { mode: 0o700 })
    env.MAGPIE_ONEAPI_HOME = realHome
    delete env.MAGPIE_DUCC_PATH
    env.PATH = ["/usr/bin", "/bin"].join(delimiter)
    const out = await invoke("pair", "ducc")
    expect(out.status).toBe(0)
    expect(JSON.parse(out.stdout)).toEqual({ token: "tok-sandbox", header: sanitizeHeader(raw) })
  })
})

test("both CLI implementations serialize cold reads of the same cache", async () => {
  setDush("shared")
  const [token, hdr] = await Promise.all([run(runtime, "token"), run(shell, "header")])
  expect([token.status, hdr.status]).toEqual([0, 0])
  expect(token.stdout).toBe("token-shared")
  expect(JSON.parse(hdr.stdout).username).toBe("shared")
  expect(signedRuns()).toHaveLength(1)
})
