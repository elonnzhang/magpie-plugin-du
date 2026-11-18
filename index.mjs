// Baidu OneAPI (oneapi-comate) as a magpie provider plugin. Every request
// carries the API token and the comate_custom_header that ducc or ducx
// signs, or that du-generate-auth gets for ducc, ducx or dush straight from
// the auth server; the gateway bills by the header. A header is good for 7
// days, and magpie renews it through auth.refresh from its 6th by signing it
// again (lib/probe.mjs, lib/generate.mjs).

import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { GENERATED, generate } from "./lib/generate.mjs"
import { fieldOf } from "./lib/header.mjs"
import { MODELS, configModel, providerModel } from "./lib/models.mjs"
import { CLIENTS, probe } from "./lib/probe.mjs"
import { captureCookies, dayRange, fetchQuota, fetchUsageStats, gatewayBase, quotaLeft, sameJar, shapeQuota } from "./lib/quota.mjs"
import { clientUA } from "./lib/user-agent.mjs"

// provider is the plugin's name, the one magpie uses to find it in its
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

const baseURL = () => gatewayBase()

const ICON = (() => {
  try {
    return `data:image/svg+xml;base64,${readFileSync(new URL("./icon.svg", import.meta.url)).toString("base64")}`
  } catch {
    return undefined
  }
})()

const stamp = (ms) => (Number.isFinite(ms) && ms > 0 ? `${new Date(ms).toISOString().slice(0, 16)}Z` : "an unknown time")

// requests prefer the first of these a user has signed in.
const PREFER = ["ducc", "ducx"]
// the sources that sign a header of their own: a client with a local binary
// (lib/probe.mjs), or du-generate-auth as one of the agents (lib/generate.mjs).
const REAL = [...Object.keys(CLIENTS), ...Object.keys(GENERATED)]
// the sources a ducc/ducx header can be billed as — source not bound into
// the signature, not v2-only (confirmed by trying each against the gateway).
// The account's active source may be any of these; a non-REAL one reuses a
// signed header with its source field overwritten. A generate-* source signs
// its own header, as the agent it is named for.
const BILLABLE = ["ducc", "ducx", "dush", ...Object.keys(GENERATED), "duoc", "dupi", "ai-worker", "ai-search", "ai-chat-box", "hermes"]
// agentOf is a source's agent: what a generate-* source signs and is billed as
// (its header's source), any other source being its own. The agent also decides
// the User-Agent (lib/user-agent.mjs), whatever the request is later billed as:
// claude-cli is only ever ducc's.
const agentOf = (source) => GENERATED[source] ?? source
// sign has a source sign a new header: through its client or du-generate-auth.
const sign = (source) => (GENERATED[source] ? generate(source) : probe(source))
// the sign-in choice that captures the quota cookies instead of a source.
const QUOTA_CHOICE = "__quota__"
// the account id when no signed header carried a username; the quota panel is
// then asked by cookie alone, not literally for a user named "me".
const NO_USERNAME = "me"

// credOf is one client's signed credentials, kept with its own 7-day expiry.
const credOf = (cred) => ({ access: cred.token, header: cred.header, expires: (cred.issued || Date.now()) + HEADER_TTL })

// preferred is the real client a request falls back to, in PREFER order.
const preferred = (sources) => PREFER.find((s) => sources?.[s]) ?? Object.keys(sources ?? {})[0]

// usernameOf is the username a signed header carries.
function usernameOf(sources) {
  for (const s of Object.values(sources ?? {})) {
    const u = fieldOf(s.header, "username")
    if (u) return u
  }
  return ""
}

// withSource is a signed header with its source field set to another source.
function withSource(header, source) {
  try {
    return JSON.stringify({ ...JSON.parse(header), source })
  } catch {
    return header
  }
}

const expiredCred = (cred) => !(Number(cred?.expires) > Date.now())
const issuedOfCred = (cred) => Number(cred?.expires) - HEADER_TTL || 0

