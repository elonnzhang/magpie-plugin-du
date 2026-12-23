// Baidu OneAPI (oneapi-comate) as a magpie provider plugin. Every request
// carries the API token and the comate_custom_header that ducc or ducx
// signs, or that du-generate-auth gets for ducc, ducx, dush or dupi straight from
// the auth server; the gateway bills by the header. A header is good for 7
// days, and magpie renews it through auth.refresh from its 6th by signing it
// again (lib/probe.mjs, lib/generate.mjs).
//
// An account is one source: its token, its header, and the source that header
// bills as. Signing in to another source makes another account (magpie keeps
// them side by side and picks among them for each request, moving to the next
// when one fails), signing in to the same source again replaces its account.

import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { readCookies, writeCookies } from "./lib/cookies.mjs"
import { egoCookies } from "./lib/ego.mjs"
import { GENERATED, generate } from "./lib/generate.mjs"
import { fieldOf } from "./lib/header.mjs"
import { jsonToSseResponse, prepareImageRequest } from "./lib/images.mjs"
import { messageSessionBody, SESSION_HEADER } from "./lib/message-session.mjs"
import { MODEL_HEADER, parseModelOptions, readSignerCreds, readUserModels, removeSignerCred, requestModelId, resolveModelSource, rewriteRequestModel, saveSignerCred } from "./lib/model-sources.mjs"
import { DECISION_MODELS, IMAGE_MODELS, MODELS, configModel, isDecisionId, isResponsesId, providerModel, publicModelId, upstreamModelId } from "./lib/models.mjs"
import { isPreferred } from "./lib/preferred.mjs"
import { CLIENTS, probe } from "./lib/probe.mjs"
import { captureCookies, dayRange, fetchModelRates, fetchMonthQuota, fetchQuota, fetchUsageStats, gatewayBase, panelBase, quotaLeft, sameJar, shapeQuota } from "./lib/quota.mjs"
import { clientUA } from "./lib/user-agent.mjs"

// provider is the plugin's name, the one magpie uses to find it in its
const PROVIDER = "baidu-oneapi"
// every non-GPT chat model is served on the gateway's Anthropic Messages
// endpoint; GPT chat models use OpenAI's Responses endpoint (@ai-sdk/openai)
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

// a source with no signer of its own is signed through the first of these that can.
const PREFER = ["ducc", "ducx"]
// the sources that sign a header of their own: a client with a local binary
// (lib/probe.mjs), or du-generate-auth as one of the agents (lib/generate.mjs).
const REAL = [...Object.keys(CLIENTS), ...Object.keys(GENERATED)]
// BORROWABLE are the sources a header signed as another agent may be billed as:
// the gateway takes their source field as it is, where a header billed as ducc
// or ducx that wasn't signed as it is logged as "<source>-untrusted", and one
// billed as any other source is refused (docs/SOURCES.md).
const BORROWABLE = ["dush", "duoc", "dupi", "ai-worker", "ai-search", "ai-chat-box", "hermes"]
// the sources an account can be, in the order the sign-in offers them: those
// that sign a header of their own, then the ones borrowed from ducc or ducx
// with their header's source field overwritten.
const BILLABLE = [...REAL, ...BORROWABLE]
// agentOf is a source's agent: what a generate-* source signs and is billed as
// (its header's source), any other source being its own. The agent also decides
// the User-Agent (lib/user-agent.mjs), whatever the request is later billed as:
// claude-cli is only ever ducc's.
const agentOf = (source) => GENERATED[source] ?? source
// sign has a source sign a new header: through its client or du-generate-auth.
const sign = (source) => (GENERATED[source] ? generate(source) : probe(source, { stopOnCredentials: true }))
// the sign-in choice that captures the quota cookies instead of a source.
const QUOTA_CHOICE = "__quota__"
// the name of an account whose header carried no username; the quota panel is
// then asked by cookie alone, not literally for a user named "me".
const NO_USERNAME = "me"

// credOf is one signing's credentials, kept with its own 7-day expiry.
const credOf = (source, cred) => {
  const own = fieldOf(cred.header, "source")
  if (own && own !== agentOf(source)) throw new Error(`${source} returned a header for another source`)
  const issued = Number(cred.issued)
  if (!Number.isFinite(issued) || issued <= 0) throw new Error(`${source} returned an invalid signing time`)
  const expires = issued + HEADER_TTL
  if (expires <= Date.now()) throw new Error(`the returned header expired at ${stamp(expires)}`)
  return { access: cred.token, header: cred.header, expires }
}

// isAccount is whether auth is an account of this version: one with a signer to
// renew it, which is all the quota and a renewal need.
const isAccount = (auth) => auth?.type === "oauth" && !!auth.signer
// canSend is whether a request can go out on the account: it also holds a token and a header.
const canSend = (auth) => isAccount(auth) && !!auth.access && !!auth.header

const expiredCred = (cred) => !(Number(cred?.expires) > Date.now())
const issuedOfCred = (cred) => Number(cred?.expires) - HEADER_TTL || 0

// withSource is a signed header with its source field set to another source.
function withSource(header, source) {
  try {
    return JSON.stringify({ ...JSON.parse(header), source })
  } catch {
    return header
  }
}

