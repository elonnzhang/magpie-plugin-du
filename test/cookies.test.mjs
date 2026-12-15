import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cookieFile, readCookies, writeCookies } from "../lib/cookies.mjs"

let dir
let env
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oneapi-cookies-test-"))
  env = { MAGPIE_ONEAPI_DATA_DIR: join(dir, "data") }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const jar = [{ name: "session", value: "s", domain: "oneapi.baidu-int.com", path: "/" }]

describe("the cookies kept", () => {
  test("are whole, private, and none when there are none", async () => {
    expect(await readCookies(env)).toBeNull()
    await writeCookies(jar, env)
    expect(await readCookies(env)).toEqual(jar)
    expect(statSync(cookieFile(env)).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, "data")).mode & 0o777).toBe(0o700)
    await writeCookies([], env)
    expect(await readCookies(env)).toBeNull()
    writeFileSync(cookieFile(env), "not json")
    expect(await readCookies(env)).toBeNull()
    const tilde = { HOME: dir, MAGPIE_ONEAPI_DATA_DIR: "~/tilde-data" }
    await writeCookies(jar, tilde)
    expect(cookieFile(tilde)).toBe(join(dir, "tilde-data", "quota-cookies.json"))
    expect(await readCookies(tilde)).toEqual(jar)
  })
})