// signedReals are the clients the account holds a signed header of.
const signedReals = (auth) => REAL.filter((s) => auth?.sources?.[s])

// baseReal is the client whose signed header backs the active source: the
// active one when it is a client, else a client whose header is still good
// (or any signed one when none is).
function baseReal(auth) {
  const all = signedReals(auth)
  if (all.includes(auth?.active)) return auth.active
  return all.find((s) => !expiredCred(auth.sources[s])) ?? all[0]
}

// activeCred is the credentials a request sends: the active source's own
// header when it is a client, else a signed header with its source rewritten
// to the active one — what the gateway bills by. Each carries the agent that
// signed it (agent), which the User-Agent follows.
function activeCred(auth) {
  const sources = auth?.sources ?? {}
  if (sources[auth?.active]) return { ...sources[auth.active], agent: agentOf(auth.active) }
  const b = baseReal(auth)
  if (!b) return null
  return { ...sources[b], header: withSource(sources[b].header, agentOf(auth.active)), agent: agentOf(b) }
}

// sendCred is what a request can go out with: the active source's
// credentials, or — when that is a client's header that is past its days —
// another client's header that is still good, billed as the active source.
function sendCred(auth) {
  const cur = activeCred(auth)
  if (cur && !expiredCred(cur)) return cur
  const s = signedReals(auth).find((r) => !expiredCred(auth.sources[r]))
  return s ? via(auth, s) : null
}

// via is the credentials a request bills with through client s: billed as the
// active source the user chose. s itself needs no rewrite; another client's
// still-good header carries the active source, which isn't bound into the
// signature, so a retry never switches the billing source out from under them.
function via(auth, s) {
  const cred = { ...auth.sources[s], agent: agentOf(s) }
  return s === auth.active ? cred : { ...cred, header: withSource(cred.header, agentOf(auth.active)) }
}

// credentials are what a request carries: the token as both key headers, the
// comate_custom_header the client signed, and the client's own User-Agent —
// never magpie's (the gateway sets magpie/<version>) nor Bun's (what a fetch
// without one gets).
function credentials(cur) {
  return { "x-api-key": cur.access, authorization: `Bearer ${cur.access}`, comate_custom_header: cur.header, "user-agent": clientUA(cur.header, cur.agent) }
}

// upgraded is an account saved before there were several sources (a top-level
// source and header, no sources map) seen as one source of the new account.
function upgraded(auth) {
  if (auth?.type !== "oauth" || auth.sources || !REAL.includes(auth.source) || !auth.access || !auth.header) return auth
  return { ...auth, active: auth.source, sources: { [auth.source]: { access: auth.access, header: auth.header, expires: auth.expires } }, cookies: [] }
}

// buildAccount is magpie's one sign-in for a user, a base merged with a
// patch: the real clients' signed headers (sources), the active source a
// request bills as, and the quota cookies. Each sign-in choice changes one of
// them, the rest kept. accountId is the username, so it is the one account.
// expires is the soonest of the headers still good, so magpie renews before
// any of them runs out, not only the active one.
function buildAccount(base, patch = {}) {
  const sources = patch.sources ?? base.sources ?? {}
  const cookies = patch.cookies ?? base.cookies ?? []
  const active = patch.active ?? base.active ?? preferred(sources)
  const a = { type: "oauth", accountId: usernameOf(sources) || base.accountId || NO_USERNAME, refresh: randomUUID(), active, sources, cookies }
  const cur = activeCred(a)
  if (cur) {
    const live = REAL.map((s) => Number(sources[s]?.expires)).filter((e) => e > Date.now())
    a.access = cur.access
    a.header = cur.header
    a.expires = live.length ? Math.min(...live) : cur.expires
  }
  return a
}

// known is the account last seen through a hook's getAuth (or signed in just
// now), so a sign-in that changes one part (a source, or the quota cookies)
// keeps the rest even though magpie saves the account whole, not merged. A
// hook that finds no account (signed out) forgets it. It lives on the per-
// instance state the factory makes, not module-wide, so two accounts (or two
// plugin instances) never fold into one another.
const remember = (state, auth) => {
  state.known = auth?.type === "oauth" && auth.sources ? auth : null
}

