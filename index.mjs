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

import { readFileSync } from "node:fs"
import {
  PROVIDER,
  RENEW_LEAD,
  agentOf,
  baseURL,
  canSend,
  createAuthState,
  credentials,
  current,
  modelRates,
  refreshAuth,
  rememberAccountCred,
  send,
  signIn,
  upgraded,
  usageAuth,
} from "./lib/auth.mjs"
import { SESSION_HEADER } from "./lib/message-session.mjs"
import { MODEL_HEADER, readUserModels, resolveModelSource } from "./lib/model-sources.mjs"
import { DECISION_MODELS, IMAGE_MODELS, MODELS, configModel, isDecisionId, isResponsesId, providerModel, publicModelId, upstreamModelId } from "./lib/models.mjs"
import { panelBase } from "./lib/quota.mjs"

// every non-GPT chat model is served on the gateway's Anthropic Messages
// endpoint; GPT chat models use OpenAI's Responses endpoint (@ai-sdk/openai)
const NPM = "@ai-sdk/anthropic"

const ICON = (() => {
  try {
    return `data:image/svg+xml;base64,${readFileSync(new URL("./icon.svg", import.meta.url)).toString("base64")}`
  } catch {
    return undefined
  }
})()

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
  const state = createAuthState(options)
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
      usage: (getAuth, provider, opts) => usageAuth(state, client, getAuth, provider, opts),
      refresh: (stored) => refreshAuth(state, stored),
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
        // a table model the gateway no longer lists is offline, though the user kept it;
        // only ids the table doesn't know are hidden ones worth keeping
        const known = new Set(MODELS.map(([id]) => id))
        const userModels = (await readUserModels(provider?.id || PROVIDER)).map((id) => upstreamModelId(id, listedIds)).filter((id) => !known.has(id))
        const extraModels = [...new Set([...hiddenVariants, ...userModels])].filter((id) => !listedIds.has(id) && !builtinExtra.has(id))
        // by the exact id: squash would give "DeepSeek-V4-Flash" the rate of "DeepSeek-V4-Flash-内部"
        const rateOf = await rates
        const entry = (upstreamId, name = "") => {
          const publicId = publicModelId(upstreamId, listedIds)
          const rate = rateOf.get(upstreamId) ?? rateOf.get(publicId)
          const existing = provider.models[publicId]
          // a table model is rebuilt from its row: magpie hands back what an older table, or the defaults, said
          const baseModel =
            known.has(upstreamId) || isDecisionId(publicId) || isResponsesId(publicId) || !existing || publicId !== upstreamId || upstreamModelId(publicId) !== publicId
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
