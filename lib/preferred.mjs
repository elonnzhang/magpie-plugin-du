// magpie marks one account of a plugin as the preferred one (首选) in its
// logins.json: an entry of the plugin ("plugin:<id>") with first: true, its
// user the account's name. The quota is the user's, the same on every account,
// so the plugin shows it on that account only.

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { configDir } from "./paths.mjs"

// isPreferred is whether the account named accountId is the one magpie marks
// preferred for the plugin. With no mark to go by (no such file, none of the
// plugin's accounts marked) it is every account's, so the quota is shown
// rather than left out.
export async function isPreferred(plugin, accountId, env = process.env) {
  try {
    const logins = JSON.parse(await readFile(join(configDir(env), "logins.json"), "utf8"))
    const first = logins.find((l) => l?.agent === `plugin:${plugin}` && l.first === true)
    return first ? first.user === accountId : true
  } catch {
    return true
  }
}