// billedHeader is a header as an account of source bills it: its source field
// the agent of source. A header signed as that agent keeps its own; one signed
// as another agent gets the field set, which only the sources in BORROWABLE
// allow. It throws for any other, and for a header that names no source of its
// own, which can't be borrowed.
function billedHeader(source, signer, header) {
  const agent = agentOf(source)
  const own = fieldOf(header, "source")
  if (own === agent) return header
  if (agentOf(signer) !== agent) {
    if (!own) throw new Error(`${signer} signed a header with no source; it can't be billed as ${source}`)
    if (!BORROWABLE.includes(agent)) throw new Error(`a header ${signer} signed can't be billed as ${source}; the gateway ${agent === "ducc" || agent === "ducx" ? `logs it as ${agent}-untrusted` : "refuses it"}`)
  }
  return withSource(header, agent)
}

// accountIdOf is the name of an account, "<user> - <source>": magpie names an
// account from it, so the accounts of one user read as the sources they are, and
// signing in to a source again replaces that source's account and no other.
const accountIdOf = (source, header) => `${fieldOf(header, "username") || NO_USERNAME} - ${source}`

// accountOf is the account of a source, from what signer signed for it.
function accountOf(source, signer, cred) {
  const header = billedHeader(source, signer, cred.header)
  return {
    type: "oauth",
    accountId: accountIdOf(source, header),
    refresh: randomUUID(),
    source,
    signer,
    access: cred.access,
    header,
    expires: cred.expires,
  }
}
// PI_HEADERS are what pi (dupi) sends besides its User-Agent: the two its
// Anthropic client always adds.
const PI_HEADERS = { "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }
// credentials are what a request carries: the token as both key headers, the
// comate_custom_header that was signed, and the User-Agent of the agent that
// signed it — never magpie's (the gateway sets magpie/<version>) nor Bun's
// (what a fetch without one gets) — with pi's own headers when it signed.
function credentials(cur) {
  const agent = agentOf(cur.signer)
  return {
    "x-api-key": cur.access,
    authorization: `Bearer ${cur.access}`,
    comate_custom_header: cur.header,
    "user-agent": clientUA(cur.header, agent),
    ...(agent === "dupi" ? PI_HEADERS : {})
  }
}

// upgraded is an account an older version saved, seen as one source's account.
// The first had one source and header on the account itself. The second held
// every signed source (sources), the one billed as (active) and the quota
// cookies: its active source stays, as an account of its own, and the others
// are signed in again as accounts.
function upgraded(auth) {
  if (auth?.type !== "oauth") return auth
  if (auth.signer) {
    // named "<source> · <user>" by the first of this version: renamed, as it is used
    const first = `${auth.source} · ${fieldOf(auth.header, "username") || NO_USERNAME}`
    return auth.accountId === first ? { ...auth, accountId: accountIdOf(auth.source, auth.header) } : auth
  }
  if (!auth.sources) {
    if (!REAL.includes(auth.source) || !auth.access || !auth.header) return auth
    return { ...auth, ...accountOf(auth.source, auth.source, auth), refresh: auth.refresh, expires: auth.expires }
  }
  const signed = REAL.filter((s) => auth.sources[s])
  const source = auth.active ?? signed[0]
  const signer = auth.sources[source] ? source : (signed.find((s) => !expiredCred(auth.sources[s])) ?? signed[0])
  if (!source || !signer) return auth
  const { access, header, expires } = auth.sources[signer]
  return { ...accountOf(source, signer, { access, header, expires }), refresh: auth.refresh }
}

// current is the account getAuth gives, in the shape this version keeps. One
// an older version saved is kept so from now on, and its quota cookies (if
// there are any and none are kept yet) go where every account finds them.
async function current(client, getAuth) {
  const raw = await getAuth()
  const auth = upgraded(raw)
  if (auth !== raw && auth?.signer) {
    try {
      if (Array.isArray(raw.cookies) && raw.cookies.length) await writeCookies(raw.cookies, process.env, null)
      await client.auth.set({ path: { id: PROVIDER }, body: auth })
    } catch {}
  }
  return auth
}

async function signSource(state, source, issued, username) {
  const key = signerKey(source, username)
  const failure = state.failures.get(key)
  if (failure && Date.now() - failure.at < BACKOFF && issued >= failure.since) throw Object.assign(new Error(failure.why), { backoff: true })
  let flight = state.flights.get(key)
  if (!flight) {
    flight = sign(source).then((raw) => {
      const cred = credOf(source, raw)
      if (!sameUser(cred, username)) throw new Error(`${source} signed for another user`)
      state.failures.delete(key)
      return cred
    }).catch((error) => {
      state.failures.set(key, { at: Date.now(), since: -Infinity, why: error.message })
      throw error
    }).finally(() => state.flights.delete(key))
    state.flights.set(key, flight)
  }
  const cred = await flight
  if (issuedOfCred(cred) <= issued) {
    const why = `${source} gave back a header no newer than the one kept (${stamp(issuedOfCred(cred))}); its auth server may be down`
    state.failures.set(key, { at: Date.now(), since: issuedOfCred(cred), why })
    throw new Error(why)
  }
  console.error(`${PROVIDER}: ${source} signed a new comate_custom_header (${stamp(issuedOfCred(cred))})`)
  return cred
}

const signAccount = (state, auth) => signSource(state, auth.signer, issuedOfCred(auth), fieldOf(auth.header, "username"))

// signedFields is what a new signing changes on an account: the token, the
// header (its source still the one the account bills as) and its 7 days.
const signedFields = (auth, cred) => ({ refresh: randomUUID(), access: cred.access, header: billedHeader(auth.source, auth.signer, cred.header), expires: cred.expires })

// renew has the account's signer sign anew and keeps the result on the account
// (client.auth.set saves it whole).
async function renew(state, client, auth) {
  const cred = await signAccount(state, auth)
  const next = { ...auth, ...signedFields(auth, cred) }
  await client.auth.set({ path: { id: PROVIDER }, body: next })
  rememberAccountCred(state, next)
  return next
}

function refusal(message) {
  return new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message } }), {
    status: 401,
    headers: { "content-type": "application/json", "x-magpie-sign-in": "expired" },
  })
}

