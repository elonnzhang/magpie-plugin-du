// Baidu OneAPI (oneapi-comate) as a magpie provider plugin. Every request
// carries the API token and the comate_custom_header that ducc or ducx
// signs; the gateway bills by the header. A header is good for 7 days, and
// magpie renews it through auth.refresh from its 6th by running the client
// again (lib/probe.mjs).

import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { fieldOf } from "./lib/header.mjs"
import { CLIENTS, probe } from "./lib/probe.mjs"

const PROVIDER = "baidu-oneapi"
// every model is served on the gateway's Anthropic Messages endpoint, as
// the relay provider sends them all there (GLM, DeepSeek and gpt too)
const NPM = "@ai-sdk/anthropic"
const DAY = 24 * 3600e3
const HEADER_TTL = 7 * DAY
// magpie renews at most a day before expires: from the header's 6th day
const RENEW_LEAD = DAY
// a run of the client that failed, or gave back a header no newer than
// the one kept (its cache while its auth server is down), isn't repeated
// for this long: each run is a request to the client's auth server
const BACKOFF = 10 * 60e3

const DEFAULT_MODELS = ["Opus 5.5", "Opus 4.8", "Claude Sonnet 5.5", "Claude Haiku 4.5", "GLM-5.3", "DeepSeek-V4.1-Flash", "gpt-6-sol", "Kimi K2.6"]

const baseURL = () => (process.env.MAGPIE_ONEAPI_BASE?.trim() || "https://oneapi-comate.baidu-int.com/v1").replace(/\/+$/, "")

const ICON = (() => {
  try {
    return `data:image/svg+xml;base64,${readFileSync(new URL("./icon.svg", import.meta.url)).toString("base64")}`
  } catch {
    return undefined
  }
})()

const stamp = (ms) => (Number.isFinite(ms) && ms > 0 ? `${new Date(ms).toISOString().slice(0, 16)}Z` : "an unknown time")

// accountOf is the sign-in magpie keeps for a client's credentials. Its
// refresh is new each time, so magpie tells a new sign-in from the old.
function accountOf(cred) {
  const issued = cred.issued || Date.now()
  return {
    access: cred.token,
    refresh: `${cred.source}:${randomUUID()}`,
    expires: issued + HEADER_TTL,
    source: cred.source,
    header: cred.header,
    accountId: fieldOf(cred.header, "username") || cred.source,
  }
}
// credentials are what a request carries: the token as both key headers,
// as magpie's relay sends it to this host, and the header
function credentials(auth) {
  return { "x-api-key": auth.access, authorization: `Bearer ${auth.access}`, comate_custom_header: auth.header }
}

const expired = (auth) => !(Number(auth?.expires) > Date.now())

// One run of each client at a time, and none within BACKOFF of one that
// failed: what everyone asking at once is given.
const flights = new Map()
const failures = new Map()

// renewed is the account the client signs anew, newer than issued (ms).
// It throws why not; within BACKOFF of a failed run, with backoff set and
// that run's reason, without running the client.
function renewed(source, issued) {
  const f = failures.get(source)
  if (f && Date.now() - f.at < BACKOFF) return Promise.reject(Object.assign(new Error(f.why), { backoff: true }))
  let p = flights.get(source)
  if (!p) {
    p = probe(source)
      .then((cred) => {
        if (cred.issued && !(cred.issued > issued)) {
          throw new Error(`${source} gave back a header no newer than the one kept (${stamp(cred.issued)}); its auth server may be down`)
        }
        failures.delete(source)
        console.error(`${PROVIDER}: ${source} signed a new comate_custom_header (${stamp(cred.issued)}), renewed after ${stamp(cred.issued + HEADER_TTL - RENEW_LEAD)}`)
        return accountOf(cred)
      })
      .catch((e) => {
        failures.set(source, { at: Date.now(), why: e?.message ?? String(e) })
        throw e
      })
      .finally(() => flights.delete(source))
    flights.set(source, p)
  }
  return p
}

// renewNow renews the account a request is about to send with, and keeps
// what the client signed (client.auth.set saves it whole).
async function renewNow(client, auth) {
  const next = { type: "oauth", ...(await renewed(auth.source, issuedOf(auth))) }
  await client.auth.set({ path: { id: PROVIDER }, body: next })
  return next
}

const issuedOf = (auth) => Number(auth?.expires) - HEADER_TTL || 0

