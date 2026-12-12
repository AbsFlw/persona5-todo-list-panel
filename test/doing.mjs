#!/usr/bin/env node
/**
 * End-to-end test for the derived-parent DOING rule in the Todo List panel.
 *
 * The rule: a task with subtasks is in progress exactly when one of its
 * subtasks is — so marking a subtask lights up every ancestor, and the moment
 * the last subtask stops, the ancestors stop too. Subtask-less tasks keep
 * their own hand-set mark.
 *
 * Serves web/ over HTTP, drives headless Chrome through the DevTools protocol,
 * and checks both the DOM and the persisted document.
 * Run: node test/doing.mjs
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
const PORT = 8124
const CDP_PORT = 9334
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

  async drag(from, to, { steps = 10, pause = 18 } = {}) {
    await this.mouse('mouseMoved', from.x, from.y)
    await this.mouse('mousePressed', from.x, from.y)
    for (let step = 1; step <= steps; step += 1) {
      const x = from.x + ((to.x - from.x) * step) / steps
      const y = from.y + ((to.y - from.y) * step) / steps
      await this.mouse('mouseMoved', x, y)
      await new Promise((resolve) => setTimeout(resolve, pause))
    }
    await this.mouse('mouseReleased', to.x, to.y)
    await new Promise((resolve) => setTimeout(resolve, 80))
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

// ------------------------------------------------------------- documents ---

function node(id, title, extra = {}) {
  return { id, title, children: [], collapsed: false, doing: false, ...extra }
}

function documentWith(tasks, completed = []) {
  return { version: 2, tasks, completed, collapsed: false }
}

function findIn(nodes, id) {
  for (const item of nodes) {
    if (item.id === id) return item
    const found = findIn(item.children, id)
    if (found !== null) return found
  }
  return null
}

/** The persisted DOING flag of one task, or null when it is gone. */
function doingOf(doc, id) {
  const found = findIn(doc.tasks, id)
  return found === null ? null : found.doing === true
}

/**
 * The three-level tree the rule tests share: Episode > Chapter > {Scene, Other
 * scene}, plus a standalone task that is nobody's subtask.
 */
