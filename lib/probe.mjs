// Running ducc or ducx once to read the token and comate_custom_header it
// starts its agent with, as du-magpie's probeBaiduOneAPICredentials does.
// Nothing the client prints leaves this file but the two values: errors
// say what is missing, never the output.

import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { access, mkdtemp, rm, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { issuedAt, parseHeader, parseToken } from "./header.mjs"

export const CLIENTS = {
  ducc: {
    env: "MAGPIE_DUCC_PATH",
    home: [".comate", "baidu-cc", "bin", "ducc"],
    full: ["--model", "DeepSeek-V4.1-Flash", "-p", "say OK"],
  },
  ducx: {
    env: "MAGPIE_DUCX_PATH",
    home: [".comate", ".baidu-cx", "baidu-cx", "bin", "ducx"],
    full: ["exec", "say OK"],
  },
}

// QUICK is an option neither client's agent has. The launcher prints the
// token and header as it starts the agent, which refuses the option and
// exits: no model is called, in about a second (tried 2026-10-11 on ducc
// 2.1.258.3 and ducx 10.162.0.1). A launcher that stops printing them
// before the agent runs gets the client's full run (du-magpie's), which
// asks the model once.
export const QUICK = ["--magpie-credential-probe"]

// the client's own update would replace its binary in the middle of a
// probe; proxies are its own business (ducc's launcher drops them), not
// the host's to add (its auth servers are on the intranet)
export const QUIET = {
  DISABLE_BAIDU_CLAUDE_UPDATE: "1",
  DISABLE_BAIDU_CODEX_UPDATE: "1",
  DISABLE_DUCX_CLI_UPDATE: "1",
  HTTPS_PROXY: "",
  HTTP_PROXY: "",
  ALL_PROXY: "",
  https_proxy: "",
  http_proxy: "",
  all_proxy: "",
}

const MAX_OUTPUT = 1 << 20

// clientHome is the HOME the client runs with: MAGPIE_ONEAPI_HOME, for a
// magpie run under a HOME of its own (a sandbox), else the user's.
export function clientHome(env = process.env, platform = process.platform) {
  return env.MAGPIE_ONEAPI_HOME?.trim() || (platform === "win32" && env.USERPROFILE) || env.HOME || env.USERPROFILE || homedir()
}

// runnable is whether path is a file this user may execute.
export async function runnable(path) {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

// findClient is the client's executable: $MAGPIE_DUCC_PATH or
// $MAGPIE_DUCX_PATH (~/ and a bare name on PATH taken), else the one on
// PATH, else where Comate installs it.
export async function findClient(source, env = process.env, platform = process.platform) {
  const c = CLIENTS[source]
  if (!c) throw new Error("choose ducc or ducx")
  const home = clientHome(env, platform)
  const windows = platform === "win32"
  const named = (env[c.env] ?? "").trim()
  const name = /^~[\\/]/.test(named) ? join(home, named.slice(2)) : named || source
  const path = env.PATH ?? env.Path ?? ""
  const paths = /[\\/]/.test(name) ? [name] : path.split(windows ? ";" : delimiter).filter(Boolean).map((dir) => join(dir.replace(/^"|"$/g, ""), name))
  if (!named) paths.push(join(home, ...c.home))
  for (const candidate of paths) {
    const executable = windows && !/\.exe$/i.test(candidate) ? `${candidate}.exe` : candidate
    if (await runnable(executable)) return executable
  }
  throw new Error(`${source} executable not found or not executable; install it or set ${c.env}`)
}

export function stopProcessTree(child) {
  if (!child.pid) return
  if (process.platform !== "win32") {
    try { process.kill(-child.pid, "SIGKILL") } catch {}
    return
  }
  if (child.exitCode !== null || child.signalCode !== null) return
  const fallback = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  }
  const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe")
  try {
    const stop = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 2500 })
    stop.once("error", fallback)
    stop.once("exit", (code) => { if (code !== 0) fallback() })
  } catch {
    fallback()
  }
}

