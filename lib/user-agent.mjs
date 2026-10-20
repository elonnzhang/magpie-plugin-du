// CLIENT_UA is the User-Agent every request this plugin sends carries: the
// one ducc's own Claude Code sends, so the gateway sees one client of its
// own. magpie's (magpie/<version>, the gateway's) and Bun's (Bun/<version>,
// what a fetch with no User-Agent gets) are replaced on the chat request,
// the model list and the quota panel alike. It is ducc's version, so bump
// it with ducc.
export const CLIENT_UA = "claude-cli/2.1.258 (external, sdk-cli)"
