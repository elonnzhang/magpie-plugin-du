// The quota cookies are the user's, not one account's: every account of the
// plugin (one a source) asks the same panel, and the hourly log pull reads them
// too. So they are kept here, in the plugin's own data folder, whichever
// account signed in to 额度查询 or had the SSO re-mint them last, and each
// account reads them from here.

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { dataDir, withFileLock, writeAtomic } from "./paths.mjs"

export const cookieFile = (env = process.env) => join(dataDir(env), "quota-cookies.json")

// readCookies is the cookies kept, or null when there are none.
export async function readCookies(env = process.env) {
  try {
    const jar = JSON.parse(await readFile(cookieFile(env), "utf8"))
    return Array.isArray(jar) && jar.length ? jar : null
  } catch {
    return null
  }
}

// writeCookies keeps jar (0600, in a folder of 0700), whole, replacing what was there.
export async function writeCookies(jar, env = process.env, expected) {
  const file = cookieFile(env)
  return withFileLock(file, async () => {
    if (expected !== undefined && JSON.stringify(await readCookies(env)) !== JSON.stringify(expected)) return false
    await writeAtomic(file, JSON.stringify(jar))
    return true
  })
}
