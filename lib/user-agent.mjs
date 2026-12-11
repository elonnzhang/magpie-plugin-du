import { fieldOf } from "./header.mjs"

// The User-Agent a request this plugin sends carries is its signing client's own,
// so the gateway sees the client it bills: ducc's Claude Code (claude-cli),
// ducx's codex, dush's Anthropic SDK, dupi's pi. magpie's (magpie/<version>, the
// gateway's) and Bun's (Bun/<version>, what a fetch with no User-Agent gets) are
// replaced on the chat request and the model list; the quota panel is asked with ducc's.

// CLIENT_UA is ducc's User-Agent when the signed header names no version (the
// quota panel is asked with none): ducc's version at the time of writing, 2.1.293.
export const CLIENT_UA = "claude-cli/2.1.293 (external, sdk-cli)"

// clientUA is the User-Agent a request signed with this header carries:
// claude-cli/<sourceVersion> (external, sdk-cli), the version the header says
// ducc signed it at, so the two never differ. A header with no such version
// (or one that isn't a dotted number) gets CLIENT_UA.
//
// The exception is the other agents: claude-cli is only ever ducc's, so a header
// signed by ducx (by its client or by du-generate-auth) goes out with codex's
// User-Agent, one signed as dush with the Anthropic JS SDK's, one as dupi with
// pi's, as those clients send them. index.mjs says which agent signed a request's
// header, whatever it is billed as. ducx's version is the one its sourceVersion
// names (ducx 10.168.0.1 is codex 0.168.0, as the sample we were given shows),
// CODEX_VERSION when the header names none (ducx's own client signs none). Its
// system part follows the header's os: darwin is fixed at the macOS we were
// given, linux (and anything else, or none) at the CentOS one; neither is this
// machine's own. dupi's is pi's own, pi/<pi version> (<platform>; node/<node
// version>; <arch>): the samples we were given are pi 1.7.0 on node v22.23.4. Its
// platform follows the header's os: darwin on arm64, linux (and anything else,
// or none) on x64. The header's sourceVersion is dupi's own agent version, not
// pi's, so the User-Agent doesn't take it.
export const CODEX_VERSION = "0.168.0"
export const DUSH_UA = "Anthropic/JS 0.91.1"
export const PI_VERSION = "1.7.0"

const darwin = (os) => /^(darwin|macos)$/i.test(os)
const ducxSystem = (os) => (darwin(os) ? "Mac OS 15.3.1; aarch64" : "CentOS 7.0.0; x86_64")
const piSystem = (os) => (darwin(os) ? "darwin; node/v22.23.4; arm64" : "linux; node/v22.23.4; x64")

function ducxUA(header) {
  const m = /^\d+\.(\d+)\.(\d+)(?:\.\d+)?$/.exec(fieldOf(header, "sourceVersion"))
  return `codex_exec/${m ? `0.${m[1]}.${m[2]}` : CODEX_VERSION} (${ducxSystem(fieldOf(header, "os"))}), originator: codex_exec`
}

export function clientUA(header, agent) {
  if (agent === "ducx") return ducxUA(header)
  if (agent === "dush") return DUSH_UA
  if (agent === "dupi") return `pi/${PI_VERSION} (${piSystem(fieldOf(header, "os"))})`
  const version = fieldOf(header, "sourceVersion")
  return /^\d+(\.\d+){1,3}$/.test(version) ? `claude-cli/${version} (external, sdk-cli)` : CLIENT_UA
}
