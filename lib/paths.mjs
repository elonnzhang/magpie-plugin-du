// Where the plugin keeps what it writes, and how it writes it: magpie's config
// folder, the plugin's own data folder in it, and a file replaced whole.

import { rename, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

// configDir is magpie's own config directory.
export function configDir(env = process.env) {
  const base = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(homedir(), ".config")
  return join(base, "magpie")
}

// dataDir is where the plugin keeps what it writes: the quota cookies, and the
// records (records/) and pulled logs (logs/).
export function dataDir(env = process.env) {
  const named = (env.MAGPIE_ONEAPI_DATA_DIR ?? "").trim()
  if (named.startsWith("~/")) return join(env.HOME || homedir(), named.slice(2))
  return named || join(configDir(env), "plugin", "baidu-oneapi")
}

// writeAtomic replaces a file whole: written under a name of its own (several
// magpie processes may write the same file at once), then renamed over it.
export async function writeAtomic(file, text, mode = 0o600) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await writeFile(tmp, text, { mode })
    await rename(tmp, file)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}
