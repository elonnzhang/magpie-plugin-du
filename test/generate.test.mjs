import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findScript, generate, GENERATED } from "../lib/generate.mjs"

const dirs = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "oneapi-generate-test-"))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const output = (agent, extra = {}) =>
  JSON.stringify({
    username: "u",
    modelToken: `token-${agent}`,
    sessionKey: "k",
    header: JSON.stringify({
      agentId: `${agent}:user:u`,
      username: "u",
      repo: "private",
      source: agent,
      sourceVersion: "2.1.76",
      commitId: "c",
      branch: "b",
      os: "darwin",
      "x-source-auth-version": "v2",
      "x-source-auth-timestamp": "2026-11-18T10:26Z",
      "x-source-auth-signature": "sig",
    }),
    ...extra,
  })

// script writes a fake du-generate-auth that logs what it was run with (its
// arguments, folder and the env the test names) to <path>.log, then does body
function script(body, dir = temp()) {
  const path = join(dir, "du-generate-auth")
  writeFileSync(path, `#!/bin/bash\necho "$* | $PWD | $HOME | proxy=$HTTPS_PROXY" >> "${path}.log"\n${body}\n`)
  return path
}
const ran = (path) => (existsSync(`${path}.log`) ? readFileSync(`${path}.log`, "utf8").trim().split("\n") : [])
const withScript = (path, extra = {}) => ({ PATH: process.env.PATH, HOME: temp(), MAGPIE_GENERATE_AUTH_PATH: path, ...extra })

describe("generate", () => {
  test("each source signs as its agent: the token and the header, local fields emptied", async () => {
    for (const [source, agent] of Object.entries(GENERATED)) {
      const path = script(`printf '%s\\n' '${output(agent)}'`)
      const got = await generate(source, { env: withScript(path) })
      expect(got).toMatchObject({ source, token: `token-${agent}`, issued: Date.parse("2026-11-18T10:26Z") })
      expect(JSON.parse(got.header)).toMatchObject({ source: agent, username: "u", repo: "", commitId: "", branch: "", sourceVersion: "2.1.76", "x-source-auth-signature": "sig" })
      expect(ran(path)[0]).toStartWith(`json ${agent} |`)
    }
  })

  test("runs in an empty folder of its own, with the client's HOME and no proxy", async () => {
    const path = script("printf '%s\\n' '" + output("ducc") + "'")
    const home = temp()
    await generate("generate-ducc", { env: withScript(path, { MAGPIE_ONEAPI_HOME: home, HTTPS_PROXY: "http://proxy:1" }) })
    const [args, cwd, h, proxy] = ran(path)[0].split(" | ")
    expect(args).toBe("json ducc")
    expect(cwd).toContain("magpie-oneapi-")
    expect(existsSync(cwd)).toBe(false) // thrown away after
    expect(h).toBe(home)
    expect(proxy).toBe("proxy=")
  })

  test("is run under bash, so the script needs no execute bit", async () => {
    const path = script(`printf '%s\\n' '${output("ducx")}'`)
    chmodSync(path, 0o600)
    expect((await generate("generate-ducx", { env: withScript(path) })).token).toBe("token-ducx")
  })

  test("the script is $MAGPIE_GENERATE_AUTH_PATH (~/ taken), else the one bundled", () => {
    const e = { HOME: "/home/u" }
    expect(findScript(e)).toMatch(/scripts\/du-generate-auth$/)
    expect(findScript({ ...e, MAGPIE_GENERATE_AUTH_PATH: "~/bin/gen" })).toBe("/home/u/bin/gen")
    expect(findScript({ ...e, MAGPIE_GENERATE_AUTH_PATH: "/opt/gen" })).toBe("/opt/gen")
    expect(existsSync(findScript(e))).toBe(true)
  })

  test("says what is missing, and never what the script printed", async () => {
    const e = withScript(join(temp(), "nope"))
    await expect(generate("generate-ducc", { env: e })).rejects.toThrow("MAGPIE_GENERATE_AUTH_PATH")
    await expect(generate("ducc", { env: e })).rejects.toThrow("choose one of generate-ducc")

    const secret = "SECRET-TOKEN-VALUE"
    const noisy = script(`echo "${secret}" >&2; echo "${secret}"; exit 1`)
    const err = await generate("generate-ducc", { env: withScript(noisy) }).catch((x) => x)
    expect(err.message).toBe("generate-ducc: du-generate-auth failed (exit 1)")
    expect(err.message).not.toContain(secret)

    const garbled = script(`echo "${secret}"`)
    const bad = await generate("generate-ducc", { env: withScript(garbled) }).catch((x) => x)
    expect(bad.message).toBe("generate-ducc: du-generate-auth did not return a token and a header")
  })

  test("gives the script's own diagnostic when it fails", async () => {
    const path = script(`echo 'du-generate-auth: no login token under /h/.comate/login-user' >&2; exit 1`)
    await expect(generate("generate-dush", { env: withScript(path) })).rejects.toThrow("generate-dush: no login token under /h/.comate/login-user")
  })

  test("a reply without a token or with a header that isn't one is a failure", async () => {
    const noToken = script(`printf '%s\\n' '${output("ducc", { modelToken: "" })}'`)
    await expect(generate("generate-ducc", { env: withScript(noToken) })).rejects.toThrow("did not return a token and a header")
    const noHeader = script(`printf '%s\\n' '${output("ducc", { header: "not json" })}'`)
    await expect(generate("generate-ducc", { env: withScript(noHeader) })).rejects.toThrow("did not return a token and a header")
  })

  test("is stopped when it takes too long", async () => {
    const path = script("sleep 5")
    const t = Date.now()
    await expect(generate("generate-ducc", { env: withScript(path), timeoutMs: 300 })).rejects.toThrow("did not finish")
    expect(Date.now() - t).toBeLessThan(3000)
  })
})
