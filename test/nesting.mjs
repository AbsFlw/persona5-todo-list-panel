#!/usr/bin/env node
/**
 * End-to-end test for drag-to-nest in the Todo List panel.
 *
 * Serves web/ over HTTP, drives headless Chrome through the DevTools protocol
 * with real mouse input, and checks both the DOM and the persisted document.
 * Run: node test/nesting.mjs [--keep-open]
 *
 * No dependencies: Chrome + Node 22+ (global fetch/WebSocket).
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 8123
const CDP_PORT = 9333
const ORIGIN = `http://127.0.0.1:${PORT}`
const ARTIFACTS = path.join(ROOT, 'test', 'artifacts')

// ------------------------------------------------------------------ setup --

const children = []
function cleanup() {
  for (const child of children) {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

async function waitForHttp(url, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

class Client {
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.exceptions = []
    this.consoleErrors = []
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id)
        if (entry === undefined) return
        this.pending.delete(message.id)
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)))
        else entry.resolve(message.result)
        return
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(message.params.exceptionDetails?.exception?.description
          || message.params.exceptionDetails?.text || 'unknown exception')
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
      }
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression: `(() => { ${expression} })()`,
      returnByValue: true,
      awaitPromise: true,
    })
    if (result.exceptionDetails) {
      throw new Error(`page error: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`)
    }
    return result.result.value
  }

  async mouse(type, x, y, extra = {}) {
    await this.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      pointerType: 'mouse',
      button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
      ...extra,
    })
  }

  async drag(from, to, { steps = 8, pause = 18, beforeRelease } = {}) {
    await this.mouse('mouseMoved', from.x, from.y)
    await this.mouse('mousePressed', from.x, from.y)
    for (let step = 1; step <= steps; step += 1) {
      const x = from.x + ((to.x - from.x) * step) / steps
      const y = from.y + ((to.y - from.y) * step) / steps
      await this.mouse('mouseMoved', x, y)
      await new Promise((resolve) => setTimeout(resolve, pause))
    }
    let failure = null
    if (beforeRelease) {
      try {
        await beforeRelease()
      } catch (error) {
        failure = error
      }
    }
    await this.mouse('mouseReleased', to.x, to.y)
    await new Promise((resolve) => setTimeout(resolve, 60))
    if (failure !== null) throw failure
  }
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
  const page = list.find((target) => target.type === 'page')
  if (!page) throw new Error('no page target')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  return new Client(socket)
}

// ------------------------------------------------------------------- page --

function node(id, title, extra = {}) {
  return { id, title, children: [], collapsed: false, doing: false, ...extra }
}

function documentWith(tasks, completed = []) {
  return { version: 2, tasks, completed, collapsed: false }
}

const page = {
  async waitFor(expression, label, timeout = 4000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (await this.client.evaluate(`return Boolean(${expression})`)) return
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw new Error(`timed out waiting for ${label}`)
  },

  async load(doc) {
    const json = JSON.stringify(doc)
    await this.client.evaluate(`localStorage.setItem('todo-list.state', ${JSON.stringify(json)}); return true`)
    await this.client.send('Page.reload', { ignoreCache: true })
    await this.waitFor("document.querySelector('.dtl-form') !== null && document.querySelector('.dtl-loading') === null",
      'panel ready')
  },

  async reload() {
    await this.client.send('Page.reload', { ignoreCache: true })
    await this.waitFor("document.querySelector('.dtl-form') !== null && document.querySelector('.dtl-loading') === null",
      'panel ready after reload')
  },

  async rowRect(id) {
    const rect = await this.client.evaluate(`
      const row = document.querySelector('[data-task-id="${id}"] > .dtl-row')
      if (row === null) return null
      const box = row.getBoundingClientRect()
      return { x: box.x + box.width / 2 - 8, y: box.y + box.height / 2 }
    `)
    if (rect === null) throw new Error(`row ${id} is not rendered`)
    return rect
  },

  async rootRect() {
    const rect = await this.client.evaluate(`
      const head = document.querySelector('[data-drop-root]')
      if (head === null) return null
      const box = head.getBoundingClientRect()
      return { x: box.x + box.width - 40, y: box.y + box.height / 2 }
    `)
    if (rect === null) throw new Error('the to-do heading is not rendered')
    return rect
  },

  async state() {
    return this.client.evaluate(`
      const raw = localStorage.getItem('todo-list.state')
      return raw === null ? null : JSON.parse(raw)
    `)
  },

  /** Wait until the debounced save has landed and the predicate accepts it. */
  async waitState(predicate, label, timeout = 3000) {
    const started = Date.now()
    let last = null
    while (Date.now() - started < timeout) {
      last = await this.state()
      if (last !== null && predicate(last)) return last
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw new Error(`state never matched ${label}: ${JSON.stringify(last?.tasks)}`)
  },

  async domNested(parentId, childId) {
    return this.client.evaluate(`
      const parent = document.querySelector('[data-task-id="${parentId}"]')
      return parent !== null
        && parent.querySelector(':scope > ul.dtl-children [data-task-id="${childId}"]') !== null
    `)
  },

  async topLevel(id) {
    return this.client.evaluate(`
      return document.querySelector('.dtl-list > [data-task-id="${id}"]') !== null
    `)
  },

  async undoToastText() {
    return this.client.evaluate(`
      const toast = document.querySelector('.dtl-undo .dtl-undoText')
      return toast === null ? null : toast.textContent
    `)
  },

  async click(selector) {
    const ok = await this.client.evaluate(`
      const element = document.querySelector(${JSON.stringify(selector)})
      if (element === null) return false
      element.click()
      return true
    `)
    if (!ok) throw new Error(`nothing to click: ${selector}`)
    await new Promise((resolve) => setTimeout(resolve, 80))
  },

  async screenshot(name) {
    const shot = await this.client.send('Page.captureScreenshot', { format: 'png' })
    await mkdir(ARTIFACTS, { recursive: true })
    const file = path.join(ARTIFACTS, name)
    await writeFile(file, Buffer.from(shot.data, 'base64'))
    return file
  },
}

