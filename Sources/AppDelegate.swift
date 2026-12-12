//
//  AppDelegate — menu bar presence, global hot key and app lifecycle.
//
//  The app runs as an accessory (no Dock icon): the panel is the product and
//  the menu bar item is its control surface.
//

import AppKit
import Carbon.HIToolbox

/// Pick a string for the current UI language.
func L(_ chinese: String, _ english: String) -> String {
    uiLanguageIsChinese ? chinese : english
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    static var shared: AppDelegate?

    private(set) var controller: PanelController?
    private var statusItem: NSStatusItem?
    private var statusMenu: NSMenu?
    private var hotKeyRef: EventHotKeyRef?
    private var hotKeyHandler: EventHandlerRef?
    private var replySent = false

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        AppDelegate.shared = self
        Prefs.registerDefaults()
        uiLanguageIsChinese = resolveChinese(Prefs.store.string(forKey: Prefs.language) ?? "auto")

        controller = PanelController()
        buildMainMenu()
        installStatusItem()
        installHotKey()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(screensChanged),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    /// Claim the key window once the activation click has been processed, so the
    /// composer accepts keystrokes immediately after the first click.
    func applicationDidBecomeActive(_ notification: Notification) {
        controller?.focusPanelIfVisible()
    }

    /// Hand the page's latest document to disk before exiting.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let controller = controller else { return .terminateNow }
        replySent = false
        controller.onQuitFlushed = { [weak self] in
            guard let self = self, !self.replySent else { return }
            self.replySent = true
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        controller.flushForQuit()
        return .terminateLater
    }

    @objc private func screensChanged() {
        controller?.recenterIfOffscreen()
    }

    // MARK: Menu bar

    private func installStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            let image = NSImage(systemSymbolName: "checklist", accessibilityDescription: L("待办清单", "Todo List"))
                ?? NSImage(systemSymbolName: "list.bullet.rectangle", accessibilityDescription: nil)
            image?.isTemplate = true
            button.image = image
            button.toolTip = L("待办清单 · ⌥⌘T 显示/隐藏", "Todo List · ⌥⌘T to show/hide")
        }
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        statusMenu = menu
        statusItem = item
        rebuildStatusMenu()
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        rebuildStatusMenu()
    }

    private func rebuildStatusMenu() {
        guard let menu = statusMenu, let controller = controller else { return }
        menu.removeAllItems()

        let visible = controller.isVisible
        add(
            to: menu,
            title: visible ? L("隐藏面板", "Hide panel") : L("显示面板", "Show panel"),
            action: #selector(menuToggleVisibility),
            key: "t",
            modifiers: [.command, .option]
        )
        menu.addItem(.separator())

        let pinnedItem = add(
            to: menu,
            title: L("置顶：悬浮在所有 App 之上", "Always on top"),
            action: #selector(menuTogglePin),
            key: ""
        )
        pinnedItem.state = controller.isPinned ? .on : .off

        let collapsedItem = add(
            to: menu,
            title: controller.isCollapsed ? L("展开面板", "Expand panel") : L("收起面板", "Collapse panel"),
            action: #selector(menuToggleCollapse),
            key: ""
        )
        collapsedItem.state = controller.isCollapsed ? .on : .off

        add(to: menu, title: L("回到屏幕中央", "Recenter on screen"), action: #selector(menuRecenter), key: "")

        add(to: menu, title: L("AI 拆解设置…", "AI breakdown settings…"), action: #selector(menuAISettings), key: "")

        menu.addItem(.separator())
        menu.addItem(languageItem(current: controller.languagePreference))
        menu.addItem(themeItem(current: controller.theme))
        menu.addItem(opacityItem(current: controller.currentOpacity))

        menu.addItem(.separator())
        add(to: menu, title: L("打开数据文件夹", "Open data folder"), action: #selector(menuOpenData), key: "")

        menu.addItem(.separator())
        add(to: menu, title: L("退出待办清单", "Quit Todo List"), action: #selector(menuQuit), key: "q")
    }

    @discardableResult
    private func add(
        to menu: NSMenu,
        title: String,
        action: Selector,
        key: String,
        modifiers: NSEvent.ModifierFlags = .command
    ) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        if !key.isEmpty { item.keyEquivalentModifierMask = modifiers }
        menu.addItem(item)
        return item
    }

    private func languageItem(current: String) -> NSMenuItem {
        let parent = NSMenuItem(title: L("语言", "Language"), action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        let options: [(id: String, title: String)] = [
            ("auto", L("跟随系统", "Follow system")),
            ("zh", "中文"),
            ("en", "English"),
        ]
        for option in options {
            let item = NSMenuItem(title: option.title, action: #selector(menuLanguage(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = option.id
            item.state = current == option.id ? .on : .off
            submenu.addItem(item)
        }
        parent.submenu = submenu
        return parent
    }

    private func themeItem(current: String) -> NSMenuItem {
        let parent = NSMenuItem(title: L("外观", "Appearance"), action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        let options: [(id: String, title: String)] = [
            ("auto", L("跟随系统", "Follow system")),
            ("light", L("浅色", "Light")),
            ("dark", L("深色", "Dark")),
        ]
        for option in options {
            let item = NSMenuItem(title: option.title, action: #selector(menuTheme(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = option.id
            item.state = current == option.id ? .on : .off
            submenu.addItem(item)
        }
        parent.submenu = submenu
        return parent
    }

    private func opacityItem(current: Double) -> NSMenuItem {
        let parent = NSMenuItem(title: L("不透明度", "Opacity"), action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        for value in [1.0, 0.9, 0.75, 0.6] {
            let title = "\(Int(value * 100))%"
            let item = NSMenuItem(title: title, action: #selector(menuOpacity(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = value
            item.state = abs(current - value) < 0.01 ? .on : .off
            submenu.addItem(item)
        }
        parent.submenu = submenu
        return parent
    }

    /// Build the right-click menu for the panel body.
    func makePanelMenu() -> NSMenu {
        let menu = NSMenu()
        guard let controller = controller else { return menu }

        let pinnedItem = NSMenuItem(
            title: L("置顶：悬浮在所有 App 之上", "Always on top"),
            action: #selector(menuTogglePin),
            keyEquivalent: ""
        )
        pinnedItem.target = self
        pinnedItem.state = controller.isPinned ? .on : .off
        menu.addItem(pinnedItem)

        let collapseItem = NSMenuItem(
            title: controller.isCollapsed ? L("展开面板", "Expand panel") : L("收起面板", "Collapse panel"),
            action: #selector(menuToggleCollapse),
            keyEquivalent: ""
        )
        collapseItem.target = self
        menu.addItem(collapseItem)

        let recenterItem = NSMenuItem(title: L("回到屏幕中央", "Recenter on screen"), action: #selector(menuRecenter), keyEquivalent: "")
        recenterItem.target = self
        menu.addItem(recenterItem)

        let aiSettingsItem = NSMenuItem(title: L("AI 拆解设置…", "AI breakdown settings…"), action: #selector(menuAISettings), keyEquivalent: "")
        aiSettingsItem.target = self
        menu.addItem(aiSettingsItem)

        menu.addItem(.separator())

        let hideItem = NSMenuItem(title: L("隐藏面板", "Hide panel"), action: #selector(menuToggleVisibility), keyEquivalent: "")
        hideItem.target = self
        menu.addItem(hideItem)

        let quitItem = NSMenuItem(title: L("退出待办清单", "Quit Todo List"), action: #selector(menuQuit), keyEquivalent: "")
        quitItem.target = self
        menu.addItem(quitItem)

        return menu
    }

    /// The standard Edit menu, so copy/paste/undo work inside the web view.
    private func buildMainMenu() {
        let main = NSMenu()

        let appEntry = NSMenuItem()
        main.addItem(appEntry)
        let appMenu = NSMenu()
        appMenu.addItem(
            withTitle: L("关于待办清单", "About Todo List"),
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: ""
        )
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: L("隐藏", "Hide"), action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: L("退出", "Quit"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appEntry.submenu = appMenu

        let editEntry = NSMenuItem()
        main.addItem(editEntry)
        let editMenu = NSMenu(title: L("编辑", "Edit"))
        editMenu.addItem(withTitle: L("撤销", "Undo"), action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: L("重做", "Redo"), action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: L("剪切", "Cut"), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: L("拷贝", "Copy"), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: L("粘贴", "Paste"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: L("全选", "Select All"), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editEntry.submenu = editMenu

        NSApp.mainMenu = main
    }

    // MARK: Actions

    @objc func menuToggleVisibility() {
        controller?.toggleVisibility()
        rebuildStatusMenu()
    }

    @objc func menuTogglePin() {
        controller?.togglePin()
        rebuildStatusMenu()
    }

    @objc func menuToggleCollapse() {
        controller?.toggleCollapse()
        rebuildStatusMenu()
    }

    @objc func menuRecenter() {
        controller?.recenter()
    }

    @objc func menuAISettings() {
        controller?.openAISettings()
    }

    @objc func menuLanguage(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        controller?.applyLanguage(id)
        rebuildStatusMenu()
    }

    @objc func menuTheme(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        controller?.applyTheme(id)
        rebuildStatusMenu()
    }

    @objc func menuOpacity(_ sender: NSMenuItem) {
        guard let value = sender.representedObject as? Double else { return }
        controller?.applyOpacity(value)
        rebuildStatusMenu()
    }

    @objc func menuOpenData() {
        controller?.openDataFolder()
    }

    @objc func menuQuit() {
        NSApp.terminate(nil)
    }

    // MARK: Global hot key

    /// ⌥⌘T toggles the panel from any app, without accessibility permission.
    private func installHotKey() {
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let callback: EventHandlerUPP = { _, event, _ -> OSStatus in
            var identifier = EventHotKeyID()
            let status = GetEventParameter(
                event,
                EventParamName(kEventParamDirectObject),
                EventParamType(typeEventHotKeyID),
                nil,
                MemoryLayout<EventHotKeyID>.size,
                nil,
                &identifier
            )
            if status == noErr && identifier.signature == hotKeySignature {
                DispatchQueue.main.async {
                    AppDelegate.shared?.controller?.toggleVisibility()
                    AppDelegate.shared?.rebuildStatusMenu()
                }
            }
            return noErr
        }
        InstallEventHandler(GetApplicationEventTarget(), callback, 1, &eventType, nil, &hotKeyHandler)

        let identifier = EventHotKeyID(signature: hotKeySignature, id: hotKeyIdentifier)
        RegisterEventHotKey(
            UInt32(kVK_ANSI_T),
            UInt32(cmdKey | optionKey),
            identifier,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }
}