// current is the account getAuth gives, in the shape this version keeps.
async function current(state, getAuth) {
  const auth = upgraded(await getAuth())
  remember(state, auth)
  return auth
}

// One run of each client at a time, and none within BACKOFF of one that
// failed: what everyone asking at once is given. Kept on the per-instance
// state (state.flights, state.failures), with `known`.

// signSource has the client sign anew, newer than issued (ms); its result is
// the source's credentials. It throws why not; within BACKOFF of a failed
// run, with backoff set and that run's reason, without running the client.
function signSource(state, source, issued) {
  const f = state.failures.get(source)
  if (f && Date.now() - f.at < BACKOFF) return Promise.reject(Object.assign(new Error(f.why), { backoff: true }))
  let p = state.flights.get(source)
  if (!p) {
    p = sign(source)
      .then((cred) => {
        if (cred.issued && !(cred.issued > issued)) {
          throw new Error(`${source} gave back a header no newer than the one kept (${stamp(cred.issued)}); its auth server may be down`)
        }
        state.failures.delete(source)
        console.error(`${PROVIDER}: ${source} signed a new comate_custom_header (${stamp(cred.issued)})`)
        return credOf(cred)
      })
      .catch((e) => {
        state.failures.set(source, { at: Date.now(), why: e?.message ?? String(e) })
        throw e
      })
      .finally(() => state.flights.delete(source))
    state.flights.set(source, p)
  }
  return p
}

// renew re-signs a client, folds its fresh header into the account, and keeps
// the account whole (client.auth.set saves it). The active source is left as
// it was — a billed-as source keeps billing as itself, on the new header.
async function renew(state, client, auth, source) {
  const cur = await signSource(state, source, issuedOfCred(auth?.sources?.[source]))
  const next = buildAccount(auth, { sources: { ...auth.sources, [source]: cur } })
  await client.auth.set({ path: { id: PROVIDER }, body: next })
  state.known = next
  return next
}

function refusal(message) {
  return new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message } }), {
    status: 401,
    headers: { "content-type": "application/json", "x-magpie-sign-in": "expired" },
  })
}

// send makes a request with the account's active source. A header past its 7
// days is renewed first; the request is refused when no source can sign one.
// When the active client can't renew, another client's still-good header
// carries it. A 401 or 403 is retried, re-signing each source in turn — so a
// request still goes out when one client's auth is down but the other's works.
async function send(state, client, getAuth, input, init = {}) {
  let auth = await current(state, getAuth)
  const reals = signedReals(auth)
  if (!reals.length) return refusal(`${PROVIDER}: not signed in. Sign in to ${PROVIDER} again.`)
  const b = baseReal(auth)
  const order = [b, ...reals.filter((s) => s !== b)]
  const go = (cur) => {
    const headers = new Headers(init.headers)
    for (const [k, v] of Object.entries(credentials(cur))) headers.set(k, v)
    return fetch(input, { ...init, headers })
  }
  let cur = activeCred(auth)
  if (!cur || expiredCred(cur)) {
    cur = null
    let why = ""
    for (const s of order) {
      try {
        auth = await renew(state, client, auth, s)
        const c = activeCred(auth)
        if (c && !expiredCred(c)) {
          cur = c
          break
        }
      } catch (e) {
        why = e?.message ?? String(e)
      }
      cur = sendCred(auth)
      if (cur) break
    }
    if (!cur) return refusal(`${PROVIDER}: the header expired and could not be renewed (${why}). Check ducc/ducx, then sign in to ${PROVIDER} again.`)
  }
  let res = await go(cur)
  if (res.status !== 401 && res.status !== 403) return res
  for (const s of order) {
    let next = auth
    try {
      next = await renew(state, client, auth, s)
      auth = next
    } catch {}
    // the client's new header, or, when it can't sign, the one kept — unless
    // that is the very one the gateway just turned away
    const c = via(next, s)
    if (expiredCred(c) || (c.header === cur.header && c.access === cur.access)) continue
    let again
    try {
      again = await go(c)
    } catch {
      continue
    }
    await res.body?.cancel().catch(() => {})
    res = again
    cur = c
    if (res.status !== 401 && res.status !== 403) return res
  }
  return res
}

