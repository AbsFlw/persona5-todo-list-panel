//
//  Todo List — a standalone floating todo panel for macOS.
//
//  The panel is a borderless, transparent NSPanel whose content is a WKWebView
//  running the Harness plugin's UI unchanged. The native side contributes what
//  the plugin used to get from the Harness shell: window placement, an
//  always-on-top level, durable storage, and a menu bar presence.
//
//  Build: see build.sh. Requires macOS 12+.
//

import AppKit
import Carbon.HIToolbox
import WebKit

// MARK: - Constants

/// Pixels the page reserves around the card for its hard offset shadows.
let shadowPad: CGFloat = 14
/// Fallback panel size until the page reports its measured card size.
let defaultPanelSize = NSSize(width: 384 + shadowPad, height: 620)
/// Carbon signature identifying this app's global hot key ('TDLS').
let hotKeySignature: OSType = 0x54444C53
let hotKeyIdentifier: UInt32 = 1

// MARK: - Preferences

/// Small, non-document state kept in UserDefaults.
enum Prefs {
    static let pinned = "pinned"
    static let theme = "theme"
    static let language = "language"
    static let opacity = "opacity"
    static let frameX = "frameX"
    static let frameY = "frameY"
    static let frameW = "frameW"
    static let frameH = "frameH"
    static let panelVisible = "panelVisible"

    static var store: UserDefaults { UserDefaults.standard }

    /// Register the defaults a fresh install should start from.
    static func registerDefaults() {
        store.register(defaults: [
            pinned: true,
            theme: "auto",
            language: "auto",
            opacity: 1.0,
            panelVisible: true,
        ])
    }
}

// MARK: - Language

/// Resolve whether the UI should speak Chinese. An explicit preference wins;
/// otherwise a Chinese preferred language plus a Chinese-region locale decides,
/// which covers systems whose first language is an English variant.
func resolveChinese(_ preference: String) -> Bool {
    switch preference {
    case "zh": return true
    case "en": return false
    default:
        let languages = Locale.preferredLanguages
        if let first = languages.first, first.hasPrefix("zh") { return true }
        let region = (Locale.current as NSLocale).object(forKey: NSLocale.Key.countryCode) as? String ?? ""
        let chineseRegions: Set<String> = ["CN", "HK", "TW", "MO", "SG"]
        return chineseRegions.contains(region) && languages.contains { $0.hasPrefix("zh") }
    }
}

/// Whether native menus currently render in Chinese; refreshed on every change.
var uiLanguageIsChinese = true

// MARK: - Panel

/// Bring the accessory app forward so the panel can accept keyboard input.
/// The click that reaches a floating panel arrives while another app is in
/// front, and without this the composer would focus but never receive keys.
func activateApp() {
    if NSApp.isActive { return }
    if #available(macOS 14.0, *) {
        NSApp.activate()
    } else {
        NSApp.activate(ignoringOtherApps: true)
    }
    // The cooperative API can decline; this one is explicit.
    NSRunningApplication.current.activate(options: [.activateIgnoringOtherApps])
}

/// A borderless panel that can still become key, so the task fields accept text.
final class TodoPanel: NSPanel {
    /// Called after an activation click, so the controller can finish focusing
    /// the page once the window is key.
    var onActivationClick: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    /// A floating todo list is clicked while another app is in front. Take
    /// activation (and key status) before dispatching, so the click both lands
    /// on the control under the pointer and the panel keeps accepting keys.
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown || event.type == .rightMouseDown {
            activateApp()
            // Activation completes asynchronously, so the key window is claimed
            // again on the next turn of the run loop (and on didBecomeActive).
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isVisible else { return }
                self.makeKey()
                self.onActivationClick?()
            }
        }
        super.sendEvent(event)
    }

}

/// The page is the panel's whole surface, so its view must take the very first
/// click: clicking an inactive floating panel focuses the field under the
/// pointer instead of only bringing the app forward.
final class PanelWebView: WKWebView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

// MARK: - Controller

