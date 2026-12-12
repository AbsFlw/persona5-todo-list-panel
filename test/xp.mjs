#!/usr/bin/env node
/**
 * End-to-end test for the experience system in the Todo List panel.
 *
 * The rule: every completed task is worth one experience point, and so is every
 * subtask that is completed with it. Points accumulate into levels (5, 10,
 * 15 … per level), each level earns a rank plate, completing something pops a
 * "+N EXP" plate, and reaching a level stamps a LEVEL UP plate over the card.
 * Restoring a completed task takes its points back, so the counter cannot be
 * farmed by ticking and unticking the same row.
 *
 * How a completion is announced is session-only and never touches the
 * numbers: completions landing within twenty seconds of each other build a
 * combo shown on the gain pop, the toast names the day's first finish and
 * every fifth after it, and finishing a whole branch gets its own word when
 * the day has nothing to say. Restoring a task breaks the combo.
 *
 * Serves web/ over HTTP, drives headless Chrome through the DevTools protocol,
 * and checks the DOM and the persisted document.
 * Run: node test/xp.mjs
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
const PORT = 8125
const CDP_PORT = 9335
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

function documentWith(tasks, { completed = [], xp = 0 } = {}) {
  return { version: 2, tasks, completed, collapsed: false, xp }
}

/** A legacy document: written before experience existed, so it has no `xp`. */
function legacyDocument(tasks, completed) {
  return { version: 2, tasks, completed, collapsed: false }
}

function entry(id, title, extra = {}) {
  return {
    task: node(id, title, extra),
    parentId: null,
    index: 0,
    path: [],
    at: Date.now(),
  }
}

function findIn(nodes, id) {
  for (const item of nodes) {
    if (item.id === id) return item
    const found = findIn(item.children, id)
    if (found !== null) return found
  }
  return null
}

/**
 * The tree the tests share: two loose tasks and a box with three subtasks, so
 * completing the box is worth four points — enough to reach level two.
 */
