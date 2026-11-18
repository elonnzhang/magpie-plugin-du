import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isPreferred } from "../lib/preferred.mjs"

let dir
let env
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oneapi-preferred-test-"))
  env = { XDG_CONFIG_HOME: dir }
  mkdirSync(join(dir, "magpie"))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const logins = (rows) => writeFileSync(join(dir, "magpie", "logins.json"), typeof rows === "string" ? rows : JSON.stringify(rows))
const row = (agent, user, first) => ({ agent, user, ...(first ? { first: true } : {}) })

describe("isPreferred", () => {
  test("is the account of the plugin that magpie marks first, and no other", async () => {
    logins([row("plugin:baidu-oneapi", "u - ducc", true), row("plugin:baidu-oneapi", "u - ducx"), row("plugin:other", "u - ducx", true)])
    expect(await isPreferred("baidu-oneapi", "u - ducc", env)).toBe(true)
    expect(await isPreferred("baidu-oneapi", "u - ducx", env)).toBe(false)
    logins([row("plugin:baidu-oneapi", "u - ducc"), row("plugin:baidu-oneapi", "u - ducx", true)])
    expect(await isPreferred("baidu-oneapi", "u - ducc", env)).toBe(false)
    expect(await isPreferred("baidu-oneapi", "u - ducx", env)).toBe(true)
  })

  test("is every account's when there is nothing to go by: no file, a file that can't be read, none marked", async () => {
    expect(await isPreferred("baidu-oneapi", "u - ducc", env)).toBe(true)
    logins("not json")
    expect(await isPreferred("baidu-oneapi", "u - ducc", env)).toBe(true)
    logins([row("plugin:baidu-oneapi", "u - ducc"), row("plugin:other", "x", true)])
    expect(await isPreferred("baidu-oneapi", "u - ducx", env)).toBe(true)
  })
})
