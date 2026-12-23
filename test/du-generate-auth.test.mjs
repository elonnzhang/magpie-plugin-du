import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { generate } from "../lib/generate.mjs"

// the real script, against a local server that answers as the auth server does
const SCRIPT = fileURLToPath(new URL("../scripts/du-generate-auth", import.meta.url))
const NODE_SCRIPT = fileURLToPath(new URL("../scripts/du-generate-auth.mjs", import.meta.url))
const have = Bun.which("curl") && Bun.which("jq")
const it = have ? test : test.skip

const seen = []
let reply
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url)
    seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), client: req.headers.get("x-auth-client-token"), key: req.headers.get("x-api-key") })
    if (reply) return reply(url)
    if (url.pathname === "/api/rest/v1/jwt/model") return Response.json({ code: 200, userName: "u", modelToken: "mt-1" })
    if (url.pathname.startsWith("/api/rest/v1/source-auth/")) return Response.json({ data: { "x-source-auth-version": "v2", timestamp: "2026-11-18T10:26Z", signature: "sig", sessionKey: "sk" } })
    return new Response("no", { status: 404 })
  },
})
afterAll(() => server.stop(true))
const URL_OF = () => `http://127.0.0.1:${server.port}`

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oneapi-generate-script-test-"))
  mkdirSync(join(dir, "home", ".comate", "login-user"), { recursive: true })
  writeFileSync(join(dir, "home", ".comate", "login-user", "alice"), "Bearer-jwt-abc\n")
  seen.length = 0
  reply = undefined
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const envFile = (text, name = "env") => {
  const path = join(dir, name)
  writeFileSync(path, text)
  return path
}
const good = () => `AUTH_PROD=${URL_OF()}\nCLIENT_TOKEN_PROD=ct-prod\nAUTH_TEST=${URL_OF()}\nCLIENT_TOKEN_TEST=ct-test\n`
// run gives the script's { status, stdout, stderr }, from an empty folder with an
// environment of its own. It is async: the server answering it runs in this process.
async function run(args, env = {}, script = SCRIPT) {
  const cwd = join(dir, "work")
  mkdirSync(cwd, { recursive: true })
  const program = script === NODE_SCRIPT ? "node" : "bash"
  const p = Bun.spawn([program, script, ...args], { cwd, env: { PATH: process.env.PATH, HOME: join(dir, "home"), USERPROFILE: join(dir, "home"), ...env }, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { status, stdout, stderr }
}

describe("du-generate-auth reads its addresses and tokens from .env", () => {
  test("Node script selects a single login, handles spaces and requires an explicit choice for multiple users", async () => {
    const config = { DU_ENV_FILE: envFile(good()) }
    const home = join(dir, "home")
    const first = await run(["json", "ducx"], config, NODE_SCRIPT)
    expect(first.status).toBe(0)
    expect(JSON.parse(JSON.parse(first.stdout).header).source).toBe("ducx")
    expect(seen).toHaveLength(2)
    writeFileSync(join(home, ".comate", "login-user", "second user"), "fixture")
    const ambiguous = await run(["json"], config, NODE_SCRIPT)
    expect(ambiguous.status).toBe(1)
    expect(ambiguous.stderr).toContain("multiple accounts")
    expect(seen).toHaveLength(2)
    const signed = await generate("generate-ducc", { env: { ...config, MAGPIE_GENERATE_AUTH_PATH: NODE_SCRIPT, MAGPIE_ONEAPI_HOME: home, BAIDU_CC_USERNAME: "second user" } })
    expect(signed.source).toBe("generate-ducc")
    expect(seen[2].query.accessToken === "fixture").toBe(true)
  })

  test("Node script rejects redirect responses before forwarding any credentials", async () => {
    reply = () => Response.redirect(`${URL_OF()}/unexpected`, 302)
    const result = await run(["json"], { DU_ENV_FILE: envFile(good()) }, NODE_SCRIPT)
    expect(result.status).toBe(1)
    expect(seen).toHaveLength(1)
    expect(result.stderr).not.toContain("accessToken")
  })

  it("DU_ENV_FILE names the file: the server, the client token, and the login under $HOME", async () => {
    const r = await run(["json", "ducx"], { DU_ENV_FILE: envFile(`${good()}LOGIN_DIR=$HOME/.comate/login-user\n`) })
    expect(r.stderr).toBe("")
    const out = JSON.parse(r.stdout)
    expect(out).toMatchObject({ username: "u", modelToken: "mt-1", sessionKey: "sk" })
    expect(JSON.parse(out.header)).toMatchObject({ source: "ducx", username: "u", "x-source-auth-signature": "sig" })
    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ path: "/api/rest/v1/jwt/model", client: "ct-prod", query: { accessToken: "Bearer-jwt-abc", agent: "ducx" } })
    expect(seen[1]).toMatchObject({ method: "POST", path: "/api/rest/v1/source-auth/ducx/generate", client: "ct-prod", key: "mt-1" })
  })

  it("signs as dupi, at 11.7.0 unless DU_VERSION says otherwise", async () => {
    const r = await run(["json", "dupi"], { DU_ENV_FILE: envFile(good()) })
    expect(r).toMatchObject({ status: 0, stderr: "" })
    expect(JSON.parse(JSON.parse(r.stdout).header)).toMatchObject({ source: "dupi", sourceVersion: "11.7.0", agentId: "dupi:user:u" })
    expect(seen[0]).toMatchObject({ path: "/api/rest/v1/jwt/model", query: { agent: "dupi", version: "11.7.0" } })
    expect(seen[1]).toMatchObject({ method: "POST", path: "/api/rest/v1/source-auth/dupi/generate" })
    const pinned = await run(["header", "dupi"], { DU_ENV_FILE: envFile(good()), DU_VERSION: "1.7.0" })
    expect(JSON.parse(pinned.stdout)).toMatchObject({ source: "dupi", sourceVersion: "1.7.0" })
  })

  it("is the .env one folder above the script when DU_ENV_FILE is not set", async () => {
    mkdirSync(join(dir, "plugin", "scripts"), { recursive: true })
    copyFileSync(SCRIPT, join(dir, "plugin", "scripts", "du-generate-auth"))
    writeFileSync(join(dir, "plugin", ".env"), good())
    expect(await run(["token"], {}, join(dir, "plugin", "scripts", "du-generate-auth"))).toMatchObject({ status: 0, stdout: "mt-1\n" })
  })

  it("BAIDU_CC_SERVER_ENV=test takes the test pair", async () => {
    await run(["token"], { DU_ENV_FILE: envFile(good()), BAIDU_CC_SERVER_ENV: "test" })
    expect(seen[0].client).toBe("ct-test")
  })

  it("a variable already in the environment wins over the file", async () => {
    const file = envFile("AUTH_PROD=http://127.0.0.1:1\nCLIENT_TOKEN_PROD=from-file\n")
    expect(await run(["token"], { DU_ENV_FILE: file, AUTH_PROD: URL_OF(), CLIENT_TOKEN_PROD: "from-env" })).toMatchObject({ status: 0, stdout: "mt-1\n" })
    expect(seen[0].client).toBe("from-env")
  })

  it("reads KEY=VALUE only, quoted or with CRLF, ignores other names and never runs the file", async () => {
    const pwned = join(dir, "pwned")
    const file = envFile(`# a comment\r\n\r\nexport AUTH_PROD="${URL_OF()}"\r\nCLIENT_TOKEN_PROD='ct-quoted'\r\nPATH=/nonexistent\r\nOTHER=$(touch ${pwned})\r\nnot a pair\r\n`)
    expect(await run(["token"], { DU_ENV_FILE: file })).toMatchObject({ status: 0, stdout: "mt-1\n" })
    expect(seen[0].client).toBe("ct-quoted")
    expect(existsSync(pwned)).toBe(false)
  })

  it("keeps the login token, the client token and the model token out of curl's arguments", async () => {
    const bin = join(dir, "bin")
    const args = join(dir, "curl-args")
    mkdirSync(bin)
    writeFileSync(join(bin, "curl"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${args}"\nexec "${Bun.which("curl")}" "$@"\n`, { mode: 0o700 })
    writeFileSync(join(bin, "jq"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${args}"\nexec "${Bun.which("jq")}" "$@"\n`, { mode: 0o700 })
    const r = await run(["json"], { DU_ENV_FILE: envFile(good()), PATH: `${bin}:${process.env.PATH}` })
    expect(r.status).toBe(0)
    expect(seen[0]).toMatchObject({ client: "ct-prod", query: { accessToken: "Bearer-jwt-abc" } })
    expect(seen[1]).toMatchObject({ client: "ct-prod", key: "mt-1" })
    const passed = await Bun.file(args).text()
    expect(passed.split("\n")).not.toContain("sig")
    expect(passed.split("\n")).not.toContain("sk")
    expect(passed).not.toContain(JSON.parse(r.stdout).header)
    expect(passed).toContain("/api/rest/v1/jwt/model")
    for (const secret of ["Bearer-jwt-abc", "ct-prod", "mt-1"]) expect(passed).not.toContain(secret)
  })

  it("says which names are missing and where it looked, then stops", async () => {
    const file = envFile(`AUTH_PROD=${URL_OF()}\n`)
    const r = await run(["token"], { DU_ENV_FILE: file })
    expect(r.status).toBe(1)
    expect(r.stderr).toBe(`du-generate-auth: AUTH_PROD and CLIENT_TOKEN_PROD not set; put them in ${file} (template: .env.example)\n`)
    expect((await run(["token"], { DU_ENV_FILE: join(dir, "absent"), BAIDU_CC_SERVER_ENV: "test" })).stderr).toContain("AUTH_TEST and CLIENT_TOKEN_TEST not set")
    expect(seen).toHaveLength(0)
  })

  it("keeps fields aligned when optional ones are empty or username has spaces, strips CRLF from login token, and reports invalid JSON", async () => {
    writeFileSync(join(dir, "home", ".comate", "login-user", "alice"), "Bearer-jwt-crlf\r\n")
    reply = (url) =>
      url.pathname === "/api/rest/v1/jwt/model"
        ? Response.json({ code: 200, userName: "alice smith", modelToken: "mt-space" })
        : Response.json({ data: { timestamp: "2026-12-15T04:00Z", signature: "sig-only" } })
    const r = await run(["json", "ducc"], { DU_ENV_FILE: envFile(good()) })
    expect(r).toMatchObject({ status: 0, stderr: "" })
    expect(seen[0].query.accessToken).toBe("Bearer-jwt-crlf")
    const out = JSON.parse(r.stdout)
    expect(out).toMatchObject({ username: "alice smith", modelToken: "mt-space", sessionKey: "" })
    expect(JSON.parse(out.header)).toMatchObject({
      username: "alice smith",
      "x-source-auth-version": "",
      "x-source-auth-timestamp": "2026-12-15T04:00Z",
      "x-source-auth-signature": "sig-only",
    })

    reply = () => new Response("<html>502 Bad Gateway</html>", { status: 200 })
    const bad = await run(["token"], { DU_ENV_FILE: envFile(good()) })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain("invalid JSON")
  })
})

describe("the repository", () => {
  test("keeps no address or token in the script, and .env out of git", async () => {
    const script = await Bun.file(SCRIPT).text()
    expect(script).not.toMatch(/https?:\/\/[^\s"']*(baidu-int|\d+\.\d+\.\d+\.\d+)/)
    expect(script).not.toMatch(/CLIENT_TOKEN_(PROD|TEST)="/)
    expect((await Bun.file(new URL("../.gitignore", import.meta.url).pathname).text()).split("\n")).toContain(".env")
    expect(await Bun.file(new URL("../.env.example", import.meta.url).pathname).text()).not.toMatch(/https?:\/\//)
  })
})
