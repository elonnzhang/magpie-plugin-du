import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const script = readFileSync(new URL("../panel/app.js", import.meta.url), "utf8")

class Element {
  children = []
  handlers = {}
  dataset = {}
  classList = { add() {}, remove() {}, toggle() {} }
  set textContent(value) { this.text = value; this.children = [] }
  get textContent() { return this.text }
  append(...items) { this.children.push(...items) }
  appendChild(item) { this.append(item) }
  addEventListener(name, handler) { this.handlers[name] = handler }
  querySelector(selector) { return this.children.find((item) => `.${item.className}` === selector) }
  setAttribute() {}
  focus() {}
}

async function openPanel(options) {
  const elements = {}
  const document = Object.assign(new Element(), {
    documentElement: { lang: "en" },
    getElementById(id) { return elements[id] ??= new Element() },
    createElement() { return new Element() },
    querySelectorAll(selector) { return selector === "#rulesList .rule-row" ? elements.rulesList.children : [] },
  })
  await runInNewContext(script, { document, window: { magpie: options && { options } } })
  return elements
}

test("missing bridge or failed reads cannot overwrite existing options, retry enables saving", async () => {
  const missing = await openPanel()
  expect(missing.saveBtn.disabled).toBe(true)
  expect(missing.status.className).toContain("err")
  let writes = 0
  const options = { get: async () => { throw new Error() }, set: async () => { writes++ } }
  const panel = await openPanel(options)
  await panel.saveBtn.handlers.click()
  expect(writes).toBe(0)
  expect(panel.retryBtn.hidden).toBe(false)
  options.get = async () => ({ modelSources: {} })
  await panel.retryBtn.handlers.click()
  await panel.saveBtn.handlers.click()
  expect(writes).toBe(1)
})

test("a delayed save preserves later edits, rule order and unrelated options", async () => {
  const writes = []
  let finish
  const panel = await openPanel({
    get: async () => ({ modelSources: { "gpt-*": "ducx", "*": "ducc" }, unrelated: true }),
    set: (payload) => {
      writes.push(payload)
      return new Promise((resolve) => { finish = () => resolve(payload) })
    },
  })
  const pending = panel.saveBtn.handlers.click()
  await panel.saveBtn.handlers.click()
  panel.addBtn.handlers.click()
  finish()
  await pending
  expect(writes).toHaveLength(1)
  expect(writes[0].unrelated).toBe(true)
  expect(writes[0].modelSourceRules.map((rule) => rule.pattern)).toEqual(["gpt-*", "*"])
  expect(panel.rulesList.children).toHaveLength(3)
  expect(panel.status.className).toContain("dirty")
})
