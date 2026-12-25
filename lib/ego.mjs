// The 额度查询 cookies taken from ego lite, the browser the user may already be
// signed in to OneAPI with, so no browser of the plugin's need open: `ego-browser
// nodejs` runs a script that reads the browser's cookies over its DevTools
// protocol. It is done once, when no cookies are kept (index.mjs); the panel is
// then asked with them alone. ego lite gives out cookies only with its flag
// ego://flags/#allow-ego-node-cdp-cookie-reads set: without it, this fails.

import { randomUUID } from "node:crypto"
import { readlink } from "node:fs/promises"
import { delimiter, isAbsolute, join } from "node:path"
import { clientHome, run, runnable } from "./probe.mjs"
import { SSO_HOST, oneAPIJar } from "./quota.mjs"

const NAMES = process.platform === "win32" ? ["ego-browser.exe", "ego-browser"] : ["ego-browser"]
export const EGO_MODES = ["running", "launch", "off"]
export const DEFAULT_EGO_MODE = "running"

// parseEgoMode turns plugin options.egoLiteImport into "running" (default:
// import only when ego lite is already open), "launch" (allow ego-browser to
// auto-launch ego lite), or "off" (never use ego lite).
export function parseEgoMode(options, { warn } = {}) {
  const raw = options?.egoLiteImport
  if (raw === undefined || raw === null || raw === "") return DEFAULT_EGO_MODE
  const mode = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (EGO_MODES.includes(mode)) return mode
  warn?.(`ignoring unknown egoLiteImport mode "${raw}"`)
  return DEFAULT_EGO_MODE
}

// findEgo is the ego-browser to run, or "" when there is none:
// $MAGPIE_ONEAPI_EGO when set (one that isn't an executable turns ego lite
// off), else the one on PATH, else where ego lite's onboarding puts it
// (~/.local/bin, which magpie started from the Dock doesn't have on PATH).
export async function findEgo(env = process.env) {
  const raw = (env.MAGPIE_ONEAPI_EGO ?? "").trim()
  if (raw) {
    const path = /^~[\\/]/.test(raw) ? join(clientHome(env), raw.slice(2)) : raw
    return (await runnable(path)) ? path : ""
  }
  for (const dir of [...(env.PATH ?? env.Path ?? "").split(delimiter), join(clientHome(env), ".local", "bin")]) {
    for (const name of NAMES) if (dir && (await runnable(join(dir, name)))) return join(dir, name)
  }
  return ""
}

// the line the script's answer is on: ego-browser prints its own lines after it
const MARK = "@@magpie-oneapi "
// every task space the plugin opens is named this and an id
const SPACE = "magpie oneapi "
// a space left open longer than this was a run killed before its finally
const LEFT_AFTER = 60e3

// script is what ego-browser runs: a task space of its own (its name is new
// each time, so runs at once don't meet), a page on the panel, so the SSO
// re-mints a session that lapsed, the panel's cookies, and the space closed
// again. The spaces a killed run left behind (its finally never ran) are
// closed first. Only the cookies the jar keeps (forPanel in lib/quota.mjs,
// again here so the others never leave ego lite) are printed, of those only
// their name, value, domain and path: ego lite is the user's own browser, its
// cookies of every other site are none of the plugin's, and all of them could
// run past what run() reads.
const script = (origin, host) => `
const host = ${JSON.stringify(host)}, sso = ${JSON.stringify(SSO_HOST)};
const bare = (d) => String(d ?? "").replace(/^\\./, "").toLowerCase();
const under = (h, d) => h === bare(d) || h.endsWith("." + bare(d));
const keep = (c) => under(host, c.domain) || under(sso, c.domain) || (c.name === "UUAP_P_TOKEN" && /(^|\\.)baidu-int\\.com$/.test(bare(c.domain)));
for (const s of await listTaskSpaces()) {
  const at = Number(String(s.name ?? "").split(" ").pop());
  if (String(s.name ?? "").startsWith(${JSON.stringify(SPACE)}) && Date.now() - at > ${LEFT_AFTER} && s.ownership === "agent") {
    try { await (await useTaskSpace(s.name)).finish({ keep: [] }); } catch {}
  }
}
const task = await createTaskSpace(${JSON.stringify(SPACE)} + ${JSON.stringify(randomUUID().slice(0, 8))} + " " + Date.now());
let out;
try {
  const page = task.page("p1");
  const refused = (e) => (/not allowed/i.test(String(e?.message)) ? { refused: true } : { error: String(e?.message ?? e).slice(0, 200) });
  // asked once on the blank page first, for the panel's alone: with its flag off, the panel isn't opened at all
  try {
    await page.cdp("Network.getCookies", { urls: [${JSON.stringify(`${origin}/`)}] });
  } catch (e) {
    out = refused(e);
  }
  if (!out) {
    await page.goto(${JSON.stringify(`${origin}/api/status`)});
    if (new URL(await page.url()).origin !== ${JSON.stringify(origin)}) out = { signedOut: true };
    else {
      try {
        const { cookies } = await page.cdp("Network.getAllCookies");
    out = { cookies: cookies.filter(keep).map(({ name, value, domain, path, secure, expires, hostOnly }) => ({ name, value, domain, path, secure, expires, hostOnly })) };
      } catch (e) {
        out = refused(e);
      }
    }
  }
} finally {
  await task.finish({ keep: [] });
}
console.log(${JSON.stringify(MARK)} + JSON.stringify(out));
`

