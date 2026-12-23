import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { DEFAULT_MODEL_SOURCES } from "../lib/model-sources.mjs"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const read = (path) => readFileSync(join(ROOT, path), "utf8")
const pkg = JSON.parse(read("package.json"))
const MJS = ["index.mjs", ...readdirSync(join(ROOT, "lib")).map((f) => `lib/${f}`)]
const SCRIPTS = ["scripts/du-env", "scripts/du-env.node", "scripts/du-generate-auth"]
// code with its whole-line comments taken out: what it does, not what it says
const code = (path) => read(path).split("\n").filter((l) => !/^\s*(\/\/|#)/.test(l)).join("\n")

// the files a module loads: its relative imports, and what it opens next to itself
function reached(from, seen = new Set()) {
  if (seen.has(from)) return seen
  seen.add(from)
  const text = code(from)
  for (const [, spec] of text.matchAll(/(?:from|import\()\s*"(\.{1,2}\/[^"]+)"/g)) reached(relative(ROOT, join(ROOT, dirname(from), spec)), seen)
  for (const [, spec] of text.matchAll(/new URL\("(\.{1,2}\/[^"]+)", import\.meta\.url\)/g)) seen.add(relative(ROOT, join(ROOT, dirname(from), spec)))
  return seen
}

// the environment variables the plugin and its scripts read
function envRead() {
  const names = new Set()
  for (const f of MJS) {
    for (const [, n] of code(f).matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) names.add(n)
    for (const [, n] of code(f).matchAll(/\benv: "([A-Z][A-Z0-9_]+)"/g)) names.add(n)
  }
  for (const f of SCRIPTS) for (const [, n] of code(f).matchAll(/\$\{?([A-Z][A-Z0-9_]+)/g)) names.add(n)
  return names
}
const USER_FACING = /^(MAGPIE|DU|BAIDU_CC)_/

// the keys du-generate-auth takes from .env, as its case statement lists them
const envFileKeys = () => /case "\$key" in\s*\n\s*([A-Z_ |]+)\)/.exec(read("scripts/du-generate-auth"))[1].split("|").map((k) => k.trim())

describe("the package", () => {
  test("is private: it names intranet hosts, so it is never published", () => {
    expect(pkg.private).toBe(true)
  })

  test("has no dependencies and no build: Bun runs it as checked out", () => {
    for (const k of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) expect(pkg[k], k).toBeUndefined()
    for (const k of Object.keys(pkg.scripts ?? {})) expect(k, k).not.toMatch(/^(pre|post)?(install|prepare|build|prepack|prepublish)/)
  })

  test("ships every file the plugin and its scripts load", () => {
    const covered = (f) => pkg.files.some((e) => f === e || f.startsWith(`${e}/`))
    for (const e of pkg.files) expect(existsSync(join(ROOT, e)), e).toBe(true)
    // a script that hands over to a module names it from the plugin's root
    const modules = SCRIPTS.flatMap((s) => [...code(s).matchAll(/\$root\/([\w./-]+\.mjs)/g)].map((m) => m[1]))
    const files = new Set([pkg.main.replace(/^\.\//, ""), ...modules].flatMap((m) => [...reached(m)]).concat(SCRIPTS))
    for (const f of files) expect(covered(f), f).toBe(true)
  })

  test("carries magpie's card metadata within its byte limits, with icon.svg inlined", () => {
    expect(pkg.magpie.icon).toBe(`data:image/svg+xml;base64,${readFileSync(join(ROOT, "icon.svg")).toString("base64")}`)
    expect(Buffer.byteLength(pkg.magpie.icon)).toBeLessThanOrEqual(1024 * 1024)
    expect(pkg.magpie.name).not.toContain("\n")
    expect(Buffer.byteLength(pkg.magpie.name)).toBeLessThanOrEqual(80)
    for (const lang of ["en", "zh"]) {
      expect(pkg.magpie.summary[lang], lang).not.toContain("\n")
      expect(Buffer.byteLength(pkg.magpie.summary[lang]), lang).toBeLessThanOrEqual(300)
    }
    expect(pkg.magpie.options?.modelSources).toEqual(DEFAULT_MODEL_SOURCES)
    expect(pkg.magpie.panels).toEqual([
      {
        slot: "settings",
        file: "panel/index.html",
        title: "Baidu OneAPI · Model Sources",
        titles: {
          zh: "Baidu OneAPI · 模型计费源",
          "zh-TW": "Baidu OneAPI · 模型計費源",
        },
      },
    ])
    for (const panel of pkg.magpie.panels) {
      expect(existsSync(join(ROOT, panel.file)), panel.file).toBe(true)
      expect(pkg.files.some((e) => panel.file === e || panel.file.startsWith(`${e}/`)), panel.file).toBe(true)
    }
  })

  test("keeps panel/app.js defaults and selectable sources in sync with the plugin", async () => {
    const app = read("panel/app.js")
    const defaultsMatch = /const DEFAULT_MODEL_SOURCES = (\{[\s\S]*?\n\})/.exec(app)
    const groupsMatch = /const SOURCE_GROUPS = (\[[\s\S]*?\n\])/.exec(app)
    expect(defaultsMatch).not.toBeNull()
    expect(groupsMatch).not.toBeNull()
    const panelDefaults = Function(`return (${defaultsMatch[1]})`)()
    const panelGroups = Function(`return (${groupsMatch[1]})`)()
    expect(panelDefaults).toEqual(DEFAULT_MODEL_SOURCES)

    const { BaiduOneAPIPlugin } = await import("../index.mjs?repo-panel-sync")
    const hooks = await BaiduOneAPIPlugin({ client: { auth: { set: async () => {} } } })
    const billable = hooks.auth.methods[0].prompts[0].options.map((o) => o.value).filter((v) => v !== "__quota__")
    const panelSources = panelGroups.flatMap((g) => g.items.map((i) => i.value))
    expect(panelSources).toEqual(billable)
  })
})

describe("the README and the agents' instructions", () => {
  const readme = read("README.md")
  // the agents' file, by the name agents look for at a repository's root
  const docs = ["README.md", "docs/USAGE.md", ["AGENTS", "md"].join(".")].filter((f) => existsSync(join(ROOT, f)))

  test("name only paths that exist", () => {
    for (const doc of docs) {
      for (const [, path] of read(doc).matchAll(/(?<![\w/.:-])((?:lib|scripts|test|docs)\/[\w.-]+(?:\/[\w.-]+)*)/g)) {
        expect(existsSync(join(ROOT, path)), `${doc}: ${path}`).toBe(true)
      }
    }
  })

  test("name only environment variables something reads, and constants the code has", () => {
    const constants = MJS.flatMap((f) => [...code(f).matchAll(/\bconst ([A-Z][A-Z0-9_]+)\b/g)].map((m) => m[1]))
    const known = new Set([...envRead(), ...envFileKeys(), ...constants])
    for (const doc of docs) {
      for (const [, name] of read(doc).matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)) expect(known.has(name), `${doc}: ${name}`).toBe(true)
    }
  })

  test("run only package scripts that exist", () => {
    for (const doc of docs) {
      for (const [, name] of read(doc).matchAll(/`bun run ([\w:-]+)/g)) expect(Object.keys(pkg.scripts), `${doc}: ${name}`).toContain(name)
    }
  })

  test("its table of environment variables, when it has one, has every one a user can set", () => {
    if (!/^## 环境变量/m.test(readme)) return
    for (const name of envRead()) if (USER_FACING.test(name)) expect(readme, name).toContain(`\`${name}\``)
  })
})

describe(".env.example", () => {
  const lines = read(".env.example").split("\n")

  test("lists each key du-generate-auth reads from .env, and no other", () => {
    const keys = lines.map((l) => /^#?\s*([A-Z][A-Z0-9_]+)=/.exec(l)?.[1]).filter(Boolean)
    expect(keys.sort()).toEqual(envFileKeys().sort())
  })

  test("holds no values", () => {
    for (const l of lines.filter((l) => /^[A-Z][A-Z0-9_]+=/.test(l))) expect(l, l).toMatch(/=$/)
  })
})

describe("every file kept in git", () => {
  test("ends with one newline, no blank lines after it", () => {
    const files = Bun.spawnSync(["git", "ls-files"], { cwd: ROOT }).stdout.toString().split("\n").filter(Boolean)
    for (const f of files.filter((f) => existsSync(join(ROOT, f)))) {
      const raw = readFileSync(join(ROOT, f))
      if (raw.includes(0)) continue
      const text = raw.toString("utf8")
      if (text) expect(/[^\n]\n$/.test(text), f).toBe(true)
    }
  })
})

describe("the plugin's own code", () => {
  test("neither reads the login under ~/.comate/login-user nor computes a signature: the clients and the auth server do", () => {
    for (const f of MJS) {
      expect(code(f), f).not.toContain("login-user")
      expect(code(f), f).not.toMatch(/\bcreate(Hmac|Sign)\b/)
    }
  })
})
