import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { issuedAt, sanitizeHeader } from "../lib/header.mjs"
import { withFileLock, writeAtomic } from "../lib/paths.mjs"
import { clientHome, probe, run } from "../lib/probe.mjs"

const usage = "usage: du-env.node <token|header|pair|refresh> [ducc|ducx|dush]"
const validity = 7 * 24 * 3600
const home = clientHome()
const cacheDir = join(home, ".cache", "du-env")
if (process.platform !== "win32") process.umask(0o077)

function signerEnv() {
  const realHome = clientHome()
  const env = { ...process.env, MAGPIE_ONEAPI_HOME: realHome, HOME: realHome, USERPROFILE: realHome }
  for (const name of ["DUCC_AUTH_TOKEN", "ONEAPI_AUTH_TOKEN", "COMATE_CUSTOM_HEADER", "COMATE_AUTH_TOKEN", "DUCC_SESSION_KEY",
    "BAIDU_CC_PLATFORM_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CONFIG_DIR"]) delete env[name]
  return env
}

async function dush(env) {
  const cwd = await mkdtemp(join(tmpdir(), "du-env-dush-"))
  try {
    const options = { cwd, env, timeoutMs: 60_000 }
    let result
    try {
      result = await run("dush", ["bootstrap"], options)
    } catch (error) {
      if (error.code !== "ENOENT") throw error
      const script = join(env.MAGPIE_ONEAPI_HOME, ".comate", ".dush", "plugin", "node_modules", "@baidu", "dush", "bin", "dush.js")
      result = await run(process.execPath, [script, "bootstrap"], options)
    }
    if (!result.timedOut && result.code === 0) {
      try {
        const { modelToken, header } = JSON.parse(result.stdout)
        return { token: modelToken, header: sanitizeHeader(typeof header === "string" ? header : JSON.stringify(header)) }
      } catch {}
    }
    throw new Error("dush bootstrap did not return credentials")
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

function fresh(pair, ttl) {
  if (typeof pair?.token !== "string" || !pair.token || typeof pair.header !== "string") return false
  const signed = issuedAt(pair.header)
  return signed > 0 && Date.now() < signed + ttl * 1000
}

async function credentials(command, source, cache) {
  const ttl = Number(process.env.DU_ENV_HEADER_TTL?.trim() || validity)
  if (!Number.isSafeInteger(ttl) || ttl < 0) throw new Error("DU_ENV_HEADER_TTL must be a non-negative integer")
  if (command !== "refresh") {
    try {
      const cached = JSON.parse(await readFile(cache, "utf8"))
      if (fresh(cached, Math.min(ttl, validity))) return cached
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
    }
  }
  const env = signerEnv()
  const { token, header } = source === "dush" ? await dush(env) : await probe(source, { env, stopOnCredentials: true })
  const pair = { token, header }
  if (!fresh(pair, validity)) throw new Error(`${source} did not return a valid, unexpired signed credential pair`)
  await writeAtomic(cache, JSON.stringify(pair))
  return pair
}

async function main(args) {
  if (args[0] === "--help" || args[0] === "-h") {
    console.log(usage)
    return 0
  }
  const [command, source = "ducc", internal] = args
  if (!["token", "header", "pair", "refresh"].includes(command) || !["ducc", "ducx", "dush"].includes(source) ||
      args.length > 3 || (internal !== undefined && internal !== "--locked")) {
    console.error(usage)
    return 2
  }
  const cache = join(cacheDir, `credentials.${source}.json`)
  const execute = async () => {
    const pair = await credentials(command, source, cache)
    if (command !== "refresh") console.log(command === "pair" ? JSON.stringify(pair) : pair[command])
    return 0
  }

  if (process.platform === "win32") return withFileLock(cache, execute, 130_000)
  if (internal === "--locked") return execute()
  const platforms = { darwin: ["lockf", "-k", "-t", "130"], linux: ["flock", "-x", "-o", "-w", "130"] }
  const locker = platforms[process.platform]
  if (!locker) throw new Error("requires Windows, macOS or Linux")
  const [program, ...options] = locker
  await mkdir(cacheDir, { recursive: true, mode: 0o700 })
  const worker = [process.execPath, fileURLToPath(import.meta.url), command, source, "--locked"]
  const result = spawnSync(program, [...options, `${cache}.lock`, ...worker], { stdio: "inherit" })
  if (result.error) throw new Error(`could not start ${program} (${result.error.code ?? "error"})`)
  return result.status ?? 1
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(`du-env.node: ${error.message}`)
  process.exitCode = 1
}
