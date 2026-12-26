import AppKit
import Foundation

struct AgentStatus: Decodable {
    var state: String?
    var message: String?
    var uploading: Int?
    var downloading: Int?
    var conflicts: Int?
    var last_sync_at: Int64?
    var last_error: String?
    var paused: Bool?
    var folder: String?
    var server: String?
    var device_name: String?
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let home = FileManager.default.homeDirectoryForCurrentUser
    private var configDir: URL {
        if let override = ProcessInfo.processInfo.environment["INK_AGENT_DIR"], !override.isEmpty {
            return URL(fileURLWithPath: override)
        }
        return home.appendingPathComponent(".config/ink-agent")
    }
    private var statusURL: URL { configDir.appendingPathComponent("status.json") }
    private var controlURL: URL { configDir.appendingPathComponent("control") }
    private var configURL: URL { configDir.appendingPathComponent("config.json") }
    private let launchAgentLabel = "com.autumnsgrove.inkysync"

    private var statusItem: NSStatusItem!
    private var headerItem: NSMenuItem!
    private var detailItem: NSMenuItem!
    private var errorItem: NSMenuItem!
    private var pauseItem: NSMenuItem!
    private var conflictItem: NSMenuItem!
    private var loginItem: NSMenuItem!

    private var agentProcess: Process?
    private var shouldRun = true
    private var status: AgentStatus?
    private var timer: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        buildMenu()
        startAgent()
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            self?.refresh()
        }
        RunLoop.main.add(timer!, forMode: .common)
    }

    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        stopAgent()
    }

    private func buildMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.imagePosition = .imageLeading
            button.image = image(for: "arrow.triangle.2.circlepath")
            button.title = "Starting"
        }
        let menu = NSMenu()

        headerItem = NSMenuItem(title: "Inky Letters: Starting", action: nil, keyEquivalent: "")
        headerItem.isEnabled = false
        menu.addItem(headerItem)

        detailItem = NSMenuItem(title: "Last sync: never", action: nil, keyEquivalent: "")
        detailItem.isEnabled = false
        menu.addItem(detailItem)

        errorItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
        errorItem.isEnabled = false
        errorItem.isHidden = true
        menu.addItem(errorItem)
        menu.addItem(.separator())

        let syncItem = NSMenuItem(title: "Sync now", action: #selector(syncNow), keyEquivalent: "s")
        syncItem.target = self
        menu.addItem(syncItem)

        let openItem = NSMenuItem(title: "Open folder", action: #selector(openFolder), keyEquivalent: "o")
        openItem.target = self
        menu.addItem(openItem)

        pauseItem = NSMenuItem(title: "Pause", action: #selector(togglePause), keyEquivalent: "p")
        pauseItem.target = self
        menu.addItem(pauseItem)

        conflictItem = NSMenuItem(title: "Dismiss conflict notice", action: #selector(dismissConflicts), keyEquivalent: "")
        conflictItem.target = self
        conflictItem.isHidden = true
        menu.addItem(conflictItem)

        loginItem = NSMenuItem(title: "Start at login", action: #selector(toggleLogin), keyEquivalent: "")
        loginItem.target = self
        menu.addItem(loginItem)
        updateLoginState()

        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "Quit InkySync", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        statusItem.menu = menu
    }

    private func agentExecutableURL() -> URL? {
        guard let exe = Bundle.main.executableURL else { return nil }
        let sibling = exe.deletingLastPathComponent().appendingPathComponent("inkagent")
        if FileManager.default.isExecutableFile(atPath: sibling.path) {
            return sibling
        }
        // Development fallback: run the built binary from the repo's bin directory.
        let repo = home.appendingPathComponent("Documents/Projects/ink/bin/inkagent")
        if FileManager.default.isExecutableFile(atPath: repo.path) {
            return repo
        }
        return nil
    }

    private func startAgent() {
        guard let exe = agentExecutableURL() else {
            showError("inkagent binary is missing from the app bundle")
            return
        }
        let process = Process()
        process.executableURL = exe
        process.arguments = ["-config", configURL.path]
        let logURL = configDir.appendingPathComponent("agent.log")
        try? FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
        }
        if let handle = try? FileHandle(forWritingTo: logURL) {
            _ = try? handle.seekToEnd()
            process.standardOutput = handle
            process.standardError = handle
        }
        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.shouldRun else { return }
                self.agentProcess = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                    if self.shouldRun { self.startAgent() }
                }
            }
        }
        do {
            try process.run()
            agentProcess = process
        } catch {
            showError("Could not start inkagent: \(error.localizedDescription)")
        }
    }

    private func stopAgent() {
        sendControl("quit")
        if let process = agentProcess, process.isRunning {
            let deadline = Date().addingTimeInterval(0.4)
            while process.isRunning && Date() < deadline {
                RunLoop.current.run(until: Date().addingTimeInterval(0.05))
            }
            if process.isRunning {
                process.terminate()
            }
        }
        agentProcess = nil
    }

    private func sendControl(_ command: String) {
        try? FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
        try? (command + "\n").write(to: controlURL, atomically: true, encoding: .utf8)
    }

    private func refresh() {
        if let data = try? Data(contentsOf: statusURL), let decoded = try? JSONDecoder().decode(AgentStatus.self, from: data) {
            status = decoded
        } else if status == nil {
            status = nil
        }
        renderStatus()
    }

    private func image(for symbol: String) -> NSImage? {
        let config = NSImage.SymbolConfiguration(pointSize: 13, weight: .regular)
        let img = NSImage(systemSymbolName: symbol, accessibilityDescription: "Inky Sync")
        img?.isTemplate = true
        return img?.withSymbolConfiguration(config)
    }

    private func renderStatus() {
        guard statusItem != nil else { return }
        let st = status
        let conflicts = st?.conflicts ?? 0
        let paused = st?.paused ?? false
        let state = st?.state ?? "starting"
        let uploading = st?.uploading ?? 0
        let downloading = st?.downloading ?? 0

        var title = "Starting"
        var header = "Inky Letters: Starting"
        var symbol = "arrow.triangle.2.circlepath"

        if paused {
            title = "Paused"
            header = "Inky Letters: Paused"
            symbol = "pause.circle"
        } else if conflicts > 0 && state == "synced" {
            title = "\(conflicts) conflict\(conflicts == 1 ? "" : "s")"
            header = "Inky Letters: Synced with \(title)"
            symbol = "exclamationmark.triangle"
        } else {
            switch state {
            case "synced":
                title = "Synced"
                header = "Inky Letters: Synced"
                symbol = "checkmark.circle"
            case "uploading":
                title = "Uploading \(uploading)"
                header = "Inky Letters: Uploading \(uploading) file\(uploading == 1 ? "" : "s")"
                symbol = "arrow.up.circle"
            case "downloading":
                title = "Downloading \(downloading)"
                header = "Inky Letters: Downloading \(downloading) change\(downloading == 1 ? "" : "s")"
                symbol = "arrow.down.circle"
            case "error":
                title = "Retrying"
                header = "Inky Letters: Retrying"
                symbol = "exclamationmark.triangle"
            case "paused":
                title = "Paused"
                header = "Inky Letters: Paused"
                symbol = "pause.circle"
            default:
                title = "Syncing"
                header = "Inky Letters: Syncing"
                symbol = "arrow.triangle.2.circlepath"
            }
        }

        if let button = statusItem.button {
            button.image = image(for: symbol)
            button.title = " " + title
        }
        headerItem?.title = header
        detailItem?.title = detailLine(for: st)
        if let err = st?.last_error, !err.isEmpty {
            errorItem?.title = "Last error: \(err)"
            errorItem?.isHidden = false
        } else {
            errorItem?.isHidden = true
        }
        pauseItem?.title = paused ? "Resume" : "Pause"
        conflictItem?.isHidden = conflicts == 0
        conflictItem?.title = "Dismiss conflict notice (\(conflicts))"
    }

    private func detailLine(for st: AgentStatus?) -> String {
        guard let st else { return "Last sync: never" }
        if let ms = st.last_sync_at, ms > 0 {
            let date = Date(timeIntervalSince1970: Double(ms) / 1000)
            return "Last sync: \(relative(date))"
        }
        return "Last sync: never"
    }

    private func relative(_ date: Date) -> String {
        let seconds = max(0, Int(Date().timeIntervalSince(date)))
        if seconds < 5 { return "just now" }
        if seconds < 60 { return "\(seconds)s ago" }
        let minutes = seconds / 60
        if minutes < 60 { return "\(minutes)m ago" }
        let hours = minutes / 60
        if hours < 24 { return "\(hours)h ago" }
        let formatter = DateFormatter()
        formatter.dateStyle = .short
        formatter.timeStyle = .short
        return formatter.string(from: date)
    }

    private func showError(_ message: String) {
        DispatchQueue.main.async {
            self.errorItem?.title = message
            self.errorItem?.isHidden = false
        }
    }

    private func mirrorFolder() -> URL {
        if let folder = status?.folder, !folder.isEmpty {
            return URL(fileURLWithPath: folder)
        }
        if let data = try? Data(contentsOf: configURL),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let folder = obj["folder"] as? String, !folder.isEmpty {
            return URL(fileURLWithPath: folder)
        }
        return home.appendingPathComponent("InkVault")
    }

    @objc private func syncNow() {
        sendControl("sync")
        renderStatus()
    }

    @objc private func openFolder() {
        let folder = mirrorFolder()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        NSWorkspace.shared.open(folder)
    }

    @objc private func togglePause() {
        let paused = status?.paused ?? false
        sendControl(paused ? "resume" : "pause")
        status?.paused = !paused
        renderStatus()
    }

    @objc private func dismissConflicts() {
        sendControl("clear-conflicts")
        status?.conflicts = 0
        renderStatus()
    }

    private var launchAgentURL: URL {
        home.appendingPathComponent("Library/LaunchAgents/\(launchAgentLabel).plist")
    }

    private func updateLoginState() {
        let installed = FileManager.default.fileExists(atPath: launchAgentURL.path)
        loginItem?.state = installed ? .on : .off
    }

    @objc private func toggleLogin() {
        let installed = FileManager.default.fileExists(atPath: launchAgentURL.path)
        if installed {
            try? FileManager.default.removeItem(at: launchAgentURL)
        } else {
            let appPath = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/InkySync").path
            let plist: [String: Any] = [
                "Label": launchAgentLabel,
                "ProgramArguments": [appPath],
                "RunAtLoad": true,
                "KeepAlive": false,
                "ProcessType": "Interactive",
                "LimitLoadToSessionType": "Aqua",
            ]
            do {
                try FileManager.default.createDirectory(
                    at: launchAgentURL.deletingLastPathComponent(),
                    withIntermediateDirectories: true
                )
                let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
                try data.write(to: launchAgentURL, options: .atomic)
            } catch {
                showError("Could not update login item: \(error.localizedDescription)")
            }
        }
        updateLoginState()
    }

    @objc private func quitApp() {
        shouldRun = false
        stopAgent()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