/// Owns the panel, the web view, persistence and the always-on-top state.
final class PanelController: NSObject, WKScriptMessageHandler, NSWindowDelegate {
    private(set) var panel: TodoPanel!
    private var webView: WKWebView!
    private var isReady = false
    private var dragAnchor: NSPoint?
    private var dragOrigin: NSPoint?

    /// Set while a quit is waiting for the page to hand over its document.
    var onQuitFlushed: (() -> Void)?

    // MARK: Lifecycle

    override init() {
        super.init()

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let controller = WKUserContentController()
        controller.add(self, name: "todo")
        configuration.userContentController = controller

        let frame = NSRect(origin: .zero, size: defaultPanelSize)
        panel = TodoPanel(
            contentRect: frame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )

        webView = PanelWebView(frame: frame, configuration: configuration)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = .clear
        }
        webView.allowsBackForwardNavigationGestures = false
        webView.navigationDelegate = self

        panel.contentView = webView
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovableByWindowBackground = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .utilityWindow
        panel.delegate = self
        panel.level = .floating
        panel.onActivationClick = { [weak self] in
            self?.claimFirstResponder()
        }

        seedDocumentIfNeeded()

        applyTheme(Prefs.store.string(forKey: Prefs.theme) ?? "auto")
        applyPin(Prefs.store.bool(forKey: Prefs.pinned))
        applyOpacity(Prefs.store.double(forKey: Prefs.opacity))

        restoreFrame()
        if let document = readDocument() as? [String: Any], let collapsed = document["collapsed"] as? Bool {
            noteCollapsed(collapsed)
        }

