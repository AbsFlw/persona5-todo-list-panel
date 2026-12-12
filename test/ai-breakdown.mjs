#!/usr/bin/env node
/**
 * End-to-end test for AI task breakdown against a local model.
 *
 * The claims under test:
 *
 *   - Settings: the sheet's settings panel points at a local OpenAI-style
 *     endpoint, "test connection" lists its models and fills an empty model
 *     field, and saving persists the endpoint across a reload.
 *   - Direct split: a clear task returns steps (even wrapped in a code
 *     fence); the preview can be edited and unchecked, and applying lands
 *     exactly the selected, edited steps as subtasks — with an undo that
 *     takes them back out.
 *   - Clarifying questions: a vague task gets questions first (with tappable
 *     options); answering sends a second round whose request carries the
 *     answers and a must-split instruction; skipping sends the same round
 *     with empty answers.
 *   - Failure: a 500 from the model lands in the error phase and retrying
 *     the same round can still succeed.
 *   - Auto model: with the model field empty, the client discovers the
 *     first listed model before chatting.
 *
 * The "model" is a mock HTTP server in this file implementing just
 * GET /v1/models and POST /v1/chat/completions, shaped like Splash/Ollama.
 * Serves web/ over HTTP and drives headless Chrome via CDP, like the other
 * suites. Run: node test/ai-breakdown.mjs
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 8143
const CDP_PORT = 9353
const AI_PORT = 8199
const ORIGIN = `http://127.0.0.1:${PORT}`
const AI_BASE = `http://127.0.0.1:${AI_PORT}/v1`
const ARTIFACTS = path.join(ROOT, 'test', 'artifacts')

// ------------------------------------------------------------- mock model --

const requestLog = []
const faultAttempts = { count: 0 }

function stepsReply(steps) {
  return JSON.stringify({ type: 'steps', steps })
}

const mockAi = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization')
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
  const url = new URL(req.url, 'http://127.0.0.1')
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    let parsed = null
    try { parsed = body === '' ? null : JSON.parse(body) } catch { parsed = null }
    requestLog.push({ method: req.method, path: url.pathname, body: parsed, raw: body })
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model-1' }, { id: 'mock-model-2' }] }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions' && parsed !== null) {
      const text = (parsed.messages || []).map((m) => m.content || '').join('\n')
      const forced = text.includes('必须输出 steps') || text.includes('must return steps')
      let content
      if (text.includes('故障任务')) {
        faultAttempts.count += 1
        if (faultAttempts.count < 2) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: { message: 'mock boom' } }))
          return
        }
        content = stepsReply([
          { title: '打开故障需要的东西', minutes: 5 },
          { title: '完成最小的一块', minutes: 10 },
        ])
      } else if (text.includes('道歉信') && !forced) {
        content = JSON.stringify({
          type: 'needs_info',
          questions: [
            { question: '道歉信是写给谁的？', options: ['朋友', '同事/上司'] },
            { question: '最希望达到什么效果？' },
          ],
        })
      } else if (text.includes('道歉信')) {
        content = stepsReply([
          { title: '写下道歉信第一句', minutes: 5 },
          { title: '具体说明做错的事', minutes: 10 },
          { title: '写下你的补救办法', minutes: 10 },
          { title: '通读一遍删掉多余的话', minutes: 5 },
          { title: '发送道歉信', minutes: 2 },
        ])
      } else if (text.includes('整理桌面')) {
        // Fenced JSON on purpose: the parser has to see through it.
        content = '```json\n' + stepsReply([
          { title: '把桌面杂物收进一个箱子', minutes: 5 },
          { title: '只把现在要用的三样东西放回桌面', minutes: 10 },
          { title: '拍照确认桌面样子', minutes: 5 },
        ]) + '\n```'
      } else {
        content = stepsReply([
          { title: '打开需要的东西', minutes: 5 },
          { title: '完成最小的一块', minutes: 10 },
        ])
      }
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: { message: 'not found' } }))
  })
})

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

function documentWith(tasks) {
  return { version: 2, tasks, completed: [], collapsed: false, xp: 0, history: {} }
}

function findIn(nodes, id) {
  for (const item of nodes) {
    if (item.id === id) return item
    const found = findIn(item.children, id)
    if (found !== null) return found
  }
  return null
}

function seeded() {
  return documentWith([
    node('desk', '整理桌面'),
    node('letter', '写一封道歉信'),
    node('letter2', '给妈妈的道歉信'),
    node('fault', '故障任务：测试重试'),
  ])
}

// ------------------------------------------------------------------- page --

const page = {
  async waitFor(expression, label, timeout = 6000) {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (await this.client.evaluate(`return Boolean(${expression})`)) return
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw new Error(`timed out waiting for ${label}`)
  },

  async load(doc) {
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

  async waitState(predicate, label, timeout = 4000) {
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

  /** Click the first button under `scope` whose label contains `text`. */
  async clickByText(scope, text) {
    const ok = await this.client.evaluate(`
      const box = document.querySelector(${JSON.stringify(scope)})
      if (box === null) return false
      const button = [...box.querySelectorAll('button')].find((b) => b.textContent.trim().includes(${JSON.stringify(text)}))
      if (button === undefined) return false
      button.click()
      return true
    `)
    if (!ok) throw new Error(`nothing labelled ${text} under ${scope}`)
    await new Promise((resolve) => setTimeout(resolve, 90))
  },

  /** Set a React-controlled input the way typing would (prototype setter). */
  async setInput(selector, value, index = 0) {
    const ok = await this.client.evaluate(`
      const input = document.querySelectorAll(${JSON.stringify(selector)})[${index}]
      if (input === undefined) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return input.value === ${JSON.stringify(value)}
    `)
    if (!ok) throw new Error(`could not set ${selector}`)
    await new Promise((resolve) => setTimeout(resolve, 60))
  },

  async pressEscape() {
    for (const type of ['keyDown', 'keyUp']) {
      await this.client.send('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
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

function lastChat() {
  const chats = requestLog.filter((r) => r.path === '/v1/chat/completions' && r.method === 'POST')
  return chats[chats.length - 1]
}

const flow = {
  async main() {
    await page.load(seeded())

    await test('settings: test connection lists models; saving persists the endpoint', async () => {
      await page.click('.dtl-aiSettingsToggle')
      await page.waitFor("document.querySelector('#dtl-ai-base') !== null", 'settings panel')
      // A bare host:port is normalized (scheme + /v1) before it is used.
      await page.setInput('#dtl-ai-base', `127.0.0.1:${AI_PORT}`)
      await page.clickByText('.dtl-aiSettings', '测试连接')
      await page.waitFor("document.querySelector('.dtl-aiTestOk')?.textContent.includes('mock-model-1') === true",
        'connected status')
      const model = await page.client.evaluate(`return document.querySelector('#dtl-ai-model').value`)
      assertEqual(model, 'mock-model-1', 'the empty model field was filled from the listing')
      assert(requestLog.some((r) => r.method === 'GET' && r.path === '/v1/models'),
        'the models endpoint was never listed')
      await page.clickByText('.dtl-aiSettings', '保存')
      await page.waitFor("document.querySelector('.dtl-aiSettings') === null", 'settings closed after save')
      const settings = await page.client.evaluate(`
        const raw = localStorage.getItem('todo-list.aiSettings')
        return raw === null ? null : JSON.parse(raw)
      `)
      assertEqual(settings.baseURL, AI_BASE, 'the saved endpoint')
      assertEqual(settings.model, 'mock-model-1', 'the saved model')
    })

    await test('direct split: fenced steps preview, edit + uncheck, apply, undo', async () => {
      await page.load(seeded())
      await page.click('[data-task-id="desk"] .dtl-aiBreakdown')
      await page.waitFor("document.querySelectorAll('.dtl-aiSteps .dtl-aiStep').length === 3", 'three preview steps')
      const view = await page.client.evaluate(`
        const inputs = [...document.querySelectorAll('.dtl-aiStepInput')].map((i) => i.value)
        const minutes = document.querySelector('.dtl-aiMinutes')?.textContent
        const firstChat = ${JSON.stringify(requestLog.filter((r) => r.path === '/v1/chat/completions')[0]?.body || null)}
        return { inputs, minutes, reasoning: firstChat === null ? null : firstChat.reasoning_effort }
      `)
      assertEqual(view.inputs, ['把桌面杂物收进一个箱子', '只把现在要用的三样东西放回桌面', '拍照确认桌面样子'],
        'the fenced reply parsed into steps')
      assert(view.minutes !== null && view.minutes.includes('5'), `no minutes chip: ${view.minutes}`)
      assertEqual(view.reasoning, 'low', 'the first chat asked for low reasoning')
      await page.setInput('.dtl-aiStepInput', '先把杂物收进箱子', 0)
      await page.click('.dtl-aiSteps .dtl-aiStep:nth-child(3) .dtl-aiStepCheck')
      await page.screenshot('ai-steps.png')
      await page.clickByText('.dtl-aiSheet', '加入 2 个步骤')
      const state = await page.waitState(
        (s) => findIn(s.tasks, 'desk')?.children.length === 2, 'edited steps landed')
      assertEqual(findIn(state.tasks, 'desk').children.map((c) => c.title),
        ['先把杂物收进箱子', '只把现在要用的三样东西放回桌面'], 'exactly the selected, edited steps')
      assertEqual(await page.client.evaluate(`return document.querySelector('.dtl-aiSheet') === null`), true,
        'the sheet closed after applying')
      const toast = await page.client.evaluate(`return document.querySelector('.dtl-undoText')?.textContent`)
      assert(toast !== null && toast.includes('加入 2 个步骤'), `unexpected toast: ${toast}`)
      await page.click('.dtl-undoButton')
      const undone = await page.waitState(
        (s) => findIn(s.tasks, 'desk')?.children.length === 0, 'undo took the steps back out')
      assertEqual(findIn(undone.tasks, 'desk').children, [], 'the undo left no steps behind')
    })

    await test('clarifying questions: options and typed answers reach the second round', async () => {
      await page.load(seeded())
      await page.click('[data-task-id="letter"] .dtl-aiBreakdown')
      await page.waitFor("document.querySelectorAll('.dtl-aiQuestion').length === 2", 'two questions')
      const first = await page.client.evaluate(`
        return document.querySelector('.dtl-aiQuestionText')?.textContent
      `)
      assert(first !== null && first.includes('写给谁'), `unexpected first question: ${first}`)
      await page.clickByText('.dtl-aiQuestion', '朋友')
      const pressed = await page.client.evaluate(`
        return [...document.querySelectorAll('.dtl-aiChip')].find((b) => b.textContent === '朋友')?.getAttribute('aria-pressed')
      `)
      assertEqual(pressed, 'true', 'the picked option did not stick')
      await page.setInput('.dtl-aiQuestion input', '希望以后注意', 1)
      await page.screenshot('ai-questions.png')
      await page.clickByText('.dtl-aiSheet', '按我的回答拆解')
      await page.waitFor("document.querySelectorAll('.dtl-aiSteps .dtl-aiStep').length === 5", 'steps after answers')
      const sent = JSON.stringify(lastChat()?.body || '')
      assert(sent.includes('朋友') && sent.includes('希望以后注意'),
        'the second round did not carry the answers')
      assert(sent.includes('必须输出 steps'), 'the second round did not demand steps')
      await page.clickByText('.dtl-aiSheet', '加入 5 个步骤')
      const state = await page.waitState(
        (s) => findIn(s.tasks, 'letter')?.children.length === 5, 'answered split landed')
      assertEqual(findIn(state.tasks, 'letter').children[0].title, '写下道歉信第一句', 'the first landed step')
    })

    await test('skipping the questions still splits, and applies nothing by itself', async () => {
      await page.load(seeded())
      await page.click('[data-task-id="letter2"] .dtl-aiBreakdown')
      await page.waitFor("document.querySelectorAll('.dtl-aiQuestion').length === 2", 'questions again')
      await page.clickByText('.dtl-aiSheet', '跳过，直接拆')
      await page.waitFor("document.querySelectorAll('.dtl-aiSteps .dtl-aiStep').length === 5", 'steps after skipping')
      const sent = JSON.stringify(lastChat()?.body || '')
      assert(sent.includes('略过'), 'the skipped round did not say the answers were skipped')
      await page.clickByText('.dtl-aiSheet', '取消')
      await page.waitFor("document.querySelector('.dtl-aiSheet') === null", 'sheet closed')
      const state = await page.state()
      assertEqual(findIn(state.tasks, 'letter2').children, [], 'closing the sheet added nothing')
    })

    await test('a model failure shows an error and retrying the round succeeds', async () => {
      await page.load(seeded())
      await page.click('[data-task-id="fault"] .dtl-aiBreakdown')
      await page.waitFor("document.querySelector('.dtl-aiError') !== null", 'error phase')
      const errorText = await page.client.evaluate(`return document.querySelector('.dtl-aiErrorText')?.textContent`)
      assert(errorText !== null && errorText.includes('mock boom'), `unexpected error text: ${errorText}`)
      await page.clickByText('.dtl-aiSheet', '重试')
      await page.waitFor("document.querySelectorAll('.dtl-aiSteps .dtl-aiStep').length === 2", 'steps after retry')
      assertEqual(faultAttempts.count, 2, 'the mock should have been hit exactly twice')
      await page.clickByText('.dtl-aiSheet', '取消')
    })

    await test('empty model field: the first listed model is discovered before chatting', async () => {
      await page.load(seeded())
      await page.click('.dtl-aiSettingsToggle')
      await page.waitFor("document.querySelector('#dtl-ai-model') !== null", 'settings reopened')
      await page.setInput('#dtl-ai-model', '')
      await page.clickByText('.dtl-aiSettings', '保存')
      const before = requestLog.length
      await page.click('[data-task-id="desk"] .dtl-aiBreakdown')
      await page.waitFor("document.querySelectorAll('.dtl-aiSteps .dtl-aiStep').length === 3", 'auto-model steps')
      const fresh = requestLog.slice(before)
      const modelsAt = fresh.findIndex((r) => r.method === 'GET' && r.path === '/v1/models')
      const chatAt = fresh.findIndex((r) => r.method === 'POST' && r.path === '/v1/chat/completions')
      assert(modelsAt !== -1 && chatAt !== -1 && modelsAt < chatAt,
        `models were not listed before chatting: ${JSON.stringify(fresh.map((r) => r.method + ' ' + r.path))}`)
      assertEqual(fresh[chatAt].body.model, 'mock-model-1', 'the discovered model was used')
      await page.pressEscape()
      await page.waitFor("document.querySelector('.dtl-aiSheet') === null", 'Escape closed the sheet')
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
let server
try {
  await new Promise((resolve) => mockAi.listen(AI_PORT, '127.0.0.1', resolve))
  server = mockAi
  await mkdir(ARTIFACTS, { recursive: true })
  children.push(spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: WEB,
    stdio: 'ignore',
  }))
  await waitForHttp(`${ORIGIN}/index.html`)

  profile = await mkdtemp(path.join(tmpdir(), 'todo-ai-'))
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

  console.log('\nAI breakdown end-to-end tests (mock local model)\n')
  await flow.main()

  const failed = results.filter((result) => !result.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) process.exitCode = 1
} catch (error) {
  console.error(`\nfatal: ${error.stack || error.message}`)
  process.exitCode = 1
} finally {
  cleanup()
  if (server) server.close()
  if (profile) await rm(profile, { recursive: true, force: true })
}
