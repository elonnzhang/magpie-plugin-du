import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { issuedAt, parseHeader, parseToken, sanitizeHeader } from "../lib/header.mjs"

// du-magpie's TestComateHeaderDecoding fixture
const header =
  '{"agentId":"test-agent","branch":"feature","commitId":"abc123","os":"darwin","repo":"private","source":"ducx","username":"test-user","x-source-auth-signature":"example","x-source-auth-timestamp":"2026-09-24T08:22Z","x-source-auth-version":"v2"}'
const want = {
  agentId: "test-agent",
  branch: "",
  commitId: "",
  os: "darwin",
  repo: "",
  source: "ducx",
  username: "test-user",
  "x-source-auth-signature": "example",
  "x-source-auth-timestamp": "2026-09-24T08:22Z",
  "x-source-auth-version": "v2",
}
const escaped = header.replaceAll('"', '\\"')

describe("parseHeader", () => {
  const outputs = {
    plain: "[DEBUG] COMATE_CUSTOM_HEADER: " + header,
    ducx: "[DEBUG] COMATE_CUSTOM_HEADER: " + escaped,
    ducc: "ANTHROPIC_CUSTOM_HEADERS: comate_custom_header:" + escaped,
    quoted: "COMATE_CUSTOM_HEADER = " + JSON.stringify("comate_custom_header:" + header),
    double: "COMATE_CUSTOM_HEADER: '" + escaped.replaceAll("\\", "\\\\") + "', ",
    latest: 'COMATE_CUSTOM_HEADER: {"source":"old"}\nCOMATE_CUSTOM_HEADER: ' + header + "\nCOMATE_CUSTOM_HEADER: invalid",
    crlf: "[DEBUG] COMATE_CUSTOM_HEADER: " + escaped + "\r\nOK\r\n",
  }
  for (const [name, output] of Object.entries(outputs)) {
    test(name, () => {
      expect(JSON.parse(parseHeader(output))).toEqual(want)
    })
  }

  test("refuses what isn't an object of strings", () => {
    for (const bad of ["null", "{}", "[]", '{"a":1}', '{"a":null}', '{"a":{"b":"c"}}', "not-json"]) {
      expect(parseHeader("COMATE_CUSTOM_HEADER: " + bad)).toBeNull()
    }
    expect(parseHeader("")).toBeNull()
  })

  // ducc 2.1.258's real output, its token, user, agent and signature masked
  test("ducc's own output", () => {
    const output = readFileSync(new URL("./fixtures/ducc-debug.txt", import.meta.url), "utf8")
    const got = JSON.parse(parseHeader(output))
    expect(got.source).toBe("ducc")
    expect(got.sourceVersion).toBe("2.1.258")
    expect(got.username).toBe("test-user")
    expect(got["x-source-auth-timestamp"]).toBe("2026-10-11T00:36Z")
    expect(Object.keys(got)).toEqual(Object.keys(got).sort())
    expect(parseToken(output)).toBe("test-token-" + "0".repeat(37))
  })
})

describe("sanitizeHeader", () => {
  // du-magpie's TestComateHeaderKeepsUnknownFields
  test("keeps fields it doesn't know, under their own names", () => {
    const got = sanitizeHeader('{"source":"ducx","Repo":"private","branch":"feature","x-new-field":"keep"}')
    const fields = JSON.parse(got)
    expect(fields["x-new-field"]).toBe("keep")
    expect(fields.source).toBe("ducx")
    expect(fields.repo).toBe("")
    expect(fields.branch).toBe("")
    expect(fields.commitId).toBe("")
    expect("Repo" in fields).toBe(false)
    expect(sanitizeHeader(got)).toBe(got)
  })
})

describe("parseToken", () => {
  test("either client's line, the last one", () => {
    expect(parseToken("[DEBUG] ONEAPI_AUTH_TOKEN: ducx-token")).toBe("ducx-token")
    expect(parseToken("[DEBUG] Setting DUCC_AUTH_TOKEN environment variable to ducc-token\r")).toBe("ducc-token")
    expect(parseToken("ONEAPI_AUTH_TOKEN: old\nONEAPI_AUTH_TOKEN: new\nnothing")).toBe("new")
    expect(parseToken("no token here")).toBeNull()
  })
})

