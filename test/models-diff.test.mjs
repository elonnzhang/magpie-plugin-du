import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { MODELS } from "../lib/models.mjs"

const SCRIPT = fileURLToPath(new URL("../scripts/models-diff.mjs", import.meta.url))
let dir
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "models-diff-test-"))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const file = (name, value) => {
  writeFileSync(join(dir, name), JSON.stringify(value))
  return join(dir, name)
}
const effort = (values) => [{ type: "effort", values }]

async function diff(gateway, api) {
  const p = Bun.spawn([process.execPath, SCRIPT, "--gateway", file("gateway.json", gateway), "--models-dev", file("api.json", api)], { stdout: "pipe", stderr: "pipe" })
  const [status, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { status, stdout, stderr }
}

test("prints a row for a model the gateway added, the table's models it didn't list, and what models.dev now says otherwise", async () => {
  const gateway = { data: [{ id: "Opus 5.5" }, { id: "Kimi K3.2 Pro" }, { id: "Mystery-1" }, { id: "jev-decision" }, { id: "nimble-latest" }, { id: "grok-imagine-image" }] }
  const api = {
    anthropic: { models: { "claude-opus-5-5": { id: "claude-opus-5-5", name: "Claude Opus 5.5", limit: { context: 2000000, output: 128000 }, modalities: { input: ["pdf", "text", "image"] }, reasoning_options: effort(["max", "low", "medium", "high", "xhigh"]) } } },
    moonshotai: { models: { "kimi-k3.2-pro": { id: "kimi-k3.2-pro", name: "Kimi K3.2 Pro", limit: { context: 1048576, output: 262144 }, modalities: { input: ["text", "image"] }, reasoning_options: [{ type: "toggle" }] } } },
    openrouter: { models: { "acme/mystery-1": { id: "acme/mystery-1", name: "Mystery-1", limit: { context: 1, output: 1 } } } },
  }
  const r = await diff(gateway, api)
  expect(r).toMatchObject({ status: 0, stderr: "" })
  expect(r.stdout).toContain('On the gateway, not in lib/models.mjs (2):\n  ["Kimi K3.2 Pro", "Kimi K3.2 Pro", 1048576, [], ["text", "image"], 262144],\n  Mystery-1: not on models.dev, fill its row by hand\n')
  expect(r.stdout).toContain(`In lib/models.mjs, not on the gateway's list (${MODELS.length - 1}):\n  ${MODELS[0][0]}\n`)
  expect(r.stdout).not.toContain("  Opus 5.5\n")
  expect(r.stdout).toContain("Differs from models.dev (1):\n  Opus 5.5 context: 1000000 -> 2000000\n")
  expect(r.stdout).not.toContain("jev")
  expect(r.stdout).not.toContain("nimble")
})

test("says so when the table agrees, and fails with why when a file can't be read", async () => {
  const opus = MODELS.find(([id]) => id === "Opus 5.5")
  const all = { data: MODELS.map(([id]) => id) }
  const api = { anthropic: { models: { o: { id: "o", name: "Claude Opus 5.5", limit: { context: opus[2], output: opus[5] }, modalities: { input: opus[4] }, reasoning_options: effort(opus[3]) } } } }
  expect((await diff(all, api)).stdout).toBe("lib/models.mjs agrees with the gateway and models.dev.\n")
  const p = Bun.spawn([process.execPath, SCRIPT, "--gateway", join(dir, "absent.json"), "--models-dev", join(dir, "absent.json")], { stdout: "pipe", stderr: "pipe" })
  expect(await p.exited).toBe(1)
  expect(await new Response(p.stderr).text()).toStartWith("models-diff: ")
})

test("prefixes Claude for short Opus and Fable gateway ids even with a Chinese suffix", async () => {
  const gateway = { data: [{ id: "Fable 5.3 尝鲜" }] }
  const api = {
    anthropic: { models: { "claude-fable-5-3": { id: "claude-fable-5-3", name: "Claude Fable 5.3", limit: { context: 1000000, output: 128000 }, modalities: { input: ["text", "image", "pdf"] }, reasoning_options: effort(["low", "high", "max"]) } } },
  }
  const r = await diff(gateway, api)
  expect(r.status).toBe(0)
  expect(r.stdout).toContain('  ["Fable 5.3 尝鲜", "Claude Fable 5.3 尝鲜", 1000000, ["low", "high", "max"], ["text", "image", "pdf"], 128000],')
})