function sampleTree(options = {}) {
  return documentWith([
    node('a', 'Alpha'),
    node('b', 'Beta'),
    node('box', 'Box', {
      children: [node('k1', 'Box lid'), node('k2', 'Box tape'), node('k3', 'Box label')],
    }),
  ], options)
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
    throw new Error(`state never matched ${label}: ${JSON.stringify(last)}`)
  },

  /** Everything the experience UI shows, read from the live DOM. */
  async xpView() {
    return this.client.evaluate(`
      const card = document.querySelector('.dtl-card')
      const strip = document.querySelector('.dtl-xp')
      const bar = document.querySelector('.dtl-xpTrack')
      const fill = document.querySelector('.dtl-xpFill')
      const gain = document.querySelector('.dtl-xpGain')
      const levelUp = document.querySelector('.dtl-levelUp')
      const plate = document.querySelector('.dtl-xpPlate')
      const rank = document.querySelector('.dtl-xpRank')
      const value = document.querySelector('.dtl-xpValue')
      const collapsedLevel = document.querySelector('.dtl-headLevel')
      const undoText = document.querySelector('.dtl-undoText')
      return {
        xp: card === null ? null : Number(card.getAttribute('data-xp')),
        level: card === null ? null : Number(card.getAttribute('data-level')),
        combo: strip === null ? null : strip.getAttribute('data-combo'),
        toast: undoText === null ? null : undoText.textContent,
        hasStrip: strip !== null,
        plate: plate === null ? null : plate.textContent,
        rank: rank === null ? null : rank.textContent,
        value: value === null ? null : value.textContent,
        fill: fill === null ? null : fill.style.width,
        gain: gain === null ? null : gain.textContent,
        levelUp: levelUp === null ? null : levelUp.textContent,
        levelUpMeta: document.querySelector('.dtl-levelUpMeta') === null
          ? null
          : document.querySelector('.dtl-levelUpMeta').textContent,
        collapsedLevel: collapsedLevel === null ? null : collapsedLevel.textContent,
        aria: bar === null ? null : {
          now: bar.getAttribute('aria-valuenow'),
          max: bar.getAttribute('aria-valuemax'),
          text: bar.getAttribute('aria-valuetext'),
        },
      }
    `)
  },

  async complete(id) {
    await this.click(`[data-task-id="${id}"] > .dtl-row button.dtl-check`)
  },

  async restore(id) {
    await this.click(`[data-task-id="${id}"] > .dtl-row button.dtl-check`)
  },

  async deleteDone(id) {
    await this.click(`[data-task-id="${id}"] > .dtl-row .dtl-actions > button:last-child`)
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
    await page.load(sampleTree())

    await test('a new list starts at level one with an empty bar', async () => {
      const view = await page.xpView()
      assertEqual(view.xp, 0, 'starting experience')
      assertEqual(view.level, 1, 'starting level')
      assertEqual(view.plate, 'Lv.1', 'level plate')
      assertEqual(view.rank, '新手', 'rank plate')
      assertEqual(view.value, '0 / 5', 'progress readout')
      assertEqual(parseFloat(view.fill), 0, 'bar width')
      assert(view.hasStrip, 'the experience strip is missing')
    })

    await test('completing a task pays one experience and pops a plate', async () => {
      await page.complete('a')
      const view = await page.xpView()
      assertEqual(view.xp, 1, 'experience after one completion')
      assertEqual(parseFloat(view.fill), 20, 'bar width')
      assertEqual(view.gain, '+1 经验', 'the gain pop')
      assertEqual(view.combo, '1', 'the first finish opens a run of one')
      assertEqual(view.toast, '已完成「Alpha」 · 今日首件', 'the completion toast names the day’s first finish')
      assertEqual(view.value, null, 'the pop should take the slot, not stack on the readout')
      await page.screenshot('xp-after-one-task.png')
      // The reward hands the slot back to the running numbers.
      await page.waitFor("document.querySelector('.dtl-xpValue') !== null", 'the readout back')
      assertEqual((await page.xpView()).value, '1 / 5', 'progress readout')
    })

    await test('completing a subtask pays one experience too', async () => {
      await page.complete('k1')
      const state = await page.waitState((s) => s.xp === 2, 'two points of experience')
      assertEqual(state.xp, 2, 'experience after completing a subtask')
      assertEqual(findIn(state.tasks, 'k1'), null, 'the subtask is still open')
      // Back-to-back finishes are a run: the pop says so, and an ordinary
      // second finish earns no extra word in the toast.
      const view = await page.xpView()
      assertEqual(view.gain, '+1 经验 · 连击 ×2', 'the gain pop joins the run')
      assertEqual(view.combo, '2', 'the combo counter on the strip')
      assertEqual(view.toast, '已完成「Box lid」', 'an ordinary finish gets no extra word')
    })

    await test('completing a parent pays for every subtask it carries', async () => {
      // The box still holds k2 and k3, so finishing it finishes three rows.
      await page.complete('box')
      const state = await page.waitState((s) => s.xp === 5, 'the box and its two subtasks')
      assertEqual(state.xp, 5, 'experience after finishing the box')
      assertEqual(state.completed[0].task.id, 'box', 'the archived entry')
      assertEqual(state.completed[0].task.children.length, 2, 'the archived subtasks')
    })

    await test('reaching a level stamps a level-up plate over the card', async () => {
      const view = await page.xpView()
      assertEqual(view.level, 2, 'level after five points')
      assertEqual(view.plate, 'Lv.2', 'level plate after the level up')
      assert(view.levelUp !== null, 'the level-up plate is missing')
      assert(view.levelUp.includes('等级提升'), `unexpected level-up text: ${view.levelUp}`)
      assertEqual(view.levelUpMeta, 'Lv.2 · 新手', 'level-up meta line')
      assertEqual(view.gain, '+3 经验 · 连击 ×3', 'the gain pop for the whole box, still in the run')
      // Two finishes were already banked today and the box lands on the fifth:
      // the day's milestone gets the word, ahead of "whole branch".
      assertEqual(view.toast, '已完成「Box」 · 今日第 5 件', 'the toast names the milestone the box crossed')
      await page.screenshot('xp-level-up.png')
      await page.waitFor("document.querySelector('.dtl-xpValue') !== null", 'the readout back')
      assertEqual((await page.xpView()).value, '0 / 10', 'the next level costs more')
    })

    await test('the level-up plate retracts on its own', async () => {
      await page.waitFor("document.querySelector('.dtl-levelUp') === null", 'the plate to retract', 5000)
    })

    await test('restoring a completed task takes its experience back', async () => {
      await page.restore('box')
      const state = await page.waitState((s) => s.xp === 2, 'the box experience withdrawn')
      assertEqual(state.xp, 2, 'experience after the restore')
      assertEqual(findIn(state.tasks, 'box') !== null, true, 'the box came back')
      const view = await page.xpView()
      assertEqual(view.level, 1, 'level after the restore')
      assertEqual(view.value, '2 / 5', 'progress readout after the restore')
    })

    await test('ticking and unticking the same row cannot farm experience', async () => {
      const before = (await page.xpView()).xp
      for (let round = 0; round < 3; round += 1) {
        await page.complete('b')
        await page.restore('b')
      }
      const state = await page.waitState((s) => s.xp === before, 'the total unchanged')
      assertEqual(state.xp, before, 'experience after three tick/untick rounds')
    })

    await test('restoring a task breaks the combo, so the next finish starts a new run', async () => {
      // The rounds above each ticked Beta and undid it inside the combo
      // window; without the reset this finish would claim a long run.
      await page.complete('b')
      const view = await page.xpView()
      assertEqual(view.gain, '+1 经验', 'a fresh run shows no combo suffix')
      assertEqual(view.combo, '1', 'the combo counter after the restores')
      // Leave the list as the farming rounds left it: Beta open, points back.
      await page.restore('b')
      const state = await page.waitState((s) => s.xp === 2, 'Beta restored again')
      assertEqual(findIn(state.tasks, 'b') !== null, true, 'Beta is open again')
    })

    await test('deleting a finished row keeps the experience it paid', async () => {
      await page.complete('b')
      const earned = await page.waitState((s) => s.xp === 3, 'Beta completed')
      assertEqual(earned.xp, 3, 'experience after Beta')
      await page.deleteDone('b')
      const state = await page.waitState((s) => s.completed.length === 2, 'the archived row deleted')
      assertEqual(state.xp, 3, 'experience after deleting the archive row')
    })

    await test('clearing the archive keeps the experience it paid', async () => {
      const before = (await page.xpView()).xp
      await page.click('.dtl-clear')
      const state = await page.waitState((s) => s.completed.length === 0, 'the archive cleared')
      assertEqual(state.xp, before, 'experience after clearing the archive')
      assertEqual((await page.xpView()).xp, before, 'the strip still shows the total')
    })

    await test('the bar describes itself to assistive technology', async () => {
      const view = await page.xpView()
      assertEqual(view.aria.now, '3', 'aria-valuenow')
      assertEqual(view.aria.max, '5', 'aria-valuemax')
      assert(view.aria.text.includes('等级 1'), `unexpected aria-valuetext: ${view.aria.text}`)
    })

    await test('the total survives a restart', async () => {
      await page.reload()
      const view = await page.xpView()
      assertEqual(view.xp, 3, 'experience after the reload')
      assertEqual(view.value, '3 / 5', 'progress readout after the reload')
    })

    // A document written before the counter existed still gets credit for the
    // work already in its archive, instead of starting from nothing.
    await page.load(legacyDocument(
      [node('x', 'Open task')],
      [entry('done1', 'Finished one'), entry('done2', 'Finished two', {
        children: [node('d2a', 'Its subtask'), node('d2b', 'Its other subtask')],
      })],
    ))

    await test('a document written before the counter is credited with its archive', async () => {
      const view = await page.xpView()
      assertEqual(view.xp, 4, 'backfilled experience (1 + 3)')
      assertEqual(view.value, '4 / 5', 'progress readout after the backfill')
    })

    await test('the backfill is written back instead of being redone every launch', async () => {
      const state = await page.waitState((s) => s.xp === 4, 'the backfilled total on disk')
      assertEqual(state.xp, 4, 'experience on disk')
      await page.reload()
      assertEqual((await page.xpView()).xp, 4, 'experience after a second launch')
    })

    await test('restoring a backfilled task withdraws only its own points', async () => {
      await page.restore('done1')
      const state = await page.waitState((s) => s.xp === 3, 'one point withdrawn')
      assertEqual(state.xp, 3, 'experience after restoring a one-point entry')
      assertEqual(findIn(state.tasks, 'done1') !== null, true, 'the task came back')
    })

    // Fresh list at a known level, for the folded badge.
    await page.load(documentWith([node('t1', 'One'), node('t2', 'Two')], { xp: 15 }))

    await test('the folded badge carries the level along with the count', async () => {
      const view = await page.xpView()
      assertEqual(view.level, 3, 'level for fifteen points')
      assertEqual(view.rank, '熟练', 'rank for level three')
      await page.click('[aria-label="收起"], [aria-label="Collapse"]')
      const folded = await page.xpView()
      assertEqual(folded.collapsedLevel, 'Lv.3', 'the folded level plate')
      assertEqual(folded.hasStrip, false, 'the strip should be hidden while folded')
      await page.screenshot('xp-folded-badge.png')
    })

    // A quiet day, nothing crossed: finishing a branch still gets a word of
    // its own, so a box and a loose row do not feel like the same event.
    await page.load(documentWith([
      node('leaf', 'Leaf'),
      node('crate', 'Crate', { children: [node('c1', 'Crate lid'), node('c2', 'Crate tape')] }),
    ]))

    await test('finishing a whole branch gets its own word when the day is quiet', async () => {
      await page.complete('leaf')
      await page.complete('crate')
      const view = await page.xpView()
      assertEqual(view.gain, '+3 经验 · 连击 ×2', 'the gain pop for the whole crate')
      assertEqual(view.toast, '已完成「Crate」 · 一整棵完成', 'the toast names the whole branch')
    })

    await page.client.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    })
    await page.load(documentWith([node('l1', 'Light one'), node('l2', 'Light two')], { xp: 8 }))

    await test('the strip follows the light paper too', async () => {
      const view = await page.xpView()
      assertEqual(view.level, 2, 'level for eight points')
      assertEqual(view.plate, 'Lv.2', 'level plate on the light paper')
      assertEqual(view.value, '3 / 10', 'progress readout on the light paper')
      const fill = await page.client.evaluate(`
        const el = document.querySelector('.dtl-xpFill')
        if (el === null) return null
        const style = getComputedStyle(el)
        return { width: el.getBoundingClientRect().width, image: style.backgroundImage }
      `)
      assert(fill !== null && fill.width > 4, `the light-paper fill has no width: ${JSON.stringify(fill)}`)
      assert(fill.image.includes('red') || fill.image.includes('rgb'), `unexpected fill paint: ${fill.image}`)
      await page.screenshot('xp-light.png')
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

  profile = await mkdtemp(path.join(tmpdir(), 'todo-xp-'))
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

  console.log('\nExperience end-to-end tests\n')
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
