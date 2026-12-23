// Where the plugin keeps what it writes, and how it writes it: magpie's config
// folder, the plugin's own data folder in it, and a file replaced whole.

import { mkdir, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

// configDir is magpie's own config directory.
export function configDir(env = process.env, platform = process.platform) {
  const home = platform === "win32" ? env.USERPROFILE : env.HOME
  const base = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home && isAbsolute(home) ? home : homedir(), ".config")
  return join(base, "magpie")
}

export function dataDir(env = process.env) {
  const named = (env.MAGPIE_ONEAPI_DATA_DIR ?? "").trim()
  if (/^~[\\/]/.test(named)) return join((process.platform === "win32" && env.USERPROFILE) || env.HOME || homedir(), named.slice(2))
  return named || join(configDir(env), "plugin", "baidu-oneapi")
}

export async function withFileLock(file, update, timeoutMs = 5000) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const held = `${file}.lock.held`
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await mkdir(held, { mode: 0o700 })
      break
    } catch (error) {
      if (error.code !== "EEXIST" || Date.now() >= deadline) throw error
      const info = await stat(held).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 180_000) await rmdir(held).catch(() => {})
      await sleep(10 + Math.random() * 30)
    }
  }
  try {
    return await update()
  } finally {
    await rmdir(held)
  }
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
