#!/usr/bin/env node
/**
 * End-to-end test for the ADHD-friendly layer (web/adhd.css + the matching
 * app.js behaviour).
 *
 * The claims under test, in the order a distracted user would meet them:
 *
 *   - There is always at most one "now": with work in progress, a strip
 *     outside the scroll area names the first marked task — path included —
 *     and carries a thumb-sized completion button for it.
 *   - Row actions are visible words, not hover icons: 开始做 /
 *     + 子任务 / 删除 are on screen with opacity 1 before any pointer
 *     arrives, and the checkbox is a 26px target.
 *   - An in-progress row paints no hazard stripes; the card's body type
 *     is 15px.
 *   - Completing a task says so out loud and offers Undo, which puts the
 *     task back — a mis-tap must not mean archaeology in the archive.
 *   - The archive starts folded: its rows are in the document but out of
 *     sight until the 展开已完成 toggle opens the section.
 *   - With nothing in progress but a run scored today, the strip shrinks
 *     to one quiet line reporting the day.
 *   - Adding a task scrolls the new row into view.
 *   - A row can be picked up from anywhere on it, its own action row
 *     included — and a press that does not move is still a plain click on
 *     the button it landed on.
 *
 * Serves web/ over HTTP, drives headless Chrome through the DevTools
 * protocol, and checks the DOM and the persisted document.
 * Run: node test/adhd.mjs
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
const PORT = 8127
const CDP_PORT = 9337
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
}

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
  const pageTarget = list.find((target) => target.type === 'page')
  if (!pageTarget) throw new Error('no page target')
  const socket = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  return new Client(socket)
}

// ------------------------------------------------------------- documents ---

function node(id, title, extra = {}) {
  return { id, title, children: [], collapsed: false, doing: false, ...extra }
}

function documentWith(tasks, { completed = [], xp = 0, history = {} } = {}) {
  return { version: 2, tasks, completed, collapsed: false, xp, history }
}

function entry(id, title) {
  return { task: node(id, title), parentId: null, index: 0, path: [], at: Date.now() }
}

function findIn(nodes, id) {
  for (const item of nodes) {
    if (item.id === id) return item
    const found = findIn(item.children, id)
    if (found !== null) return found
  }
  return null
}

function dayKey(daysAgo) {
  const when = new Date()
  when.setHours(12, 0, 0, 0)
  when.setDate(when.getDate() - daysAgo)
  const month = String(when.getMonth() + 1).padStart(2, '0')
  const day = String(when.getDate()).padStart(2, '0')
  return `${when.getFullYear()}-${month}-${day}`
}

const TODAY = dayKey(0)

/**
 * The seeded list: a box whose first subtask is in progress, plus a loose
 * task also marked in progress (so the "now" strip has a second one to
 * count), plus one archived row for the fold tests.
 */
function seeded() {
  return documentWith([
    node('box', 'Box', {
      children: [node('k1', 'Box lid', { doing: true }), node('k2', 'Box tape')],
    }),
    node('b', 'Beta', { doing: true }),
  ], {
    completed: [entry('done1', 'Old done')],
    history: { [TODAY]: 2 },
  })
}