// ------------------------------------------------------------------- tests --

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    process.stdout.write(`  ✓ ${name}\n`)
  } catch (error) {
    results.push({ name, ok: false, error })
    process.stdout.write(`  ✗ ${name}\n    ${error.message}\n`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`)
}

const flow = {
  async main() {
    await page.load(documentWith([
      node('a', 'Alpha'),
      node('b', 'Beta'),
      node('c', 'Gamma'),
    ]))

    await test('drag Alpha onto Beta nests it and offers undo', async () => {
      const from = await page.rowRect('a')
      const to = await page.rowRect('b')
      await page.client.drag(from, to)
      const state = await page.waitState((s) => s.tasks[0].id === 'b' && s.tasks[0].children[0]?.id === 'a',
        'Alpha nested under Beta')
      assertEqual(state.tasks.map((task) => task.id), ['b', 'c'], 'top level')
      assert(await page.domNested('b', 'a'), 'Alpha is not rendered inside Beta')
      assert(!(await page.topLevel('a')), 'Alpha is still a top-level row')
      const toast = await page.undoToastText()
      assert(toast !== null && toast.includes('Alpha') && toast.includes('Beta'), `unexpected toast: ${toast}`)
    })

    await test('undo puts the task back at its old position', async () => {
      await page.click('.dtl-undoButton')
      const state = await page.waitState((s) => s.tasks.map((t) => t.id).join() === 'a,b,c', 'original order')
      assertEqual(state.tasks.map((task) => task.id), ['a', 'b', 'c'], 'order after undo')
      assertEqual(state.tasks[0].children.length, 0, 'Alpha children after undo')
      assert(await page.topLevel('a'), 'Alpha is not back at the top level')
    })

    await test('carrying a task shows a ghost, a caption and a drop highlight', async () => {
      const from = await page.rowRect('a')
      const to = await page.rowRect('b')
      await page.client.drag(from, to, {
        beforeRelease: async () => {
          await page.waitFor("document.querySelector('.dtl-ghost') !== null", 'drag ghost')
          const caption = await page.client.evaluate(`
            const ghost = document.querySelector('.dtl-ghost')
            return {
              state: ghost.getAttribute('data-state'),
              hint: ghost.querySelector('.dtl-ghostHint').textContent,
              title: ghost.querySelector('.dtl-ghostTitle').textContent,
            }
          `)
          assertEqual(caption.title, 'Alpha', 'ghost title')
          assertEqual(caption.state, 'valid', 'ghost state')
          assert(caption.hint.includes('Beta'), `caption does not name the target: ${caption.hint}`)
          const classes = await page.client.evaluate(`
            return document.querySelector('[data-task-id="b"]').className
          `)
          assert(classes.includes('dtl-itemDrop'), `Beta is not highlighted: ${classes}`)
          await page.waitFor("document.querySelector('.dtl-dropHint') !== null", 'top-level zone hint')
          await page.screenshot('mid-drag.png')
        },
      })
      await page.waitState((s) => s.tasks[0].id === 'b' && s.tasks[0].children[0]?.id === 'a', 'nested')
    })

    await test('the ghost and the highlights disappear after the drop', async () => {
      await page.waitFor("document.querySelector('.dtl-ghost') === null", 'ghost removal')
      const leftovers = await page.client.evaluate(`
        return document.querySelectorAll('.dtl-itemDrop, .dtl-itemDropInvalid, .dtl-itemDragSource, .dtl-dropHint').length
      `)
      assertEqual(leftovers, 0, 'stale drag classes')
      // Everything is back to normal for the next test.
      await page.click('.dtl-undoButton')
      await page.waitState((s) => s.tasks.map((t) => t.id).join() === 'a,b,c', 'original order')
    })

    // A task must never be able to swallow one of its own descendants.
    await page.load(documentWith([
      node('a', 'Alpha', { children: [node('a1', 'Alpha child')] }),
      node('b', 'Beta'),
    ]))

    await test('rejects dropping a task onto its own descendant', async () => {
      const from = await page.rowRect('a')
      const to = await page.rowRect('a1')
      await page.client.drag(from, to, {
        beforeRelease: async () => {
          const classes = await page.client.evaluate(`
            return document.querySelector('[data-task-id="a1"]').className
          `)
          assert(classes.includes('dtl-itemDropInvalid'), `descendant is not marked invalid: ${classes}`)
          const caption = await page.client.evaluate(`
            return document.querySelector('.dtl-ghost').getAttribute('data-state')
          `)
          assertEqual(caption, 'blocked', 'ghost state for a blocked drop')
        },
      })
      await new Promise((resolve) => setTimeout(resolve, 400))
      const state = await page.state()
      assertEqual(state.tasks.map((task) => task.id), ['a', 'b'], 'top level after a rejected drop')
      assertEqual(state.tasks[0].children[0].id, 'a1', 'the child stayed put')
      assertEqual(await page.undoToastText(), null, 'a rejected drop must not offer an undo')
    })

    await test('rejects dropping a task onto itself', async () => {
      const from = await page.rowRect('b')
      await page.client.drag(from, { x: from.x + 30, y: from.y })
      await new Promise((resolve) => setTimeout(resolve, 400))
      const state = await page.state()
      assertEqual(state.tasks.map((task) => task.id), ['a', 'b'], 'tree after a self drop')
    })

    // Un-nesting: the to-do heading is the way back to the top level.
    await page.load(documentWith([
      node('a', 'Alpha', { children: [node('a1', 'Alpha child')] }),
      node('b', 'Beta'),
    ]))

    await test('dropping a subtask on the to-do heading lifts it to the top level', async () => {
      const from = await page.rowRect('a1')
      const to = await page.rootRect()
      await page.client.drag(from, to, {
        beforeRelease: async () => {
          const classes = await page.client.evaluate(`return document.querySelector('[data-drop-root]').className`)
          assert(classes.includes('dtl-blockHeadDrop'), `top-level zone is not highlighted: ${classes}`)
          const hint = await page.client.evaluate(`
            return document.querySelector('.dtl-dropHint').textContent
          `)
          assert(hint.includes('顶层'), `unexpected root hint: ${hint}`)
        },
      })
      const state = await page.waitState((s) => s.tasks.some((task) => task.id === 'a1'), 'child lifted')
      assertEqual(state.tasks.map((task) => task.id), ['a', 'b', 'a1'], 'top level after lifting')
      assertEqual(state.tasks[0].children.length, 0, 'Alpha still owns the child')
      assert(await page.topLevel('a1'), 'the lifted task is not a top-level row')
      const toast = await page.undoToastText()
      assert(toast !== null && toast.includes('顶层'), `unexpected toast: ${toast}`)
      await page.click('.dtl-undoButton')
      await page.waitState((s) => s.tasks[0].children[0]?.id === 'a1', 'undo of the lift')
    })

    // A folded target must open itself when it adopts a task.
    await page.load(documentWith([
      node('a', 'Alpha', { collapsed: true, children: [node('a1', 'Alpha child')] }),
      node('b', 'Beta'),
    ]))

    await test('adopting unfolds the target and keeps its existing children', async () => {
      assert(!(await page.client.evaluate(`return document.querySelector('[data-task-id="a1"]') !== null`)),
        'the folded child should not be rendered yet')
      const from = await page.rowRect('b')
      const to = await page.rowRect('a')
      await page.client.drag(from, to)
      const state = await page.waitState((s) => s.tasks[0].children.length === 2, 'Beta adopted by Alpha')
      assertEqual(state.tasks[0].children.map((task) => task.id), ['a1', 'b'], 'children order')
      assertEqual(state.tasks[0].collapsed, false, 'target stayed folded')
      assert(await page.domNested('a', 'b'), 'Beta is not visible inside Alpha')
    })

    await test('the nested layout survives a reload', async () => {
      await page.reload()
      await page.waitFor("document.querySelector('[data-task-id=\"a\"] [data-task-id=\"b\"]') !== null",
        'nested rows after reload')
      assert(await page.domNested('a', 'b'), 'nesting was not restored')
    })

    // The gesture must not swallow the interactions that already existed.
    await page.load(documentWith([node('a', 'Alpha'), node('b', 'Beta')]))

    await test('double-click still starts a rename', async () => {
      // Aim at the title itself: in the dense layout the row's geometric
      // centre lands on the action pills' line, where a double-click is a
      // button press, not a rename. The title is the rename affordance.
      const at = await page.client.evaluate(`
        const box = document.querySelector('[data-task-id="a"] .dtl-title').getBoundingClientRect()
        return { x: box.x + Math.min(30, box.width / 2), y: box.y + box.height / 2 }
      `)
      await page.client.mouse('mouseMoved', at.x, at.y)
      for (const count of [1, 2]) {
        await page.client.mouse('mousePressed', at.x, at.y, { clickCount: count })
        await page.client.mouse('mouseReleased', at.x, at.y, { clickCount: count })
      }
      await page.waitFor("document.querySelector('.dtl-inlineEdit input') !== null", 'rename editor')
      const ok = await page.client.evaluate(`
        const input = document.querySelector('.dtl-inlineEdit input')
        input.focus()
        input.select()
        document.execCommand('insertText', false, 'Alpha renamed')
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        return true
      `)
      assert(ok, 'rename interaction failed')
      const state = await page.waitState((s) => s.tasks[0].title === 'Alpha renamed', 'renamed title')
      assertEqual(state.tasks[0].title, 'Alpha renamed', 'title after rename')
    })

    await test('the complete button still works after the drag code was added', async () => {
      const at = await page.client.evaluate(`
        const box = document.querySelector('[data-task-id="b"] .dtl-check').getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      `)
      await page.client.mouse('mouseMoved', at.x, at.y)
      await page.client.mouse('mousePressed', at.x, at.y)
      await page.client.mouse('mouseReleased', at.x, at.y)
      const state = await page.waitState((s) => s.completed.length === 1, 'completed entry')
      assertEqual(state.completed[0].task.id, 'b', 'completed task')
      assertEqual(state.tasks.map((task) => task.id), ['a'], 'remaining tasks')
    })

    await test('Escape cancels a drag without changing the tree', async () => {
      const from = await page.rowRect('a')
      const to = await page.rowRect('a')
      await page.client.mouse('mouseMoved', from.x, from.y)
      await page.client.mouse('mousePressed', from.x, from.y)
      await page.client.mouse('mouseMoved', from.x + 30, from.y + 20)
      await page.waitFor("document.querySelector('.dtl-ghost') !== null", 'drag ghost')
      await page.client.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      })
      await page.client.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      })
      await page.waitFor("document.querySelector('.dtl-ghost') === null", 'ghost removal on Escape')
      await page.client.mouse('mouseReleased', from.x + 30, from.y + 20)
      await new Promise((resolve) => setTimeout(resolve, 400))
      const state = await page.state()
      assertEqual(state.tasks.map((task) => task.id), ['a'], 'tree after Escape')
    })

    await test('completed rows are not drag sources or drop targets', async () => {
      const done = await page.client.evaluate(`
        const box = document.querySelector('.dtl-doneRow').getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      `)
      const pending = await page.rowRect('a')
      await page.client.drag(done, pending, {
        beforeRelease: async () => {
          assertEqual(await page.client.evaluate(`return document.querySelector('.dtl-ghost') === null`), true,
            'a completed row started a drag')
          const classes = await page.client.evaluate(`return document.querySelector('[data-task-id="a"]').className`)
          assert(!classes.includes('dtl-itemDrop'), 'a completed task was treated as a drop target')
        },
      })
      await new Promise((resolve) => setTimeout(resolve, 400))
      const state = await page.state()
      assertEqual(state.tasks.map((task) => task.id), ['a'], 'tree after dragging a completed row')
      assertEqual(state.completed.length, 1, 'completed entry count')
    })

    // A task carries its whole subtree: only the branch root changes parent.
    await page.load(documentWith([
      node('a', 'Alpha', { children: [node('a1', 'Alpha child', { children: [node('a11', 'Alpha grandchild')] })] }),
      node('b', 'Beta'),
    ]))

    await test('carrying a task moves its whole subtree with it', async () => {
      const from = await page.rowRect('a')
      const to = await page.rowRect('b')
      await page.client.drag(from, to)
      const state = await page.waitState((s) => s.tasks[0].id === 'b', 'Alpha carried under Beta')
      assertEqual(state.tasks[0].children[0].id, 'a', 'Alpha is not Beta\'s child')
      assertEqual(state.tasks[0].children[0].children[0].id, 'a1', 'Alpha lost its child')
      assertEqual(state.tasks[0].children[0].children[0].children[0].id, 'a11', 'Alpha lost its grandchild')
      assert(await page.domNested('b', 'a'), 'Alpha is not inside Beta')
      assert(await page.domNested('a', 'a1'), 'Alpha child is not inside Alpha')
      assert(await page.domNested('a1', 'a11'), 'Alpha grandchild is not inside Alpha child')
    })

    await test('the carried plate follows the light paper theme', async () => {
      await page.client.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      })
      await page.load(documentWith([node('a', 'Alpha'), node('b', 'Beta')]))
      const from = await page.rowRect('a')
      const to = await page.rowRect('b')
      await page.client.drag(from, to, {
        beforeRelease: async () => {
          await page.waitFor("document.querySelector('.dtl-ghost') !== null", 'drag ghost')
          const colors = await page.client.evaluate(`
            const ghost = document.querySelector('.dtl-ghost')
            const plate = ghost.querySelector('.dtl-ghostPlate')
            return {
              theme: document.querySelector('.dtl-card').getAttribute('data-theme'),
              paper: getComputedStyle(plate).backgroundColor,
              ink: getComputedStyle(plate).color,
            }
          `)
          assertEqual(colors.theme, 'light', 'panel theme')
          const rgb = colors.paper.match(/\d+/g).map(Number)
          assert(rgb[0] > 200 && rgb[1] > 200, `ghost did not adopt the light paper: ${colors.paper}`)
          assertEqual(colors.ink, 'rgb(20, 20, 26)', 'ghost ink')
          const caption = await page.client.evaluate(`
            return document.querySelector('.dtl-ghostHint').textContent
          `)
          assert(caption.includes('Beta'), `light drag is not targeting Beta: ${caption}`)
          const classes = await page.client.evaluate(`return document.querySelector('[data-task-id="b"]').className`)
          assert(classes.includes('dtl-itemDrop'), `light drop target is not valid: ${classes}`)
          await page.screenshot('mid-drag-light.png')
        },
      })
      await page.waitState((s) => s.tasks[0].id === 'b', 'nested in light theme')
      await page.client.send('Emulation.setEmulatedMedia', { features: [] })
    })

    await test('dropping a task on its current parent says it is already there', async () => {
      await page.load(documentWith([
        node('a', 'Alpha', { children: [node('a1', 'Alpha child')] }),
        node('b', 'Beta'),
      ]))
      const from = await page.rowRect('a1')
      const to = await page.rowRect('a')
      await page.client.drag(from, to, {
        beforeRelease: async () => {
          const caption = await page.client.evaluate(`
            return document.querySelector('.dtl-ghostHint').textContent
          `)
          assert(caption.includes('已经在'), `unexpected caption: ${caption}`)
        },
      })
      await new Promise((resolve) => setTimeout(resolve, 400))
      const state = await page.state()
      assertEqual(state.tasks[0].children.map((task) => task.id), ['a1'], 'the child stayed put')
      assertEqual(await page.undoToastText(), null, 'a no-op drop must not offer an undo')
    })

    // The panel scrolls, so a long list must scroll while a task is carried.
    const many = []
    for (let index = 1; index <= 25; index += 1) many.push(node(`t${index}`, `Task ${index}`))
    await page.load(documentWith(many))

    await test('carrying a task near the edge scrolls the list', async () => {
      const geometry = await page.client.evaluate(`
        const scroll = document.querySelector('.dtl-scroll')
        scroll.scrollTop = scroll.scrollHeight
        const box = scroll.getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, scrollTop: scroll.scrollTop }
      `)
      assert(geometry.scrollTop > 0, 'the seeded list did not scroll')
      await new Promise((resolve) => setTimeout(resolve, 60))
      const from = await page.rowRect('t25')
      await page.client.mouse('mouseMoved', from.x, from.y)
      await page.client.mouse('mousePressed', from.x, from.y)
      await page.client.mouse('mouseMoved', from.x, from.y - 20)
      await page.client.mouse('mouseMoved', from.x, geometry.top + 8)
      await page.waitFor("document.querySelector('.dtl-ghost') !== null", 'drag ghost')
      for (let tick = 0; tick < 7; tick += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        await page.client.mouse('mouseMoved', from.x, geometry.top + 8)
      }
      const after = await page.client.evaluate(`
        return document.querySelector('.dtl-scroll').scrollTop
      `)
      await page.client.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      })
      await page.client.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      })
      await page.client.mouse('mouseReleased', from.x, geometry.top + 8)
      assert(after < geometry.scrollTop, `list did not auto-scroll (${geometry.scrollTop} -> ${after})`)
      await page.waitFor("document.querySelector('.dtl-ghost') === null", 'ghost removal')
    })

    if (page.client.exceptions.length > 0) {
      throw new Error(`page exceptions: ${page.client.exceptions.join(' | ')}`)
    }
    if (page.client.consoleErrors.length > 0) {
      throw new Error(`console errors: ${page.client.consoleErrors.join(' | ')}`)
    }
  },
}

// -------------------------------------------------------------------- run --

let profile
try {
  await mkdir(ARTIFACTS, { recursive: true })
  children.push(spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: WEB,
    stdio: 'ignore',
  }))
  await waitForHttp(`${ORIGIN}/index.html`)

  profile = await mkdtemp(path.join(tmpdir(), 'todo-nest-'))
  children.push(spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    '--remote-allow-origins=*',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--window-size=900,900',
    'about:blank',
  ], { stdio: 'ignore' }))
  await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`)

  page.client = await connect()
  await page.client.send('Runtime.enable')
  await page.client.send('Page.enable')
  await page.client.send('Emulation.setDeviceMetricsOverride', {
    width: 600, height: 1040, deviceScaleFactor: 2, mobile: false,
  })
  await page.client.send('Page.navigate', { url: `${ORIGIN}/index.html` })
  await page.waitFor("document.readyState === 'complete'", 'page load')

  console.log('\nDrag-to-nest end-to-end tests\n')
  await flow.main()

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  console.error(`\nfatal: ${error.stack || error.message}`)
  process.exitCode = 1
} finally {
  cleanup()
  if (profile) await rm(profile, { recursive: true, force: true })
}
