//
//  Entry point: a menu-bar (accessory) app with no Dock icon.
//

import AppKit

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.accessory)
application.run()