        if let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web") {
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        } else {
            NSLog("[todo-list] web assets missing from the app bundle")
        }
    }

    // MARK: Visibility

    var isVisible: Bool { panel.isVisible }

    /// Show and focus the panel, bringing it above every other app.
    func show() {
        // ⌘H hides the whole accessory app, which would otherwise leave the
        // panel ordered out with no window to bring back.
        if NSApp.isHidden { NSApp.unhide(nil) }
        activateApp()
        panel.orderFrontRegardless()
        panel.makeKey()
        Prefs.store.set(true, forKey: Prefs.panelVisible)
    }

    /// Hide the panel without terminating; the menu bar item brings it back.
    func hide() {
        Prefs.store.set(false, forKey: Prefs.panelVisible)
        panel.orderOut(nil)
    }

    /// Make the panel key again after the app comes forward, and put the caret
    /// in the composer so a click on the panel is enough to start typing.
    func focusPanelIfVisible() {
        guard isVisible else { return }
        panel.makeKey()
    }

    /// The web view must be the window's first responder, or key events stop at
    /// the window instead of reaching the focused field inside the page.
    func claimFirstResponder() {
        if panel.firstResponder !== webView {
            panel.makeFirstResponder(webView)
        }
    }

    func toggleVisibility() {
        if panel.isVisible {
            hide()
        } else {
            show()
        }
    }

    /// Show the panel once the page is ready. A launch is always an explicit
    /// request for the panel, so a previous session's hidden state is ignored:
    /// otherwise a menu-bar-only app could restart invisible with no way in.
    func presentAfterLoad() {
        guard !panel.isVisible else { return }
        Prefs.store.set(true, forKey: Prefs.panelVisible)
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.16
            panel.animator().alphaValue = currentOpacity
        }
    }

    // MARK: Always on top

    /// Float above every app, or behave like an ordinary window.
    func applyPin(_ pinned: Bool) {
        Prefs.store.set(pinned, forKey: Prefs.pinned)
        panel.isFloatingPanel = pinned
        panel.level = pinned ? .floating : .normal
        // join all spaces + full-screen auxiliary is what makes a panel follow
        // the user across desktops and sit above a full-screen app.
        panel.collectionBehavior = pinned
            ? [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            : [.fullScreenAuxiliary]
        if pinned && panel.isVisible {
            panel.orderFrontRegardless()
        }
        pushConfig()
    }

    var isPinned: Bool { Prefs.store.bool(forKey: Prefs.pinned) }

    func togglePin() {
        applyPin(!isPinned)
    }

    // MARK: Appearance

    func applyTheme(_ mode: String) {
        Prefs.store.set(mode, forKey: Prefs.theme)
        switch mode {
        case "light":
            NSApp.appearance = NSAppearance(named: .aqua)
        case "dark":
            NSApp.appearance = NSAppearance(named: .darkAqua)
        default:
            NSApp.appearance = nil
        }
        pushConfig()
    }

    var theme: String { Prefs.store.string(forKey: Prefs.theme) ?? "auto" }

    /// Switch the panel and the native menus between Chinese, English or the
    /// system-derived default.
    func applyLanguage(_ preference: String) {
        Prefs.store.set(preference, forKey: Prefs.language)
        uiLanguageIsChinese = resolveChinese(preference)
        pushConfig()
    }

    var languagePreference: String { Prefs.store.string(forKey: Prefs.language) ?? "auto" }

    func applyOpacity(_ value: Double) {
        let clamped = min(1.0, max(0.4, value))
        Prefs.store.set(clamped, forKey: Prefs.opacity)
        panel.alphaValue = clamped
    }

    var currentOpacity: Double {
        let value = Prefs.store.double(forKey: Prefs.opacity)
        return value <= 0 ? 1 : value
    }

    // MARK: Placement

    /// Restore the saved frame, or park the panel top-right like the plugin.
    private func restoreFrame() {
        let store = Prefs.store
        let hasFrame = store.object(forKey: Prefs.frameX) != nil
        let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        if hasFrame {
            let frame = NSRect(
                x: store.double(forKey: Prefs.frameX),
                y: store.double(forKey: Prefs.frameY),
                width: max(140, store.double(forKey: Prefs.frameW)),
                // The folded badge is 60pt of card + 14pt of shadow padding, so a
                // larger floor would grow the window on every launch and, because
                // growth keeps the top edge, walk the panel up the screen 6pt at a
                // time. Keep the floor at or below the folded height.
                height: max(70, store.double(forKey: Prefs.frameH))
            )
            // Only restore a frame that still lands on a connected display.
            if NSScreen.screens.contains(where: { $0.visibleFrame.intersects(frame) }) {
                panel.setFrame(frame, display: false)
                return
            }
        }
        let width = defaultPanelSize.width
        let height = defaultPanelSize.height
        panel.setFrame(
            NSRect(
                x: visible.maxX - width - 20,
                y: visible.maxY - height - 40,
                width: width,
                height: height
            ),
            display: false
        )
    }

    /// Center horizontally, a little below the top of the active screen.
    func recenter() {
        guard let screen = panel.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        let size = panel.frame.size
        let frame = NSRect(
            x: visible.midX - size.width / 2,
            y: visible.maxY - size.height - 60,
            width: size.width,
            height: size.height
        )
        panel.setFrame(frame, display: true, animate: true)
        saveFrame()
    }

    /// Resize for a measured card, keeping the top-left corner in place and the
    /// whole panel on screen.
    func applyContentSize(width: CGFloat, height: CGFloat) {
        guard isReady else { return }
        let target = NSSize(
            width: max(120, ceil(width)),
            height: max(70, ceil(height))
        )
        let current = panel.frame
        if abs(current.width - target.width) < 1 && abs(current.height - target.height) < 1 { return }

        let screen = panel.screen ?? NSScreen.main
        let visible = screen?.visibleFrame ?? current
        var size = target
        size.width = min(size.width, max(140, visible.width))
        size.height = min(size.height, max(90, visible.height))

        var origin = NSPoint(x: current.minX, y: current.maxY - size.height)
        // Growth pushes the panel up rather than off the bottom of the screen.
        if origin.y < visible.minY { origin.y = visible.minY }
        if origin.y + size.height > visible.maxY { origin.y = visible.maxY - size.height }
        if origin.x + size.width > visible.maxX { origin.x = visible.maxX - size.width }
        if origin.x < visible.minX { origin.x = visible.minX }

        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        saveFrame()
    }

    private func saveFrame() {
        let frame = panel.frame
        let store = Prefs.store
        store.set(Double(frame.origin.x), forKey: Prefs.frameX)
        store.set(Double(frame.origin.y), forKey: Prefs.frameY)
        store.set(Double(frame.size.width), forKey: Prefs.frameW)
        store.set(Double(frame.size.height), forKey: Prefs.frameH)
    }

    /// Keep at least a corner of the panel reachable after a drag.
    private func clampIntoScreen() {
        guard let screen = panel.screen ?? NSScreen.main else { return }
        let visible = screen.visibleFrame
        var frame = panel.frame
        let minVisible: CGFloat = 90
        if frame.maxX < visible.minX + minVisible { frame.origin.x = visible.minX - frame.width + minVisible }
        if frame.minX > visible.maxX - minVisible { frame.origin.x = visible.maxX - minVisible }
        if frame.maxY < visible.minY + minVisible { frame.origin.y = visible.minY - frame.height + minVisible }
        if frame.minY > visible.maxY - minVisible { frame.origin.y = visible.maxY - minVisible }
        if frame.origin != panel.frame.origin {
            panel.setFrameOrigin(frame.origin)
        }
    }

    // MARK: Dragging

    /// Anchor the drag against the page's screen-space pointer coordinates.
    func beginDrag(x: CGFloat, y: CGFloat) {
        dragAnchor = NSPoint(x: x, y: y)
        dragOrigin = panel.frame.origin
    }

    func moveDrag(x: CGFloat, y: CGFloat) {
        guard let anchor = dragAnchor, let origin = dragOrigin else { return }
        // The page's y grows downward; AppKit's window origin grows upward.
        let dx = x - anchor.x
        let dy = y - anchor.y
        panel.setFrameOrigin(NSPoint(x: origin.x + dx, y: origin.y - dy))
    }

    func endDrag() {
        dragAnchor = nil
        dragOrigin = nil
        clampIntoScreen()
        saveFrame()
    }

    // MARK: Storage

    private var supportDirectory: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("TodoList", isDirectory: true)
    }

    var documentURL: URL {
        supportDirectory.appendingPathComponent("state.json")
    }

    /// Import the Harness plugin's document once, so the panel opens with the
    /// tasks the user already had inside the harness.
    private func seedDocumentIfNeeded() {
        let fileManager = FileManager.default
        guard !fileManager.fileExists(atPath: documentURL.path) else { return }
        let home = ProcessInfo.processInfo.environment["DSH_HOME"]
            ?? (NSHomeDirectory() + "/.dsh")
        let pluginState = URL(fileURLWithPath: home)
            .appendingPathComponent("plugins/todo-list/state.json")
        guard fileManager.fileExists(atPath: pluginState.path) else { return }
        do {
            try fileManager.createDirectory(at: supportDirectory, withIntermediateDirectories: true)
            try fileManager.copyItem(at: pluginState, to: documentURL)
            NSLog("[todo-list] imported tasks from the Harness plugin state")
        } catch {
            NSLog("[todo-list] could not import plugin state: \(error)")
        }
    }

    /// The stored document, or NSNull when there is none yet.
    func readDocument() -> Any {
        guard let data = try? Data(contentsOf: documentURL),
              let object = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        else { return NSNull() }
        return object
    }

    /// Write the document if it has a usable shape. Returns whether it stuck.
    @discardableResult
    func writeDocument(_ value: Any) -> Bool {
        guard let dictionary = value as? [String: Any],
              dictionary["tasks"] is [Any],
              dictionary["completed"] is [Any]
        else { return false }
        do {
            try FileManager.default.createDirectory(at: supportDirectory, withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: dictionary, options: [.sortedKeys])
            try data.write(to: documentURL, options: [.atomic])
            if let collapsed = dictionary["collapsed"] as? Bool { noteCollapsed(collapsed) }
            return true
        } catch {
            NSLog("[todo-list] write failed: \(error)")
            return false
        }
    }

    /// Write a document handed over as JSON text during shutdown.
    func writeDocumentText(_ text: String) {
        guard let data = text.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data)
        else { return }
        writeDocument(object)
    }

    // MARK: Native -> page

    private func evaluate(_ script: String, completion: ((Any?) -> Void)? = nil) {
        webView.evaluateJavaScript(script) { result, error in
            if let error = error {
                NSLog("[todo-list] evaluate failed: \(error.localizedDescription)")
            }
            completion?(result)
        }
    }

    /// Push appearance, pin state and language to the page.
    func pushConfig() {
        guard isReady else { return }
        let language = uiLanguageIsChinese ? "zh" : "en"
        let config: [String: Any] = [
            "theme": theme,
            "pinned": isPinned,
            "lang": language,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: config),
              let json = String(data: data, encoding: .utf8)
        else { return }
        evaluate("window.__todo && window.__todo.apply(\(json))")
    }

    /// Push the stored document to the page.
    func pushDocument() {
        guard isReady else { return }
        let value = readDocument()
        let json: String
        if let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
           let text = String(data: data, encoding: .utf8) {
            json = text
        } else {
            json = "null"
        }
        evaluate("window.__todo && window.__todo._deliverState(\(json))")
    }

    /// Ask the page to hand over its document synchronously, for shutdown.
    func flushForQuit() {
        let script = "window.__todo && window.__todo.commands ? window.__todo.commands.snapshot() : ''"
        var replied = false
        let reply = { [weak self] in
            guard !replied else { return }
            replied = true
            self?.saveFrame()
            self?.onQuitFlushed?()
        }
        evaluate(script) { [weak self] result in
            if let text = result as? String, !text.isEmpty {
                self?.writeDocumentText(text)
            }
            reply()
        }
        // Never let a stalled web view block quitting.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { reply() }
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let type = body["type"] as? String
        else { return }

        switch type {
        case "ready":
            isReady = true
            pushConfig()
            pushDocument()
        case "load":
            pushDocument()
        case "save":
            guard let state = body["state"] else { return }
            if !writeDocument(state) {
                evaluate("window.__todo && window.__todo._deliverSaveError()")
            }
        case "resize":
            guard let width = body["width"] as? Double, let height = body["height"] as? Double else { return }
            applyContentSize(width: CGFloat(width), height: CGFloat(height))
        case "dragBegin":
            beginDrag(x: CGFloat(body["x"] as? Double ?? 0), y: CGFloat(body["y"] as? Double ?? 0))
        case "dragMove":
            moveDrag(x: CGFloat(body["x"] as? Double ?? 0), y: CGFloat(body["y"] as? Double ?? 0))
        case "dragEnd":
            endDrag()
        case "togglePin":
            togglePin()
        case "recenter":
            recenter()
        case "collapsed":
            guard let value = body["value"] as? Bool else { return }
            noteCollapsed(value)
        case "showMenu":
            showContextMenu()
        case "focus":
            show()
        default:
            break
        }
    }

    // MARK: NSWindowDelegate

    func windowDidMove(_ notification: Notification) {
        // Only persist settled positions; drags save on release.
        if dragAnchor == nil { saveFrame() }
    }

    // MARK: Collapsed state

    /// Whether the page currently shows the folded chip; mirrors the document.
    private(set) var isCollapsed = false

    private func noteCollapsed(_ value: Bool) {
        if isCollapsed != value { isCollapsed = value }
    }

    /// Fold or unfold the panel. The page owns this state; this only asks it.
    func toggleCollapse() {
        evaluate("window.__todo && window.__todo.commands && window.__todo.commands.toggleCollapse()")
    }

    // MARK: Context menu

    /// A right-click menu for the panel itself, so the floating card carries the
    /// window controls without a title bar.
    func showContextMenu() {
        guard let delegate = AppDelegate.shared else { return }
        delegate.makePanelMenu().popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
    }

    // MARK: Utility

    /// Reveal the JSON document in Finder.
    func openDataFolder() {
        try? FileManager.default.createDirectory(at: supportDirectory, withIntermediateDirectories: true)
        NSWorkspace.shared.open(supportDirectory)
    }

    /// Pull the panel back on screen after a display is added or removed.
    func recenterIfOffscreen() {
        let screens = NSScreen.screens
        if screens.isEmpty { return }
        let frame = panel.frame
        if screens.contains(where: { $0.visibleFrame.intersects(frame) }) { return }
        recenter()
    }
}

// MARK: - Navigation

extension PanelController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isReady = true
        pushConfig()
        presentAfterLoad()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        NSLog("[todo-list] page failed to load: \(error)")
    }
}