function episodeTree() {
  return documentWith([
    node('ep', 'Episode', {
      children: [
        node('ch', 'Chapter', {
          children: [node('sc', 'Scene'), node('sc2', 'Other scene')],
        }),
      ],
    }),
    node('other', 'Standalone'),
  ])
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

  /** Wait until the debounced save has landed and the predicate accepts it. */
  async waitState(predicate, label, timeout = 3000) {
    const started = Date.now()
    let last = null
    while (Date.now() - started < timeout) {
      last = await this.state()
      if (last !== null && predicate(last)) return last
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw new Error(`state never matched ${label}: ${JSON.stringify(last)}`)
  },

  /** Everything the pane shows about one row: marks, tag and the DOING control. */
  async rowView(id) {
    const selector = `[data-task-id="${id}"] > .dtl-row`
    return this.client.evaluate(`
      const row = document.querySelector(${JSON.stringify(selector)})
      if (row === null) return null
      const item = row.parentElement
      const tag = row.querySelector('.dtl-doingTag')
      const button = row.querySelector('.dtl-actions > button')
      return {
        doingClass: item.classList.contains('dtl-itemDoing'),
        tag: tag === null ? null : tag.textContent,
        derived: button !== null && button.getAttribute('data-doing-derived') === 'true',
        pressed: button === null ? null : button.getAttribute('aria-pressed'),
        ariaDisabled: button === null ? null : button.getAttribute('aria-disabled'),
        title: button === null ? null : button.getAttribute('title'),
        tabIndex: button === null ? null : button.getAttribute('tabindex'),
      }
    `)
  },

  async summary() {
    return this.client.evaluate(`return document.querySelector('.dtl-headMeta').textContent`)
  },

  async rowRect(id) {
    const selector = `[data-task-id="${id}"] > .dtl-row`
    const rect = await this.client.evaluate(`
      const row = document.querySelector(${JSON.stringify(selector)})
      if (row === null) return null
      const box = row.getBoundingClientRect()
      return { x: box.x + box.width / 2 - 8, y: box.y + box.height / 2 }
    `)
    if (rect === null) throw new Error(`row ${id} is not rendered`)
    return rect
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

  /** Press the DOING control of one row. */
  async clickDoing(id) {
    await this.click(`[data-task-id="${id}"] > .dtl-row .dtl-actions > button:first-child`)
  },

  async toggleComplete(id) {
    await this.click(`[data-task-id="${id}"] > .dtl-row button.dtl-check`)
  },

  async clickDelete(id) {
    await this.click(`[data-task-id="${id}"] > .dtl-row .dtl-actions > button:last-child`)
  },

  async focus(selector) {
    const ok = await this.client.evaluate(`
      const element = document.querySelector(${JSON.stringify(selector)})
      if (element === null) return false
      element.focus()
      return document.activeElement === element
    `)
    if (!ok) throw new Error(`cannot focus ${selector}`)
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

  async undoText() {
    return this.client.evaluate(`
      const toast = document.querySelector('.dtl-undo .dtl-undoText')
      return toast === null ? null : toast.textContent
    `)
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

/** Load the shared tree and put one leaf of it in progress. */
async function loadMarkedTree() {
  await page.load(episodeTree())
  await page.clickDoing('sc')
  return page.waitState((s) => doingOf(s, 'ep') === true, 'the shared tree marked')
}

const flow = {
  async main() {
    // ------------------------------------------------- rule 1: upward ------
    await page.load(episodeTree())

    await test('marking a subtask marks every ancestor and nothing else', async () => {
      await page.clickDoing('sc')
      const state = await page.waitState((s) => doingOf(s, 'sc') === true && doingOf(s, 'ep') === true,
        'Scene, Chapter and Episode in progress')
      assertEqual(doingOf(state, 'ch'), true, 'Chapter after marking its subtask')
      assertEqual(doingOf(state, 'ep'), true, 'Episode after marking a deep subtask')
      assertEqual(doingOf(state, 'sc2'), false, 'the sibling scene is untouched')
      assertEqual(doingOf(state, 'other'), false, 'the standalone task is untouched')
    })

    await test('the rows show the state the document holds', async () => {
      const scene = await page.rowView('sc')
      const chapter = await page.rowView('ch')
      const episode = await page.rowView('ep')
      assertEqual(scene.doingClass, true, 'Scene row is not styled as in progress')
      assertEqual(scene.tag, '进行中', 'Scene does not carry the DOING tag')
      assertEqual(chapter.doingClass, true, 'Chapter row is not styled as in progress')
      assertEqual(chapter.tag, '进行中', 'Chapter does not carry the DOING tag')
      assertEqual(episode.doingClass, true, 'Episode row is not styled as in progress')
      assertEqual(episode.tag, '进行中', 'Episode does not carry the DOING tag')
      assertEqual((await page.rowView('other')).doingClass, false, 'an idle task is styled as in progress')
      await page.screenshot('doing-derived-parent.png')
    })

    await test('only the leaf keeps a pressable control; parents are readouts', async () => {
      const scene = await page.rowView('sc')
      const chapter = await page.rowView('ch')
      const episode = await page.rowView('ep')
      assertEqual(scene.derived, false, 'the leaf control must stay a switch')
      assertEqual(scene.title, '取消进行中', 'the leaf control lost its clear action')
      assertEqual(episode.derived, true, 'the Episode control is not a readout')
      assertEqual(chapter.derived, true, 'the Chapter control is not a readout')
      assertEqual(episode.pressed, 'true', 'the readout does not report the state')
      assertEqual(episode.ariaDisabled, 'true', 'the readout is still exposed as operable')
      assertEqual(episode.tabIndex, '-1', 'the dead readout is still in the tab order')
      assert(episode.title.includes('子任务'), `the readout does not explain itself: ${episode.title}`)
      // The action bar only appears on hover, so hover the parent row to see it.
      const episodeRow = await page.rowRect('ep')
      await page.client.mouse('mouseMoved', episodeRow.x, episodeRow.y)
      await new Promise((resolve) => setTimeout(resolve, 200))
      await page.screenshot('doing-parent-readout.png')
    })

    await test('pressing a derived row changes nothing', async () => {
      await page.clickDoing('ch')
      await page.clickDoing('ep')
      await new Promise((resolve) => setTimeout(resolve, 500))
      const state = await page.state()
      assertEqual(doingOf(state, 'ch'), true, 'Chapter after pressing its readout')
      assertEqual(doingOf(state, 'ep'), true, 'Episode after pressing its readout')
      assertEqual((await page.rowView('sc')).doingClass, true, 'the subtask lost its mark')
    })

    await test('the header counts the marks, not the rows they light up', async () => {
      const summary = await page.summary()
      assert(summary.includes('1 项进行中'), `the summary inflates the in-progress count: ${summary}`)
    })

    await test('a sibling keeps the parent in progress until it stops too', async () => {
      await page.clickDoing('sc2')
      await page.waitState((s) => doingOf(s, 'sc2') === true, 'the second scene marked')
      await page.clickDoing('sc')
      const state = await page.waitState((s) => doingOf(s, 'sc') === false, 'the first scene cleared')
      assertEqual(doingOf(state, 'ch'), true, 'Chapter still has work in flight')
      assertEqual(doingOf(state, 'ep'), true, 'Episode still has work in flight')
    })

    // ------------------------------------------------- rule 2: downward -----
    await test('clearing the last subtask clears every ancestor', async () => {
      await page.clickDoing('sc2')
      const state = await page.waitState((s) => doingOf(s, 'sc2') === false && doingOf(s, 'ep') === false,
        'the whole chain cleared')
      assertEqual(doingOf(state, 'ch'), false, 'Chapter after the last subtask stopped')
      assertEqual(doingOf(state, 'ep'), false, 'Episode after the last subtask stopped')
      assertEqual(doingOf(state, 'other'), false, 'the standalone task changed by itself')
      assertEqual((await page.rowView('ch')).doingClass, false, 'Chapter is still styled as in progress')
      assertEqual((await page.rowView('ep')).tag, null, 'Episode still shows a DOING tag')
    })

    await test('a leaf keeps its own switch, in both directions', async () => {
      await page.clickDoing('other')
      await page.waitState((s) => doingOf(s, 'other') === true, 'standalone task marked')
      await page.clickDoing('other')
      const state = await page.waitState((s) => doingOf(s, 'other') === false, 'standalone task cleared')
      assertEqual(doingOf(state, 'ep'), false, 'an unrelated parent changed')
    })

    // ------------------------------------------- leaving the tree ---------
    await test('completing the last in-progress subtask clears the parent', async () => {
      await loadMarkedTree()
      await page.toggleComplete('sc')
      const state = await page.waitState((s) => findIn(s.tasks, 'sc') === null, 'Scene completed')
      assertEqual(state.completed[0].task.id, 'sc', 'the archived copy')
      assertEqual(state.completed[0].task.doing, false, 'the archived copy kept the mark')
      assertEqual(doingOf(state, 'ch'), false, 'Chapter after its subtask was completed')
      assertEqual(doingOf(state, 'ep'), false, 'Episode after its subtask was completed')
    })

    await test('restoring a completed subtask does not resurrect the mark', async () => {
      await page.click('.dtl-doneRow button.dtl-check')
      const state = await page.waitState((s) => findIn(s.tasks, 'sc') !== null, 'Scene restored')
      assertEqual(doingOf(state, 'sc'), false, 'the restored task brought back a stale mark')
      assertEqual(doingOf(state, 'ep'), false, 'Episode is in progress after an idle task came back')
    })

    await test('deleting the in-progress subtask clears the parent, undo restores it', async () => {
      await loadMarkedTree()
      await page.clickDelete('sc')
      let state = await page.waitState((s) => findIn(s.tasks, 'sc') === null, 'Scene deleted')
      assertEqual(doingOf(state, 'ep'), false, 'Episode after its subtask was deleted')
      const toast = await page.undoText()
      assert(toast !== null && toast.includes('Scene'), `unexpected undo toast: ${toast}`)
      await page.click('.dtl-undoButton')
      state = await page.waitState((s) => doingOf(s, 'sc') === true, 'Scene back with its mark')
      assertEqual(doingOf(state, 'ep'), true, 'Episode after the undo')
      assertEqual(doingOf(state, 'ch'), true, 'Chapter after the undo')
    })

    // --------------------------------------------- the mark meets a tree ---
    await test('giving a marked leaf a subtask hands the decision to the child', async () => {
      await page.load(documentWith([node('solo', 'Solo')]))
      await page.clickDoing('solo')
      await page.waitState((s) => doingOf(s, 'solo') === true, 'Solo marked')
      await page.click('[data-task-id="solo"] > .dtl-row .dtl-actions > button:nth-child(3)')
      const input = '[data-task-id="solo"] .dtl-inlineAdd input'
      await page.waitFor(`document.querySelector(${JSON.stringify(input)}) !== null`, 'inline add input')
      await page.focus(input)
      await page.type('Waiting subtask')
      await page.pressEnter()
      let state = await page.waitState(
        (s) => (findIn(s.tasks, 'solo')?.children.length ?? 0) === 1, 'subtask added')
      assertEqual(doingOf(state, 'solo'), false, 'a parent with an idle subtask is still in progress')
      const child = findIn(state.tasks, 'solo').children[0]
      assertEqual(child.doing, false, 'the new subtask starts in progress')
      // Marking the new child brings the parent along, as always.
      await page.clickDoing(child.id)
      state = await page.waitState((s) => doingOf(s, 'solo') === true, 'Solo in progress through its child')
      assertEqual(doingOf(state, 'solo'), true, 'the parent did not follow its subtask')
    })

    await page.load(documentWith([
      node('a', 'Alpha', { children: [node('a1', 'Alpha child')] }),
      node('b', 'Beta'),
    ]))

    await test('dragging an in-progress task to a new parent moves the mark with it', async () => {
      await page.clickDoing('a1')
      const before = await page.waitState((s) => doingOf(s, 'a') === true, 'Alpha in progress')
      assertEqual(doingOf(before, 'b'), false, 'Beta started in progress')
      const from = await page.rowRect('a1')
      const to = await page.rowRect('b')
      await page.client.drag(from, to)
      const after = await page.waitState((s) => s.tasks[1].children[0]?.id === 'a1',
        'Alpha child nested under Beta')
      assertEqual(doingOf(after, 'a'), false, 'the old parent kept the mark')
      assertEqual(doingOf(after, 'b'), true, 'the new parent did not pick up the mark')
      assertEqual(doingOf(after, 'a1'), true, 'the moved task lost its mark')
      assertEqual((await page.rowView('b')).doingClass, true, 'Beta is not styled as in progress')
    })

    // ------------------------------------------------- stale documents -----
    await page.load(documentWith([
      node('stale', 'Stale parent', { doing: true, children: [node('idle', 'Idle child')] }),
      node('backfill', 'Backfill parent', { children: [node('busy', 'Busy child', { doing: true })] }),
    ]))

    await test('a document written before the rule is repaired on load', async () => {
      const stale = await page.rowView('stale')
      const backfill = await page.rowView('backfill')
      assertEqual(stale.doingClass, false, 'a mark no subtask backs survived the load')
      assertEqual(backfill.doingClass, true, 'a parent with a busy subtask stayed idle')
    })

    await test('the repair is written back instead of being redone every launch', async () => {
      const state = await page.waitState((s) => doingOf(s, 'stale') === false && doingOf(s, 'backfill') === true,
        'repaired document on disk')
      assertEqual(doingOf(state, 'stale'), false, 'Stale parent on disk')
      assertEqual(doingOf(state, 'backfill'), true, 'Backfill parent on disk')
      await page.reload()
      const again = await page.state()
      assertEqual(doingOf(again, 'stale'), false, 'Stale parent after a second launch')
      assertEqual(doingOf(again, 'backfill'), true, 'Backfill parent after a second launch')
      assertEqual((await page.rowView('backfill')).doingClass, true, 'the repaired state does not survive a reload')
    })

    // ------------------------------------------------------ persistence ----
    await page.load(episodeTree())

    await test('the marks and the derived parents survive a restart', async () => {
      await page.clickDoing('sc2')
      await page.waitState((s) => doingOf(s, 'ep') === true, 'Episode in progress')
      await page.reload()
      const view = await page.rowView('ep')
      assertEqual(view.doingClass, true, 'Episode lost the derived state on reload')
      const state = await page.state()
      assertEqual(doingOf(state, 'ch'), true, 'Chapter after reload')
      assertEqual(doingOf(state, 'sc2'), true, 'the marked subtask after reload')
      assertEqual(doingOf(state, 'sc'), false, 'the unmarked sibling after reload')
    })

    await page.load(documentWith([
      node('folded', 'Folded parent', {
        collapsed: true,
        children: [node('inside', 'Hidden child', { doing: true })],
      }),
    ]))

    await test('a folded parent still reports the work in flight below it', async () => {
      const view = await page.rowView('folded')
      assertEqual(view.doingClass, true, 'the folded parent is not in progress')
      assertEqual(view.tag, '进行中', 'the folded parent has no DOING tag')
      assertEqual(view.derived, true, 'the folded parent control is not a readout')
      // Load-time repair is written back on the usual debounce.
      const state = await page.waitState((s) => doingOf(s, 'folded') === true, 'the folded parent on disk')
      assertEqual(doingOf(state, 'folded'), true, 'the folded parent is not in progress on disk')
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

  profile = await mkdtemp(path.join(tmpdir(), 'todo-doing-'))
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

  console.log('\nDerived-parent DOING end-to-end tests\n')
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
