#!/usr/bin/env node
/**
 * End-to-end test for the completion statistics in the Todo List panel.
 *
 * The rule: every completion is recorded against the local calendar day it
 * happened on, and the panel can draw those days as a bar chart over the last
 * seven days, month, six months or year. The tally is history, not state:
 * restoring a task takes its day back, while deleting or clearing an archived
 * row keeps the day it earned — the same rule the experience total follows.
 *
 * Serves web/ over HTTP, drives headless Chrome through the DevTools protocol,
 * and checks the DOM and the persisted document.
 * Run: node test/stats.mjs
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
const PORT = 8126
const CDP_PORT = 9336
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

function documentWith(tasks, { completed = [], xp = 0, history = {} } = {}) {
  return { version: 2, tasks, completed, collapsed: false, xp, history }
}

/** A document written before the tally existed, so it carries no `history`. */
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

/** A completion stamped `daysAgo` days back, at noon local time. */
function entryDaysAgo(id, title, daysAgo, extra = {}) {
  const when = new Date()
  when.setHours(12, 0, 0, 0)
  when.setDate(when.getDate() - daysAgo)
  return { ...entry(id, title, extra), at: when.getTime() }
}

/** The local calendar day `daysAgo` days back, as the panel spells it. */
function dayKey(daysAgo) {
  const when = new Date()
  when.setHours(12, 0, 0, 0)
  when.setDate(when.getDate() - daysAgo)
  const month = String(when.getMonth() + 1).padStart(2, '0')
  const day = String(when.getDate()).padStart(2, '0')
  return `${when.getFullYear()}-${month}-${day}`
}

function findIn(nodes, id) {
  for (const item of nodes) {
    if (item.id === id) return item
    const found = findIn(item.children, id)
    if (found !== null) return found
  }
  return null
}

