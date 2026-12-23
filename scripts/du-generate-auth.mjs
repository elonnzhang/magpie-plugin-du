import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { clientHome } from "../lib/probe.mjs"
import { sanitizeHeader } from "../lib/header.mjs"

const usage = "usage: du-generate-auth <token|header|json> [ducc|ducx|dush|dupi]"
const versions = { ducc: "2.1.76", ducx: "10.168.0.1", dush: "0.1.1-rc.3", dupi: "11.7.0" }
const envNames = ["AUTH_PROD", "AUTH_TEST", "CLIENT_TOKEN_PROD", "CLIENT_TOKEN_TEST", "LOGIN_DIR"]

function loadEnv(env) {
  const file = env.DU_ENV_FILE || fileURLToPath(new URL("../.env", import.meta.url))
  return readFile(file, "utf8").then((text) => {
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line)
      if (!match || !envNames.includes(match[1]) || env[match[1]]) continue
      let value = match[2].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
      env[match[1]] = value.replaceAll("$HOME", clientHome(env))
    }
    return env
  }).catch((error) => error.code === "ENOENT" ? env : Promise.reject(error))
}

function fail(message) {
  throw new Error(`du-generate-auth: ${message}`)
}

async function request(url, init) {
  let response
  try {
    response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) })
  } catch {
    fail(`auth server unreachable: ${url.origin}`)
  }
  if (!response.ok) fail(`auth server returned HTTP ${response.status}`)
  const text = await response.text()
  let data
  try { data = JSON.parse(text) } catch { fail("auth server returned invalid JSON") }
  return data
}

async function main(args) {
  const [command, agent = "ducc"] = args
  if (!["token", "header", "json"].includes(command) || !Object.hasOwn(versions, agent) || args.length > 2) fail(usage)
  const env = await loadEnv({ ...process.env })
  const test = env.BAIDU_CC_SERVER_ENV === "test"
  const auth = (test ? env.AUTH_TEST : env.AUTH_PROD)?.replace(/\/+$/, "")
  const clientToken = test ? env.CLIENT_TOKEN_TEST : env.CLIENT_TOKEN_PROD
  if (!auth || !clientToken) fail(`${test ? "AUTH_TEST and CLIENT_TOKEN_TEST" : "AUTH_PROD and CLIENT_TOKEN_PROD"} not set; put them in ${env.DU_ENV_FILE || ".env"}`)
  const loginDir = env.LOGIN_DIR || join(clientHome(env), ".comate", "login-user")
  let loginUser = env.BAIDU_CC_USERNAME
  if (!loginUser) {
    const files = (await readdir(loginDir, { withFileTypes: true })).filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    if (files.length !== 1) fail(files.length ? "multiple accounts, use BAIDU_CC_USERNAME" : "no login token found")
    loginUser = files[0].name
  }
  if (/[\\/:]/.test(loginUser) || loginUser === "." || loginUser === "..") fail("invalid login name")
  const jwt = (await readFile(join(loginDir, loginUser), "utf8")).trim()
  if (!jwt) fail(`login token is empty in ${join(loginDir, loginUser)}`)
  const modelURL = new URL(`${auth}/api/rest/v1/jwt/model`)
  modelURL.search = new URLSearchParams({ accessToken: jwt, version: env.DU_VERSION || versions[agent], agent, authTokenType: "jwt_token" })
  const model = await request(modelURL, { headers: { "x-auth-client-token": clientToken } })
  const code = Number(model?.code)
  const username = model?.userName ?? model?.username
  const modelToken = model?.modelToken
  if (code !== 200) fail(`jwt/model returned ${code}`)
  if (typeof username !== "string" || !username || typeof modelToken !== "string" || !modelToken) fail("jwt/model returned no username or modelToken")
  const signed = await request(new URL(`${auth}/api/rest/v1/source-auth/${agent}/generate`), { method: "POST", headers: { "x-auth-client-token": clientToken, "x-api-key": modelToken } })
  const data = signed?.data ?? {}
  if (!data.signature || !data.timestamp) fail("source-auth returned no signature or timestamp")
  const header = sanitizeHeader(JSON.stringify({ agentId: `${agent}:user:${username}`, username, repo: "", source: agent, sourceVersion: env.DU_VERSION || versions[agent], commitId: "", branch: "", os: process.platform, "x-source-auth-version": data["x-source-auth-version"] ?? data.version ?? "", "x-source-auth-timestamp": data.timestamp ?? "", "x-source-auth-signature": data.signature }))
  if (!header) fail("could not create a valid header")
  if (command === "token") console.log(modelToken)
  else if (command === "header") console.log(header)
  else console.log(JSON.stringify({ username, modelToken, header, sessionKey: data.sessionKey ?? "" }))
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message?.startsWith("du-generate-auth: ") ? error.message : `du-generate-auth: could not complete request (${error.code ?? "error"})`)
  process.exitCode = 1
})
