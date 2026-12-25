import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const script = readFileSync(new URL("../panel/app.js", import.meta.url), "utf8")

class Element {
  children = []
  handlers = {}
  dataset = {}
  attrs = {}
  classList = { add() {}, remove() {}, toggle() {} }
  set textContent(value) { this.text = value; this.children = [] }
  get textContent() { return this.text }
  append(...items) { this.children.push(...items) }
  appendChild(item) { this.append(item) }
  addEventListener(name, handler) { this.handlers[name] = handler }
  querySelector(selector) { return this.children.find((item) => `.${item.className}` === selector) }
  setAttribute(name, value) { this.attrs[name] = value }
  focus() {}
}

function makeSeg(values) {
  return values.map((value) => Object.assign(new Element(), { dataset: { value } }))
}

async function openPanel(options) {
  const elements = {
    egoSegButtons: makeSeg(["running", "launch", "off"]),
    fallbackSegButtons: makeSeg(["account", "error"]),
  }
  const document = Object.assign(new Element(), {
    documentElement: { lang: "en" },
    getElementById(id) { return elements[id] ??= new Element() },
    createElement() { return new Element() },
    querySelectorAll(selector) {
      if (selector === "#rulesList .rule-row") return elements.rulesList.children
      if (selector === "#egoSeg button") return elements.egoSegButtons
      if (selector === "#fallbackSeg button") return elements.fallbackSegButtons
      return []
    },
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

test("egoLiteImport defaults to running, saves selected mode, and resets to running", async () => {
  const writes = []
  const panel = await openPanel({
    get: async () => ({ modelSources: {} }),
    set: async (payload) => {
      writes.push(payload)
      return payload
    },
  })
  const checked = () => panel.egoSegButtons.find((b) => b.attrs["aria-checked"] === "true")?.dataset.value
  expect(checked()).toBe("running")

  // switch to off and save
  panel.egoSegButtons[2].handlers.click()
  expect(checked()).toBe("off")
  expect(panel.status.className).toContain("dirty")
  await panel.saveBtn.handlers.click()
  expect(writes.at(-1).egoLiteImport).toBe("off")

  // switch to launch via click and save
  panel.egoSegButtons[1].handlers.click()
  expect(checked()).toBe("launch")
  await panel.saveBtn.handlers.click()
  expect(writes.at(-1).egoLiteImport).toBe("launch")

  // reset defaults restores running
  panel.resetBtn.handlers.click()
  expect(checked()).toBe("running")
  await panel.saveBtn.handlers.click()
  expect(writes.at(-1).egoLiteImport).toBe("running")
})
