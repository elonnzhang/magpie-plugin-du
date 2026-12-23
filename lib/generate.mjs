// Getting the token and comate_custom_header from scripts/du-generate-auth,
// which asks the BCC auth server for them with the login ducc, ducx and dush
// keep under ~/.comate/login-user, so no client has to run (lib/probe.mjs runs
// one). As there, nothing the script prints leaves this file but the two
// values: errors say what went wrong, never what it was given.

import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { issuedAt, sanitizeHeader } from "./header.mjs"
import { clientHome, QUIET, run } from "./probe.mjs"

// GENERATED are the sources signed this way, each the agent it signs as. The
// header's own source is the agent, so the gateway bills as ducc, ducx, dush or dupi.
export const GENERATED = {
  "generate-ducc": "ducc",
  "generate-ducx": "ducx",
  "generate-dush": "dush",
  "generate-dupi": "dupi",
}

const BUNDLED = fileURLToPath(new URL("../scripts/du-generate-auth", import.meta.url))
const BUNDLED_NODE = fileURLToPath(new URL("../scripts/du-generate-auth.mjs", import.meta.url))

// findScript is the script to run: $MAGPIE_GENERATE_AUTH_PATH (~/ taken), else
// the one in this plugin's scripts folder.
export function findScript(env = process.env) {
  const path = (env.MAGPIE_GENERATE_AUTH_PATH ?? "").trim()
  return /^~[\\/]/.test(path) ? join(clientHome(env), path.slice(2)) : path || (process.platform === "win32" ? BUNDLED_NODE : BUNDLED)
}

// generate asks for a new token and header as source's agent and gives
// { source, token, header, issued }, as probe does. The script runs in an
// empty folder, so the repository magpie was started from is none of its
// business. It throws why not.
export async function generate(source, { env = process.env, timeoutMs = 60_000 } = {}) {
  const agent = GENERATED[source]
  if (!agent) throw new Error(`choose one of ${Object.keys(GENERATED).join(", ")}`)
  const path = findScript(env)
  const runtime = /\.mjs$/i.test(path) ? process.execPath : "bash"
  if (!existsSync(path)) throw new Error(`du-generate-auth not found at ${path}; set MAGPIE_GENERATE_AUTH_PATH`)
  const home = env.MAGPIE_ONEAPI_HOME?.trim()
  const dir = await mkdtemp(join(tmpdir(), "magpie-oneapi-"))
  try {
    let r
    try {
      r = await run(runtime, [path, "json", agent], { cwd: dir, env: { ...env, ...QUIET, ...(home ? { HOME: home, USERPROFILE: home } : {}) }, timeoutMs })
    } catch (e) {
      throw new Error(`${source}: ${runtime === "bash" ? "bash" : "JavaScript runtime"} could not be started (${e?.code ?? "error"})`)
    }
    if (r.timedOut) throw new Error(`${source} did not finish in ${Math.round(timeoutMs / 1000)}s`)
    if (r.code !== 0) {
      // the script's own diagnostics (no login, the auth server's code, a 426
      // asking for DU_VERSION) are what it says went wrong; nothing else is kept
      const why = /^du-generate-auth: (.{1,300})$/m.exec(r.stderr)?.[1]
      throw new Error(why ? `${source}: ${why}` : `${source}: du-generate-auth failed (exit ${r.code})`)
    }
    let out
    try {
      out = JSON.parse(r.stdout.trim().split("\n").at(-1))
    } catch {}
    const header = sanitizeHeader(out?.header)
    const token = typeof out?.modelToken === "string" ? out.modelToken : ""
    if (!header || !token) throw new Error(`${source}: du-generate-auth did not return a token and a header`)
    return { source, token, header, issued: issuedAt(header) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
