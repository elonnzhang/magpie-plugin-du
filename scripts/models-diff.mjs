// models-diff compares lib/models.mjs with the gateway's model list and models.dev,
// and prints what to change by hand: a row for each model the gateway added, the
// table's models the gateway didn't list, and the fields models.dev now gives
// otherwise for the table's rows.
//   bun scripts/models-diff.mjs [--gateway <file>] [--models-dev <file>] [--source ducc|ducx|dush]
// Without --gateway the list is asked of the gateway with scripts/du-env.mjs's
// credentials for --source (ducc); the list is the one that account may use.

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { EFFORTS, IMAGE_MODELS, INPUTS, MODELS, isDecisionId, squash } from "../lib/models.mjs"
import { gatewayBase } from "../lib/quota.mjs"
import { clientUA } from "../lib/user-agent.mjs"

// the model makers' own entries first, as the table was filled; openrouter only for baidu/
const PROVIDERS = ["anthropic", "openai", "zai", "deepseek", "moonshotai", "minimax", "xai", "google", "zai-coding-plan", "kimi-code-plan-global", "openrouter"]

async function askGateway(source) {
  const du = spawnSync(process.execPath, [fileURLToPath(new URL("./du-env.mjs", import.meta.url)), "pair", source], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
  if (du.status !== 0) throw new Error(`du-env could not get ${source}'s credentials`)
  const { token, header } = JSON.parse(du.stdout)
  const res = await fetch(`${gatewayBase()}/models`, {
    headers: { "x-api-key": token, authorization: `Bearer ${token}`, comate_custom_header: header, "anthropic-version": "2023-06-01", "user-agent": clientUA(header, source) },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`the gateway's /models answered HTTP ${res.status}`)
  return res.json()
}

async function askModelsDev() {
  const res = await fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`models.dev answered HTTP ${res.status}`)
  return res.json()
}

const readJSON = (file) => JSON.parse(readFileSync(file, "utf8"))

// devLookup finds a gateway id's models.dev entry however either spells it:
// "Opus 5.5" is anthropic's "Claude Opus 5.5", "ERNIE-Light-DT-1.0" openrouter's baidu/ one.
function devLookup(api) {
  const byKey = new Map()
  for (const provider of PROVIDERS) {
    for (const m of Object.values(api?.[provider]?.models ?? {})) {
      if (provider === "openrouter" && !m.id?.startsWith("baidu/")) continue
      for (const k of [m.id?.replace(/^baidu\//, ""), m.name]) if (k && !byKey.has(squash(k))) byKey.set(squash(k), m)
    }
  }
  return (id) => byKey.get(squash(id)) ?? byKey.get(squash(`claude ${id}`))
}

// rowOf is a models.dev entry as a MODELS row: [id, name, context, efforts, input, output]
function rowOf(id, m) {
  const values = (m.reasoning_options ?? []).filter((o) => o.type === "effort").flatMap((o) => o.values ?? [])
  const name = m.name?.endsWith(id) ? m.name : /^Claude /i.test(m.name) && /^(Opus|Fable)\b/i.test(id) ? `Claude ${id}` : id
  return [
    id,
    name,
    m.limit?.context ?? 0,
    EFFORTS.filter((e) => values.includes(e)),
    INPUTS.filter((i) => m.modalities?.input?.includes(i)),
    m.limit?.output ?? 0,
  ]
}

const show = (v) => JSON.stringify(v).replaceAll('","', '", "')
const rowText = (row) => `  [${row.map(show).join(", ")}],`
const FIELDS = [[2, "context"], [3, "efforts"], [4, "input"], [5, "output"]]

function report(gateway, api) {
  const dev = devLookup(api)
  const known = new Set(MODELS.map(([id]) => id))
  const listed = new Set(gateway)
  const lines = []
  const section = (title, items) => items.length && lines.push(`${title} (${items.length}):`, ...items, "")

  section("On the gateway, not in lib/models.mjs", gateway.filter((id) => !known.has(id)).map((id) => {
    const m = dev(id)
    return m ? rowText(rowOf(id, m)) : `  ${id}: not on models.dev, fill its row by hand`
  }))
  section("In lib/models.mjs, not on the gateway's list", MODELS.filter(([id]) => !listed.has(id)).map(([id]) => `  ${id}`))
  section("Differs from models.dev", MODELS.flatMap((row) => {
    const m = dev(row[0])
    if (!m) return []
    const next = rowOf(row[0], m)
    const table = [...row]
    table[4] = INPUTS.filter((i) => row[4].includes(i))
    return FIELDS.filter(([i]) => show(table[i]) !== show(next[i])).map(([i, name]) => `  ${row[0]} ${name}: ${show(row[i])} -> ${show(next[i])}`)
  }))
  return lines.length ? lines.join("\n") : "lib/models.mjs agrees with the gateway and models.dev."
}

try {
  const { values } = parseArgs({ options: { gateway: { type: "string" }, "models-dev": { type: "string" }, source: { type: "string", default: "ducc" } } })
  const body = values.gateway ? readJSON(values.gateway) : await askGateway(values.source)
  const imageIds = new Set(IMAGE_MODELS.map(([id]) => id))
  const gateway = (body?.data ?? body?.models ?? [])
    .map((m) => (typeof m === "string" ? m : m?.id))
    .filter((id) => typeof id === "string" && id && !isDecisionId(id) && !imageIds.has(id))
  const api = values["models-dev"] ? readJSON(values["models-dev"]) : await askModelsDev()
  console.log(report(gateway, api))
} catch (e) {
  console.error(`models-diff: ${e?.message ?? e}`)
  process.exitCode = 1
}
