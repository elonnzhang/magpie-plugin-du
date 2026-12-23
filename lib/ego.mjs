// The 额度查询 cookies taken from ego lite, the browser the user may already be
// signed in to OneAPI with, so no browser of the plugin's need open: `ego-browser
// nodejs` runs a script that reads the browser's cookies over its DevTools
// protocol. It is done once, when no cookies are kept (index.mjs); the panel is
// then asked with them alone. ego lite gives out cookies only with its flag
// ego://flags/#allow-ego-node-cdp-cookie-reads set: without it, this fails.

import { randomUUID } from "node:crypto"
import { delimiter, join } from "node:path"
import { clientHome, run, runnable } from "./probe.mjs"
import { SSO_HOST, oneAPIJar } from "./quota.mjs"

const NAMES = process.platform === "win32" ? ["ego-browser.exe", "ego-browser"] : ["ego-browser"]

// findEgo is the ego-browser to run, or "" when there is none:
// $MAGPIE_ONEAPI_EGO when set (one that isn't an executable turns ego lite
// off), else the one on PATH, else where ego lite's onboarding puts it
// (~/.local/bin, which magpie started from the Dock doesn't have on PATH).
export async function findEgo(env = process.env) {
  const raw = (env.MAGPIE_ONEAPI_EGO ?? "").trim()
  if (raw) {
    const path = /^~[\\/]/.test(raw) ? join(clientHome(env), raw.slice(2)) : raw
    return (await runnable(path)) ? path : ""
  }
  for (const dir of [...(env.PATH ?? env.Path ?? "").split(delimiter), join(clientHome(env), ".local", "bin")]) {
    for (const name of NAMES) if (dir && (await runnable(join(dir, name)))) return join(dir, name)
  }
  return ""
}

// the line the script's answer is on: ego-browser prints its own lines after it
const MARK = "@@magpie-oneapi "
// every task space the plugin opens is named this and an id
const SPACE = "magpie oneapi "
// a space left open longer than this was a run killed before its finally
const LEFT_AFTER = 60e3

// script is what ego-browser runs: a task space of its own (its name is new
// each time, so runs at once don't meet), a page on the panel, so the SSO
// re-mints a session that lapsed, the panel's cookies, and the space closed
// again. The spaces a killed run left behind (its finally never ran) are
// closed first. Only the cookies the jar keeps (forPanel in lib/quota.mjs,
// again here so the others never leave ego lite) are printed, of those only
// their name, value, domain and path: ego lite is the user's own browser, its
// cookies of every other site are none of the plugin's, and all of them could
// run past what run() reads.
const script = (origin, host) => `
const host = ${JSON.stringify(host)}, sso = ${JSON.stringify(SSO_HOST)};
const bare = (d) => String(d ?? "").replace(/^\\./, "").toLowerCase();
const under = (h, d) => h === bare(d) || h.endsWith("." + bare(d));
const keep = (c) => under(host, c.domain) || under(sso, c.domain) || (c.name === "UUAP_P_TOKEN" && /(^|\\.)baidu-int\\.com$/.test(bare(c.domain)));
for (const s of await listTaskSpaces()) {
  const at = Number(String(s.name ?? "").split(" ").pop());
  if (String(s.name ?? "").startsWith(${JSON.stringify(SPACE)}) && Date.now() - at > ${LEFT_AFTER} && s.ownership === "agent") {
    try { await (await useTaskSpace(s.name)).finish({ keep: [] }); } catch {}
  }
}
const task = await createTaskSpace(${JSON.stringify(SPACE)} + ${JSON.stringify(randomUUID().slice(0, 8))} + " " + Date.now());
let out;
try {
  const page = task.page("p1");
  const refused = (e) => (/not allowed/i.test(String(e?.message)) ? { refused: true } : { error: String(e?.message ?? e).slice(0, 200) });
  // asked once on the blank page first, for the panel's alone: with its flag off, the panel isn't opened at all
  try {
    await page.cdp("Network.getCookies", { urls: [${JSON.stringify(`${origin}/`)}] });
  } catch (e) {
    out = refused(e);
  }
  if (!out) {
    await page.goto(${JSON.stringify(`${origin}/api/status`)});
    if (new URL(await page.url()).origin !== ${JSON.stringify(origin)}) out = { signedOut: true };
    else {
      try {
        const { cookies } = await page.cdp("Network.getAllCookies");
    out = { cookies: cookies.filter(keep).map(({ name, value, domain, path, secure, expires, hostOnly }) => ({ name, value, domain, path, secure, expires, hostOnly })) };
      } catch (e) {
        out = refused(e);
      }
    }
  }
} finally {
  await task.finish({ keep: [] });
}
console.log(${JSON.stringify(MARK)} + JSON.stringify(out));
`

// egoCookies is the 额度查询 cookies as ego lite holds them for the panel at
// base (its URL, a path after the host or not), in the jar's shape. It throws,
// saying why, when ego lite can't give them: no ego-browser, ego lite not
// running, its cookie flag off, or not signed in to OneAPI. ego-browser runs
// with MAGPIE_ONEAPI_HOME as its HOME, as the clients do, to find ego lite.
export async function egoCookies(base, { env = process.env, signal, timeoutMs = 15_000 } = {}) {
  signal?.throwIfAborted()
  const bin = await findEgo(env)
  if (!bin) throw new Error("ego-browser not found")
  const { origin, hostname } = new URL(base)
  const home = env.MAGPIE_ONEAPI_HOME?.trim()
  const r = await run(bin, ["nodejs", "-e", script(origin, hostname)], { env: { ...env, ...(home ? { HOME: home, USERPROFILE: home } : {}) }, timeoutMs, signal })
  // it prints what the script logs on stderr, not stdout
  const line = r.output.split("\n").find((l) => l.startsWith(MARK))
  let out
  try {
    out = line && JSON.parse(line.slice(MARK.length))
  } catch {}
  if (!out) throw new Error(r.timedOut ? "ego-browser timed out" : `ego-browser failed (exit ${r.code})`)
  if (out.signedOut) throw new Error("ego lite is not signed in to OneAPI")
  if (out.refused) throw new Error("ego lite does not give out cookies; enable ego://flags/#allow-ego-node-cdp-cookie-reads and relaunch it")
  if (out.error) throw new Error(`ego-browser: ${out.error}`)
  const jar = oneAPIJar(Array.isArray(out.cookies) ? out.cookies : [], hostname)
  if (!jar) throw new Error("ego lite is not signed in to OneAPI")
  return jar
}