// findTool is the named executable on PATH, or fallback when present.
async function findTool(name, env, fallback) {
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (dir && (await runnable(join(dir, name)))) return join(dir, name)
  }
  return fallback && (await runnable(fallback)) ? fallback : ""
}

// lockPaths are the Chromium SingletonLock paths ego lite holds while running.
function lockPaths(env, platform) {
  const home = clientHome(env, platform)
  if (platform === "darwin") return [join(home, "Library", "Application Support", "Citro Labs", "ego lite", "SingletonLock")]
  const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config")
  return [join(config, "Citro Labs", "ego lite", "SingletonLock"), join(config, "ego-lite", "SingletonLock")]
}

const EGO_COMM = {
  darwin: /(?:^|\/)ego lite$/,
  posix: /(?:^|\/)ego(?:[\s-]lite)?$/i,
}

// isEgoProcess verifies a SingletonLock PID is alive and still ego lite
// (not a stale lock or a reused PID after a crash).
async function isEgoProcess(pid, env, platform, signal) {
  try {
    process.kill(pid, 0)
  } catch (e) {
    if (e?.code !== "EPERM") return false
  }
  const ps = await findTool("ps", env, "/bin/ps")
  if (!ps) return false
  try {
    const r = await run(ps, ["-ww", "-o", "comm=", "-p", String(pid)], { env, timeoutMs: 2_000, signal })
    signal?.throwIfAborted()
    if (r.timedOut || r.code !== 0) return false
    return (platform === "darwin" ? EGO_COMM.darwin : EGO_COMM.posix).test(r.stdout.trim())
  } catch (e) {
    if (signal?.aborted) throw e
    return false
  }
}

// egoRunning is whether ego lite is already running for this user. Running
// ego-browser while ego lite is closed auto-launches the app via
// --startup-ego-browser-service, so egoCookies checks this first.
export async function egoRunning(env = process.env, { platform = process.platform, signal } = {}) {
  signal?.throwIfAborted()
  if (platform === "win32") {
    const tasklist = join(env.SystemRoot || env.SYSTEMROOT || "C:\\Windows", "System32", "tasklist.exe")
    try {
      const r = await run(tasklist, ["/FI", "IMAGENAME eq ego.exe", "/FO", "CSV", "/NH"], { env, timeoutMs: 2_000, signal })
      signal?.throwIfAborted()
      return !r.timedOut && r.code === 0 && /^"ego\.exe",/im.test(r.stdout)
    } catch (e) {
      if (signal?.aborted) throw e
      return false
    }
  }
  for (const lock of lockPaths(env, platform)) {
    let target
    try {
      target = await readlink(lock)
    } catch {
      continue
    }
    const pid = Number(/-(\d+)$/.exec(target)?.[1])
    if (!Number.isInteger(pid) || pid <= 0) continue
    if (await isEgoProcess(pid, env, platform, signal)) return true
  }
  return false
}

// egoCookies is the 额度查询 cookies as ego lite holds them for the panel at
// base (its URL, a path after the host or not), in the jar's shape. It throws,
// saying why, when ego lite can't give them: no ego-browser, ego lite not
// running, its cookie flag off, or not signed in to OneAPI. ego-browser runs
// with MAGPIE_ONEAPI_HOME as its HOME, as the clients do, to find ego lite.
export async function egoCookies(base, { env = process.env, signal, timeoutMs = 15_000, mode = DEFAULT_EGO_MODE, isRunning = egoRunning } = {}) {
  signal?.throwIfAborted()
  if (mode === "off") throw new Error("ego lite import is disabled")
  const bin = await findEgo(env)
  if (!bin) throw new Error("ego-browser not found")
  if (mode !== "launch" && !(await isRunning(env, { signal }))) throw new Error("ego lite is not running")
  const { origin, hostname } = new URL(base)
  const home = env.MAGPIE_ONEAPI_HOME?.trim()
  const r = await run(bin, ["nodejs", "-e", script(origin, hostname)], { env: { ...env, ...(home ? { HOME: home, USERPROFILE: home } : {}) }, timeoutMs, signal })
  // it prints what the script logs on stderr, not stdout
  const line = r.output.split("\n").find((l) => l.startsWith(MARK))
  let out
  try {
    out = line && JSON.parse(line.slice(MARK.length))
  } catch {}
  if (!out) throw new Error(r.timedOut ? "ego-browser timed out" : `ego-browser failed (exit ${r.code})`)
  if (out.signedOut) throw new Error("ego lite is not signed in to OneAPI")
  if (out.refused) throw new Error("ego lite does not give out cookies; enable ego://flags/#allow-ego-node-cdp-cookie-reads and relaunch it")
  if (out.error) throw new Error(`ego-browser: ${out.error}`)
  const jar = oneAPIJar(Array.isArray(out.cookies) ? out.cookies : [], hostname)
  if (!jar) throw new Error("ego lite is not signed in to OneAPI")
  return jar
}