describe("issuedAt", () => {
  test("the header's timestamp, to the minute, in UTC", () => {
    expect(issuedAt(header)).toBe(Date.UTC(2026, 8, 24, 8, 22))
    expect(issuedAt('{"x-source-auth-timestamp":"2026-10-11T00:57:30Z"}')).toBe(Date.UTC(2026, 9, 11, 0, 57, 30))
    expect(issuedAt('{"source":"ducc"}')).toBe(0)
    expect(issuedAt("not-json")).toBe(0)
  })
})

describe("clientUA", () => {
  test("is claude-cli/<sourceVersion> of the header it goes with, else the fallback", async () => {
    const { CLIENT_UA, clientUA } = await import("../lib/user-agent.mjs")
    expect(clientUA(JSON.stringify({ source: "ducc", sourceVersion: "2.1.293" }))).toBe("claude-cli/2.1.293 (external, sdk-cli)")
    expect(clientUA(JSON.stringify({ sourceVersion: "2.1.300.1" }))).toBe("claude-cli/2.1.300.1 (external, sdk-cli)")
    for (const header of [JSON.stringify({ source: "ducx" }), JSON.stringify({ sourceVersion: "latest; rm -rf" }), JSON.stringify({ sourceVersion: 2 }), "not json", undefined]) expect(clientUA(header)).toBe(CLIENT_UA)
  })

  test("is the client's own for the agents du-generate-auth signs: ducx's codex, dush's Anthropic SDK, ducc's as before", async () => {
    const { CLIENT_UA, clientUA } = await import("../lib/user-agent.mjs")
    const codex = (v) => `codex_exec/${v} (CentOS 7.0.0; x86_64), originator: codex_exec`
    expect(clientUA(JSON.stringify({ source: "ducx", sourceVersion: "10.168.0.1" }), "ducx")).toBe(codex("0.168.0"))
    expect(clientUA(JSON.stringify({ sourceVersion: "10.170.2" }), "ducx")).toBe(codex("0.170.2"))
    // no version it can read: the one of the sample, not a guess from the header
    for (const header of [JSON.stringify({ source: "ducx" }), JSON.stringify({ sourceVersion: "latest; rm -rf" }), "not json", undefined]) expect(clientUA(header, "ducx")).toBe(codex("0.168.0"))
    // its system follows the header's os: darwin is the fixed macOS, linux or none the CentOS one
    const mac = (v) => `codex_exec/${v} (Mac OS 15.3.1; aarch64), originator: codex_exec`
    expect(clientUA(JSON.stringify({ sourceVersion: "10.168.0.1", os: "darwin" }), "ducx")).toBe(mac("0.168.0"))
    expect(clientUA(JSON.stringify({ os: "macos" }), "ducx")).toBe(mac("0.168.0"))
    expect(clientUA(JSON.stringify({ sourceVersion: "10.168.0.1", os: "linux" }), "ducx")).toBe(codex("0.168.0"))
    expect(clientUA(JSON.stringify({ os: "windows" }), "ducx")).toBe(codex("0.168.0"))
    // whatever the header says (billed as another source, its version ducc's)
    expect(clientUA(JSON.stringify({ source: "hermes", sourceVersion: "2.1.293" }), "dush")).toBe("Anthropic/JS 0.91.1")
    expect(clientUA(JSON.stringify({ source: "ducc", sourceVersion: "2.1.76" }), "ducc")).toBe("claude-cli/2.1.76 (external, sdk-cli)")
    expect(clientUA(undefined, "ducc")).toBe(CLIENT_UA)
    // dupi is pi: pi's own version, never the dupi agent version the header names;
    // its platform follows the header's os, anything else or none being linux
    expect(clientUA(JSON.stringify({ source: "dupi", sourceVersion: "11.7.0", os: "linux" }), "dupi")).toBe("pi/1.7.0 (linux; node/v22.23.4; x64)")
    expect(clientUA(JSON.stringify({ source: "dupi", sourceVersion: "11.7.0", os: "darwin" }), "dupi")).toBe("pi/1.7.0 (darwin; node/v22.23.4; arm64)")
    for (const header of [JSON.stringify({ source: "dupi" }), JSON.stringify({ os: "windows" }), "not json", undefined]) expect(clientUA(header, "dupi")).toBe("pi/1.7.0 (linux; node/v22.23.4; x64)")
  })
})
