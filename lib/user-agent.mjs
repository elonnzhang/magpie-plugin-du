import { fieldOf } from "./header.mjs"

// The User-Agent every request this plugin sends carries is ducc's own Claude
// Code's, so the gateway sees one client of its own: magpie's (magpie/<version>,
// the gateway's) and Bun's (Bun/<version>, what a fetch with no User-Agent
// gets) are replaced on the chat request, the model list and the quota panel
// alike.

// CLIENT_UA is that User-Agent when the signed header names no version (the
// quota panel is asked with none, and ducx's header carries none): ducc's
// version at the time of writing, 2.1.293.
export const CLIENT_UA = "claude-cli/2.1.293 (external, sdk-cli)"

// clientUA is the User-Agent a request signed with this header carries:
// claude-cli/<sourceVersion> (external, sdk-cli), the version the header says
// ducc signed it at, so the two never differ. A header with no such version
// (or one that isn't a dotted number) gets CLIENT_UA.
export function clientUA(header) {
  const version = fieldOf(header, "sourceVersion")
  return /^\d+(\.\d+){1,3}$/.test(version) ? `claude-cli/${version} (external, sdk-cli)` : CLIENT_UA
}