function refusal(message) {
  return new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message } }), {
    status: 401,
    headers: { "content-type": "application/json", "x-magpie-sign-in": "expired" },
  })
}

// send makes a request with the account's credentials as they are now. A
// header past its 7 days is not sent: it is renewed first, and the request
// refused when it can't be. A 401 or 403 is tried once more with
// credentials the client signs anew.
async function send(client, getAuth, input, init = {}) {
  let auth = await getAuth()
  if (expired(auth)) {
    try {
      auth = await renewNow(client, auth)
    } catch (e) {
      const who = auth?.source ?? "ducc"
      return refusal(`${PROVIDER}: comate_custom_header from ${who} expired at ${stamp(Number(auth?.expires))} and was not renewed (${e?.message ?? e}). Check that ${who} works, then sign in to ${PROVIDER} again.`)
    }
  }
  const go = (a) => {
    const headers = new Headers(init.headers)
    for (const [k, v] of Object.entries(credentials(a))) headers.set(k, v)
    return fetch(input, { ...init, headers })
  }
  const res = await go(auth)
  if (res.status !== 401 && res.status !== 403) return res
  let next
  try {
    next = await renewNow(client, auth)
  } catch {
    return res
  }
  await res.body?.cancel().catch(() => {})
  return go(next)
}
function signInWith(source) {
  return {
    type: "oauth",
    label: source,
    async authorize() {
      return {
        url: "",
        instructions: `Reading the API token and comate_custom_header ${source} signs (BAIDU_CC_DEBUG=1)…`,
        method: "auto",
        async callback() {
          try {
            const cred = await probe(source)
            if (cred.issued && cred.issued + HEADER_TTL <= Date.now()) {
              return { type: "failed", error: `${source} gave a header signed at ${stamp(cred.issued)}, past its 7 days; its auth server may be down` }
            }
            failures.delete(source)
            return { type: "success", ...accountOf(cred) }
          } catch (e) {
            return { type: "failed", error: e?.message ?? String(e) }
          }
        },
      }
    },
  }
}

const modelConfig = (name) => ({ name, limit: { context: 1_000_000, output: 32_000 }, tool_call: true, reasoning: true })
export const BaiduOneAPIPlugin = async ({ client }) => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[PROVIDER] ??= {
      name: "Baidu OneAPI",
      npm: NPM,
      api: baseURL(),
      models: Object.fromEntries(DEFAULT_MODELS.map((id) => [id, modelConfig(id)])),
    }
  },
  auth: {
    provider: PROVIDER,
    icon: ICON,
    methods: Object.keys(CLIENTS).map(signInWith),
    async loader(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "oauth" || !auth.access || !auth.header) return {}
      return {
        baseURL: baseURL(),
        apiKey: auth.access,
        headers: credentials(auth),
        fetch: (input, init) => send(client, getAuth, input, init),
      }
    },
    // run by magpie from RENEW_LEAD before expires: the client signs anew
    async refresh(auth) {
      if (!CLIENTS[auth?.source]) return undefined
      try {
        return await renewed(auth.source, issuedOf(auth))
      } catch (e) {
        if (e?.backoff) return undefined
        throw e
      }
    },
    refreshLead: RENEW_LEAD,
  },
  provider: {
    id: PROVIDER,
    async models(provider, { auth } = {}) {
      if (auth?.type !== "oauth" || !auth.access || !auth.header) return provider.models
      let list
      try {
        const res = await fetch(`${baseURL()}/models`, {
          headers: { ...credentials(auth), "anthropic-version": "2023-06-01" },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) return provider.models
        const body = await res.json()
        list = body?.data ?? body?.models
      } catch {
        return provider.models
      }
      // jev is System One's decision model, not one to chat with
      const ids = (Array.isArray(list) ? list : [])
        .map((m) => (typeof m === "string" ? { id: m } : m))
        .filter((m) => typeof m?.id === "string" && m.id && !/^jev/i.test(m.id))
      const tpl = Object.values(provider.models)[0]
      if (ids.length === 0 || !tpl) return provider.models
      return Object.fromEntries(
        ids.map((m) => [
          m.id,
          provider.models[m.id] ?? {
            ...tpl,
            id: m.id,
            name: (typeof m.name === "string" && m.name) || m.id,
            api: { ...tpl.api, id: m.id, url: baseURL(), npm: NPM },
          },
        ]),
      )
    },
  },
})