// run starts the client in its own process group and gives what it printed
// (stdout and stderr, apart and together) and how it ended. The group goes when
// it ends or its time is up: the agent it started, and anything that kept its
// output open, with it.
export function run(path, args, { cwd, env, timeoutMs, stopWhen, signal }) {
  return new Promise((resolve, reject) => {
    const group = process.platform !== "win32"
    let child
    try {
      child = spawn(path, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: group, windowsHide: true })
    } catch (e) {
      reject(e)
      return
    }
    const out = []
    const err = []
    let size = 0
    let stopped = false
    const completeLines = (chunks) => {
      const text = Buffer.concat(chunks).toString("utf8")
      return text.slice(0, text.lastIndexOf("\n") + 1)
    }
    const take = (list) => (b) => {
      if (size >= MAX_OUTPUT) return
      const chunk = b.length > MAX_OUTPUT - size ? b.subarray(0, MAX_OUTPUT - size) : b
      list.push(chunk)
      size += chunk.length
      if (stopWhen && !stopped && chunk.includes(10) && stopWhen(`${completeLines(out)}\n${completeLines(err)}`)) {
        stopped = true
        kill()
      }
    }
    child.stdout.on("data", take(out))
    child.stderr.on("data", take(err))
    const kill = () => stopProcessTree(child)
    let timedOut = false
    let code = null
    let linger
    let done = false
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    // a caller that gives up ends it as its time running out would
    const onAbort = () => {
      timedOut = true
      kill()
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    if (signal?.aborted) onAbort()
    const finish = () => {
      if (done) return
      done = true
      signal?.removeEventListener("abort", onAbort)
      clearTimeout(timer)
      clearTimeout(linger)
      kill()
      const stdout = Buffer.concat(out).toString("utf8")
      const stderr = Buffer.concat(err).toString("utf8")
      resolve({ output: `${stdout}\n${stderr}`, stdout, stderr, code, timedOut })
    }
    // as Go's WaitDelay: output a straggler keeps open is waited on a second
    child.on("exit", (c) => {
      code = c
      linger = setTimeout(finish, 1000)
    })
    child.on("close", finish)
    child.on("error", (e) => {
      if (done) return
      done = true
      signal?.removeEventListener("abort", onAbort)
      clearTimeout(timer)
      clearTimeout(linger)
      reject(e)
    })
  })
}

// probe runs the client in an empty folder (its agent never sees the
// repository magpie was started from) with BAIDU_CC_DEBUG=1 and gives
// { source, token, header, issued }.
export async function probe(source, { env = process.env, timeoutMs = 60_000, stopOnCredentials = false } = {}) {
  const path = await findClient(source, env)
  const home = env.MAGPIE_ONEAPI_HOME?.trim()
  const childEnv = { ...env, ...QUIET, BAIDU_CC_DEBUG: "1", ...(home ? { HOME: home, USERPROFILE: home } : {}) }
  const stopWhen = stopOnCredentials ? (output) => parseToken(output) && parseHeader(output) : undefined
  let why = ""
  for (const args of [QUICK, CLIENTS[source].full]) {
    const dir = await mkdtemp(join(tmpdir(), "magpie-oneapi-"))
    try {
      let r
      try {
        r = await run(path, args, { cwd: dir, env: childEnv, timeoutMs, stopWhen })
      } catch (e) {
        throw new Error(`${source} could not be started (${e?.code ?? "error"})`)
      }
      if (r.timedOut) throw new Error(`${source} did not finish in ${Math.round(timeoutMs / 1000)}s`)
      const header = parseHeader(r.output)
      const token = parseToken(r.output)
      if (header && token) return { source, token, header, issued: issuedAt(header) }
      why = header
        ? `${source} did not return its API token; sign in to ${source} and retry`
        : `${source} did not return COMATE_CUSTOM_HEADER; sign in to ${source} and retry`
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  throw new Error(why)
}