// signed is a client's header as it signs one now: its credentials, or why
// not (it throws).
async function signed(state, source) {
  const cred = await sign(source)
  if (cred.issued && cred.issued + HEADER_TTL <= Date.now()) {
    throw new Error(`${source} gave a header signed at ${stamp(cred.issued)}, past its 7 days; its auth server may be down`)
  }
  state.failures.delete(source)
  return credOf(cred)
}

// signAny is the first client that signs, for a sign-in that needs a header
// but has none; it throws the first client's reason when none does.
async function signAny(state) {
  let first
  for (const s of PREFER.filter((p) => REAL.includes(p))) {
    try {
      return [s, await signed(state, s)]
    } catch (e) {
      first ??= e
    }
  }
  throw first ?? new Error("no client to sign with")
}

// signIn is the one sign-in for Baidu OneAPI. Its select asks which source to
// bill as, or 额度查询 to read the quota: a source choice runs the client (or,
// for a billed-as source, reuses a signed header) and sets the account's
// active source; 额度查询 opens a browser once for the quota cookies. Either
// keeps the account's other parts (lib/quota.mjs, buildAccount via `known`),
// as far as this process knows them: magpie hands a sign-in no stored account,
// so one run in a fresh process (magpie plugin login) starts from nothing.
function signIn(state) {
  return {
    type: "oauth",
    label: "Baidu OneAPI",
    prompts: [
      {
        type: "select",
        key: "source",
        message: "计费源(或登录查看额度)",
        options: [...BILLABLE.map((s) => ({ label: s, value: s })), { label: "额度查询(浏览器登录)", value: QUOTA_CHOICE }],
      },
    ],
    async authorize(inputs) {
      const choice = (inputs?.source ?? "").trim() || "ducc"
      const quota = choice === QUOTA_CHOICE
      return {
        url: "",
        instructions: quota
          ? "打开浏览器登录(统一认证)以读取本月额度…"
          : GENERATED[choice]
            ? `用 du-generate-auth 取 ${GENERATED[choice]} 的 header,计费记为 ${GENERATED[choice]}…`
            : `读取 ${REAL.includes(choice) ? choice : "ducc/ducx"} 的 header,计费记为 ${choice}…`,
        method: "auto",
        async callback() {
          try {
            if (!quota && !BILLABLE.includes(choice)) return { type: "failed", error: `unknown source ${choice}; pick one of ${BILLABLE.join(", ")}` }
            const base = state.known ?? {}
            const sources = { ...(base.sources ?? {}) }
            if (REAL.includes(choice)) {
              sources[choice] = await signed(state, choice)
            } else if (!REAL.some((s) => sources[s])) {
              // a billed-as source, or the quota's account, needs a signed header; none yet
              const [s, cred] = await signAny(state)
              sources[s] = cred
            }
            const account = quota ? buildAccount(base, { sources, cookies: await captureCookies() }) : buildAccount(base, { sources, active: choice })
            state.known = account
            return { ...account, type: "success" }
          } catch (e) {
            return { type: "failed", error: e?.message ?? String(e) }
          }
        },
      }
    },
  }
}

// keepCookies saves the quota cookies the SSO re-minted, on the account as it
// is now. It is only a courtesy to the next ask, so a failure to save is not
// the usage's.
async function keepCookies(state, client, getAuth, cookies) {
  try {
    const latest = await current(state, getAuth)
    if (latest?.type !== "oauth" || !latest.sources) return
    const next = { ...latest, cookies }
    await client.auth.set({ path: { id: PROVIDER }, body: next })
    state.known = next
  } catch {}
}