/** The archive `'box'` writes: a parent plus the two subtasks left in it. */
function leftoverBox() {
  return node('box', 'Box', {
    children: [node('k2', 'Box tape'), node('k3', 'Box label')],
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
    throw new Error(`state never matched ${label}: ${JSON.stringify(last)}`)
  },

  /** Everything the statistics view shows, read from the live DOM. */
  async statsView() {
    return this.client.evaluate(`
      const card = document.querySelector('.dtl-card')
      const root = document.querySelector('.dtl-stats')
      const toggle = document.querySelector('.dtl-statsToggle')
      const total = document.querySelector('.dtl-count[data-total]')
      const base = {
        cardView: card === null ? null : card.getAttribute('data-view'),
        toggle: toggle === null ? null : toggle.getAttribute('aria-pressed'),
        open: root !== null,
      }
      if (root === null) return base
      const columns = [...document.querySelectorAll('.dtl-statsCol')].map((el) => ({
        key: el.getAttribute('data-key'),
        count: Number(el.getAttribute('data-count')),
        height: el.querySelector('.dtl-statsBar').style.height,
        title: el.getAttribute('title'),
        current: el.getAttribute('data-current'),
        partial: el.getAttribute('data-partial'),
      }))
      const metrics = {}
      document.querySelectorAll('[data-metric]').forEach((el) => {
        metrics[el.getAttribute('data-metric')] = el.textContent
      })
      const active = document.querySelector('.dtl-statsTabOn')
      return {
        ...base,
        range: root.getAttribute('data-range'),
        unit: root.getAttribute('data-unit'),
        total: total === null ? null : Number(total.getAttribute('data-total')),
        columns,
        labels: [...document.querySelectorAll('.dtl-statsLabel')].map((el) => el.textContent),
        metrics,
        tabs: [...document.querySelectorAll('.dtl-statsTab')].map((el) => ({
          range: el.getAttribute('data-range'),
          pressed: el.getAttribute('aria-pressed'),
          text: el.textContent,
        })),
        activeTab: active === null ? null : active.getAttribute('data-range'),
        empty: document.querySelector('.dtl-statsEmpty') === null
          ? null
          : document.querySelector('.dtl-statsEmpty').textContent,
        note: document.querySelector('.dtl-statsNote') === null
          ? null
          : document.querySelector('.dtl-statsNote').textContent,
      }
    `)
  },

  async openStats() {
    await this.click('.dtl-statsToggle')
    await this.waitFor("document.querySelector('.dtl-stats') !== null", 'the statistics view')
  },

  async closeStats() {
    await this.click('.dtl-statsBack')
    await this.waitFor("document.querySelector('.dtl-form') !== null && document.querySelector('.dtl-stats') === null",
      'the list back')
  },

  async selectRange(range) {
    await this.click(`.dtl-statsTab[data-range="${range}"]`)
    await this.waitFor(`document.querySelector('.dtl-stats').getAttribute('data-range') === '${range}'`, range)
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

/** Total of every day in a stored tally. */
function tallyTotal(history) {
  return Object.values(history || {}).reduce((sum, count) => sum + count, 0)
}

const TODAY = dayKey(0)

const flow = {
  async main() {
    // A fresh list: nothing has ever been completed.
    await page.load(documentWith([node('a', 'Alpha'), node('b', 'Beta')]))

    await test('the header carries a statistics toggle, off by default', async () => {
      const view = await page.statsView()
      assertEqual(view.open, false, 'the chart should start closed')
      assertEqual(view.cardView, 'list', 'the card starts on the list')
      assertEqual(view.toggle, 'false', 'the toggle starts unpressed')
      const label = await page.client.evaluate(`
        const button = document.querySelector('.dtl-statsToggle')
        return { title: button.getAttribute('title'), aria: button.getAttribute('aria-label') }
      `)
      assertEqual(label.title, '完成统计', 'the toggle title')
      assertEqual(label.aria, '完成统计', 'the toggle aria-label')
    })

    await test('opening it shows an empty seven-day chart', async () => {
      await page.openStats()
      const view = await page.statsView()
      assertEqual(view.open, true, 'the chart opened')
      assertEqual(view.cardView, 'stats', 'the card switched view')
      assertEqual(view.toggle, 'true', 'the toggle is pressed while the chart is up')
      assertEqual(view.range, 'week', 'the chart opens on the shortest range')
      assertEqual(view.unit, 'day', 'seven days are drawn per day')
      assertEqual(view.columns.length, 7, 'seven columns')
      assertEqual(view.columns.every((column) => column.count === 0), true, 'every column empty')
      assertEqual(view.total, 0, 'the total')
      assertEqual(view.metrics.total, '0', 'the total read-out')
      assertEqual(view.metrics.average, '0', 'the average read-out')
      assertEqual(view.metrics.best, '0', 'the best read-out')
      assertEqual(view.metrics.streak, '0 天', 'the streak read-out')
      assertEqual(view.note, '按天统计', 'the granularity note')
      assert(view.empty !== null && view.empty.length > 0, 'an empty chart should say what to do')
      assertEqual(view.activeTab, 'week', 'the week tab is selected')
      assertEqual(view.columns[6].key, TODAY, 'the last column is today')
      assertEqual(view.labels[6], '今天', 'the last column is labelled today')
      await page.screenshot('stats-empty.png')
    })

    await test('the four ranges are offered as buttons', async () => {
      const view = await page.statsView()
      assertEqual(view.tabs.map((tab) => tab.text), ['7 天', '1 个月', '6 个月', '1 年'], 'the range labels')
      assertEqual(view.tabs.map((tab) => tab.range), ['week', 'month', 'half', 'year'], 'the range keys')
      assertEqual(view.tabs.map((tab) => tab.pressed), ['true', 'false', 'false', 'false'], 'the pressed state')
      // The group is announced as a group of pressed buttons, not as a tab set
      // with no tabpanel behind it.
      const aria = await page.client.evaluate(`
        const group = document.querySelector('.dtl-statsTabs')
        return { role: group.getAttribute('role'), tabs: document.querySelectorAll('[role="tab"]').length }
      `)
      assertEqual(aria.role, 'group', 'the range group role')
      assertEqual(aria.tabs, 0, 'no half-built tab widgets')
    })

    await test('the toggle keeps one name while it reports its state', async () => {
      const view = await page.statsView()
      assertEqual(view.toggle, 'true', 'the toggle is pressed while the chart is up')
      const label = await page.client.evaluate(`
        const button = document.querySelector('.dtl-statsToggle')
        return { aria: button.getAttribute('aria-label'), title: button.getAttribute('title') }
      `)
      assertEqual(label.aria, '完成统计', 'the accessible name stays put')
      assertEqual(label.title, '返回待办列表', 'the tooltip says what pressing does')
    })

    await test('backing out of the chart returns to the list', async () => {
      await page.closeStats()
      const view = await page.statsView()
      assertEqual(view.open, false, 'the chart closed')
      assertEqual(view.cardView, 'list', 'the list is showing')
      assertEqual(view.toggle, 'false', 'the toggle is released')
      const rows = await page.client.evaluate(`return document.querySelectorAll('[data-task-id]').length`)
      assertEqual(rows, 2, 'the tasks are still there')
    })

    await test('Escape backs out of the chart too', async () => {
      await page.openStats()
      await page.client.evaluate(`
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        return true
      `)
      await page.waitFor("document.querySelector('.dtl-stats') === null", 'the chart to close')
      assertEqual((await page.statsView()).cardView, 'list', 'the list is back')
    })

    // ------------------------------------------------------------ recording --

    await test('completing a task writes it into today', async () => {
      await page.complete('a')
      const state = await page.waitState((s) => s.history && s.history[TODAY] === 1,
        'the completion on today')
      assertEqual(state.history[TODAY], 1, 'today holds one completion')
      await page.openStats()
      const view = await page.statsView()
      assertEqual(view.total, 1, 'the chart total')
      assertEqual(view.columns[6].count, 1, 'today column')
      assertEqual(view.columns[6].current, 'true', 'today is marked as current')
      assertEqual(view.columns[6].height, '100%', 'the tallest column fills the plot')
      assertEqual(view.metrics.total, '1', 'the total read-out')
      assertEqual(view.metrics.best, '1', 'the best read-out')
      assertEqual(view.metrics.streak, '1 天', 'the streak read-out')
      assertEqual(view.empty, null, 'a chart with data needs no empty message')
      await page.closeStats()
    })

    await test('completing a parent credits every row it carries', async () => {
      // Beta plus a box with two subtasks: the box is worth three rows.
      await page.load(documentWith([node('b', 'Beta'), leftoverBox()]))
      await page.complete('box')
      const state = await page.waitState((s) => s.history && s.history[TODAY] === 3, 'three rows on today')
      assertEqual(state.history[TODAY], 3, 'the whole branch lands on one day')
      assertEqual(tallyTotal(state.history), 3, 'the tally total')
      assertEqual(state.xp, 3, 'experience agrees with the tally')
    })

    await test('restoring a completed task takes its day back', async () => {
      await page.restore('box')
      const state = await page.waitState((s) => tallyTotal(s.history) === 0, 'the day withdrawn')
      assertEqual(state.history[TODAY], undefined, 'a day at zero is dropped from the file')
      assertEqual(state.xp, 0, 'experience withdrawn too')
    })

    await test('the tally and the experience total move together', async () => {
      await page.complete('b')
      const state = await page.waitState((s) => tallyTotal(s.history) === 1, 'the second completion')
      assertEqual(state.xp, 1, 'one point of experience')
      await page.openStats()
      const view = await page.statsView()
      assertEqual(view.total, 1, 'one bar of one')
      await page.closeStats()
    })

    await test('deleting a finished row keeps the day it was earned', async () => {
      await page.deleteDone('b')
      const state = await page.waitState((s) => s.completed.length === 0, 'the archived row deleted')
      assertEqual(state.history[TODAY], 1, 'the day survives the deletion')
      assertEqual(state.xp, 1, 'experience survives too')
    })

    await test('clearing the archive keeps the tally', async () => {
      await page.complete('box')
      await page.waitState((s) => s.completed.length === 1, 'something archived')
      await page.click('.dtl-clear')
      const state = await page.waitState((s) => s.completed.length === 0, 'the archive cleared')
      assertEqual(state.history[TODAY], 4, 'the tally keeps every day of work')
      assertEqual(state.xp, 4, 'and the experience total')
    })

    // --------------------------------------------------------------- ranges --

    // One completion today, one three days ago, four ten days ago, five forty
    // days ago and six two hundred days ago: each range cuts them differently.
    const seeded = Object.assign(
      documentWith([node('t', 'Open task')], { xp: 17 }),
      {
        history: {
          [dayKey(0)]: 1,
          [dayKey(3)]: 1,
          [dayKey(10)]: 4,
          [dayKey(40)]: 5,
          [dayKey(200)]: 6,
        },
      },
    )
    await page.load(seeded)
    await page.openStats()

    await test('seven days only see the last week', async () => {
      const view = await page.statsView()
      assertEqual(view.columns.length, 7, 'seven columns')
      assertEqual(view.total, 2, 'today plus three days ago')
      assertEqual(view.columns[6].count, 1, "today's column")
      assertEqual(view.columns[3].count, 1, 'the column three days back')
      assertEqual(view.columns[0].count, 0, 'the oldest column is empty')
      await page.screenshot('stats-week.png')
    })

    await test('one month sees the last thirty days', async () => {
      await page.selectRange('month')
      const view = await page.statsView()
      assertEqual(view.columns.length, 30, 'thirty columns')
      assertEqual(view.unit, 'day', 'still one column per day')
      assertEqual(view.total, 6, 'today, three days ago and ten days ago')
      assertEqual(Number(view.metrics.best), 4, 'ten days ago is the best day')
      assertEqual(view.activeTab, 'month', 'the month tab is selected')
      await page.screenshot('stats-month.png')
    })

    await test('six months group the days into weeks', async () => {
      await page.selectRange('half')
      const view = await page.statsView()
      assertEqual(view.columns.length, 26, 'twenty-six weeks')
      assertEqual(view.unit, 'week', 'one column per week')
      assertEqual(view.total, 11, 'the six month window holds the 40-day-old work too')
      assertEqual(view.columns[25].partial, 'true', 'the week we are in is hatched')
      assertEqual(view.labels[25], '最近 7 天', 'the trailing week is named on the axis')
      assertEqual(view.metrics.best, '5', 'the best week')
      assert(view.labels.filter((label) => label !== '').length >= 5, 'the axis names the months it crosses')
      await page.screenshot('stats-half.png')
    })

    await test('a year groups the days into months', async () => {
      await page.selectRange('year')
      const view = await page.statsView()
      assertEqual(view.columns.length, 12, 'twelve months')
      assertEqual(view.unit, 'month', 'one column per month')
      assertEqual(view.total, 17, 'the whole year')
      assertEqual(view.labels.length, 12, 'every month is labelled')
      assertEqual(view.labels[11], `${new Date().getMonth() + 1}月`, 'the current month closes the axis')
      assertEqual(view.columns[11].partial, 'true', 'the month we are in is hatched')
      assertEqual(view.note, '按月统计', 'the granularity note')
      // Seventeen completions over a year is a fraction of a day each: the
      // read-out must not round that down to a flat zero.
      assertEqual(view.metrics.average, '0.05', 'the small per-day average')
      await page.screenshot('stats-year.png')
    })

    await test('the day and the count are spelled out in a tooltip', async () => {
      await page.selectRange('week')
      const view = await page.statsView()
      const today = view.columns[6]
      assert(today.title.includes('完成 1 项'), `unexpected tooltip: ${today.title}`)
      await page.selectRange('year')
      const months = await page.statsView()
      // December holds today and the day three days back.
      assert(months.columns[11].title.includes('完成 2 项'), `unexpected month tooltip: ${months.columns[11].title}`)
      assert(months.columns[11].title.includes('年'), `the month tooltip names its year: ${months.columns[11].title}`)
    })

    await test('switching ranges keeps the same numbers behind them', async () => {
      await page.selectRange('month')
      const view = await page.statsView()
      assertEqual(view.total, 6, 'the month total is unchanged by the trip through the year')
      assertEqual(view.metrics.total, '6', 'the read-out follows the columns')
    })

    await test('the chart reads its own numbers out to assistive technology', async () => {
      const spoken = await page.client.evaluate(`
        const el = document.querySelector('.dtl-stats .dtl-sr')
        return el === null ? null : el.textContent
      `)
      assert(spoken !== null && spoken.includes('完成'), `unexpected spoken summary: ${spoken}`)
      assert(spoken.includes('6'), `the spoken summary should carry the total: ${spoken}`)
    })

    // ------------------------------------------------- empty windows & focus --

    await page.load(documentWith([node('empty', 'Nothing lately')], {
      // Work exists, but not in the last week: the chart must say "nothing in
      // this window", not "you have never finished anything".
      history: { [dayKey(40)]: 5 },
      xp: 5,
    }))
    await page.openStats()

    await test('an empty window says so without denying the whole history', async () => {
      const week = await page.statsView()
      assertEqual(week.total, 0, 'the last week is empty')
      assertEqual(week.empty, '这个区间内还没有完成记录。', 'the window-specific empty copy')
      await page.selectRange('half')
      const half = await page.statsView()
      assertEqual(half.total, 5, 'the six month window still sees the work')
      assertEqual(half.empty, null, 'a window with data needs no message')
    })

    await test('the best bucket is named by its whole span, not its first day', async () => {
      const view = await page.statsView()
      const best = await page.client.evaluate(`
        const el = document.querySelector('[data-metric="best"]')
        return el === null ? null : el.getAttribute('title')
      `)
      assert(best !== null, 'the best read-out has no tooltip')
      assert(best.includes('完成 5 项'), `unexpected best tooltip: ${best}`)
      assert(best.includes('到'), `the best tooltip should name a span: ${best}`)
      assertEqual(view.metrics.best, '5', 'the best read-out')
    })

    await test('closing the chart leaves the caret on the toggle', async () => {
      await page.client.evaluate(`
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        return true
      `)
      await page.waitFor("document.querySelector('.dtl-stats') === null", 'the chart to close')
      // React unmounts the view a frame later, so give the refocus a moment.
      await page.waitFor("document.activeElement && String(document.activeElement.className).includes('dtl-statsToggle')",
        'focus to land on the toggle', 1500)
      const focus = await page.client.evaluate(`
        const active = document.activeElement
        return active === null ? null : active.className
      `)
      assert(typeof focus === 'string' && focus.includes('dtl-statsToggle'),
        `focus should land back on the toggle, got ${focus}`)
    })

    await test('coming back from the chart keeps the scroll position', async () => {
      // A list long enough to scroll, so the round trip is observable.
      const tasks = Array.from({ length: 30 }, (_, index) => node(`s${index}`, `Task ${index + 1}`))
      await page.load(documentWith(tasks, { history: { [dayKey(0)]: 1 }, xp: 1 }))
      const scrolled = await page.client.evaluate(`
        const list = document.querySelector('.dtl-scroll')
        list.scrollTop = 240
        return list.scrollTop
      `)
      assert(scrolled > 100, `the list did not scroll: ${scrolled}`)
      await page.openStats()
      await page.closeStats()
      const restored = await page.client.evaluate(`return document.querySelector('.dtl-scroll').scrollTop`)
      assert(Math.abs(restored - scrolled) < 4, `the scroll position was lost: ${scrolled} -> ${restored}`)
    })

    // ------------------------------------------------------------- backfill --

    // A document written before the tally existed: the archive still carries
    // the dates, so the past is recoverable instead of starting at zero.
    await page.load(legacyDocument(
      [node('open', 'Still open')],
      [
        entryDaysAgo('old1', 'Finished three days ago', 3),
        entryDaysAgo('old2', 'Finished three days ago too', 3),
        entryDaysAgo('old3', 'Finished long ago', 40, {
          children: [node('old3a', 'Its subtask')],
        }),
      ],
    ))

    await test('a document written before the tally is backfilled from its archive', async () => {
      const state = await page.waitState((s) => s.history && s.history[dayKey(3)] === 2,
        'the historical days on disk')
      assertEqual(state.history[dayKey(3)], 2, 'two rows three days ago')
      assertEqual(state.history[dayKey(40)], 2, 'a parent and its subtask forty days ago')
      assertEqual(state.history[TODAY], undefined, 'nothing is invented for today')
      assertEqual(state.xp, 4, 'the experience backfill still happens too')
    })

    await test('a backfilled day is drawn where it happened', async () => {
      await page.openStats()
      await page.selectRange('month')
      const view = await page.statsView()
      assertEqual(view.total, 2, 'the backfilled history inside the last month')
      assertEqual(view.columns[26].count, 2, 'the column three days back')
      await page.selectRange('half')
      assertEqual((await page.statsView()).total, 4, 'the six month window sees the older day too')
      await page.closeStats()
      const state = await page.waitState((s) => s.history !== undefined, 'the written document')
      assertEqual(state.history[dayKey(3)], 2, 'the derived tally is written back, not re-derived every launch')
      await page.reload()
      const again = await page.state()
      assertEqual(again.history[dayKey(3)], 2, 'the tally survives a restart')
    })

    await test('restoring a backfilled row withdraws only its own day', async () => {
      await page.restore('old3')
      const state = await page.waitState((s) => s.history[dayKey(40)] === undefined, 'the old day withdrawn')
      assertEqual(state.history[dayKey(3)], 2, 'the other day is untouched')
      assertEqual(state.xp, 2, 'experience withdrawn with it')
      await page.openStats()
      await page.selectRange('half')
      assertEqual((await page.statsView()).total, 2, 'the chart lost only that branch')
      await page.closeStats()
    })

    await test('a document that already has a tally is taken at its word', async () => {
      // An empty tally is a decision, not a missing field: an archive alone
      // must not resurrect days the user cleared the chart of.
      await page.load({
        version: 2,
        tasks: [node('open', 'Still open')],
        completed: [entryDaysAgo('done', 'Archived yesterday', 1)],
        collapsed: false,
        history: {},
      })
      const state = await page.state()
      assertEqual(state.history, {}, 'the explicit empty tally is kept')
      await page.openStats()
      assertEqual((await page.statsView()).total, 0, 'nothing is drawn')
      await page.closeStats()
    })

    // ---------------------------------------------------------- presentation --

    await test('the chart follows the light paper', async () => {
      await page.load(documentWith([node('light', 'Light task')], {
        history: { [dayKey(0)]: 2, [dayKey(1)]: 1, [dayKey(2)]: 3 },
        xp: 6,
      }))
      await page.client.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      })
      await page.reload()
      await page.openStats()
      const paint = await page.client.evaluate(`
        const bar = document.querySelector('.dtl-statsCol[data-count="3"] .dtl-statsBar')
        const plot = document.querySelector('.dtl-statsPlot')
        if (bar === null || plot === null) return null
        const barStyle = getComputedStyle(bar)
        return {
          width: bar.getBoundingClientRect().width,
          height: bar.getBoundingClientRect().height,
          image: barStyle.backgroundImage,
          plot: getComputedStyle(plot).backgroundColor,
          theme: document.querySelector('.dtl-card').getAttribute('data-theme'),
        }
      `)
      assert(paint !== null, 'the bars are missing on the light paper')
      assertEqual(paint.theme, 'light', 'the light paper is in use')
      assert(paint.width > 8, `the light-paper bar has no width: ${JSON.stringify(paint)}`)
      assert(paint.height > 40, `the tallest bar should be tall: ${JSON.stringify(paint)}`)
      assert(paint.image.includes('red') || paint.image.includes('rgb'), `unexpected bar paint: ${paint.image}`)
      await page.screenshot('stats-light.png')
    })

    await test('the same numbers speak English when the panel does', async () => {
      await page.client.evaluate(`window.__todo.apply({ lang: 'en' }); return true`)
      await page.waitFor("document.querySelector('.dtl-statsTab[data-range=\"week\"]').textContent === '7 days'",
        'the English tabs')
      const view = await page.statsView()
      assertEqual(view.tabs.map((tab) => tab.text), ['7 days', '1 month', '6 months', '1 year'], 'the English tabs')
      assertEqual(view.metrics.total, '6', 'the total is a number in both languages')
      const labels = await page.client.evaluate(`
        return [...document.querySelectorAll('.dtl-statsMetricLabel')].map((el) => el.textContent)
      `)
      assertEqual(labels, ['Total', 'Daily avg', 'Best day', 'Streak'], 'the English metric labels')
      await page.screenshot('stats-english.png')
      await page.client.evaluate(`window.__todo.apply({ lang: 'zh' }); return true`)
    })

    await test('the chart stays usable after a reload', async () => {
      await page.load(documentWith([node('r', 'Reload task')], {
        history: { [dayKey(0)]: 2, [dayKey(1)]: 1 },
        xp: 3,
      }))
      await page.reload()
      await page.openStats()
      await page.selectRange('week')
      const view = await page.statsView()
      assertEqual(view.total, 3, 'the tally survived the relaunch')
      assertEqual(view.columns[6].count, 2, "today's column after the relaunch")
      await page.closeStats()
      await page.complete('r')
      const state = await page.waitState((s) => s.history[dayKey(0)] === 3, 'the completion after the relaunch')
      assertEqual(tallyTotal(state.history), 4, 'the running total')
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

  profile = await mkdtemp(path.join(tmpdir(), 'todo-stats-'))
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

  console.log('\nCompletion statistics end-to-end tests\n')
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