function decodeHeaderValue(raw) {
  const s = String(raw ?? "").trim()
  if (!s) return ""
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
function unavailable(message) {
  return new Response(JSON.stringify({ type: "error", error: { type: "api_error", message } }), {
    status: 503,
    headers: { "content-type": "application/json" },
  })
}

function loadSignerCreds(state) {
  if (state.signerCreds) return Promise.resolve(state.signerCreds)
  state.signerCredsLoad ??= readSignerCreds()
    .then((disk) => (state.signerCreds = new Map(Object.entries(disk))))
    .finally(() => (state.signerCredsLoad = undefined))
  return state.signerCredsLoad
}

function signersFor(targetSource, accountSigner) {
  if (GENERATED[targetSource]) return [targetSource]
  const gen = Object.keys(GENERATED).find((k) => GENERATED[k] === targetSource)
  const client = CLIENTS[targetSource] ? targetSource : null
  if (GENERATED[accountSigner]) return [gen, client].filter(Boolean)
  return [client, gen].filter(Boolean)
}

const signerKey = (signer, username) => (username ? `${username}\0${signer}` : signer)
const sameUser = (cred, username) => fieldOf(cred?.header, "username") === (username || "")

function rememberAccountCred(state, auth) {
  if (!canSend(auth) || expiredCred(auth) || !REAL.includes(auth.signer)) return
  if (fieldOf(auth.header, "source") !== agentOf(auth.signer)) return
  const username = fieldOf(auth.header, "username")
  if (!username) return
  const key = signerKey(auth.signer, username)
  if (state.rejected.get(key) >= issuedOfCred(auth)) return
  const prev = state.accountCreds.get(key)
  if (prev && Number(prev.expires) > Number(auth.expires)) return
  state.accountCreds.set(key, { access: auth.access, header: auth.header, expires: Number(auth.expires) })
}

function findCachedCred(state, signer, username) {
  const scoped = signerKey(signer, username)
  let latest
  for (const hit of [state.accountCreds.get(scoped), state.signerCreds.get(scoped), state.signerCreds.get(signer)]) {
    if (!hit || !sameUser(hit, username) || fieldOf(hit.header, "source") !== agentOf(signer)) continue
    if (state.rejected.get(scoped) >= issuedOfCred(hit)) continue
    if (!latest || hit.expires > latest.expires) latest = hit
  }
  return latest
}

async function signExternal(state, signer, username, previous) {
  const key = signerKey(signer, username)
  const since = Math.max(issuedOfCred(previous), state.rejected.get(key) ?? 0)
  const cred = await signSource(state, signer, since, username)
  if (fieldOf(cred.header, "source") !== agentOf(signer)) throw new Error(`${signer} returned no source`)
  state.signerCreds.set(key, cred)
  await saveSignerCred(key, cred).catch(() => {})
  return cred
}

async function resolveExternalSigner(state, targetSource, accountSigner, username) {
  if (!username) throw new Error("cannot verify the account username")
  await loadSignerCreds(state)
  const candidates = signersFor(targetSource, accountSigner)
  // First pass: reuse any fresh cached credential or another signed-in account of the same user
  for (const signer of candidates) {
    const hit = findCachedCred(state, signer, username)
    if (hit && !expiredCred(hit)) return { signer, cred: hit }
  }
  // Second pass: sign on demand through the first available signer (client or generate-*)
  const errors = []
  for (const signer of candidates) {
    const prev = findCachedCred(state, signer, username)
    try {
      const cred = await signExternal(state, signer, username, prev)
      return { signer, cred }
    } catch (e) {
      errors.push(e)
    }
  }
  if (errors.length === 0) throw new Error(`no signer available for ${targetSource}`)
  const message = [...new Set(errors.map((e) => e?.message ?? String(e)))].join("; ")
  const allBackoff = errors.every((e) => e?.backoff)
  throw Object.assign(new Error(message), allBackoff ? { backoff: true } : {})
}

async function invalidateExternalSigner(state, cur) {
  const username = fieldOf(cur.header, "username")
  const rejectedKey = signerKey(cur.signer, username)
  state.rejected.set(rejectedKey, Math.max(state.rejected.get(rejectedKey) ?? 0, issuedOfCred(cur)))
  for (const map of [state.signerCreds, state.accountCreds]) {
    for (const key of [rejectedKey, cur.signer]) {
      const cached = map.get(key)
      if (cached?.access === cur.access && cached.header === cur.header) map.delete(key)
    }
  }
  await removeSignerCred([rejectedKey, cur.signer], cur).catch(() => {})
}

async function renewExternalSigner(state, cur) {
  await invalidateExternalSigner(state, cur)
  const username = fieldOf(cur.header, "username")
  const latest = findCachedCred(state, cur.signer, username)
  if (latest && !expiredCred(latest)) return { ...cur, ...latest }
  if (issuedOfCred(cur) >= Date.now() - (Date.now() % 60e3)) return null
  return { ...cur, ...await signExternal(state, cur.signer, username, cur) }
}

async function refreshCachedSigners(state, auth) {
  const username = fieldOf(auth.header, "username")
  const { exact, globs } = state.modelRules
  const targets = [...exact.values(), ...globs.map((rule) => rule.source)].filter((target) => REAL.includes(target))
  if (!username || !targets.length) return
  const active = new Set(targets.flatMap((target) => signersFor(target, auth.signer)))
  const creds = await loadSignerCreds(state)
  for (const signer of active) {
    if (signer === auth.signer) continue
    const cached = findCachedCred(state, signer, username)
    if (!cached || cached.expires - Date.now() > RENEW_LEAD) continue
    if (cached !== creds.get(signerKey(signer, username)) && cached !== creds.get(signer)) continue
    try {
      await signExternal(state, signer, username, cached)
    } catch {}
  }
}

async function resolveRequestTarget(state, client, auth, targetSource) {
  const ensureAccount = async () => {
    if (!expiredCred(auth)) return { ok: true, auth }
    try {
      return { ok: true, auth: await renew(state, client, auth) }
    } catch (e) {
      return { ok: false, error: refusal(`${PROVIDER}: the header expired and could not be renewed (${e?.message ?? e}). Check ${auth.signer}, then sign in to ${PROVIDER} again.`) }
    }
  }
  if (!targetSource || targetSource === auth.source) {
    const res = await ensureAccount()
    return res.ok ? { cur: res.auth, auth: res.auth, kind: "account" } : { error: res.error }
  }
  const reuseSigner =
    (!REAL.includes(targetSource) && BORROWABLE.includes(targetSource)) ||
    (agentOf(targetSource) === agentOf(auth.signer) && (!GENERATED[targetSource] || targetSource === auth.signer))
  if (reuseSigner) {
    const res = await ensureAccount()
    if (!res.ok) return { error: res.error }
    const header = billedHeader(targetSource, res.auth.signer, res.auth.header)
    return { cur: { ...res.auth, source: targetSource, header }, auth: res.auth, kind: "borrowed", targetSource }
  }
  try {
    const { signer, cred } = await resolveExternalSigner(state, targetSource, auth.signer, fieldOf(auth.header, "username"))
    const header = billedHeader(targetSource, signer, cred.header)
    return { cur: { ...auth, source: targetSource, signer, access: cred.access, header, expires: cred.expires }, auth, kind: "external", targetSource }
  } catch (e) {
    if (state.modelRules.fallback === "error") {
      return { error: unavailable(`${PROVIDER}: model requires source ${targetSource}, but signing failed (${e?.message ?? e})`) }
    }
    if (!e?.backoff) console.error(`${PROVIDER}: could not sign ${targetSource} (${e?.message ?? e}); falling back to ${auth.source}`)
    const res = await ensureAccount()
    return res.ok ? { cur: res.auth, auth: res.auth, kind: "account" } : { error: res.error }
  }
}

// send makes a request with the account's header. One past its 7 days is
// renewed first; the request is refused when its signer can't sign one, and
// magpie then moves on to another account. A 401 or 403 is retried once, with
// the header signed anew.
async function send(state, client, getAuth, input, init = {}) {
  let auth = await current(client, getAuth)
  if (!canSend(auth)) return refusal(`${PROVIDER}: not signed in. Sign in to ${PROVIDER} again.`)
  rememberAccountCred(state, auth)
  const request = input instanceof Request ? input : undefined
  const headers = new Headers(init.headers ?? request?.headers)
  const session = headers.get(SESSION_HEADER)?.trim()
  headers.delete(SESSION_HEADER)
  const headerModel = decodeHeaderValue(headers.get(MODEL_HEADER))
  headers.delete(MODEL_HEADER)
  const method = init.method ?? request?.method ?? "GET"
  const url = request?.url ?? String(input)
  const cleanPath = url.split(/[?#]/, 1)[0]
  const withSession = method.toUpperCase() === "POST" &&
    /\/messages\/?$/.test(cleanPath) && !headers.has("content-encoding")
  // the gateway refuses, now and then, a Messages request with no session
  // (SESSION_REQUIRED, 400): one magpie sends with none (a model's test from the
  // GUI) is a conversation of its own, its retry within it
  const messageSession = session || randomUUID()
  const withSystemOneSession = session && method.toUpperCase() === "POST" &&
    /\/systemone\/?$/.test(cleanPath)
  const body = init.body == null && request?.body ? await request.clone().arrayBuffer()
    : init.body instanceof ReadableStream ? await new Response(init.body).arrayBuffer()
    : init.body
  const modelId = headerModel || (await requestModelId({ url, headers, body }))
  const listed = state.listedModels.get(auth.accountId)
  const targetSource = resolveModelSource(modelId, state.modelRules, listed)
  const prepared = await prepareImageRequest({ url, method, headers, body })
  const rewritten = prepared.url !== url
  const normalizedBody = headers.has("content-encoding") || upstreamModelId(modelId, listed) === modelId
    ? prepared.body : rewriteRequestModel(prepared.body, listed)
  const outgoingBody = withSession ? messageSessionBody(normalizedBody, messageSession, auth.accountId ?? auth.source) : normalizedBody
  const go = async (cur) => {
    const outgoingHeaders = new Headers(prepared.headers)
    if (withSystemOneSession && !outgoingHeaders.has("x-oneapi-session-id")) outgoingHeaders.set("x-oneapi-session-id", session)
    if (outgoingBody !== body) outgoingHeaders.delete("content-length")
    for (const [k, v] of Object.entries(credentials(cur))) outgoingHeaders.set(k, v)
    if (outgoingHeaders.has("x-goog-api-key") || prepared.gemini) outgoingHeaders.set("x-goog-api-key", cur.access)
    const baseInit = rewritten ? { ...init, method, signal: init.signal ?? request?.signal } : init
    let res = await fetch(rewritten ? prepared.url : input, { ...baseInit, body: outgoingBody, headers: outgoingHeaders })
    if (prepared.gemini?.stream) {
      if ((res.status === 404 || res.status === 405 || res.status === 501) && prepared.gemini.fallbackUrl) {
        await res.body?.cancel().catch(() => {})
        res = await fetch(prepared.gemini.fallbackUrl, { ...init, method, signal: init.signal ?? request?.signal, body: outgoingBody, headers: outgoingHeaders })
      }
      res = await jsonToSseResponse(res)
    }
    return res
  }
  const resolved = await resolveRequestTarget(state, client, auth, targetSource)
  if (resolved.error) return resolved.error
  auth = resolved.auth
  const cur = resolved.cur
  if (modelId && agentOf(cur.source) !== agentOf(auth.source)) {
    console.error(`${PROVIDER}: ${modelId}: ${agentOf(auth.source)} -> ${agentOf(cur.source)}`)
  }
  const res = await go(cur)
  if (res.status !== 401 && res.status !== 403) return res
  if (res.status === 403) {
    if (resolved.kind === "external") return res
    const detail = await res.clone().json().catch(() => null)
    if (detail?.error?.type === "permission_error" || /collaborative subagents are not allowed/i.test(detail?.error?.message ?? detail?.message ?? "")) return res
  }
  if (resolved.kind === "external") {
    await res.body?.cancel().catch(() => {})
    const replacement = await renewExternalSigner(state, cur).catch(() => null)
    if (replacement) {
      const retry = await go(replacement)
      if (retry.status !== 401) return retry
      await retry.body?.cancel().catch(() => {})
      await invalidateExternalSigner(state, replacement)
    }
    if (state.modelRules.fallback === "error") {
      const blocked = unavailable(`${PROVIDER}: external source ${resolved.targetSource} rejected the request`)
      blocked.headers.set("x-magpie-sign-in", "kept")
      return blocked
    }
    const fallback = await resolveRequestTarget(state, client, auth, null)
    if (fallback.error) return fallback.error
    console.error(`${PROVIDER}: ${resolved.targetSource} rejected the credential, falling back to ${auth.source}`)
    return go(fallback.cur)
  }
  let next
  const latest = await current(client, getAuth)
  if (!canSend(latest) || latest.accountId !== auth.accountId || !sameUser(latest, fieldOf(auth.header, "username"))) return res
  if (!expiredCred(latest) && (latest.header !== auth.header || latest.access !== auth.access)) {
    next = latest
  } else {
    if (issuedOfCred(cur) >= Date.now() - (Date.now() % 60e3)) return res
    try {
      next = await renew(state, client, auth)
    } catch {
      return res
    }
    if (next.header === auth.header && next.access === auth.access) return res
  }
  if (resolved.kind === "borrowed") {
    next = { ...next, source: resolved.targetSource, header: billedHeader(resolved.targetSource, next.signer, next.header) }
  }
  let again
  try {
    again = await go(next)
  } catch {
    return res
  }
  await res.body?.cancel().catch(() => {})
  return again
}

// signed is a source's header as it signs one now: its credentials, or why
// not (it throws).
async function signed(state, source) {
  const cred = await sign(source)
  if (cred.issued && cred.issued + HEADER_TTL <= Date.now()) {
    throw new Error(`${source} gave a header signed at ${stamp(cred.issued)}, past its 7 days; its auth server may be down`)
  }
  const validated = credOf(source, cred)
  const key = signerKey(source, fieldOf(cred.header, "username"))
  state.failures.delete(key)
  state.rejected.delete(key)
  return validated
}

// signAny is the first client that signs, for a sign-in to a source that has
// no signer of its own (or to the quota); it throws the first client's reason
// when none does.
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
// labelOf is how a source reads in the sign-in list: the agent that signs for
// it, then the source the header bills as. A generate-* source is signed as its
// agent by du-generate-auth (gen/<agent>), a borrowed one by ducc's client
// (ducx's when ducc can't sign), its header's source set to it.
const labelOf = (source) => (GENERATED[source] ? `gen/${agentOf(source)} → ${agentOf(source)}` : REAL.includes(source) ? `${source} → ${source}` : `${PREFER[0]} → ${source}`)
// signIn is the sign-in for Baidu OneAPI. Its select asks which source the new
// account is for, or 额度查询 to read the spend. A source with a signer of its
// own (ducc, ducx, generate-*) runs it; any other is signed through the first
// client that can, its header's source set to the one chosen. Each makes the
// account of that source, replacing the one it had and leaving the others.
// 额度查询 opens a browser once for the quota cookies, kept for every account,
// and makes the account of the client that signed, since a sign-in makes one.
function signIn(state) {
  return {
    type: "oauth",
    label: "Baidu OneAPI",
    prompts: [
      {
        type: "select",
        key: "source",
        message: "计费源,每个源一个账号(或登录查看额度)",
        options: [...BILLABLE.map((s) => ({ label: labelOf(s), value: s })), { label: "额度查询(浏览器登录)", value: QUOTA_CHOICE }],
      },
    ],
    async authorize(inputs) {
      const choice = (inputs?.source ?? "").trim() || "ducc"
      const quota = choice === QUOTA_CHOICE
      return {
        url: "",
        instructions: quota
          ? "先从 ego lite 导入 OneAPI 的登录 cookie，导入不了再打开浏览器登录(统一认证)…"
          : GENERATED[choice]
            ? `用 du-generate-auth 取 ${GENERATED[choice]} 的 header,计费记为 ${GENERATED[choice]}…`
            : `读取 ${REAL.includes(choice) ? choice : "ducc/ducx"} 的 header,计费记为 ${choice}…`,
        method: "auto",
        async callback() {
          try {
            if (!quota && !BILLABLE.includes(choice)) return { type: "failed", error: `unknown source ${choice}; pick one of ${BILLABLE.join(", ")}` }
            let source = choice
            let signer = choice
            let cred
            if (quota || !REAL.includes(choice)) {
              ;[signer, cred] = await signAny(state)
              if (quota) source = signer
            } else {
              cred = await signed(state, choice)
            }
            const account = accountOf(source, signer, cred)
            // ego lite signed in to the panel gives its cookies: no browser of ours opens
            if (quota) {
              // why ego lite gave none goes with the browser's failure, which alone
              // would hide that its cookie flag is all that was missing
              let egoWhy = ""
              const jar = await egoCookies(panelBase()).catch(async (e) => {
                egoWhy = e?.message === "ego-browser not found" ? "" : e?.message ?? String(e)
                try {
                  return await captureCookies()
                } catch (c) {
                  throw new Error(egoWhy ? `${c?.message ?? c} (ego lite: ${egoWhy})` : (c?.message ?? String(c)))
                }
              })
              await writeCookies(jar)
              state.egoFailed = 0
              state.egoWhy = ""
            }
            // the rates read without them are read again on the next list
            if (quota) state.rates = undefined
            return { ...account, type: "success" }
          } catch (e) {
            return { type: "failed", error: e?.message ?? String(e) }
          }
        },
      }
    },
  }
}

// keepCookies saves the quota cookies the SSO re-minted, in the one place
// every account reads them from. It is only a courtesy to the next ask, so a
// failure to save is not the usage's.
const keepCookies = (cookies, expected) => writeCookies(cookies, process.env, expected).catch(() => {})

// ego lite, once it failed to give its cookies (not running, its cookie flag
// off, not signed in), isn't asked again for this long: each ask opens a tab in it
const EGO_BACKOFF = 60 * 60e3

// importEgo is the cookies ego lite holds for the panel (lib/ego.mjs), kept
// from then on in place of was (the cookies kept, if any). null when ego lite
// gives none, or only was again, or failed within EGO_BACKOFF. The run is one
// for every caller at once, on its own time (egoCookies' 15s): a caller whose
// signal ends stops waiting for it, but neither ends the run nor counts as
// ego lite failing.
async function importEgo(state, was, signal) {
  if (Date.now() - state.egoFailed < EGO_BACKOFF) return null
  state.ego ??= egoCookies(panelBase())
    .then((jar) => ((state.egoFailed = 0), (state.egoWhy = ""), jar))
    .catch((e) => ((state.egoFailed = Date.now()), (state.egoWhy = e?.message === "ego-browser not found" ? "" : (e?.message ?? String(e))), null))
    .finally(() => (state.ego = undefined))
  const run = state.ego
  const jar = await (signal ? Promise.race([run, aborted(signal)]) : run)
  if (!jar) return null
  // the cookies that lapsed, given back by ego lite: no better than none, and
  // not asked for again within EGO_BACKOFF either
  if (was && sameJar(was, jar)) {
    state.egoFailed = Date.now()
    state.egoWhy = "ego lite has only the cookies that lapsed; sign in to OneAPI in it"
    return null
  }
  if (await keepCookies(jar, was) === false) return readCookies()
  return jar
}

// aborted resolves null once signal ends
const aborted = (signal) =>
  new Promise((res) => (signal.aborted ? res(null) : signal.addEventListener("abort", () => res(null), { once: true })))

// cookiesKept is the 额度查询 cookies kept, or, when none are, ego lite's
// (importEgo): ego lite is asked only while there are none, or once they lapse
// (panelSession). null is neither.
async function cookiesKept(state, signal) {
  return (await readCookies()) ?? importEgo(state, null, signal)
}

// panelSession asks the panel with the cookies kept, one ask after another,
// each going on from the cookies the one before left: the SSO re-mints the
// session on a redirect only once. Cookies that no longer sign in are swapped,
// once, for ego lite's (importEgo) and the ask made again with them. done()
// keeps the cookies that changed.
function panelSession(state, kept, signal) {
  let jar = kept
  let swapped = false
  const onJar = (grown) => (jar = grown)
  return {
    async ask(fn) {
      try {
        return await fn(jar, onJar)
      } catch (e) {
        if (!e?.expired || swapped) throw e
        swapped = true
        const fresh = await importEgo(state, kept, signal)
        if (!fresh) throw e
        kept = jar = fresh
        return fn(jar, onJar)
      }
    },
    done: () => (sameJar(kept, jar) ? undefined : keepCookies(jar, kept)),
  }
}

// the model rates are the user's, the same on every account: read once for all
// of them and kept this long
const RATES_TTL = 5 * 60e3

// modelRates is each model's rate (lib/quota.mjs fetchModelRates), read with
// the 额度查询 cookies (cookiesKept); none without them or when the panel
// doesn't answer. It never throws: an expired error out of provider.models
// would mark the account's sign-in refused, and the cookies are not the account's.
function modelRates(state) {
  const kept = state.rates
  if (kept?.value && Date.now() - kept.at < RATES_TTL) return Promise.resolve(kept.value)
  if (kept?.flight) return kept.flight
  // a panel that failed is not asked again for RATES_TTL either; no cookies is
  // looked for again at once, so a new 额度查询 sign-in counts on the next list
  const flight = (async () => {
    // one deadline for ego lite and the panel both: the host gives the models hook 20s
    const signal = AbortSignal.timeout(15_000)
    const cookies = await cookiesKept(state, signal)
    if (!cookies) return new Map()
    let rates = new Map()
    try {
      const panel = panelSession(state, cookies, signal)
      rates = await panel.ask((jar, onJar) => fetchModelRates(jar, { onJar, signal }))
      await panel.done()
    } catch {}
    if (state.rates?.flight === flight) state.rates = { value: rates, at: Date.now() }
    return rates
  })()
    .catch(() => new Map())
    .finally(() => state.rates?.flight === flight && (state.rates = undefined))
  state.rates = { flight }
  return flight
}

const withRate = (model, rate) => {
  if (rate !== undefined) return { ...model, rate }
  if (!model || !("rate" in model)) return model
  const { rate: _rate, ...rest } = model
  return rest
}

const withSourceTag = (model, source) => {
  if (source) return { ...model, tag: agentOf(source) }
  if (!model || !("tag" in model)) return model
  const { tag: _tag, ...rest } = model
  return rest
}

export const BaiduOneAPIPlugin = async ({ client }, options) => {
  // the signing in flight and the signings that failed, of every account (by
  // source); an account's own state is only what getAuth gives for it; the
  // model rates read last (modelRates), ego lite's cookies state, and the
  // per-model source routing rules from Settings → Plugins → Options.
  const modelRules = parseModelOptions(options, BILLABLE, { warn: (msg) => console.error(`${PROVIDER}: ${msg}`) })
  const state = { flights: new Map(), failures: new Map(), rejected: new Map(), rates: undefined, ego: undefined, egoFailed: 0, egoWhy: "", modelRules, listedModels: new Map(), signerCreds: undefined, signerCredsLoad: undefined, accountCreds: new Map() }
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Baidu OneAPI",
        npm: NPM,
        api: baseURL(),
        website: panelBase(),
        decide: true,
        models: Object.fromEntries(
          [...MODELS, ...IMAGE_MODELS, ...DECISION_MODELS].map(([id]) => {
            const publicId = publicModelId(id)
            return [publicId, withSourceTag(configModel(publicId), resolveModelSource(publicId, state.modelRules))]
          }),
        ),
      }
    },
    async "chat.headers"(input, output) {
      const id = (input.model?.providerID ?? input.provider?.info?.id)?.split("#", 1)[0]
      if (id === PROVIDER || id === `${PROVIDER}-plugin`) {
        if (input.sessionID) output.headers[SESSION_HEADER] = input.sessionID
        const model = input.model?.id || input.message?.model?.modelID
        if (model) output.headers[MODEL_HEADER] = encodeURIComponent(model)
      }
    },
    auth: {
      provider: PROVIDER,
      icon: ICON,
      methods: [signIn(state)],
      // runs once for each account, with its own getAuth
      async loader(getAuth) {
        const auth = await current(client, getAuth)
        if (!canSend(auth)) return {}
        rememberAccountCred(state, auth)
        return {
          baseURL: baseURL(),
          apiKey: auth.access,
          headers: credentials(auth),
          fetch: (input, init) => send(state, client, getAuth, input, init),
        }
      },
      // magpie's own hook, run for each account: the user's monthly quota, from
      // the open API by the header's username, no sign-in needed. Today's and
      // the week's spend and each client's come only with the cookies the
      // 额度查询 sign-in captured — they re-mint a session on their own
      // (lib/quota.mjs) and are the same for every account (lib/cookies.mjs) —
      // and without them, or once they no longer sign in, the card is the
      // month's quota alone. A header with no username leaves the quota to the
      // cookies too, so then it asks magpie for that sign-in.
      async usage(getAuth, provider, options) {
        const auth = await current(client, getAuth)
        if (!isAccount(auth)) return {}
        // the quota is the user's, the same on every account: shown on the one magpie
        // marks preferred (lib/preferred.mjs), the others have none
        if (!(await isPreferred(provider?.id || PROVIDER, auth.accountId))) return {}
        const username = fieldOf(auth.header, "username")
        // a missing or lapsed quota login is the quota's trouble, not the account's:
        // its token is fine, and magpie stops asking an account it was told is signed out
        const signal = options?.signal
        const kept = signal?.aborted ? await readCookies() : await cookiesKept(state, signal)
        if (!username && !kept) return { error: "登录「额度查询」以查看额度(会打开浏览器)", signIn: "kept" }
        try {
          // lapsed cookies are swapped for ego lite's (panelSession)
          const panel = kept && panelSession(state, kept, signal)
          const range = dayRange()
          const askStats = () =>
            !kept
              ? Promise.resolve(null)
              : panel.ask((jar, onJar) => fetchUsageStats(jar, { username, from: range.from, to: range.today, onJar, signal })).catch((e) => {
                  if (e?.expired && !username) throw e
                  return null
                })
          // with a username, the open API takes no cookies and runs alongside the
          // statistics; with none, quota_info runs first so its redirect re-mints once
          let data, stats
          if (username) {
            ;[data, stats] = await Promise.all([fetchMonthQuota({ username, token: auth.access, signal }), askStats()])
          } else {
            data = await panel.ask((jar, onJar) => fetchQuota(jar, { onJar, signal }))
            stats = await askStats()
          }
          await panel?.done()
          // magpie names the account on its card from `user`: the account's own name, not the panel's
          return { ...shapeQuota(data, { stats, range, left: quotaLeft() }), user: auth.accountId, signIn: "kept" }
        } catch (e) {
          if (e?.expired) return { error: `额度登录已过期,请重新登录「额度查询」${state.egoWhy ? `(ego lite: ${state.egoWhy})` : ""}`, signIn: "kept" }
          return { error: e?.message ?? String(e), signIn: "kept" }
        }
      },
      // run by magpie from RENEW_LEAD before the account's header expires, with
      // the account as saved: its source signs anew, and the fields that change
      // merge into the account. A source within BACKOFF of a run that failed is
      // left quiet; any other failure is thrown, so magpie sees it.
      async refresh(stored) {
        const auth = upgraded(stored)
        if (!isAccount(auth)) return undefined
        let cred
        try {
          cred = await signAccount(state, auth)
        } catch (e) {
          if (e?.backoff) return undefined
          throw e
        }
        const fields = signedFields(auth, cred)
        rememberAccountCred(state, { ...auth, ...fields })
        await refreshCachedSigners(state, auth)
        return { ...(auth === stored ? {} : auth), ...fields }
      },
      refreshLead: RENEW_LEAD,
    },
    provider: {
      id: PROVIDER,
      // runs once for each account, with its own login
      async models(provider, { auth, signal } = {}) {
        const acc = upgraded(auth)
        if (!canSend(acc)) return provider.models
        rememberAccountCred(state, acc)
        // asked alongside the gateway's list, within the same 10s
        const rates = signal?.aborted ? Promise.resolve(new Map()) : modelRates(state)
        let list
        try {
          const timeout = AbortSignal.timeout(10_000)
          const res = await fetch(`${baseURL()}/models`, {
            headers: { ...credentials(acc), "anthropic-version": "2023-06-01" },
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          })
          if (!res.ok) return provider.models
          const body = await res.json()
          list = body?.data ?? body?.models
        } catch {
          return provider.models
        }
        const ids = (Array.isArray(list) ? list : [])
          .map((m) => (typeof m === "string" ? { id: m } : m))
          .filter((m) => typeof m?.id === "string" && m.id)
        const tpl = Object.values(provider.models).find((m) => !m?.decides && (!m?.api?.npm || m.api.npm === NPM)) ?? Object.values(provider.models)[0]
        if (ids.length === 0 || !tpl) return provider.models
        const builtinExtra = new Set([...IMAGE_MODELS, ...DECISION_MODELS].map(([id]) => id))
        const listedIds = new Set(ids.map((m) => m.id))
        const hiddenVariants = MODELS.map(([id]) => id).filter((id) => {
          const base = id.endsWith("-低风控") ? id.slice(0, -"-低风控".length) : ""
          return base && listedIds.has(base) && !listedIds.has(id) && !builtinExtra.has(id)
        })
        const userModels = (await readUserModels(provider?.id || PROVIDER)).map((id) => upstreamModelId(id, listedIds))
        const extraModels = [...new Set([...hiddenVariants, ...userModels])].filter((id) => !listedIds.has(id) && !builtinExtra.has(id))
        // by the exact id: squash would give "DeepSeek-V4-Flash" the rate of "DeepSeek-V4-Flash-内部"
        const rateOf = await rates
        const entry = (upstreamId, name = "") => {
          const publicId = publicModelId(upstreamId, listedIds)
          const rate = rateOf.get(upstreamId) ?? rateOf.get(publicId)
          const existing = provider.models[publicId]
          const baseModel =
            isDecisionId(publicId) || isResponsesId(publicId) || !existing || publicId !== upstreamId || upstreamModelId(publicId) !== publicId
              ? providerModel(publicId, { tpl: existing ?? tpl, name, url: baseURL(), npm: NPM, upstream: upstreamId })
              : existing
          return [publicId, withSourceTag(withRate(baseModel, rate), resolveModelSource(publicId, state.modelRules, listedIds))]
        }
        const models = Object.fromEntries([
          ...ids
            .filter((m) => !builtinExtra.has(m.id))
            .map((m) => entry(m.id, typeof m.name === "string" ? m.name : "")),
          ...extraModels.map((id) => entry(id)),
          ...IMAGE_MODELS.map(([id]) => [id, withSourceTag(withRate(providerModel(id, { tpl: provider.models[id] ?? tpl, url: baseURL(), npm: NPM }), rateOf.get(id)), resolveModelSource(id, state.modelRules))]),
          ...DECISION_MODELS.map(([id]) => [id, withSourceTag(withRate(providerModel(id, { tpl: provider.models[id] ?? tpl, url: baseURL(), npm: NPM }), rateOf.get(id)), resolveModelSource(id, state.modelRules))]),
        ])
        if (!signal?.aborted) state.listedModels.set(acc.accountId, listedIds)
        return models
      },
    },
  }
}
