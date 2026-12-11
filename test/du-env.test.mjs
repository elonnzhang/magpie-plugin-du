import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../scripts/du-env", import.meta.url))
const runtime = [process.execPath, fileURLToPath(new URL("../lib/du-env.mjs", import.meta.url))]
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
})

test("both CLI implementations serialize cold reads of the same cache", async () => {
  setDush("shared")
  const [token, hdr] = await Promise.all([run(runtime, "token"), run(shell, "header")])
  expect([token.status, hdr.status]).toEqual([0, 0])
  expect(token.stdout).toBe("token-shared")
  expect(JSON.parse(hdr.stdout).username).toBe("shared")
  expect(signedRuns()).toHaveLength(1)
})