export const BaiduOneAPIPlugin = async ({ client }) => {
  const state = { known: null, flights: new Map(), failures: new Map() }
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Baidu OneAPI",
        npm: NPM,
        api: baseURL(),
        models: Object.fromEntries(MODELS.map(([id]) => [id, configModel(id)])),
      }
    },
    auth: {
      provider: PROVIDER,
      icon: ICON,
      methods: [signIn(state)],
      async loader(getAuth) {
        const auth = await current(state, getAuth)
        const cur = auth?.type === "oauth" ? activeCred(auth) : null
        if (!cur?.access || !cur?.header) return {}
        return {
          baseURL: baseURL(),
          apiKey: cur.access,
          headers: credentials(cur),
          fetch: (input, init) => send(state, client, getAuth, input, init),
        }
      },
      // magpie's own hook: the account's monthly quota. It reads
      // /api/mine/quota_info with the cookies the 额度查询 sign-in captured — they
      // re-mint a session on their own (lib/quota.mjs). Without cookies, or once
      // they no longer sign in, it asks magpie for a new sign-in, where picking
      // 额度查询 captures them through the browser.
      async usage(getAuth) {
        const auth = await current(state, getAuth)
        if (auth?.type !== "oauth" || !auth.sources) return {}
        if (!Array.isArray(auth.cookies) || auth.cookies.length === 0) {
          return { error: "登录「额度查询」以查看额度(会打开浏览器)", signIn: "expired" }
        }
        try {
          // each ask goes on from the cookies the one before left: the SSO
          // re-mints the session on a redirect only once
          let jar = auth.cookies
          const onJar = (grown) => (jar = grown)
          // the panel keys the quota by username; with only the "me" placeholder
          // (no header carried one) ask by cookie alone, which the SSO ties to the
          // signed-in user, rather than literally for a user named "me"
          const username = auth.accountId === NO_USERNAME ? "" : auth.accountId
          const data = await fetchQuota(jar, { username, onJar })
          // today, the week and the month by model come from one ask of the
          // statistics; failing, they leave the month's quota, not the card
          const range = dayRange()
          const stats = await fetchUsageStats(jar, { username, from: range.from, to: range.today, onJar }).catch((e) => {
            if (e?.expired) throw e
            return null
          })
          if (!sameJar(auth.cookies, jar)) await keepCookies(state, client, getAuth, jar)
          return { ...shapeQuota(data, { stats, range, left: quotaLeft() }), signIn: "kept" }
        } catch (e) {
          if (e?.expired) return { error: "额度登录已过期,请重新登录「额度查询」", signIn: "expired" }
          return { error: e?.message ?? String(e), signIn: "kept" }
        }
      },
      // run by magpie from RENEW_LEAD before the earliest source expires: each
      // signed client signs anew, a source kept as it was when it can't. When
      // none could, the first real failure is thrown (a client within BACKOFF
      // of one that failed is left quiet), so magpie sees it.
      async refresh(stored) {
        const auth = upgraded(stored)
        remember(state, auth)
        const reals = signedReals(auth)
        if (!reals.length) return undefined
        const sources = {}
        let renewed = false
        let failure
        for (const s of reals) {
          try {
            sources[s] = await signSource(state, s, issuedOfCred(auth.sources[s]))
            renewed = true
          } catch (e) {
            sources[s] = auth.sources[s]
            if (!e?.backoff) failure ??= e
          }
        }
        if (!renewed) {
          if (failure) throw failure
          return undefined
        }
        const next = buildAccount(auth, { sources })
        state.known = next
        return next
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
            headers: { ...credentials({ ...auth, agent: activeCred(upgraded(auth))?.agent }), "anthropic-version": "2023-06-01" },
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
            provider.models[m.id] ?? providerModel(m.id, { tpl, name: typeof m.name === "string" ? m.name : "", url: baseURL(), npm: NPM }),
          ]),
        )
      },
    },
  }
}