// ------------------------------------------------------------------- page --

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
    // Let any debounced write from the previous document land first: it would
    // otherwise fire after we install the next one and overwrite it.
    await new Promise((resolve) => setTimeout(resolve, 420))
    const json = JSON.stringify(doc)
    await this.client.evaluate(`localStorage.setItem('todo-list.state', ${JSON.stringify(json)}); return true`)
    await this.reload()
  },

  async reload() {
    await this.client.send('Page.reload', { ignoreCache: true })
    await this.waitFor("document.querySelector('.dtl-form') !== null && document.querySelector('.dtl-loading') === null",
      'panel ready')
  },

  async state() {
    return this.client.evaluate(`
      const raw = localStorage.getItem('todo-list.state')
      return raw === null ? null : JSON.parse(raw)
    `)
  },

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

  async click(selector) {
    const ok = await this.client.evaluate(`
      const element = document.querySelector(${JSON.stringify(selector)})
      if (element === null) return false
      element.click()
      return true
    `)
    if (!ok) throw new Error(`nothing to click: ${selector}`)
    await new Promise((resolve) => setTimeout(resolve, 90))
  },

  async mouse(type, x, y, clickCount = 0) {
    await this.client.send('Input.dispatchMouseEvent', {
      type, x, y,
      // A press/release without a click count produces no click event at
      // all in Chrome, however real the pointer path looked.
      clickCount: type === 'mouseMoved' ? 0 : (clickCount || 1),
      button: type === 'mouseMoved' ? 'none' : 'left',
    })
  },

  /** Centre of the first element matching `selector` (CSS escapes are ours). */
  async centre(selector) {
    return this.client.evaluate(`
      const element = document.querySelector(${JSON.stringify(selector)})
      if (element === null) return null
      const box = element.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    `)
  },

  async type(text) {
    await this.client.send('Input.insertText', { text })
    await new Promise((resolve) => setTimeout(resolve, 60))
  },

  async pressEnter() {
    for (const type of ['keyDown', 'keyUp']) {
      await this.client.send('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
  },

  async screenshot(name) {
    const shot = await this.client.send('Page.captureScreenshot', { format: 'png' })
    await mkdir(ARTIFACTS, { recursive: true })
    const file = path.join(ARTIFACTS, name)
    await writeFile(file, Buffer.from(shot.data, 'base64'))
    return file
  },
}

// ------------------------------------------------------------------ tests --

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
    await page.load(seeded())

    await test('the now strip names the first in-progress task, path and all', async () => {
      const view = await page.client.evaluate(`
        const strip = document.querySelector('.dtl-now')
        const complete = document.querySelector('.dtl-nowComplete')
        const box = complete === null ? null : complete.getBoundingClientRect()
        return {
          label: strip === null ? null : strip.querySelector('.dtl-nowLabel')?.textContent,
          title: strip === null ? null : strip.querySelector('.dtl-nowTitle')?.textContent,
          more: strip === null ? null : strip.querySelector('.dtl-nowMore')?.textContent,
          split: strip === null ? null : strip.querySelector('.dtl-nowSplit')?.textContent,
          completeHeight: box === null ? null : Math.round(box.height),
        }
      `)
      assertEqual(view.label, '现在只做这一件', 'the strip label')
      assertEqual(view.title, 'Box › Box lid', 'the strip names the leaf with its parent')
      assertEqual(view.more, '还有 1 件正在进行中', 'the second marked task stays counted')
      assertEqual(view.split, '拆小这件', 'the split button')
      assert(view.completeHeight >= 44, `the completion target is small: ${view.completeHeight}px`)
      // Let the card-in animation finish so the screenshot is the panel a
      // user actually sees, not its first frame.
      await new Promise((resolve) => setTimeout(resolve, 350))
      await page.screenshot('adhd-now.png')
    })

    await test('row actions are visible words before any hover', async () => {
      const view = await page.client.evaluate(`
        const row = document.querySelector('[data-task-id="b"] > .dtl-row')
        const bar = row.querySelector('.dtl-actions')
        const style = getComputedStyle(bar)
        const check = row.querySelector('button.dtl-check').getBoundingClientRect()
        return {
          opacity: style.opacity,
          visibility: style.visibility,
          labels: [...bar.querySelectorAll('button')].map((b) => b.textContent.trim()),
          checkSize: Math.round(check.width),
        }
      `)
      assertEqual(view.opacity, '1', 'the action bar starts transparent')
      assertEqual(view.visibility, 'visible', 'the action bar starts hidden')
      assertEqual(view.labels, ['正在做', '+ 子任务', 'AI 拆解', '删除'], 'the button words (renaming is double-click only)')
      assert(view.checkSize >= 26, `the checkbox is small: ${view.checkSize}px`)
    })

    await test('an in-progress row paints no hazard stripes, body type is 15px', async () => {
      const view = await page.client.evaluate(`
        const row = document.querySelector('[data-task-id="k1"] > .dtl-row')
        return {
          paint: getComputedStyle(row).backgroundImage,
          fontSize: getComputedStyle(document.querySelector('.dtl-card')).fontSize,
        }
      `)
      assert(!view.paint.includes('repeating-linear-gradient'),
        `hazard stripes are back: ${view.paint}`)
      assertEqual(view.fontSize, '15px', 'the card body size')
    })

    await test('completing from the now strip says so, and undo brings it back', async () => {
      await page.click('.dtl-nowComplete')
      const done = await page.waitState(
        (s) => s.completed.some((e) => e.task.id === 'k1') && s.xp === 1,
        'the focused task completed')
      assertEqual(done.completed[0].task.id, 'k1', 'the archived focused task')
      const toast = await page.client.evaluate(`
        const el = document.querySelector('.dtl-undo .dtl-undoText')
        return el === null ? null : el.textContent
      `)
      assert(toast !== null && toast.includes('已完成') && toast.includes('Box lid'),
        `unexpected completion toast: ${toast}`)
      await page.click('.dtl-undoButton')
      const back = await page.waitState((s) => findIn(s.tasks, 'k1') !== null && s.xp === 0,
        'the completion undone')
      assertEqual(findIn(back.tasks, 'k1').title, 'Box lid', 'the restored task')
    })

    await test('the archive starts folded and opens on demand', async () => {
      const before = await page.client.evaluate(`
        const section = document.querySelector('.dtl-doneCollapsed')
        const list = document.querySelector('.dtl-doneList')
        return {
          folded: section !== null,
          display: list === null ? null : getComputedStyle(list).display,
          toggle: document.querySelector('.dtl-doneToggle')?.textContent,
        }
      `)
      assertEqual(before.folded, true, 'the archive section lacks the folded class')
      assertEqual(before.display, 'none', 'the archive list is not folded away')
      assertEqual(before.toggle, '展开已完成', 'the toggle wording')
      await page.click('.dtl-doneToggle')
      const after = await page.client.evaluate(`
        const list = document.querySelector('.dtl-doneList')
        const row = document.querySelector('.dtl-doneList [data-task-id="done1"]')
        return {
          display: list === null ? null : getComputedStyle(list).display,
          toggle: document.querySelector('.dtl-doneToggle')?.textContent,
          expanded: document.querySelector('.dtl-doneToggle')?.getAttribute('aria-expanded'),
          rowHeight: row === null ? null : Math.round(row.getBoundingClientRect().height),
        }
      `)
      assertEqual(after.display, 'block', 'the archive did not open')
      assertEqual(after.toggle, '收起已完成', 'the toggle wording after opening')
      assertEqual(after.expanded, 'true', 'aria-expanded after opening')
      assert(after.rowHeight > 0, 'the archived row has no height after opening')
      await page.screenshot('adhd-archive-open.png')
    })

    await test('with nothing in progress the strip only reports today', async () => {
      await page.load(documentWith([node('a', 'Alpha')], { history: { [TODAY]: 3 } }))
      const view = await page.client.evaluate(`
        const calm = document.querySelector('.dtl-nowCalm')
        return {
          calmText: calm === null ? null : calm.textContent.trim(),
          complete: document.querySelector('.dtl-nowComplete') === null,
        }
      `)
      assert(view.calmText !== null && view.calmText.includes('今天已完成 3 件'),
        `unexpected calm strip: ${view.calmText}`)
      assertEqual(view.complete, true, 'a completion button with nothing in progress')
    })

    await test('adding a task scrolls the new row into view', async () => {
      const many = []
      for (let i = 0; i < 12; i += 1) many.push(node('t' + i, 'Task number ' + i))
      await page.load(documentWith(many))
      await page.client.evaluate(`
        const input = document.querySelector('.dtl-form input')
        input.focus()
        return true
      `)
      await page.type('Fresh task')
      await page.pressEnter()
      const state = await page.waitState(
        (s) => s.tasks.some((t) => t.title === 'Fresh task'), 'the new task saved')
      const fresh = state.tasks.find((t) => t.title === 'Fresh task')
      // The row must sit inside the scroll area's visible rect, not below it.
      const seen = await page.client.evaluate(`
        const row = document.querySelector('[data-task-id="${fresh.id}"]')
        const scroller = document.querySelector('.dtl-scroll')
        const r = row.getBoundingClientRect()
        const s = scroller.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, viewTop: s.top, viewBottom: s.bottom }
      `)
      assert(seen.bottom > seen.viewTop && seen.top < seen.viewBottom,
        `the new row is off-screen: ${JSON.stringify(seen)}`)
    })

    await test('a plain click on an action button still just clicks it', async () => {
      await page.load(documentWith([node('a', 'Alpha'), node('b', 'Beta')]))
      const at = await page.centre('[data-task-id="a"] .dtl-actionLabel')
      assert(at !== null, 'the start button label is not rendered')
      // Aim at the 开始做 button itself (its label span resolved above points
      // at the first action, which is the doing toggle for a leaf).
      await page.mouse('mouseMoved', at.x, at.y)
      await page.mouse('mousePressed', at.x, at.y)
      await page.mouse('mouseReleased', at.x, at.y)
      const state = await page.waitState((s) => findIn(s.tasks, 'a')?.doing === true,
        'Alpha marked in progress by a real click')
      assertEqual(findIn(state.tasks, 'a').doing, true, 'the click did not land')
    })

    await test('a row can be picked up from its own action row', async () => {
      // Alpha is in progress from the previous test; drag Beta onto it,
      // starting the press on Beta's action row rather than its title.
      const from = await page.centre('[data-task-id="b"] .dtl-action')
      const to = await page.centre('[data-task-id="a"] > .dtl-row')
      assert(from !== null && to !== null, 'drag endpoints not rendered')
      await page.mouse('mouseMoved', from.x, from.y)
      await page.mouse('mousePressed', from.x, from.y)
      await page.mouse('mouseMoved', from.x + 20, from.y + 14)
      await page.waitFor("document.querySelector('.dtl-ghost') !== null", 'the drag ghost')
      await page.mouse('mouseMoved', to.x, to.y)
      await page.mouse('mouseReleased', to.x, to.y)
      const state = await page.waitState(
        (s) => findIn(s.tasks, 'a')?.children.some((c) => c.id === 'b') === true,
        'Beta nested under Alpha')
      assertEqual(findIn(state.tasks, 'a').children.map((c) => c.id), ['b'], 'Beta under Alpha')
      assert(state !== null, 'unreachable')
    })

    await test('the dense layout shows many rows, and the flat view lists only leaves', async () => {
      const many = []
      for (let i = 0; i < 12; i += 1) {
        many.push(node('d' + i, 'Dense task number ' + i, i === 0
          ? {
              collapsed: true,
              children: [
                node('d0a', 'First leaf of the first task', { collapsed: true, children: [node('d0a1', 'Deep leaf')] }),
                node('d0b', 'Second leaf'),
              ],
            }
            : {}))
      }
      await page.load(documentWith(many))
      const visible = await page.client.evaluate(`
        const scroller = document.querySelector('.dtl-scroll')
        const s = scroller.getBoundingClientRect()
        const rows = [...document.querySelectorAll('.dtl-flatList [data-leaf], .dtl-list [data-task-id] > .dtl-row')]
        const inView = rows.filter((r) => {
          const b = r.getBoundingClientRect()
          return b.top < s.bottom && b.bottom > s.top
        })
        const first = document.querySelector('[data-task-id="d1"] > .dtl-row')
        return {
          inView: inView.length,
          rowHeight: first === null ? 0 : Math.round(first.getBoundingClientRect().height),
          cardWidth: Math.round(document.querySelector('.dtl-card').getBoundingClientRect().width),
        }
      `)
      assert(visible.cardWidth >= 500, `the card is still narrow: ${JSON.stringify(visible)}`)
      assert(visible.rowHeight > 0 && visible.rowHeight <= 62,
        `rows are still tall: ${JSON.stringify(visible)}`)
      assert(visible.inView >= 8, `only ${visible.inView} rows in view — the list is still sparse`)

      // 全部展开 reveals the folded branch; 全部收起 folds it away again.
      await page.click('[data-expand-all]')
      await page.waitFor(
        "document.querySelector('[data-task-id=\"d0a1\"]') !== null", 'deep leaf revealed')
      await page.click('[data-collapse-all]')
      await page.waitFor(
        "document.querySelector('[data-task-id=\"d0a1\"]') === null", 'deep leaf folded away')

      // The flat view: leaves only, each carrying its ancestor path, and
      // 开始做 there marks the leaf in the document.
      await page.click('[data-view-mode="flat"]')
      const flat = await page.client.evaluate(`
        const leaves = [...document.querySelectorAll('[data-flat-list] [data-leaf]')]
        const deep = document.querySelector('[data-flat-list] [data-task-id="d0a1"]')
        return {
          count: leaves.length,
          deepPath: deep === null ? null : deep.querySelector('.dtl-flatPath')?.textContent,
          view: document.querySelector('.dtl-card')?.dataset.view,
        }
      `)
      assertEqual(flat.count, 13, 'the flat view lists every leaf and no parent')
      assertEqual(flat.deepPath, 'Dense task number 0 › First leaf of the first task', 'the leaf path')
      assertEqual(flat.view, 'flat', 'the card view')
      await page.click('[data-flat-list] [data-task-id="d0b"] .dtl-actionDoing')
      const marked = await page.waitState((s) => findIn(s.tasks, 'd0b')?.doing === true,
        'a leaf marked in progress from the flat view')
      assertEqual(findIn(marked.tasks, 'd0b').doing, true, 'the flat 开始做 did not land')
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

  profile = await mkdtemp(path.join(tmpdir(), 'todo-adhd-'))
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

  console.log('\nADHD-friendly layer end-to-end tests\n')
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
