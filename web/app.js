/**
 * Standalone Todo List panel.
 *
 * This is the harness plugin's floating card, lifted out of the DeepSeek
 * Harness shell and hosted in its own native window. The task model, the
 * Persona 5 styling (style.css is the plugin stylesheet verbatim) and every
 * interaction are the plugin's; only the three host services it used to
 * consume are replaced by a native bridge:
 *
 *   - persistence: the Harness Host half's JSON route  -> ~/Library/.../state.json
 *   - placement:   CSS offsets inside a web page        -> the real window origin
 *   - theming:     the Harness surface probe            -> the system appearance
 *
 * The window is sized to the card, so the page is a transparent stage and the
 * panel's hard offset shadows are drawn by CSS inside the window bounds.
 */
(function () {
  'use strict'

  var React = window.React
  var ReactDOM = window.ReactDOM
  var h = React.createElement

  /**
   * Room the card's soft shadow needs inside the window. The card sits
   * centred in the stage (14px on every side, see adhd.css), so the pad
   * is the shadow's allowance on all sides, not just right and bottom.
   */
  var SHADOW_PAD = 28
  /** Debounce before a document change is written. */
  var SAVE_DELAY = 300

  var EN = {
    title: 'Todo List',
    summary: '{pending} open · {done} completed',
    addPlaceholder: 'Write the next thing, press Enter',
    add: 'Add',
    todoHeading: 'To do',
    completedHeading: 'Completed',
    emptyTodo: 'Nothing here yet. Write just one thing above — the most important one — and press Enter.',
    emptyCompleted: 'Finished tasks land here, out of the way.',
    clearCompleted: 'Clear completed',
    complete: 'Mark as completed',
    restore: 'Move back to to-do',
    addSubtask: 'Add subtask',
    subtaskPlaceholder: 'Subtask title',
    delete: 'Delete',
    cancel: 'Cancel',
    renameHint: 'Double-click to rename',
    rename: 'Rename',
    childCount: '{n} subtasks left',
    deleted: 'Deleted “{title}”',
    undo: 'Undo',
    saveError: 'Changes could not be saved',
    loading: 'Loading…',
    collapse: 'Collapse',
    expand: 'Expand',
    dragHint: 'Drag the header to move the window',
    dragToNest: 'Drop it on another task to nest it',
    nestInto: 'Nest under “{target}”',
    nestBlocked: 'Cannot nest inside its own subtask',
    alreadyChild: 'Already a subtask of this task',
    moveToRoot: 'Move to the top level',
    moveToRootHint: 'Drop for top level',
    alreadyRoot: 'Already at the top level',
    moved: 'Moved “{title}” under “{target}”',
    movedRoot: 'Moved “{title}” to the top level',
    resetPosition: 'Recenter on screen',
    childOne: '1 subtask left',
    collapseSubtasks: 'Collapse subtasks',
    expandSubtasks: 'Expand subtasks',
    collapsedSubtasks: 'Collapsed',
    childCountCollapsed: '{count} · {state}',
    cleared: 'Cleared {n} completed',
    doingTag: 'DOING',
    markDoing: 'Mark as in progress',
    clearDoing: 'Clear in-progress mark',
    doingDerived: 'Decided by its subtasks: on while a subtask is in progress',
    summaryDoing: '{pending} open · {doing} doing · {done} completed',
    nowLabel: 'Do this one now',
    nowMore: '{n} more in progress',
    nowComplete: 'Done with this',
    nowSplit: 'Break it down',
    startDoing: 'Start',
    doingNow: 'Doing',
    addSubtaskShort: '+ Subtask',
    showCompleted: 'Show completed',
    hideCompleted: 'Hide completed',
    todayDoneCalm: 'Nice — {n} done today. Pick the next one.',
    completedToast: 'Done “{title}”',
    xpLevel: 'Lv.{level}',
    xpAria: 'Level {level}, {into} of {need} experience',
    xpTitle: '{xp} experience in total',
    xpGain: '+{n} EXP',
    levelUp: 'LEVEL UP',
    levelUpAria: 'Level up! Now level {level}, {rank}',
    rankRookie: 'ROOKIE',
    rankAdept: 'ADEPT',
    rankAce: 'ACE',
    rankVeteran: 'VETERAN',
    rankLegend: 'LEGEND',
    loadError: 'Could not load the todo list',
    retry: 'Retry',
    pinOn: 'Always on top',
    pinOff: 'Stop floating above other apps',
    statsOpen: 'Completion stats',
    statsClose: 'Back to the list',
    statsBack: 'List',
    statsHeading: 'Completions',
    statsAria: '{total} completed in this range ({range}).',
    rangeWeek: '7 days',
    rangeMonth: '1 month',
    rangeHalf: '6 months',
    rangeYear: '1 year',
    statsPerDay: 'Per day',
    statsPerWeek: 'Per week',
    statsPerMonth: 'Per month',
    statsTotal: 'Total',
    statsAverage: 'Daily avg',
    statsBest: 'Best',
    statsBestDay: 'Best day',
    statsStreak: 'Streak',
    statsStreakDays: '{n} d',
    statsEmpty: 'Nothing completed yet. Finish a task and the first bar appears.',
    statsEmptyRange: 'Nothing completed in this window yet.',
    statsToday: 'Today',
    statsRecentWeek: 'Last 7 days',
    statsDayTip: '{date} · {n} done',
    statsSpanTip: '{from} – {to} · {n} done',
    statsMonthTip: '{month} · {n} done',
    weekdayShort: 'Sun Mon Tue Wed Thu Fri Sat',
    monthShort: 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec',
    dateShort: '{month} {day}',
    monthYear: '{month} {year}',
  }

  // The zh summary binds number + measure word with no-break spaces so the
  // header's second line never splits 项已完成 across the wrap.
  var ZH = {
    title: '待办清单',
    summary: '{pending}\u00a0项\u00a0待\u00a0办 · {done}\u00a0项\u00a0已\u00a0完\u00a0成',
    addPlaceholder: '写下下一件要做的事，按回车',
    add: '添加',
    todoHeading: '待办',
    completedHeading: '已完成',
    emptyTodo: '还没有待办。先只写一件最重要的，写在上方输入框里，按回车保存。',
    emptyCompleted: '做完的事都收在这里，不挡视线。',
    clearCompleted: '清除已完成',
    complete: '标记为完成',
    restore: '移回待办',
    addSubtask: '添加子任务',
    subtaskPlaceholder: '子任务名称',
    delete: '删除',
    cancel: '取消',
    renameHint: '双击可重命名',
    rename: '重命名',
    childCount: '还剩 {n} 个子任务',
    deleted: '已删除「{title}」',
    undo: '撤销',
    saveError: '修改未能保存',
    loading: '加载中…',
    collapse: '收起',
    expand: '展开',
    dragHint: '拖动标题栏移动窗口',
    dragToNest: '拖到另一个任务上，成为它的子任务',
    nestInto: '成为「{target}」的子任务',
    nestBlocked: '不能移到自身或其子任务下',
    alreadyChild: '已经在这个任务下了',
    moveToRoot: '移到顶层',
    moveToRootHint: '拖到这里移到顶层',
    alreadyRoot: '已在顶层',
    moved: '已将「{title}」移到「{target}」下',
    movedRoot: '已将「{title}」移回顶层',
    resetPosition: '回到屏幕中央',
    childOne: '还剩 1 个子任务',
    collapseSubtasks: '收起子任务',
    expandSubtasks: '展开子任务',
    collapsedSubtasks: '已收起',
    childCountCollapsed: '{count} · {state}',
    cleared: '已清除 {n} 项已完成',
    doingTag: '进行中',
    markDoing: '标记为进行中',
    clearDoing: '取消进行中',
    doingDerived: '由子任务决定：任一子任务进行中时自动标记',
    summaryDoing: '{pending}\u00a0项\u00a0待\u00a0办 · {doing} 项进行中 · {done}\u00a0项\u00a0已\u00a0完\u00a0成',
    nowLabel: '现在只做这一件',
    nowMore: '还有 {n} 件正在进行中',
    nowComplete: '完成这件',
    nowSplit: '拆小这件',
    startDoing: '开始做',
    doingNow: '正在做',
    addSubtaskShort: '+ 子任务',
    showCompleted: '展开已完成',
    hideCompleted: '收起已完成',
    todayDoneCalm: '今天已完成 {n} 件，做得好。挑下一件开始。',
    completedToast: '已完成「{title}」',
    xpLevel: 'Lv.{level}',
    xpAria: '等级 {level}，经验 {into} / {need}',
    xpTitle: '累计经验 {xp}',
    xpGain: '+{n} 经验',
    levelUp: '等级提升',
    levelUpAria: '升级了！现在是 {level} 级，{rank}',
    rankRookie: '新手',
    rankAdept: '熟练',
    rankAce: '王牌',
    rankVeteran: '老练',
    rankLegend: '传说',
    loadError: '待办清单加载失败',
    retry: '重试',
    pinOn: '置顶：悬浮在所有 App 之上',
    pinOff: '取消置顶',
    statsOpen: '完成统计',
    statsClose: '返回待办列表',
    statsBack: '列表',
    statsHeading: '完成情况',
    statsAria: '完成统计：{range}内完成 {total} 项。',
    rangeWeek: '7 天',
    rangeMonth: '1 个月',
    rangeHalf: '6 个月',
    rangeYear: '1 年',
    statsPerDay: '按天统计',
    statsPerWeek: '按周统计',
    statsPerMonth: '按月统计',
    statsTotal: '总计',
    statsAverage: '日均',
    statsBest: '最高',
    statsBestDay: '最高单日',
    statsStreak: '连续',
    statsStreakDays: '{n} 天',
    statsEmpty: '还没有完成记录。完成一项待办，这里就会长出第一根柱子。',
    statsEmptyRange: '这个区间内还没有完成记录。',
    statsToday: '今天',
    statsRecentWeek: '最近 7 天',
    statsDayTip: '{date} · 完成 {n} 项',
    statsSpanTip: '{from} 到 {to} · 完成 {n} 项',
    statsMonthTip: '{month} · 完成 {n} 项',
    weekdayShort: '周日 周一 周二 周三 周四 周五 周六',
    monthShort: '1月 2月 3月 4月 5月 6月 7月 8月 9月 10月 11月 12月',
    dateShort: '{month}{day}日',
    monthYear: '{year}年{month}',
  }

  /**
   * Pick a dictionary string and fill its placeholders.
   * @param {string} lang
   * @param {string} key
   * @param {Record<string, unknown>} [params]
   * @returns {string}
   */
  function translateFor(lang, key, params) {
    var dict = lang === 'en' ? EN : ZH
    var text = dict[key] !== undefined ? dict[key] : ZH[key] !== undefined ? ZH[key] : key
    if (params !== undefined) {
      for (var name in params) {
        if (Object.prototype.hasOwnProperty.call(params, name)) {
          text = text.split('{' + name + '}').join(String(params[name]))
        }
      }
    }
    return text
  }

  // ---------------------------------------------------------------- bridge --

  /** The WebKit message handler injected by the native shell, when present. */
  var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.todo

  /**
   * Native services the panel needs. Without a native shell (opening
   * index.html in a browser) storage falls back to localStorage and window
   * operations become no-ops, so the UI stays inspectable during design work.
   */
  function makeBridge() {
    if (handler) {
      var post = function (payload) { handler.postMessage(payload) }
      return {
        native: true,
        load: function () { post({ type: 'load' }) },
        save: function (state) { post({ type: 'save', state: state }) },
        resize: function (width, height) { post({ type: 'resize', width: width, height: height }) },
        dragBegin: function (x, y) { post({ type: 'dragBegin', x: x, y: y }) },
        dragMove: function (x, y) { post({ type: 'dragMove', x: x, y: y }) },
        dragEnd: function () { post({ type: 'dragEnd' }) },
        togglePin: function () { post({ type: 'togglePin' }) },
        recenter: function () { post({ type: 'recenter' }) },
        collapsed: function (value) { post({ type: 'collapsed', value: value }) },
        showMenu: function () { post({ type: 'showMenu' }) },
        ready: function () { post({ type: 'ready' }) },
      }
    }
    var KEY = 'todo-list.state'
    return {
      native: false,
      load: function () {
        var text = window.localStorage.getItem(KEY)
        window.setTimeout(function () {
          window.__todo._deliverState(text === null ? null : JSON.parse(text))
        }, 0)
      },
      save: function (state) { window.localStorage.setItem(KEY, JSON.stringify(state)) },
      resize: function () {},
      dragBegin: function () {},
      dragMove: function () {},
      dragEnd: function () {},
      togglePin: function () {
        window.__todo.apply({ pinned: !window.__todo.config.pinned })
      },
      recenter: function () {},
      collapsed: function () {},
      showMenu: function () {},
      ready: function () {},
    }
  }

  /**
   * The page-side half of the native bridge: native pushes configuration and
   * documents in, the panel pushes intents out.
   */
  var native = {
    config: { theme: 'auto', pinned: true, lang: 'zh' },
    _config: new Set(),
    _state: new Set(),
    _saveError: new Set(),

    /** Merge a configuration patch sent by the native shell. */
    apply: function (patch) {
      if (patch === null || typeof patch !== 'object') return
      for (var key in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) this.config[key] = patch[key]
      }
      var snapshot = this.config
      this._config.forEach(function (listener) { listener(snapshot) })
    },

    /** Subscribe to configuration changes; fires once immediately. */
    onConfig: function (listener) {
      this._config.add(listener)
      listener(this.config)
      var set = this._config
      return function () { set.delete(listener) }
    },

    /** Subscribe to documents pushed by the native shell. */
    onState: function (listener) {
      this._state.add(listener)
      var set = this._state
      return function () { set.delete(listener) }
    },

    /** Subscribe to failed writes, so the panel can offer a retry. */
    onSaveError: function (listener) {
      this._saveError.add(listener)
      var set = this._saveError
      return function () { set.delete(listener) }
    },

    /** @param {unknown} value document pushed by native, null when absent. */
    _deliverState: function (value) {
      this._state.forEach(function (listener) { listener(value) })
    },

    _deliverSaveError: function () {
      this._saveError.forEach(function (listener) { listener() })
    },
  }
  window.__todo = native

  var bridge = makeBridge()

  // ------------------------------------------------------------ task model --
  // Unchanged from the plugin: same id scheme, same normalization rules and
  // the same undo-friendly tree operations.

  var sequence = 0
  /** @returns {string} a fresh node id. */
  function makeId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    sequence += 1
    return 'task-' + Date.now().toString(36) + '-' + sequence
  }

  /**
   * @param {string} title
   * @returns {{id: string, title: string, children: any[], collapsed: boolean, doing: boolean}}
   */
  function makeNode(title) {
    return { id: makeId(), title: title, children: [], collapsed: false, doing: false }
  }

  /** @returns {{version: number, tasks: any[], completed: any[], collapsed: boolean, xp: number, history: Record<string, number>}} */
  function emptyDocument() {
    return { version: 2, tasks: [], completed: [], collapsed: false, xp: 0, history: {} }
  }

  /**
   * The document shape the shell persists.
   *
   * `xp` and `history` are later additions, like the per-task DOING marks:
   * extra fields the Harness plugin ignores. Every write path builds the
   * document through here, so neither the total nor the per-day tally can be
   * dropped on one path and silently reset on the next launch.
   * @param {{tasks: any[], completed: any[], collapsed: boolean, xp?: number, history?: Record<string, number>}} state
   * @returns {{version: number, tasks: any[], completed: any[], collapsed: boolean, xp: number, history: Record<string, number>}}
   */
  function documentOf(state) {
    return {
      version: 2,
      tasks: state.tasks,
      completed: state.completed,
      collapsed: state.collapsed,
      xp: xpValue(state.xp),
      history: historyValue(state.history),
    }
  }

  /** @param {unknown} value @returns {{id: string, title: string, children: any[], collapsed: boolean} | null} */
  function normalizeNode(value) {
    if (typeof value !== 'object' || value === null) return null
    var node = value
    if (typeof node.id !== 'string' || typeof node.title !== 'string') return null
    var children = Array.isArray(node.children) ? node.children.map(normalizeNode).filter(Boolean) : []
    // Older documents predate per-task collapse, so only an explicit `true` folds a task.
    // The same holds for the DOING mark, which is a later addition still.
    return {
      id: node.id,
      title: node.title,
      children: children,
      collapsed: node.collapsed === true,
      doing: node.doing === true,
    }
  }

  /** @param {unknown} value @returns {object | null} */
  function normalizeEntry(value) {
    if (typeof value !== 'object' || value === null) return null
    var entry = value
    var task = normalizeNode(entry.task)
    if (task === null) return null
    return {
      task: task,
      parentId: typeof entry.parentId === 'string' ? entry.parentId : null,
      index: typeof entry.index === 'number' && Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : 0,
      path: Array.isArray(entry.path) ? entry.path.filter(function (part) { return typeof part === 'string' }) : [],
      at: typeof entry.at === 'number' ? entry.at : Date.now(),
    }
  }

  /**
   * Accept the pre-floating v1 document too, so importing an older file still
   * keeps its tasks.
   *
   * The second half of the result says whether the derived DOING rule had to
   * repair the document on the way in, so the caller can write the fix back
   * instead of repairing it again on every launch.
   * @param {unknown} value
   * @returns {{ state: {version: number, tasks: any[], completed: any[], collapsed: boolean}, repaired: boolean }}
   */
  function normalizeState(value) {
    var source = typeof value === 'object' && value !== null ? value : {}
    var tasks = Array.isArray(source.tasks) ? source.tasks.map(normalizeNode).filter(Boolean) : []
    // A document saved before the derived-parent rule (or by the plugin, which
    // knows nothing about it) may carry a parent mark that no subtask backs.
    var synced = syncDoing(tasks)
    var completed = Array.isArray(source.completed)
      ? source.completed.map(normalizeEntry).filter(Boolean)
      : []
    // Experience arrived after the first documents did. A file without a total
    // has never earned any, so it is backfilled from its own archive: work that
    // was already finished should not be worth nothing on the day the counter
    // appears. A file that carries the field — even a zero — is taken at its word.
    var hasXp = typeof source.xp === 'number' && isFinite(source.xp)
    var xp = hasXp ? xpValue(source.xp) : archiveXp(completed)
    // The per-day tally arrived later still, and the same rule applies: a file
    // without one gets its history rebuilt from the dates its archive already
    // carries. The tally is not derived from the archive on every launch, only
    // when it is absent, because clearing the archive must not wipe the past.
    var hasHistory = isTally(source.history)
    var history = hasHistory ? historyValue(source.history) : historyFromArchive(completed)
    return {
      state: {
        version: 2,
        tasks: synced,
        completed: completed,
        collapsed: source.collapsed === true,
        xp: xp,
        history: history,
      },
      repaired: synced !== tasks || (!hasXp && xp > 0) || (!hasHistory && historyDays(history) > 0),
    }
  }

  /** @param {EventTarget | null} target @returns {boolean} whether a pointer gesture belongs to a control. */
  function isInteractive(target) {
    if (target === null || typeof target !== 'object' || typeof target.closest !== 'function') return false
    return target.closest('button, input, textarea, select, a, label, [contenteditable="true"]') !== null
  }

  /** @param {any[]} nodes @returns {number} */
  function countNodes(nodes) {
    var total = 0
    for (var i = 0; i < nodes.length; i += 1) total += 1 + countNodes(nodes[i].children)
    return total
  }

  /**
   * Tasks the user actually marked as in progress.
   *
   * A task that has subtasks does not own its mark (see `syncDoing`), so
   * counting every in-progress row would count the same piece of work once per
   * level of nesting. Only the subtask-less rows carry a mark of their own.
   * @param {any[]} nodes @returns {number} manual in-progress marks, at any depth.
   */
  function countDoing(nodes) {
    var total = 0
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.children.length === 0) {
        if (node.doing === true) total += 1
      } else {
        total += countDoing(node.children)
      }
    }
    return total
  }

  /**
   * The first task actually in hand, with its ancestor trail.
   *
   * Only leaf marks count — a parent's mark is derived from its children, so
   * naming the first marked leaf is naming the one piece of work the user
   * said they are doing, wherever in the tree it sits. The "now" strip shows
   * it because a marked row buried three levels down is easy to lose track
   * of, and then the whole point of marking it is lost.
   * @param {any[]} nodes
   * @param {object[]} [trail]
   * @returns {{ node: object, trail: object[] } | null}
   */
  function findFirstDoing(nodes, trail) {
    var path = trail === undefined ? [] : trail
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.children.length === 0) {
        if (node.doing === true) return { node: node, trail: path }
      } else {
        var found = findFirstDoing(node.children, path.concat(node))
        if (found !== null) return found
      }
    }
    return null
  }

  /**
   * Rebuild the DOING invariant over a task tree.
   *
   * A task with subtasks is in progress exactly when one of its subtasks is:
   * the flag is derived from the row below, never decided by the row itself.
   * That makes the state travel both ways — lightning up a deep subtask marks
   * every ancestor that contains it, and the moment the last subtask stops,
   * the parents stop with it. Subtask-less tasks are the only place the mark is
   * set by hand, so their flag is left exactly as it is.
   *
   * Returns the same array when nothing changed, so callers can skip a render.
   * @param {any[]} nodes
   * @returns {any[]}
   */
  function syncDoing(nodes) {
    var changed = false
    var next = nodes.map(function (node) {
      if (node.children.length === 0) return node
      var children = syncDoing(node.children)
      var doing = children.some(function (child) { return child.doing === true })
      if (children === node.children && doing === (node.doing === true)) return node
      changed = true
      return { ...node, children: children, doing: doing }
    })
    return changed ? next : nodes
  }

  /** @param {any[]} nodes @returns {Set<string>} the ids of the tasks that hold subtasks. */
  function parentIds(nodes) {
    var ids = new Set()
    var walk = function (list) {
      for (var i = 0; i < list.length; i += 1) {
        if (list[i].children.length === 0) continue
        ids.add(list[i].id)
        walk(list[i].children)
      }
    }
    walk(nodes)
    return ids
  }

  /**
   * Drop the marks that a task inherited only because it was a container.
   *
   * A task whose last subtask leaves (completed, deleted, or dragged elsewhere)
   * becomes a plain task. Its mark came from the subtask that left, so keeping
   * it would be a phantom: the user never pressed the DOING control on that row.
   * Run before `syncDoing`, so ancestors re-derive from the cleaned tree.
   * @param {any[]} nodes the tree after the edit
   * @param {Set<string>} wasParent ids of the tasks that held subtasks before it
   * @returns {any[]}
   */
  function dropInheritedMarks(nodes, wasParent) {
    var changed = false
    var next = nodes.map(function (node) {
      if (node.children.length > 0) {
        var children = dropInheritedMarks(node.children, wasParent)
        if (children === node.children) return node
        changed = true
        return { ...node, children: children }
      }
      if (node.doing !== true || !wasParent.has(node.id)) return node
      changed = true
      return { ...node, doing: false }
    })
    return changed ? next : nodes
  }

  // ------------------------------------------------------------ experience --
  // Finishing things is the whole point of a to-do list, and a bare count of
  // crossed-out rows does not say much about it. Every completed task and
  // subtask is worth one point of experience; the points accumulate into
  // levels, and the level earns a rank plate. Nothing here gates anything: it
  // is a scoreboard for work already done, not a lock on the next task.

  /** Experience the first level costs; every level after it costs five more. */
  var XP_PER_LEVEL = 5

  /** @param {unknown} value @returns {number} a non-negative whole experience total. */
  function xpValue(value) {
    return typeof value === 'number' && isFinite(value) && value > 0 ? Math.floor(value) : 0
  }

  /**
   * What leaving `level` costs: 5, 10, 15 … A growing step keeps the first
   * levels quick and the later ones worth something.
   * @param {number} level
   * @returns {number}
   */
  function levelCost(level) {
    return XP_PER_LEVEL * level
  }

  /**
   * Split a running total into a level and the progress made inside it.
   * @param {unknown} xp
   * @returns {{xp: number, level: number, into: number, need: number, ratio: number}}
   */
  function progressOf(xp) {
    var total = xpValue(xp)
    var level = 1
    var into = total
    while (into >= levelCost(level)) {
      into -= levelCost(level)
      level += 1
    }
    var need = levelCost(level)
    return { xp: total, level: level, into: into, need: need, ratio: into / need }
  }

  /**
   * The rank plate a level earns: Rookie, Adept, Ace, Veteran, Legend.
   * @param {number} level
   * @returns {string} a dictionary key
   */
  function rankKey(level) {
    if (level >= 12) return 'rankLegend'
    if (level >= 8) return 'rankVeteran'
    if (level >= 5) return 'rankAce'
    if (level >= 3) return 'rankAdept'
    return 'rankRookie'
  }

  /**
   * Experience one completion hands out: the task itself, plus every subtask it
   * carries with it. Completing a parent finishes the whole branch, so the
   * score says so — the gain pop spells the number out.
   * @param {any} node
   * @returns {number}
   */
  function awardOf(node) {
    return countNodes([node])
  }

  /**
   * Experience an archive is worth, for documents written before the counter
   * existed.
   * @param {any[]} entries
   * @returns {number}
   */
  function archiveXp(entries) {
    var total = 0
    for (var i = 0; i < entries.length; i += 1) total += awardOf(entries[i].task)
    return total
  }

  // ------------------------------------------------------- completion tally --
  // The archive answers "what is finished", not "when did I finish it": rows
  // leave it when they are restored, and "clear completed" takes the whole
  // season with it. So every completion also lands in a per-day tally, and the
  // statistics view reads nothing else. Like `xp`, the tally is a plain extra
  // document field the plugin ignores, and it is history rather than state:
  // deleting an archived row keeps the day it was earned, which is the same
  // rule the experience total already follows.

  /** @param {Date} date @returns {string} the local calendar day, as YYYY-MM-DD. */
  function dayKeyOf(date) {
    var month = date.getMonth() + 1
    var day = date.getDate()
    return String(date.getFullYear())
      + '-' + (month < 10 ? '0' : '') + month
      + '-' + (day < 10 ? '0' : '') + day
  }

  /** @param {number} at @returns {string} the local day a timestamp fell on. */
  function dayKeyAt(at) {
    return dayKeyOf(new Date(at))
  }

  /**
   * Whether a stored value is an actual tally rather than a missing field.
   *
   * An empty object still counts: the user may simply have never finished
   * anything, and re-deriving then would be harmless but pointless churn. An
   * object with keys but not one dated key is not a tally — that is a
   * corrupted field, and backfilling from the archive is the better answer.
   * @param {unknown} value
   * @returns {boolean}
   */
  function isTally(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    var keys = Object.keys(value)
    if (keys.length === 0) return true
    for (var i = 0; i < keys.length; i += 1) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(keys[i])) return true
    }
    return false
  }

  /**
   * Sanitize a stored tally into `{ 'YYYY-MM-DD': count }` with no junk in it.
   * @param {unknown} value
   * @returns {Record<string, number>}
   */
  function historyValue(value) {
    var tally = {}
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return tally
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
      var count = value[key]
      if (typeof count !== 'number' || !isFinite(count)) continue
      var whole = Math.floor(count)
      if (whole <= 0) continue
      tally[key] = whole
    }
    return tally
  }

  /**
   * Add to (or take from) one day of the tally, dropping a day that reaches
   * zero so the stored file does not fill up with empty dates.
   * @param {Record<string, number> | undefined} history
   * @param {string} key
   * @param {number} delta
   * @returns {Record<string, number>}
   */
  function historyBump(history, key, delta) {
    var tally = { ...historyValue(history) }
    var count = (tally[key] || 0) + delta
    if (count > 0) tally[key] = count
    else delete tally[key]
    return tally
  }

  /** @param {Record<string, number>} history @param {string} key @returns {number} */
  function historyOn(history, key) {
    var count = history[key]
    return typeof count === 'number' && isFinite(count) && count > 0 ? Math.floor(count) : 0
  }

  /** @param {Record<string, number>} history @returns {number} days with anything on them. */
  function historyDays(history) {
    var days = 0
    for (var key in history) {
      if (Object.prototype.hasOwnProperty.call(history, key)) days += 1
    }
    return days
  }

  /**
   * The tally a document implies, for files written before the tally existed.
   *
   * Every archived row already carries the moment it was completed, so the
   * past is recoverable from the archive itself: work finished last month is
   * not all credited to the day the feature arrives. Rows with no timestamp at
   * all land on today, which is the best available guess.
   * @param {any[]} entries
   * @returns {Record<string, number>}
   */
  function historyFromArchive(entries) {
    var tally = {}
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i]
      var at = typeof entry.at === 'number' && isFinite(entry.at) ? entry.at : Date.now()
      var key = dayKeyAt(at)
      tally[key] = (tally[key] || 0) + awardOf(entry.task)
    }
    return tally
  }

  // -------------------------------------------------------- daily statistics --

  /** The windows the statistics view offers, and how wide one column is. */
  var STATS_RANGES = {
    week: { days: 7, unit: 'day' },
    month: { days: 30, unit: 'day' },
    half: { days: 182, unit: 'week' },
    year: { days: 365, unit: 'month' },
  }
  /** The order the range tabs are drawn in, narrowest first. */
  var STATS_ORDER = ['week', 'month', 'half', 'year']
  /** The dictionary entry that names each range. */
  var STATS_LABEL = {
    week: 'rangeWeek',
    month: 'rangeMonth',
    half: 'rangeHalf',
    year: 'rangeYear',
  }
  /** The dictionary entry that says how fine one column is. */
  var STATS_UNIT = { day: 'statsPerDay', week: 'statsPerWeek', month: 'statsPerMonth' }

  /** @param {Date} date @returns {Date} the same local day at midnight. */
  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate())
  }

  /** @param {Date} date @param {number} amount @returns {Date} another local day. */
  function shiftDay(date, amount) {
    var next = startOfDay(date)
    next.setDate(next.getDate() + amount)
    return next
  }

  /** @param {Date} [now] @returns {number} milliseconds until the next local midnight. */
  function msUntilTomorrow(now) {
    var current = now === undefined ? new Date() : now
    var tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1)
    return Math.max(1000, tomorrow.getTime() - current.getTime())
  }

  /** @param {Date} start @param {Date} end @returns {number} whole days covered, inclusive. */
  function daysBetween(start, end) {
    return Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / 86400000) + 1
  }

  /** @returns {number} completions recorded from `start` to `end`, both inclusive. */
  function sumDays(tally, start, end) {
    var total = 0
    var cursor = startOfDay(start)
    var last = startOfDay(end)
    var guard = 0
    while (cursor <= last && guard < 800) {
      total += historyOn(tally, dayKeyOf(cursor))
      cursor = shiftDay(cursor, 1)
      guard += 1
    }
    return total
  }

  /**
   * Turn a tally into the columns one range draws.
   *
   * The two short windows get one column per day, so a weekday's rhythm is
   * visible; the long ones group days into weeks and months, because fifty-two
   * hairline bars would say less than twelve readable ones. Each column keeps
   * the day span it covers so the axis and the tooltips can name it precisely.
   * @param {Record<string, number> | undefined} history
   * @param {string} rangeKey
   * @param {Date} [now]
   * @returns {{ key: string, start: Date, end: Date, count: number, unit: string }[]}
   */
  function statsColumns(history, rangeKey, now) {
    var spec = STATS_RANGES[rangeKey] || STATS_RANGES.week
    var tally = historyValue(history)
    var today = startOfDay(now === undefined ? new Date() : now)
    var columns = []
    if (spec.unit === 'month') {
      for (var back = 11; back >= 0; back -= 1) {
        var monthStart = new Date(today.getFullYear(), today.getMonth() - back, 1)
        var monthEnd = new Date(today.getFullYear(), today.getMonth() - back + 1, 0)
        columns.push({
          key: dayKeyOf(monthStart),
          start: monthStart,
          end: monthEnd,
          count: sumDays(tally, monthStart, monthEnd),
          unit: 'month',
        })
      }
      return columns
    }
    if (spec.unit === 'week') {
      var weeks = Math.round(spec.days / 7)
      for (var index = weeks - 1; index >= 0; index -= 1) {
        var weekEnd = shiftDay(today, -index * 7)
        var weekStart = shiftDay(weekEnd, -6)
        columns.push({
          key: dayKeyOf(weekStart),
          start: weekStart,
          end: weekEnd,
          count: sumDays(tally, weekStart, weekEnd),
          unit: 'week',
        })
      }
      return columns
    }
    for (var offset = spec.days - 1; offset >= 0; offset -= 1) {
      var day = shiftDay(today, -offset)
      var key = dayKeyOf(day)
      columns.push({ key: key, start: day, end: day, count: historyOn(tally, key), unit: 'day' })
    }
    return columns
  }

  /**
   * The numbers under the chart, for the columns currently drawn.
   * @param {Record<string, number> | undefined} history
   * @param {{ start: Date, end: Date, count: number }[]} columns
   * @param {Date} [now]
   * @returns {{ total: number, best: number, bestStart: Date | null, average: number, days: number, streak: number }}
   */
  function statsSummary(history, columns, now) {
    var total = 0
    var best = 0
    var bestColumn = null
    for (var i = 0; i < columns.length; i += 1) {
      total += columns[i].count
      if (columns[i].count > best) {
        best = columns[i].count
        bestColumn = columns[i]
      }
    }
    // Only count days that have happened: a month bucket holds the whole
    // month, so dividing by the full calendar span would water the average
    // down with the days still ahead of us.
    var today = startOfDay(now === undefined ? new Date() : now)
    var days = 0
    if (columns.length > 0) {
      var first = columns[0].start
      var last = columns[columns.length - 1].end
      days = daysBetween(first, last > today ? today : last)
    }
    return {
      total: total,
      best: best,
      bestColumn: bestColumn,
      average: days > 0 ? total / days : 0,
      days: days,
      streak: streakOf(history, now),
    }
  }

  /**
   * Consecutive days with at least one completion, counted back from today.
   *
   * A day that is still in progress should not break the run, so an empty
   * today falls back to yesterday before the streak is declared over.
   * @param {Record<string, number> | undefined} history
   * @param {Date} [now]
   * @returns {number}
   */
  function streakOf(history, now) {
    var tally = historyValue(history)
    var cursor = startOfDay(now === undefined ? new Date() : now)
    if (historyOn(tally, dayKeyOf(cursor)) === 0) {
      cursor = shiftDay(cursor, -1)
      if (historyOn(tally, dayKeyOf(cursor)) === 0) return 0
    }
    var streak = 0
    while (historyOn(tally, dayKeyOf(cursor)) > 0 && streak < 4000) {
      streak += 1
      cursor = shiftDay(cursor, -1)
    }
    return streak
  }

  /** @param {string} lang @param {string} key @returns {string[]} a space-separated list from the dictionary. */
  function labelList(lang, key) {
    return translateFor(lang, key).split(' ')
  }

  /** @param {Date} date @param {string[]} months @param {function} t @returns {string} e.g. "12月9日" / "Dec 9". */
  function dayText(date, months, t) {
    return t('dateShort', { month: months[date.getMonth()], day: String(date.getDate()) })
  }

  /**
   * The caption under one column.
   *
   * A seven-day window names its weekdays; a month names every seventh day; a
   * half year only names the months it crosses; a year names its twelve
   * months. Anything else would be unreadable at panel width, so columns that
   * have nothing to say keep an empty label and hold their place in the row.
   * @param {{ start: Date, end: Date, unit: string }} column
   * @param {{ start: Date, end: Date, unit: string } | null} previous
   * @param {{ start: Date, end: Date, unit: string }[]} columns all of them, for the window width
   * @param {number} index
   * @param {string[]} weekdays
   * @param {string[]} months
   * @param {function} t
   * @returns {string}
   */
  function columnLabel(column, previous, columns, index, weekdays, months, t) {
    if (column.unit === 'month') return months[column.start.getMonth()]
    if (column.unit === 'week') {
      // The last column is a trailing seven days rather than a named week, so
      // it says so instead of borrowing a month name it does not belong to.
      if (index === columns.length - 1) return t('statsRecentWeek')
      if (index === 0) return months[column.end.getMonth()]
      if (previous !== null && previous.end.getMonth() !== column.end.getMonth()) {
        return months[column.end.getMonth()]
      }
      return ''
    }
    if (index === columns.length - 1) return t('statsToday')
    // The one-week window can name every one of its seven days.
    if (columns.length === 7) return weekdays[column.start.getDay()]
    // A month of days only has room for a word every week, and the week that
    // lands right next to "today" is dropped rather than written over it.
    var crowded = index > columns.length - 4
    return index % 7 === 0 && !crowded ? dayText(column.start, months, t) : ''
  }

  /**
   * The hover caption for one column, spelled out as a date range and a count.
   * @param {{ start: Date, end: Date, count: number, unit: string }} column
   * @param {string[]} months
   * @param {function} t
   * @returns {string}
   */
  function columnTip(column, months, t) {
    if (column.unit === 'month') {
      return t('statsMonthTip', {
        month: t('monthYear', {
          year: String(column.start.getFullYear()),
          month: months[column.start.getMonth()],
        }),
        n: column.count,
      })
    }
    if (column.unit === 'week') {
      return t('statsSpanTip', {
        from: dayText(column.start, months, t),
        to: dayText(column.end, months, t),
        n: column.count,
      })
    }
    return t('statsDayTip', { date: dayText(column.start, months, t), n: column.count })
  }

  /**
   * The per-day average, at the precision that still says something true.
   *
   * A year of occasional work averages a fraction of a task a day, and one
   * decimal would print that as a flat 0 — which reads as "you did nothing"
   * next to a total of 17. Small averages therefore get two decimals.
   * @param {number} value
   * @returns {string}
   */
  function averageText(value) {
    if (!(value > 0)) return '0'
    if (value >= 10) return String(Math.round(value))
    if (value >= 1) {
      var one = Math.round(value * 10) / 10
      return Number.isInteger(one) ? String(one) : one.toFixed(1)
    }
    var two = Math.round(value * 100) / 100
    return two < 0.01 ? '<0.01' : two.toFixed(2)
  }

  /** @param {number} n @returns {string} a subtask count with a real singular form. */
  function childCountLabel(t, n) {
    return n === 1 ? t('childOne') : t('childCount', { n: n })
  }

  /**
   * Find one node and its ancestor trail.
   * @param {any[]} nodes
   * @param {string} id
   */
  function findNode(nodes, id, trail) {
    var path = trail === undefined ? [] : trail
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i]
      if (node.id === id) return { node: node, trail: path }
      if (node.children.length > 0) {
        var found = findNode(node.children, id, path.concat(node))
        if (found !== null) return found
      }
    }
    return null
  }

  /**
   * Replace one node through a functional updater, returning the same tree
   * reference when the node is absent.
   * @param {any[]} nodes
   * @param {string} id
   * @param {(node: any) => any} update
   * @returns {any[]}
   */
  function replaceNode(nodes, id, update) {
    var changed = false
    var next = nodes.map(function (node) {
      if (node.id === id) {
        changed = true
        return update(node)
      }
      if (node.children.length === 0) return node
      var children = replaceNode(node.children, id, update)
      if (children === node.children) return node
      changed = true
      return { ...node, children: children }
    })
    return changed ? next : nodes
  }

  /**
   * Set one node's disclosure state, keeping the tree reference when nothing
   * changes so no redundant save is scheduled.
   * @param {any[]} nodes
   * @param {string} id
   * @param {boolean} collapsed
   * @returns {any[]}
   */
  function setNodeCollapsed(nodes, id, collapsed) {
    var found = findNode(nodes, id)
    if (found === null || found.node.collapsed === collapsed) return nodes
    return replaceNode(nodes, id, function (node) { return { ...node, collapsed: collapsed } })
  }

  /**
   * Unfold every ancestor of one node so the node itself is visible; a node
   * keeps its own disclosure state.
   * @param {any[]} nodes
   * @param {string} id
   * @returns {any[]}
   */
  function revealAncestors(nodes, id) {
    var found = findNode(nodes, id)
    if (found === null) return nodes
    var next = nodes
    for (var i = 0; i < found.trail.length; i += 1) next = setNodeCollapsed(next, found.trail[i].id, false)
    return next
  }

  /**
   * Detach one node from the tree.
   * @param {any[]} nodes
   * @param {string} id
   */
  function extractNode(nodes, id, parentId) {
    var owner = parentId === undefined ? null : parentId
    var index = -1
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].id === id) { index = i; break }
    }
    if (index >= 0) {
      return {
        nodes: nodes.slice(0, index).concat(nodes.slice(index + 1)),
        node: nodes[index],
        parentId: owner,
        index: index,
      }
    }
    for (var position = 0; position < nodes.length; position += 1) {
      var node = nodes[position]
      if (node.children.length === 0) continue
      var result = extractNode(node.children, id, node.id)
      if (result.node === null) continue
      var next = nodes.slice()
      next[position] = { ...node, children: result.nodes }
      return { nodes: next, node: result.node, parentId: result.parentId, index: result.index }
    }
    return { nodes: nodes, node: null, parentId: null, index: -1 }
  }

  /**
   * Insert a node under a parent, or at the root when the parent is gone.
   * @param {any[]} nodes
   * @param {string | null} parentId
   * @param {number} index
   * @param {any} node
   * @returns {any[]}
   */
  function insertNode(nodes, parentId, index, node) {
    if (parentId === null) {
      var next = nodes.slice()
      var at = Math.max(0, Math.min(index, next.length))
      next.splice(at, 0, node)
      return next
    }
    var inserted = false
    var updated = replaceNode(nodes, parentId, function (parent) {
      inserted = true
      var children = parent.children.slice()
      var position = Math.max(0, Math.min(index, children.length))
      children.splice(position, 0, node)
      return { ...parent, children: children }
    })
    return inserted ? updated : insertNode(nodes, null, nodes.length, node)
  }

  /**
   * Move a task into the completed area.
   * @param {{tasks: any[], completed: any[]}} state
   * @param {string} id
   */
  function completeTask(state, id) {
    var found = findNode(state.tasks, id)
    if (found === null) return state
    var extracted = extractNode(state.tasks, id)
    if (extracted.node === null) return state
    var parent = found.trail.length > 0 ? found.trail[found.trail.length - 1] : null
    // One reading of the clock, so the archive row and the tally always agree
    // about which day the work belongs to — even at midnight.
    var now = Date.now()
    var award = awardOf(extracted.node)
    return {
      tasks: extracted.nodes,
      completed: [
        {
          // Completing clears the in-progress mark: the archived copy is done.
          task: { ...extracted.node, doing: false },
          parentId: parent === null ? null : parent.id,
          index: extracted.index,
          path: found.trail.map(function (node) { return node.title }),
          at: now,
        },
      ].concat(state.completed),
      // The archive remembers nothing about points, so the total is the only
      // place the gain survives: the same subtree size restores on undo.
      xp: xpValue(state.xp) + award,
      // Finishing a box finishes every row inside it, so the day is credited
      // with all of them, exactly like the experience award.
      history: historyBump(state.history, dayKeyAt(now), award),
    }
  }

  /**
   * Put a completed task back where it came from.
   *
   * Restoring takes the experience back: the task is open again, so the points
   * it earned are withdrawn. Without that, ticking and unticking the same row
   * would print experience out of nothing.
   * @param {{tasks: any[], completed: any[], xp?: number}} state
   * @param {string} id
   */
  function restoreTask(state, id) {
    var entry = null
    for (var i = 0; i < state.completed.length; i += 1) {
      if (state.completed[i].task.id === id) { entry = state.completed[i]; break }
    }
    if (entry === null) return state
    var parentExists = entry.parentId !== null && findNode(state.tasks, entry.parentId) !== null
    var parentId = parentExists ? entry.parentId : null
    var inserted = insertNode(state.tasks, parentId, entry.index, entry.task)
    if (inserted === state.tasks) return state
    // Reveal the restored task where it lands instead of hiding it under a folded ancestor.
    var tasks = parentId === null ? inserted : revealAncestors(inserted, entry.task.id)
    return {
      tasks: tasks,
      completed: state.completed.filter(function (item) { return item !== entry }),
      xp: Math.max(0, xpValue(state.xp) - awardOf(entry.task)),
      // The row is not finished any more, so the day it was credited to gives
      // the points back — the same day the archive row was stamped with, which
      // is also the day a backfilled tally counted it on.
      history: historyBump(state.history, dayKeyAt(entry.at), -awardOf(entry.task)),
    }
  }

  /**
   * Why `id` cannot become a child of `targetId`, or null when it can. The
   * distinction matters on screen: a cycle is a refusal, while a task that is
   * already the target's last child is only a no-op.
   * @param {any[]} tasks
   * @param {string} id
   * @param {string} targetId
   * @returns {'self' | 'descendant' | 'already' | 'missing' | null}
   */
  function nestBlockReason(tasks, id, targetId) {
    if (id === targetId) return 'self'
    var source = findNode(tasks, id)
    if (source === null) return 'missing'
    if (findNode(tasks, targetId) === null) return 'missing'
    if (findNode(source.node.children, targetId) !== null) return 'descendant'
    var parent = source.trail.length > 0 ? source.trail[source.trail.length - 1] : null
    if (parent !== null && parent.id === targetId
        && parent.children[parent.children.length - 1].id === id) return 'already'
    return null
  }

  /** @param {any[]} tasks @param {string} id @param {string} targetId @returns {boolean} */
  function canNest(tasks, id, targetId) {
    return nestBlockReason(tasks, id, targetId) === null
  }

  /**
   * Move one task under another, or back to the top level when `targetId` is
   * null. Returns where the task came from so the panel can offer an undo, and
   * null when the move is impossible or would change nothing.
   * @param {any[]} tasks
   * @param {string} id
   * @param {string | null} targetId
   * @returns {{tasks: any[], fromParentId: string | null, fromIndex: number, node: any} | null}
   */
  function moveNode(tasks, id, targetId) {
    if (targetId === null) {
      var source = findNode(tasks, id)
      // Only a subtask can move up; a top-level task is already where it belongs.
      if (source === null || source.trail.length === 0) return null
    } else if (!canNest(tasks, id, targetId)) {
      return null
    }
    var extracted = extractNode(tasks, id)
    if (extracted.node === null) return null
    if (targetId === null) {
      return {
        tasks: extracted.nodes.concat(extracted.node),
        fromParentId: extracted.parentId,
        fromIndex: extracted.index,
        node: extracted.node,
      }
    }
    var placed = false
    var next = replaceNode(extracted.nodes, targetId, function (parent) {
      placed = true
      // Dropping unfolds the new parent, the same way adding a subtask does.
      return { ...parent, collapsed: false, children: parent.children.concat(extracted.node) }
    })
    if (!placed) return null
    return { tasks: next, fromParentId: extracted.parentId, fromIndex: extracted.index, node: extracted.node }
  }

  // ---------------------------------------------------------------- glyphs --

  /** @param {number} size @returns {import('react').ReactElement} bold phantom check. */
  function MarkGlyph(props) {
    var size = props.size === undefined ? 18 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 3.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'm4 12.6 5.4 5.4L20 6.4' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} */
  function CheckGlyph(props) {
    var size = props.size === undefined ? 11 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 12 12',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.9,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'm2.2 6.4 2.4 2.4 5-5.2' }),
    )
  }



  /** @param {{size?: number}} props @returns {import('react').ReactElement} */
  function ChevronGlyph(props) {
    var size = props.size === undefined ? 12 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 12 12',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'm2.5 4.5 3.5 3.5 3.5-3.5' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} six-dot drag grip. */
  function GripGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    var dots = []
    var rows = [6, 12, 18]
    var columns = [9, 15]
    for (var r = 0; r < rows.length; r += 1) {
      for (var c = 0; c < columns.length; c += 1) {
        dots.push(h('circle', { key: columns[c] + '-' + rows[r], cx: columns[c], cy: rows[r], r: 1.5 }))
      }
    }
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'currentColor',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      dots,
    )
  }


  /** @param {{size?: number}} props @returns {import('react').ReactElement} */
  function ResetGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M2.8 8.2a5.2 5.2 0 1 1 1.7 3.8' }),
      h('path', { d: 'M2.8 4.6v3.6h3.6' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} play mark, for the DOING state. */
  function DoingGlyph(props) {
    var size = props.size === undefined ? 13 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'currentColor',
        stroke: 'none',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M5.2 3.1 12.6 8l-7.4 4.9z' }),
    )
  }

  /** @param {{size?: number}} props @returns {import('react').ReactElement} pushpin, for always-on-top. */
  function PinGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M4.6 2.6h6.8' }),
      h('path', { d: 'M6.2 2.6v4.3L3.9 10h8.2L9.8 6.9V2.6' }),
      h('path', { d: 'M8 10v3.4' }),
    )
  }

  // ----------------------------------------------------------- inline parts --

  /** Inline composer used both for a new subtask and for renaming a task. */
  function InlineAdd(props) {
    var valueState = React.useState('')
    var value = valueState[0]
    var setValue = valueState[1]
    var inputRef = React.useRef(null)
    React.useEffect(function () {
      if (inputRef.current !== null) inputRef.current.focus()
    }, [])
    var submit = function () {
      var title = value.trim()
      if (title === '') return
      props.onSubmit(title)
      setValue('')
    }
    return h(
      'div',
      { className: props.nested ? 'dtl-inlineAdd dtl-inlineAddNested' : 'dtl-inlineAdd' },
      h('input', {
        ref: inputRef,
        className: 'dtl-input dtl-inputSmall',
        value: value,
        placeholder: props.placeholder,
        'aria-label': props.placeholder,
        onChange: function (event) { setValue(event.target.value) },
        onKeyDown: function (event) {
          if (event.key === 'Enter') {
            event.preventDefault()
            submit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            props.onCancel()
          }
        },
      }),
      h(
        'button',
        { type: 'button', className: 'dtl-smallButton', disabled: value.trim() === '', onClick: submit },
        h('span', null, props.submitLabel),
      ),
      h('button', { type: 'button', className: 'dtl-ghostButton', onClick: props.onCancel }, props.cancelLabel),
    )
  }

  /** Inline title editor: Enter or blur saves, Escape restores the old title. */
  function TitleEditor(props) {
    var valueState = React.useState(props.initial)
    var value = valueState[0]
    var setValue = valueState[1]
    var inputRef = React.useRef(null)
    var settled = React.useRef(false)
    React.useEffect(function () {
      var input = inputRef.current
      if (input !== null) {
        input.focus()
        input.select()
      }
    }, [])
    var finish = function (save) {
      if (settled.current) return
      settled.current = true
      var title = value.trim()
      if (save && title !== '' && title !== props.initial) props.onCommit(title)
      else props.onCancel()
    }
    return h(
      'div',
      { className: 'dtl-inlineAdd dtl-inlineEdit' },
      h('input', {
        ref: inputRef,
        className: 'dtl-input dtl-inputSmall',
        value: value,
        'aria-label': props.label,
        onChange: function (event) { setValue(event.target.value) },
        onKeyDown: function (event) {
          if (event.key === 'Enter') {
            event.preventDefault()
            finish(true)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            finish(false)
          }
        },
        onBlur: function () { finish(true) },
      }),
    )
  }

  /** One pending task and, recursively, its children. */
  function TaskTree(props) {
    var nodes = props.nodes
    var depth = props.depth
    var t = props.t
    var shared = props.shared
    // A nested level always keeps the disclosure column so every level steps
    // in by the same amount; only a flat top level may drop it and use the
    // full row width.
    var reserve = depth > 0 || nodes.some(function (node) { return node.children.length > 0 })
    return h(
      'ul',
      { id: props.id, role: 'list', className: depth === 0 ? 'dtl-list' : 'dtl-children' },
      nodes.map(function (node) {
        var hasChildren = node.children.length > 0
        var folded = hasChildren && node.collapsed === true
        var doing = node.doing === true
        var childrenId = 'dtl-children-' + node.id
        var carrying = shared.dragSourceId === node.id
        var dropHere = shared.dropTarget !== null
          && shared.dropTarget.kind === 'task'
          && shared.dropTarget.id === node.id
        var rowClass = [
          'dtl-item',
          folded ? 'dtl-itemCollapsed' : '',
          doing ? 'dtl-itemDoing' : '',
          carrying ? 'dtl-itemDragSource' : '',
          dropHere ? (shared.dropTarget.valid ? 'dtl-itemDrop' : 'dtl-itemDropInvalid') : '',
        ]
          .filter(Boolean).join(' ')
        var childMeta = hasChildren
          ? folded
            ? t('childCountCollapsed', {
                count: childCountLabel(t, countNodes(node.children)),
                state: t('collapsedSubtasks'),
              })
            : childCountLabel(t, countNodes(node.children))
          : null
        return h(
          'li',
          { key: node.id, className: rowClass, 'data-task-id': node.id },
          h(
            'div',
            {
              className: 'dtl-row',
              // Pressing anywhere on the row arms a nesting drag; a press that
              // never moves stays a plain click, so double-click renaming and
              // the action buttons keep working.
              onPointerDown: function (event) { shared.onTaskDragStart(event, node) },
              // Double-click anywhere on the row (not just the title text)
              // renames: the row grew an action line under the title, and a
              // second click landing in the gaps between title, meta and
              // buttons should still mean "rename this", not nothing. The
              // title span keeps its own handler; this one is the safety net
              // for presses the editor's own blur would otherwise cancel.
              onDoubleClick: function (event) {
                if (shared.editingId === node.id) return
                var hit = event.target
                if (hit !== null && typeof hit === 'object' && typeof hit.closest === 'function'
                    && hit.closest('button, input, textarea, select, a, [contenteditable="true"]') !== null) return
                shared.onStartEdit(node.id)
              },
            },
            reserve
              ? hasChildren
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dtl-disclosure',
                      'aria-expanded': !folded,
                      // Only reference the subtree while it is rendered.
                      'aria-controls': folded ? undefined : childrenId,
                      'aria-label': folded ? t('expandSubtasks') : t('collapseSubtasks'),
                      title: folded ? t('expandSubtasks') : t('collapseSubtasks'),
                      onClick: function () { shared.onToggleCollapsed(node.id) },
                    },
                    h('span', { className: 'dtl-disclosureGlyph' }, h(ChevronGlyph, { size: 11 })),
                  )
                : h('span', { className: 'dtl-disclosureSlot', 'aria-hidden': true })
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'dtl-check',
                role: 'checkbox',
                'aria-checked': false,
                'aria-label': t('complete') + ': ' + node.title,
                title: t('complete'),
                onClick: function () { shared.onComplete(node.id) },
              },
              h('span', { className: 'dtl-checkGlyph' }, h(CheckGlyph, { size: 14 })),
            ),
            h(
              'div',
              { className: 'dtl-bodyCol' },
              shared.editingId === node.id
                ? h(TitleEditor, {
                    initial: node.title,
                    label: t('renameHint'),
                    onCommit: function (title) { shared.onRename(node.id, title) },
                    onCancel: shared.onCancelEdit,
                  })
                : h(
                    'span',
                    {
                      className: 'dtl-title',
                      title: t('renameHint'),
                      onDoubleClick: function () { shared.onStartEdit(node.id) },
                    },
                    node.title,
                  ),
              doing || childMeta !== null
                ? h(
                    'span',
                    { className: doing ? 'dtl-sub dtl-subCombo' : 'dtl-sub' },
                    doing
                      ? h('span', { className: 'dtl-doingTag' }, h('span', null, t('doingTag')))
                      : null,
                    doing && childMeta !== null ? h('span', { 'aria-hidden': true }, '·') : null,
                    childMeta !== null ? h('span', null, childMeta) : null,
                  )
                : null,
              // Always visible, with words on them: an icon-only bar that
              // appears on hover asks to be decoded and remembered, which is
              // exactly the working memory a task list should not spend.
              h(
              'div',
              { className: 'dtl-actions' },
              // A task with subtasks mirrors them, so its mark is a readout, not
              // a switch: it lights up on its own and pressing it does nothing.
              hasChildren
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: [
                        'dtl-action',
                        'dtl-actionDoing',
                        'dtl-actionDoingDerived',
                        doing ? 'dtl-actionDoingDerivedOn' : '',
                      ].filter(Boolean).join(' '),
                      title: t('doingDerived'),
                      'aria-label': t('doingDerived'),
                      'aria-pressed': doing,
                      'aria-disabled': true,
                      // Out of the tab order: a control that cannot act must not
                      // pretend it can be operated from the keyboard.
                      tabIndex: -1,
                      'data-doing-derived': 'true',
                    },
                    h(DoingGlyph, { size: 13 }),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: doing
                        ? 'dtl-action dtl-actionDoing dtl-actionDoingOn'
                        : 'dtl-action dtl-actionDoing',
                      title: doing ? t('clearDoing') : t('markDoing'),
                      'aria-label': doing ? t('clearDoing') : t('markDoing'),
                      'aria-pressed': doing,
                      onClick: function () { shared.onToggleDoing(node.id) },
                    },
                    h(DoingGlyph, { size: 13 }),
                    h('span', { className: 'dtl-actionLabel' }, doing ? t('doingNow') : t('startDoing')),
                  ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dtl-action',
                  title: t('rename'),
                  'aria-label': t('rename'),
                  onClick: function () { shared.onStartEdit(node.id) },
                },
                h('span', { className: 'dtl-actionLabel' }, t('rename')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dtl-action',
                  title: t('addSubtask'),
                  'aria-label': t('addSubtask'),
                  onClick: function () { shared.onOpenAdd(node.id) },
                },
                h('span', { className: 'dtl-actionLabel' }, t('addSubtaskShort')),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dtl-action dtl-actionDanger',
                  title: t('delete'),
                  'aria-label': t('delete'),
                  onClick: function () { shared.onDelete(node.id) },
                },
                h('span', { className: 'dtl-actionLabel' }, t('delete')),
              ),
              ),
            ),
          ),
          shared.addingUnder === node.id
            ? h(InlineAdd, {
                placeholder: t('subtaskPlaceholder'),
                submitLabel: t('add'),
                cancelLabel: t('cancel'),
                onSubmit: function (title) { shared.onSubmitSubtask(node.id, title) },
                onCancel: shared.onCancelAdd,
                nested: reserve,
              })
            : null,
          folded
            ? null
            : hasChildren
              ? h(TaskTree, { id: childrenId, nodes: node.children, depth: depth + 1, t: t, shared: shared })
              : null,
        )
      }),
    )
  }

  // ------------------------------------------------------------ statistics --

  /** @param {number} size @returns {import('react').ReactElement} rising bars, for the statistics toggle. */
  function ChartGlyph(props) {
    var size = props.size === undefined ? 14 : props.size
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block' },
      },
      h('path', { d: 'M2.4 13.2h11.2' }),
      h('path', { d: 'M4.3 13.2V9.1' }),
      h('path', { d: 'M8 13.2V5.2' }),
      h('path', { d: 'M11.7 13.2V7.3' }),
    )
  }

  /** One of the four numbers under the chart. */
  function StatMetric(props) {
    return h(
      'div',
      { className: 'dtl-statsMetric', 'data-metric-box': props.metric },
      h('dt', { className: 'dtl-statsMetricLabel' }, props.label),
      h(
        'dd',
        {
          className: 'dtl-statsMetricValue',
          'data-metric': props.metric,
          title: props.hint === undefined ? null : props.hint,
        },
        props.value,
      ),
    )
  }

  /**
   * The completion statistics view.
   *
   * It replaces the list rather than sitting above it: the panel is a narrow
   * column, and a chart plus a list in the same 380 pixels would leave both
   * cramped. The header stays put, so folding, pinning and coming back are all
   * where they always are.
   */
  function StatsPanel(props) {
    var t = props.t
    var lang = props.lang
    var weekdays = labelList(lang, 'weekdayShort')
    var months = labelList(lang, 'monthShort')
    var columns = statsColumns(props.history, props.range)
    var summary = statsSummary(props.history, columns)
    var peak = summary.best
    var unit = columns.length === 0 ? 'day' : columns[0].unit
    var rangeLabel = t(STATS_LABEL[props.range] || STATS_LABEL.week)
    var bestHint = summary.bestColumn === null ? null : columnTip(summary.bestColumn, months, t)
    // "Nothing yet" and "nothing in this window" are different statements: a
    // week with no work in it says nothing about the six months behind it.
    var emptyCopy = historyDays(historyValue(props.history)) === 0 ? t('statsEmpty') : t('statsEmptyRange')

    return h(
      'div',
      { className: 'dtl-stats', 'data-range': props.range, 'data-unit': unit },
      h(
        'div',
        { className: 'dtl-statsHead' },
        h(
          'h2',
          { className: 'dtl-blockTitle' },
          h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
          h('span', null, t('statsHeading')),
          h('span', { className: 'dtl-count', 'data-total': summary.total }, summary.total),
        ),
        h('span', { className: 'dtl-rule', 'aria-hidden': true }),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-statsBack',
            title: t('statsClose'),
            onClick: props.onClose,
          },
          h(ChevronGlyph, { size: 11 }),
          h('span', null, t('statsBack')),
        ),
      ),
      // A group of pressed buttons rather than a tab widget: this is a filter
      // over one chart, not two panels taking turns, and announcing tabs
      // without a tabpanel would promise a structure that is not there.
      h(
        'div',
        { className: 'dtl-statsTabs', role: 'group', 'aria-label': t('statsOpen') },
        STATS_ORDER.map(function (key) {
          var active = key === props.range
          return h(
            'button',
            {
              key: key,
              type: 'button',
              className: active ? 'dtl-statsTab dtl-statsTabOn' : 'dtl-statsTab',
              'data-range': key,
              'aria-pressed': active,
              onClick: function () { props.onRange(key) },
            },
            t(STATS_LABEL[key]),
          )
        }),
      ),
      h(
        'div',
        { className: 'dtl-statsFigure' },
        h(
          'div',
          { className: 'dtl-statsPlot', 'aria-hidden': 'true' },
          h('span', { className: 'dtl-statsRail dtl-statsRailPeak', 'aria-hidden': true }),
          h('span', { className: 'dtl-statsRail dtl-statsRailHalf', 'aria-hidden': true }),
          h(
            'div',
            { className: 'dtl-statsCols' },
            columns.map(function (column, index) {
              var tip = columnTip(column, months, t)
              var ratio = peak > 0 ? column.count / peak : 0
              // The last bucket is the one being lived in — this month is a
              // third over, the trailing seven days still contain today — so it
              // is hatched: a short bar there means "still counting", not "a bad
              // stretch". A single day needs no such caveat.
              var current = index === columns.length - 1
              var classes = ['dtl-statsCol']
              if (column.count === 0) classes.push('dtl-statsColEmpty')
              if (current && column.unit !== 'day') classes.push('dtl-statsColPartial')
              return h(
                'div',
                {
                  key: column.key,
                  className: classes.join(' '),
                  'data-key': column.key,
                  'data-count': column.count,
                  'data-current': current ? 'true' : null,
                  'data-partial': current && column.unit !== 'day' ? 'true' : null,
                  title: tip,
                },
                h('span', {
                  className: 'dtl-statsBar',
                  style: { height: column.count === 0 ? '0%' : (ratio * 100).toFixed(1) + '%' },
                }),
              )
            }),
          ),
        ),
        h(
          'div',
          { className: 'dtl-statsAxis', 'aria-hidden': 'true' },
          columns.map(function (column, index) {
            return h(
              'span',
              {
                key: column.key,
                className: index === columns.length - 1 ? 'dtl-statsLabel dtl-statsLabelNow' : 'dtl-statsLabel',
              },
              columnLabel(column, index === 0 ? null : columns[index - 1], columns, index, weekdays, months, t),
            )
          }),
        ),
      ),
      h('p', { className: 'dtl-sr' }, t('statsAria', { total: summary.total, range: rangeLabel })),
      summary.total === 0 ? h('p', { className: 'dtl-statsEmpty' }, emptyCopy) : null,
      h(
        'dl',
        { className: 'dtl-statsMetrics' },
        h(StatMetric, { metric: 'total', label: t('statsTotal'), value: String(summary.total) }),
        h(StatMetric, { metric: 'average', label: t('statsAverage'), value: averageText(summary.average) }),
        h(StatMetric, {
          metric: 'best',
          label: unit === 'day' ? t('statsBestDay') : t('statsBest'),
          value: String(summary.best),
          hint: bestHint,
        }),
        h(StatMetric, {
          metric: 'streak',
          label: t('statsStreak'),
          value: t('statsStreakDays', { n: summary.streak }),
        }),
      ),
      h('p', { className: 'dtl-statsNote' }, t(STATS_UNIT[unit] || STATS_UNIT.day)),
    )
  }

  // ----------------------------------------------------------------- panel --

  /** The floating todo card, now the whole window. */
  function Panel() {
    var configState = React.useState(native.config)
    var config = configState[0]
    var setConfig = configState[1]
    var systemState = React.useState(window.matchMedia('(prefers-color-scheme: dark)').matches)
    var systemDark = systemState[0]
    var setSystemDark = systemState[1]

    var lang = config.lang === 'en' ? 'en' : 'zh'
    var t = function (key, params) { return translateFor(lang, key, params) }
    var mode = config.theme === 'light' || config.theme === 'dark'
      ? config.theme
      : systemDark ? 'dark' : 'light'
    var pinned = config.pinned !== false

    var dataState = React.useState(emptyDocument)
    var data = dataState[0]
    var setData = dataState[1]
    var phaseState = React.useState('loading')
    var phase = phaseState[0]
    var setPhase = phaseState[1]
    var retryState = React.useState(0)
    var retry = retryState[0]
    var setRetry = retryState[1]
    var saveErrorState = React.useState(false)
    var saveError = saveErrorState[0]
    var setSaveError = saveErrorState[1]
    var draftState = React.useState('')
    var draft = draftState[0]
    var setDraft = draftState[1]
    var addingState = React.useState(null)
    var addingUnder = addingState[0]
    var setAddingUnder = addingState[1]
    var editingState = React.useState(null)
    var editingId = editingState[0]
    var setEditingId = editingState[1]
    var removedState = React.useState(null)
    var removed = removedState[0]
    var setRemoved = removedState[1]
    var draggingState = React.useState(false)
    var dragging = draggingState[0]
    var setDragging = draggingState[1]
    var dragSourceState = React.useState(null)
    var dragSource = dragSourceState[0]
    var setDragSource = dragSourceState[1]
    var dropTargetState = React.useState(null)
    var dropTarget = dropTargetState[0]
    var setDropTarget = dropTargetState[1]
    // The two celebrations: a small "+N EXP" that floats off the bar, and the
    // level-up plate stamped over the card. Both are transient views; the
    // numbers they celebrate live in the document.
    var gainState = React.useState(null)
    var gain = gainState[0]
    var setGain = gainState[1]
    var levelUpState = React.useState(null)
    var levelUp = levelUpState[0]
    var setLevelUp = levelUpState[1]
    var gainSeq = React.useRef(0)
    // The statistics view is a place the panel can go, not a setting: it opens
    // over the list and folds away again, so the panel always comes back up on
    // the work instead of on a chart.
    var statsState = React.useState(false)
    var statsOpen = statsState[0]
    var setStatsOpen = statsState[1]
    var statsRangeState = React.useState('week')
    var statsRange = statsRangeState[0]
    var setStatsRange = statsRangeState[1]
    // Bumped at midnight so the chart re-cuts its window on the new day.
    var statsClockState = React.useState(0)
    var statsClock = statsClockState[0]
    var setStatsClock = statsClockState[1]
    // The archive starts folded away: finished rows are history, not to-dos,
    // and a wall of struck-through titles competes with the work still open.
    // It is view state only — the rows stay in the document either way.
    var showCompletedState = React.useState(false)
    var showCompleted = showCompletedState[0]
    var setShowCompleted = showCompletedState[1]

    var dirty = React.useRef(false)
    var latest = React.useRef(data)
    var cardRef = React.useRef(null)
    var scrollRef = React.useRef(null)
    var undoRef = React.useRef(null)
    var dragRef = React.useRef(null)
    var taskDragRef = React.useRef(null)
    var loadedRef = React.useRef(false)
    var collapseCommand = React.useRef(null)
    var statsToggleRef = React.useRef(null)
    /** Where the list was scrolled to when the chart took the floor. */
    var scrollMemory = React.useRef(0)

    latest.current = data

    // Every tree mutation goes through here, so the derived-parent invariant is
    // restored once, after the edit, instead of inside each operation: adding,
    // completing, deleting, undoing, renaming or nesting a task all keep
    // "parent is in progress iff a subtask is" true in the same commit. A task
    // that lost its last subtask gives its inherited mark back first, so the
    // ancestors above it re-derive from a clean tree.
    var commit = React.useCallback(function (updater) {
      dirty.current = true
      setData(function (current) {
        var next = updater(current)
        if (next === current) return current
        var tasks = syncDoing(dropInheritedMarks(next.tasks, parentIds(current.tasks)))
        return tasks === next.tasks ? next : { ...next, tasks: tasks }
      })
    }, [])

    // Native pushes configuration (appearance, pin state, language).
    React.useEffect(function () {
      var stop = native.onConfig(function (next) {
        setConfig({
          theme: next.theme,
          pinned: next.pinned,
          lang: next.lang,
        })
      })
      return stop
    }, [])

    React.useEffect(function () {
      var media = window.matchMedia('(prefers-color-scheme: dark)')
      var onChange = function (event) { setSystemDark(event.matches) }
      media.addEventListener('change', onChange)
      return function () { media.removeEventListener('change', onChange) }
    }, [])

    // Documents arrive from the native side, not from a fetch.
    React.useEffect(function () {
      var stop = native.onState(function (value) {
        if (loadedRef.current) return
        loadedRef.current = true
        var opened = normalizeState(value)
        // A repair made on load is a real change: write it back so the file on
        // disk obeys the same rule as the screen instead of drifting.
        if (opened.repaired) dirty.current = true
        setData(opened.state)
        setSaveError(false)
        setPhase('ready')
      })
      return stop
    }, [])

    React.useEffect(function () {
      var stop = native.onSaveError(function () {
        dirty.current = true
        setSaveError(true)
      })
      return stop
    }, [])

    // Ask for the document once, and again on every retry.
    React.useEffect(function () {
      loadedRef.current = false
      setPhase('loading')
      bridge.load()
      var timer = window.setTimeout(function () {
        if (loadedRef.current) return
        console.error('[todo-list] load timed out')
        setPhase('error')
      }, 4000)
      return function () { window.clearTimeout(timer) }
    }, [retry])

    // Debounced write, exactly like the plugin's save loop.
    React.useEffect(function () {
      if (!dirty.current) return undefined
      var timer = window.setTimeout(function () {
        dirty.current = false
        try {
          bridge.save(documentOf(latest.current))
        } catch (error) {
          console.error('[todo-list] save failed:', error)
          dirty.current = true
          setSaveError(true)
        }
      }, SAVE_DELAY)
      return function () { window.clearTimeout(timer) }
    }, [data])

    // Flush anything pending when the panel goes away.
    React.useEffect(function () {
      var flush = function () {
        if (!dirty.current) return
        dirty.current = false
        bridge.save(documentOf(latest.current))
      }
      window.addEventListener('pagehide', flush)
      return function () {
        window.removeEventListener('pagehide', flush)
        flush()
      }
    }, [])

    var closeStats = React.useCallback(function () {
      setStatsOpen(false)
      // The button that was pressed disappears with the view, which would drop
      // the caret to <body>. The toggle is in the header and always mounted, so
      // land it there — once now, and once after React has unmounted the view,
      // because a removed focused element hands focus to the document.
      var refocus = function () {
        if (statsToggleRef.current !== null) statsToggleRef.current.focus()
      }
      refocus()
      window.requestAnimationFrame(refocus)
    }, [])

    var toggleStats = React.useCallback(function () {
      if (statsOpen) {
        closeStats()
        return
      }
      // Opening the chart unmounts the list, so remember the scroll offset
      // here and put the list back where it was on the way out.
      if (scrollRef.current !== null) scrollMemory.current = scrollRef.current.scrollTop
      setStatsOpen(true)
    }, [statsOpen, closeStats])

    // Escape backs out of the statistics view, the same key that cancels an
    // inline edit or a drag. Neither of those can be open while the chart is.
    React.useEffect(function () {
      if (!statsOpen) return undefined
      var onKey = function (event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        closeStats()
      }
      window.addEventListener('keydown', onKey)
      return function () { window.removeEventListener('keydown', onKey) }
    }, [statsOpen, closeStats])

    // Restore the list's scroll position once it is back on screen.
    React.useLayoutEffect(function () {
      if (statsOpen) return
      var node = scrollRef.current
      if (node !== null && scrollMemory.current > 0) node.scrollTop = scrollMemory.current
    }, [statsOpen])

    // A panel left open across midnight would otherwise keep yesterday's
    // window: re-render once the local day actually turns over.
    React.useEffect(function () {
      if (!statsOpen) return undefined
      var timer = window.setTimeout(function () { setStatsClock(function (value) { return value + 1 }) },
        msUntilTomorrow())
      return function () { window.clearTimeout(timer) }
    }, [statsOpen, statsClock])

    React.useEffect(function () {
      if (removed === null) return undefined
      var timer = window.setTimeout(function () { setRemoved(null) }, 9000)
      return function () { window.clearTimeout(timer) }
    }, [removed])

    // Both celebrations retract themselves; neither waits for a click.
    React.useEffect(function () {
      if (gain === null) return undefined
      var timer = window.setTimeout(function () { setGain(null) }, 1200)
      return function () { window.clearTimeout(timer) }
    }, [gain])

    React.useEffect(function () {
      if (levelUp === null) return undefined
      var timer = window.setTimeout(function () { setLevelUp(null) }, 2800)
      return function () { window.clearTimeout(timer) }
    }, [levelUp])

    // The menu bar mirrors the folded state, so report it whenever it changes.
    React.useEffect(function () {
      bridge.collapsed(data.collapsed === true)
    }, [data.collapsed])

    // Commands the native menu drives: fold/unfold, and the synchronous
    // document handover used while the app is quitting.
    React.useEffect(function () {
      window.__todo.commands = {
        snapshot: function () {
          var current = latest.current
          return JSON.stringify(documentOf(current))
        },
        toggleCollapse: function () {
          if (collapseCommand.current !== null) collapseCommand.current()
        },
      }
      return function () { window.__todo.commands = null }
    }, [])

    // The window is sized to the card, so report every size change upward.
    React.useLayoutEffect(function () {
      var card = cardRef.current
      if (card === null) return undefined
      var last = ''
      var report = function () {
        var rect = card.getBoundingClientRect()
        var width = Math.ceil(rect.width)
        var height = Math.ceil(rect.height)
        var key = width + 'x' + height
        if (key === last) return
        last = key
        bridge.resize(width + SHADOW_PAD, height + SHADOW_PAD)
      }
      report()
      var observer = new ResizeObserver(report)
      observer.observe(card)
      return function () { observer.disconnect() }
    }, [])

    var pendingCount = countNodes(data.tasks)
    var completedCount = data.completed.length
    var doingCount = countDoing(data.tasks)
    var progress = progressOf(data.xp)
    var ready = phase === 'ready'
    var collapsed = data.collapsed === true

    /** Keep keyboard users inside the panel when an action removes the control they used. */
    var restoreFocus = function (target) {
      window.requestAnimationFrame(function () {
        var active = document.activeElement
        if (active !== null && active !== document.body && active.isConnected) return
        var element = target === 'undo' ? undoRef.current : cardRef.current
        if (element !== null && typeof element.focus === 'function') element.focus()
      })
    }

    var addRoot = function (event) {
      event.preventDefault()
      var title = draft.trim()
      if (title === '') return
      var node = makeNode(title)
      commit(function (current) {
        return { ...current, tasks: current.tasks.concat(node) }
      })
      setDraft('')
      // A new row lands at the end of the list, which may be below the fold:
      // "did that save?" should never need hunting. Scroll it into view and
      // flash it once, then leave it alone.
      window.setTimeout(function () {
        var row = document.querySelector('[data-task-id="' + node.id + '"]')
        if (row === null) return
        if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
        row.classList.add('dtl-flash')
        window.setTimeout(function () { row.classList.remove('dtl-flash') }, 1500)
      }, 0)
    }

    /**
     * Finish a task: archive it, and pay out the experience it is worth.
     *
     * The award is read from the current document before the commit so the
     * "+N EXP" pop and the level-up plate describe what actually happened, no
     * matter how the tree is nested.
     */
    var complete = function (id) {
      setAddingUnder(function (current) { return current === id ? null : current })
      setEditingId(function (current) { return current === id ? null : current })
      var found = findNode(latest.current.tasks, id)
      if (found !== null) {
        var before = progressOf(latest.current.xp)
        var after = progressOf(before.xp + awardOf(found.node))
        gainSeq.current += 1
        setGain({ seq: gainSeq.current, amount: awardOf(found.node) })
        if (after.level > before.level) setLevelUp({ level: after.level, xp: after.xp })
      }
      commit(function (current) { return { ...current, ...completeTask(current, id) } })
      // Completing is not deleting, but a mis-tap should be just as undoable:
      // the row leaves the open list at once, and where it went is easy to
      // forget — the toast says out loud what happened and offers the way back.
      if (found !== null) setRemoved({ kind: 'restore', id: id, title: found.node.title })
      restoreFocus('card')
    }

    /** Undo a completion: the task is open again, so its experience comes back off. */
    var restore = function (id) {
      commit(function (current) { return { ...current, ...restoreTask(current, id) } })
    }

    var submitSubtask = function (parentId, title) {
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, parentId, function (node) {
            return {
              ...node,
              collapsed: false,
              children: node.children.concat(makeNode(title)),
            }
          }),
        }
      })
    }

    var rename = function (id, title) {
      setEditingId(null)
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, id, function (node) { return { ...node, title: title } }),
        }
      })
    }

    var removeTask = function (id) {
      var extracted = extractNode(latest.current.tasks, id)
      if (extracted.node === null) return
      setEditingId(function (current) { return current === id ? null : current })
      setAddingUnder(function (current) { return current === id ? null : current })
      commit(function (current) { return { ...current, tasks: extracted.nodes } })
      setRemoved({
        kind: 'pending',
        task: extracted.node,
        parentId: extracted.parentId,
        index: extracted.index,
        title: extracted.node.title,
      })
      restoreFocus('undo')
    }

    var removeCompleted = function (id) {
      var entry = null
      for (var i = 0; i < latest.current.completed.length; i += 1) {
        if (latest.current.completed[i].task.id === id) { entry = latest.current.completed[i]; break }
      }
      if (entry === null) return
      commit(function (current) {
        return {
          ...current,
          completed: current.completed.filter(function (item) { return item !== entry }),
        }
      })
      setRemoved({ kind: 'done', entry: entry, title: entry.task.title })
      restoreFocus('undo')
    }

    var undoRemove = function () {
      if (removed === null) return
      if (removed.kind === 'pending') {
        var task = removed.task
        var parentId = removed.parentId
        var index = removed.index
        commit(function (current) {
          var tasks = insertNode(current.tasks, parentId, index, task)
          // An undo must show the task again, even under a folded ancestor.
          return { ...current, tasks: parentId === null ? tasks : revealAncestors(tasks, task.id) }
        })
      } else if (removed.kind === 'bulk') {
        var entries = removed.entries
        commit(function (current) { return { ...current, completed: entries.concat(current.completed) } })
      } else if (removed.kind === 'move') {
        var move = removed
        commit(function (current) {
          var extracted = extractNode(current.tasks, move.taskId)
          if (extracted.node === null) return current
          var tasks = insertNode(extracted.nodes, move.fromParentId, move.fromIndex, extracted.node)
          return {
            ...current,
            tasks: move.fromParentId === null ? tasks : revealAncestors(tasks, move.taskId),
          }
        })
      } else if (removed.kind === 'restore') {
        var restoreId = removed.id
        commit(function (current) { return { ...current, ...restoreTask(current, restoreId) } })
      } else {
        var entry = removed.entry
        commit(function (current) { return { ...current, completed: [entry].concat(current.completed) } })
      }
      setRemoved(null)
    }

    var clearCompleted = function () {
      var entries = latest.current.completed
      if (entries.length === 0) return
      commit(function (current) { return { ...current, completed: [] } })
      setRemoved({ kind: 'bulk', entries: entries, count: entries.length })
      restoreFocus('undo')
    }

    var toggleCollapsed = function () {
      commit(function (current) { return { ...current, collapsed: !current.collapsed } })
    }
    collapseCommand.current = toggleCollapsed

    /** Fold or unfold one task's subtasks; only tasks with subtasks carry this state. */
    var toggleNodeCollapsed = function (id) {
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, id, function (node) {
            return node.children.length === 0 ? node : { ...node, collapsed: node.collapsed !== true }
          }),
        }
      })
    }

    /** Reveal a task's subtasks without scheduling a save when already open. */
    var expandTask = function (id) {
      var tasks = setNodeCollapsed(latest.current.tasks, id, false)
      if (tasks === latest.current.tasks) return
      commit(function (current) {
        return { ...current, tasks: setNodeCollapsed(current.tasks, id, false) }
      })
    }

    /**
     * Flip one task between "waiting" and "in progress".
     *
     * Only a task without subtasks can be flipped: a task with subtasks mirrors
     * its children, so its mark belongs to them. The button is rendered as a
     * readout for those rows; this guard keeps the keyboard and any direct call
     * from pretending otherwise.
     */
    var toggleDoing = function (id) {
      var found = findNode(latest.current.tasks, id)
      if (found === null || found.node.children.length > 0) return
      commit(function (current) {
        return {
          ...current,
          tasks: replaceNode(current.tasks, id, function (node) {
            return { ...node, doing: node.doing !== true }
          }),
        }
      })
    }

    var saveNow = function () {
      if (phase !== 'ready') return
      dirty.current = false
      bridge.save(documentOf(latest.current))
      setSaveError(false)
    }

    // ------------------------------------------------------- nesting drag --
    // Pressing a row and moving it turns the task into a child of whatever
    // task it is released on. The gesture is a plain pointer drag (no HTML5
    // drag events) so it behaves identically in WebKit and in a browser, and
    // the ghost is plain DOM moved with a transform, so the panel never
    // re-renders at pointer speed.

    /** The task under the pointer that could adopt the dragged one, if any. */
    var resolveDropTarget = function (drag, x, y) {
      var element = document.elementFromPoint(x, y)
      if (element === null || typeof element.closest !== 'function') return null
      var tasks = latest.current.tasks
      var row = element.closest('[data-task-id]')
      if (row !== null) {
        var id = row.getAttribute('data-task-id')
        if (id === drag.id) return null
        var found = findNode(tasks, id)
        if (found === null) return null
        var reason = nestBlockReason(tasks, drag.id, id)
        return { kind: 'task', id: id, title: found.node.title, valid: reason === null, reason: reason }
      }
      if (element.closest('[data-drop-root]') !== null) {
        var source = findNode(tasks, drag.id)
        return { kind: 'root', id: null, title: null, valid: source !== null && source.trail.length > 0 }
      }
      return null
    }

    /** Refresh the highlight and the ghost caption when the target changes. */
    var updateDropTarget = function (drag, x, y) {
      var next = resolveDropTarget(drag, x, y)
      var current = drag.target
      var same = next === null
        ? current === null
        : current !== null && next.kind === current.kind && next.id === current.id && next.valid === current.valid
      if (same) return
      drag.target = next
      setDropTarget(next)
      if (drag.ghost === null) return
      if (next === null) {
        drag.hint.textContent = drag.t('dragToNest')
        drag.ghost.setAttribute('data-state', 'idle')
      } else if (next.kind === 'root') {
        drag.hint.textContent = next.valid ? drag.t('moveToRoot') : drag.t('alreadyRoot')
        drag.ghost.setAttribute('data-state', next.valid ? 'valid' : 'blocked')
      } else {
        drag.hint.textContent = next.valid
          ? drag.t('nestInto', { target: next.title })
          : next.reason === 'already' ? drag.t('alreadyChild') : drag.t('nestBlocked')
        drag.ghost.setAttribute('data-state', next.valid ? 'valid' : 'blocked')
      }
    }

    /** Keep the ghost inside the window, flipping it when it would overflow. */
    var placeGhost = function (drag, x, y) {
      var ghost = drag.ghost
      if (ghost === null) return
      var width = ghost.offsetWidth
      var height = ghost.offsetHeight
      var left = x + 14
      var top = y + 12
      if (left + width > window.innerWidth - 4) left = x - width - 14
      if (top + height > window.innerHeight - 4) top = y - height - 12
      ghost.style.transform = 'translate3d(' + Math.max(4, left) + 'px,' + Math.max(4, top) + 'px,0)'
    }

    /** The paper plate that follows the pointer. */
    var createGhost = function (drag) {
      var ghost = document.createElement('div')
      ghost.className = 'dtl-ghost'
      ghost.setAttribute('aria-hidden', 'true')
      ghost.setAttribute('data-state', 'idle')
      // The ghost lives on <body>, outside the card, so copy the theme tokens
      // the panel is currently painting with; the light paper keeps its ink.
      var card = cardRef.current
      if (card !== null) {
        var computed = window.getComputedStyle(card)
        var tokens = [
          '--dtl-red', '--dtl-red-deep', '--dtl-on-red', '--dtl-ink', '--dtl-paper',
          '--dtl-panel', '--dtl-dim', '--dtl-hard-shadow', '--dtl-display',
        ]
        for (var i = 0; i < tokens.length; i += 1) {
          var value = computed.getPropertyValue(tokens[i]).trim()
          if (value !== '') ghost.style.setProperty(tokens[i], value)
        }
      }
      var plate = document.createElement('div')
      plate.className = 'dtl-ghostPlate'
      var title = document.createElement('span')
      title.className = 'dtl-ghostTitle'
      title.textContent = drag.title
      var hint = document.createElement('span')
      hint.className = 'dtl-ghostHint'
      hint.textContent = drag.t('dragToNest')
      plate.appendChild(title)
      plate.appendChild(hint)
      ghost.appendChild(plate)
      document.body.appendChild(ghost)
      drag.hint = hint
      return ghost
    }

    /** -1 while the pointer sits in the top scroll zone, 1 in the bottom one. */
    var scrollDirection = function (drag) {
      var scroll = drag.scroll
      if (scroll === null) return 0
      var max = scroll.scrollHeight - scroll.clientHeight
      if (max <= 0) return 0
      var rect = scroll.getBoundingClientRect()
      if (drag.lastY < rect.top + 24 && scroll.scrollTop > 0) return -1
      if (drag.lastY > rect.bottom - 24 && scroll.scrollTop < max) return 1
      return 0
    }

    /** A click follows a finished drag; it must not reach the row underneath. */
    var swallowNextClick = function () {
      var swallow = function (event) {
        event.preventDefault()
        event.stopPropagation()
      }
      window.addEventListener('click', swallow, true)
      window.setTimeout(function () {
        window.removeEventListener('click', swallow, true)
      }, 0)
    }

    var activateTaskDrag = function (drag) {
      drag.active = true
      setDragSource({ id: drag.id, title: drag.title })
      drag.ghost = createGhost(drag)
      // A gesture that began on the title would otherwise leave a text selection.
      var selection = window.getSelection()
      if (selection !== null) selection.removeAllRanges()
      document.addEventListener('selectstart', drag.onSelectStart, true)
      placeGhost(drag, drag.lastX, drag.lastY)
      updateDropTarget(drag, drag.lastX, drag.lastY)
      drag.raf = window.requestAnimationFrame(function tick() {
        if (taskDragRef.current !== drag) return
        if (drag.direction !== 0 && drag.scroll !== null) {
          var before = drag.scroll.scrollTop
          drag.scroll.scrollTop = before + drag.direction * 8
          if (drag.scroll.scrollTop !== before) updateDropTarget(drag, drag.lastX, drag.lastY)
        }
        drag.raf = window.requestAnimationFrame(tick)
      })
    }

    var endTaskDrag = function (drag) {
      if (taskDragRef.current !== drag) return
      taskDragRef.current = null
      window.removeEventListener('pointermove', drag.onMove)
      window.removeEventListener('pointerup', drag.onUp)
      window.removeEventListener('pointercancel', drag.onCancel)
      window.removeEventListener('keydown', drag.onKey)
      window.removeEventListener('blur', drag.onBlur)
      document.removeEventListener('selectstart', drag.onSelectStart, true)
      if (drag.raf !== null) window.cancelAnimationFrame(drag.raf)
      drag.raf = null
      if (drag.ghost !== null && drag.ghost.parentNode !== null) drag.ghost.parentNode.removeChild(drag.ghost)
      drag.ghost = null
      drag.hint = null
      setDragSource(null)
      setDropTarget(null)
      if (drag.active) swallowNextClick()
    }

    /** Nest the task, or lift it back to the top level, with an undo offer. */
    var moveTask = function (id, target) {
      var targetId = target.kind === 'task' ? target.id : null
      var moved = moveNode(latest.current.tasks, id, targetId)
      if (moved === null) return
      commit(function (current) {
        var next = moveNode(current.tasks, id, targetId)
        return next === null ? current : { ...current, tasks: next.tasks }
      })
      setRemoved({
        kind: 'move',
        taskId: id,
        title: moved.node.title,
        targetTitle: target.kind === 'task' ? target.title : null,
        fromParentId: moved.fromParentId,
        fromIndex: moved.fromIndex,
      })
      restoreFocus('card')
    }

    /** Arm the gesture on pointerdown; it only becomes a drag after 6px. */
    var startTaskDrag = function (event, node) {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      // Buttons deliberately do not block the gesture: a row should be
      // pickable by any part of it — its title, its meta line, even its own
      // action row — while a press that never moves stays a plain click on
      // whichever button it landed on. Text fields are the exception: a
      // selection drag inside an editor must keep meaning "select".
      var target = event.target
      if (target !== null && typeof target === 'object' && typeof target.closest === 'function'
          && target.closest('input, textarea, select, a, [contenteditable="true"]') !== null) return
      if (phase !== 'ready' || taskDragRef.current !== null) return
      if (editingId === node.id) return
      var drag = {
        pointerId: event.pointerId,
        id: node.id,
        title: node.title,
        t: t,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        active: false,
        target: null,
        ghost: null,
        hint: null,
        scroll: scrollRef.current,
        direction: 0,
        raf: null,
      }
      drag.onMove = function (move) {
        if (move.pointerId !== drag.pointerId) return
        drag.lastX = move.clientX
        drag.lastY = move.clientY
        if (!drag.active) {
          var dx = move.clientX - drag.startX
          var dy = move.clientY - drag.startY
          if (dx * dx + dy * dy < 36) return
          activateTaskDrag(drag)
        }
        placeGhost(drag, drag.lastX, drag.lastY)
        updateDropTarget(drag, drag.lastX, drag.lastY)
        drag.direction = scrollDirection(drag)
      }
      drag.onUp = function (up) {
        if (up.pointerId !== drag.pointerId) return
        var id = drag.id
        var target = drag.target
        var dropped = drag.active && target !== null && target.valid
        endTaskDrag(drag)
        if (dropped) moveTask(id, target)
      }
      drag.onCancel = function () { endTaskDrag(drag) }
      drag.onKey = function (key) {
        if (key.key !== 'Escape') return
        key.preventDefault()
        endTaskDrag(drag)
      }
      drag.onBlur = function () { endTaskDrag(drag) }
      drag.onSelectStart = function (select) { select.preventDefault() }
      taskDragRef.current = drag
      window.addEventListener('pointermove', drag.onMove)
      window.addEventListener('pointerup', drag.onUp)
      window.addEventListener('pointercancel', drag.onCancel)
      window.addEventListener('keydown', drag.onKey)
      window.addEventListener('blur', drag.onBlur)
    }

    // Dragging moves the real window, so the gesture reports screen points and
    // the native side keeps the top-left corner under the cursor.
    //
    // The listeners live on the window rather than on the header: a pointer
    // capture left behind by a drag would otherwise swallow every later click
    // in the panel (the header keeps the capture, so only its own buttons work).
    var endDrag = React.useCallback(function () {
      if (dragRef.current === null) return
      dragRef.current = null
      setDragging(false)
      window.removeEventListener('pointermove', dragMoveRef.current)
      window.removeEventListener('pointerup', endDragRef.current)
      window.removeEventListener('pointercancel', endDragRef.current)
      bridge.dragEnd()
    }, [])

    var dragMove = React.useCallback(function (event) {
      var current = dragRef.current
      if (current === null || current.pointerId !== event.pointerId) return
      if (!current.moved) {
        current.moved = true
        setDragging(true)
      }
      bridge.dragMove(event.screenX, event.screenY)
    }, [])

    var dragMoveRef = React.useRef(dragMove)
    var endDragRef = React.useRef(endDrag)
    dragMoveRef.current = dragMove
    endDragRef.current = endDrag

    var onPointerDown = React.useCallback(function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (isInteractive(event.target)) return
      if (dragRef.current !== null) return
      dragRef.current = { pointerId: event.pointerId, moved: false }
      window.addEventListener('pointermove', dragMove)
      window.addEventListener('pointerup', endDrag)
      window.addEventListener('pointercancel', endDrag)
      bridge.dragBegin(event.screenX, event.screenY)
      event.preventDefault()
    }, [dragMove, endDrag])

    // A window that loses focus mid-drag must not stay stuck in drag state.
    React.useEffect(function () {
      var cancel = function () { endDrag() }
      window.addEventListener('blur', cancel)
      document.addEventListener('pointerleave', cancel)
      return function () {
        window.removeEventListener('blur', cancel)
        document.removeEventListener('pointerleave', cancel)
      }
    }, [endDrag])

    var togglePin = function () {
      bridge.togglePin()
    }

    var shared = {
      addingUnder: addingUnder,
      editingId: editingId,
      onComplete: complete,
      onDelete: removeTask,
      onOpenAdd: function (id) {
        expandTask(id)
        setAddingUnder(id)
      },
      onCancelAdd: function () { setAddingUnder(null) },
      onSubmitSubtask: submitSubtask,
      onStartEdit: function (id) { setEditingId(id) },
      onCancelEdit: function () { setEditingId(null) },
      onRename: rename,
      onToggleCollapsed: toggleNodeCollapsed,
      onToggleDoing: toggleDoing,
      onTaskDragStart: startTaskDrag,
      dragSourceId: dragSource === null ? null : dragSource.id,
      dropTarget: dropTarget,
    }

    /**
     * Break the focused task into a first small step, right where it lives:
     * reveal the row, scroll it into view and open its subtask input (which
     * focuses itself), so the next physical action is typing the small step.
     */
    var splitFocused = function (id) {
      expandTask(id)
      setAddingUnder(id)
      window.setTimeout(function () {
        var row = document.querySelector('[data-task-id="' + id + '"]')
        if (row !== null && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' })
      }, 0)
    }

    // The "now" strip: at most one task gets to be the one thing. It names
    // the first task marked in progress — path included, so a subtask still
    // says which piece of work it belongs to — and puts its completion one
    // tap away instead of a hunt through the list. With nothing in progress
    // it goes quiet and only reports the day so far, if there is anything
    // to report; an empty strip would just be more chrome.
    var focused = findFirstDoing(data.tasks)
    var todayDone = historyValue(data.history)[dayKeyOf(new Date())] || 0
    var nowStrip = null
    if (focused !== null) {
      var focusPath = focused.trail
        .map(function (node) { return node.title })
        .concat(focused.node.title)
        .join(' › ')
      nowStrip = h(
        'div',
        { key: 'now', className: 'dtl-now' },
        h(
          'div',
          { className: 'dtl-nowText' },
          h('span', { className: 'dtl-nowLabel' }, t('nowLabel')),
          h('span', { className: 'dtl-nowTitle' }, focusPath),
          doingCount > 1
            ? h('span', { className: 'dtl-nowMore' }, t('nowMore', { n: doingCount - 1 }))
            : null,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-nowSplit',
            title: t('addSubtask'),
            onClick: function () { splitFocused(focused.node.id) },
          },
          t('nowSplit'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dtl-nowComplete',
            title: t('complete'),
            'aria-label': t('complete') + ': ' + focused.node.title,
            onClick: function () { complete(focused.node.id) },
          },
          h('span', { className: 'dtl-nowCheck', 'aria-hidden': true }, '✓'),
          t('nowComplete'),
        ),
      )
    } else if (todayDone > 0) {
      nowStrip = h(
        'div',
        { key: 'now', className: 'dtl-now dtl-nowCalm' },
        h('span', { className: 'dtl-nowCalmText' }, t('todayDoneCalm', { n: todayDone })),
      )
    }

    var summaryText = doingCount > 0
      ? t('summaryDoing', { pending: pendingCount, doing: doingCount, done: completedCount })
      : t('summary', { pending: pendingCount, done: completedCount })

    var className = [
      'dtl-card',
      collapsed ? 'dtl-collapsed' : '',
      dragging ? 'dtl-dragging' : '',
      dragSource !== null ? 'dtl-taskDragging' : '',
    ].filter(Boolean).join(' ')

    return h(
      'section',
      {
        ref: cardRef,
        className: className,
        role: 'region',
        tabIndex: -1,
        'aria-label': t('title'),
        'aria-describedby': 'dtl-drag-hint',
        'data-theme': mode,
        // The level is exposed as data so the strip and the level-up plate can
        // style themselves by tier, and so tests can read it without parsing.
        'data-level': progress.level,
        'data-xp': progress.xp,
        'data-view': statsOpen ? 'stats' : 'list',
      },
      h('span', {
        className: 'dtl-probe',
        'aria-hidden': true,
        style: { color: 'var(--dsw-alias-label-primary)' },
      }),
      h(
        'header',
        {
          className: 'dtl-head',
          onPointerDown: onPointerDown,
        },
        h('span', { className: 'dtl-headIcon' }, h(MarkGlyph, { size: 20 })),
        collapsed
          ? [
              // Folded, the badge still says where you stand: the level plate
              // holds the total, the number next to it counts the open tasks.
              h(
                'span',
                {
                  key: 'level',
                  className: 'dtl-headLevel',
                  title: t('xpTitle', { xp: progress.xp }),
                },
                t('xpLevel', { level: progress.level }),
              ),
              h(
                'span',
                { key: 'count', className: 'dtl-headCount', title: summaryText },
                phase === 'ready' ? String(pendingCount) : '…',
              ),
              // Folded, a quiet pulse is the only sign that work is in flight.
              doingCount > 0
                ? h('span', {
                    key: 'doing',
                    className: 'dtl-doingDot',
                    title: t('doingTag'),
                    'aria-hidden': true,
                  })
                : null,
            ]
          : h(
              'span',
              { className: 'dtl-headText' },
              h('span', { className: 'dtl-headTitle' }, t('title')),
              h(
                'span',
                { className: 'dtl-headMeta' },
                phase === 'ready' ? summaryText : phase === 'error' ? t('loadError') : '…',
              ),
            ),
        h('span', { id: 'dtl-drag-hint', className: 'dtl-sr' }, t('dragHint')),
        h(
          'span',
          { className: 'dtl-headActions' },
          h(
            'button',
            {
              type: 'button',
              ref: statsToggleRef,
              className: statsOpen ? 'dtl-iconButton dtl-statsToggle dtl-iconOn' : 'dtl-iconButton dtl-statsToggle',
              // The name stays put so "pressed" means something; the tooltip
              // carries what pressing it will do next.
              title: statsOpen ? t('statsClose') : t('statsOpen'),
              'aria-label': t('statsOpen'),
              'aria-pressed': statsOpen,
              onClick: toggleStats,
            },
            h(ChartGlyph, { size: 14 }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: pinned ? 'dtl-iconButton dtl-iconOn' : 'dtl-iconButton',
              title: pinned ? t('pinOn') : t('pinOff'),
              'aria-label': pinned ? t('pinOn') : t('pinOff'),
              'aria-pressed': pinned,
              onClick: togglePin,
            },
            h(PinGlyph, { size: 14 }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dtl-iconButton',
              title: t('resetPosition'),
              'aria-label': t('resetPosition'),
              onClick: function () { bridge.recenter() },
            },
            h(ResetGlyph, { size: 14 }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dtl-iconButton',
              'aria-expanded': !collapsed,
              'aria-label': collapsed ? t('expand') : t('collapse'),
              title: collapsed ? t('expand') : t('collapse'),
              onClick: toggleCollapsed,
            },
            h('span', { className: 'dtl-chevron' }, h(ChevronGlyph, { size: 12 })),
          ),
          h(
            'span',
            { className: 'dtl-grip', 'aria-hidden': true, title: t('dragHint') },
            h(GripGlyph, { size: 14 }),
          ),
        ),
      ),
      // The experience strip sits right under the header, outside the scrolling
      // list, so the answer to finishing something is always on screen.
      collapsed || phase !== 'ready'
        ? null
        : h(
            'div',
            { className: 'dtl-xp', 'data-level': progress.level },
            h(
              'span',
              { className: 'dtl-xpPlate', title: t('xpTitle', { xp: progress.xp }) },
              t('xpLevel', { level: progress.level }),
            ),
            h('span', { className: 'dtl-xpRank' }, t(rankKey(progress.level))),
            h(
              'span',
              {
                className: 'dtl-xpTrack',
                role: 'progressbar',
                'aria-valuemin': 0,
                'aria-valuemax': progress.need,
                'aria-valuenow': progress.into,
                'aria-valuetext': t('xpAria', {
                  level: progress.level,
                  into: progress.into,
                  need: progress.need,
                }),
                'aria-label': t('xpAria', {
                  level: progress.level,
                  into: progress.into,
                  need: progress.need,
                }),
              },
              h('span', {
                className: 'dtl-xpFill',
                style: { width: (progress.ratio * 100).toFixed(1) + '%' },
              }),
            ),
            // One slot, two contents: the running numbers, or the amount just
            // earned. They hand the space over instead of stacking on top of
            // each other, so the readout is never hidden by its own reward.
            h(
              'span',
              { className: 'dtl-xpSlot' },
              gain === null
                ? h(
                    'span',
                    { className: 'dtl-xpValue' },
                    String(progress.into) + ' / ' + String(progress.need),
                  )
                : h(
                    // Keyed per completion, so the pop replays mid-streak.
                    'span',
                    { key: gain.seq, className: 'dtl-xpGain', 'aria-hidden': true },
                    t('xpGain', { n: gain.amount }),
                  ),
            ),
          ),
      collapsed
        ? null
        : h(
            'div',
            { className: 'dtl-body' },
            saveError
              ? h(
                  'div',
                  { className: 'dtl-warn', role: 'status' },
                  h('span', null, t('saveError')),
                  h('button', { type: 'button', className: 'dtl-link', onClick: saveNow }, t('retry')),
                )
              : null,
            phase === 'loading'
              ? h('p', { className: 'dtl-loading' }, t('loading'))
              : phase === 'error'
                ? h(
                    'div',
                    { className: 'dtl-loadError', role: 'status' },
                    h('span', null, t('loadError')),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dtl-link',
                        onClick: function () { setRetry(function (value) { return value + 1 }) },
                      },
                      t('retry'),
                    ),
                  )
                : statsOpen
                  ? h(StatsPanel, {
                      t: t,
                      lang: lang,
                      history: data.history,
                      range: statsRange,
                      onRange: setStatsRange,
                      onClose: closeStats,
                    })
                  : [
                    h(
                      'form',
                      { key: 'composer', className: 'dtl-form', onSubmit: addRoot },
                      h('input', {
                        className: 'dtl-input',
                        value: draft,
                        placeholder: t('addPlaceholder'),
                        'aria-label': t('addPlaceholder'),
                        onChange: function (event) { setDraft(event.target.value) },
                      }),
                      h(
                        'button',
                        { type: 'submit', className: 'dtl-primary', disabled: draft.trim() === '' },
                        h('span', null, t('add')),
                      ),
                    ),
                    nowStrip,
                    h(
                      'div',
                      { key: 'scroll', className: 'dtl-scroll', ref: scrollRef },
                      h(
                        'section',
                        { className: 'dtl-block' },
                        h(
                          'div',
                          {
                            className: [
                              'dtl-blockHead',
                              dragSource !== null ? 'dtl-blockHeadZone' : '',
                              dropTarget !== null && dropTarget.kind === 'root' && dropTarget.valid
                                ? 'dtl-blockHeadDrop'
                                : '',
                            ].filter(Boolean).join(' '),
                            'data-drop-root': '',
                          },
                          h(
                            'h2',
                            { className: 'dtl-blockTitle' },
                            h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
                            h('span', null, t('todoHeading')),
                            h('span', { className: 'dtl-count' }, pendingCount),
                          ),
                          h('span', { className: 'dtl-rule', 'aria-hidden': true }),
                          dragSource !== null
                            ? h(
                                'span',
                                { className: 'dtl-dropHint', 'aria-hidden': true },
                                t('moveToRootHint'),
                              )
                            : null,
                        ),
                        data.tasks.length === 0
                          ? h('p', { className: 'dtl-empty' }, t('emptyTodo'))
                          : h(TaskTree, { nodes: data.tasks, depth: 0, t: t, shared: shared }),
                      ),
                      h(
                        'section',
                        { className: showCompleted ? 'dtl-block' : 'dtl-block dtl-doneCollapsed' },
                        h(
                          'div',
                          { className: 'dtl-blockHead' },
                          h(
                            'h2',
                            { className: 'dtl-blockTitle' },
                            h('span', { className: 'dtl-blockMark', 'aria-hidden': true }),
                            h('span', null, t('completedHeading')),
                            h('span', { className: 'dtl-count' }, completedCount),
                          ),
                          h('span', { className: 'dtl-rule', 'aria-hidden': true }),
                          data.completed.length > 0
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'dtl-doneToggle',
                                  'aria-expanded': showCompleted,
                                  onClick: function () { setShowCompleted(!showCompleted) },
                                },
                                showCompleted ? t('hideCompleted') : t('showCompleted'),
                              )
                            : null,
                          data.completed.length > 0
                            ? h(
                                'button',
                                { type: 'button', className: 'dtl-clear', onClick: clearCompleted },
                                t('clearCompleted'),
                              )
                            : null,
                        ),
                        data.completed.length === 0
                          ? h('p', { className: 'dtl-empty dtl-emptyQuiet' }, t('emptyCompleted'))
                          : h(
                              'ul',
                              { role: 'list', className: 'dtl-list dtl-doneList' },
                              data.completed.map(function (entry) {
                                var meta = []
                                if (entry.path.length > 0) meta.push(entry.path.join(' / '))
                                var children = countNodes(entry.task.children)
                                if (children > 0) meta.push(childCountLabel(t, children))
                                return h(
                                  'li',
                                  // The archive rows carry their id too, so a
                                  // restore or a delete can name the exact entry.
                                  { key: entry.task.id, className: 'dtl-item', 'data-task-id': entry.task.id },
                                  h(
                                    'div',
                                    { className: 'dtl-row dtl-doneRow' },
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        className: 'dtl-check dtl-checkOn',
                                        role: 'checkbox',
                                        'aria-checked': true,
                                        'aria-label': t('restore') + ': ' + entry.task.title,
                                        title: t('restore'),
                                        onClick: function () { restore(entry.task.id) },
                                      },
                                      h('span', { className: 'dtl-checkGlyph' }, h(CheckGlyph, { size: 14 })),
                                    ),
                                    h(
                                      'div',
                                      { className: 'dtl-bodyCol' },
                                      h('span', { className: 'dtl-title dtl-doneTitle' }, entry.task.title),
                                      meta.length > 0 ? h('span', { className: 'dtl-sub' }, meta.join(' · ')) : null,
                                      h(
                                        'div',
                                        { className: 'dtl-actions' },
                                        h(
                                          'button',
                                          {
                                            type: 'button',
                                            className: 'dtl-action dtl-actionDanger',
                                            title: t('delete'),
                                            'aria-label': t('delete'),
                                            onClick: function () { removeCompleted(entry.task.id) },
                                          },
                                          h('span', { className: 'dtl-actionLabel' }, t('delete')),
                                        ),
                                      ),
                                    ),
                                  ),
                                )
                              }),
                            ),
                      ),
                    ),
                    removed === null
                      ? null
                      : h(
                          'div',
                          { key: 'undo', className: 'dtl-undo', role: 'status' },
                          h(
                            'span',
                            { className: 'dtl-undoText' },
                            removed.kind === 'bulk'
                              ? t('cleared', { n: removed.count })
                              : removed.kind === 'restore'
                                ? t('completedToast', { title: removed.title })
                              : removed.kind === 'move'
                                ? removed.targetTitle === null
                                  ? t('movedRoot', { title: removed.title })
                                  : t('moved', { title: removed.title, target: removed.targetTitle })
                                : t('deleted', { title: removed.title }),
                          ),
                          h(
                            'button',
                            { ref: undoRef, type: 'button', className: 'dtl-undoButton', onClick: undoRemove },
                            t('undo'),
                          ),
                        ),
                  ],
          ),
      // Stamped over the card for a couple of seconds when a level is reached.
      // It never takes the pointer: the list underneath stays usable.
      levelUp === null
        ? null
        : h(
            'div',
            { className: 'dtl-levelUp', 'aria-live': 'polite' },
            h('span', { className: 'dtl-sr' }, t('levelUpAria', {
              level: levelUp.level,
              rank: t(rankKey(levelUp.level)),
            })),
            h('span', { className: 'dtl-levelUpBurst', 'aria-hidden': true }),
            h('span', { className: 'dtl-levelUpText', 'aria-hidden': true }, t('levelUp')),
            h(
              'span',
              { className: 'dtl-levelUpMeta', 'aria-hidden': true },
              t('xpLevel', { level: levelUp.level }) + ' · ' + t(rankKey(levelUp.level)),
            ),
          ),
    )
  }

  // ------------------------------------------------------------------ boot --

  document.addEventListener('contextmenu', function (event) {
    var target = event.target
    if (target !== null && typeof target.closest === 'function'
        && target.closest('input, textarea, [contenteditable="true"]') !== null) return
    event.preventDefault()
    bridge.showMenu()
  })

  bridge.ready()
  ReactDOM.createRoot(document.getElementById('root')).render(h(Panel))
})()
