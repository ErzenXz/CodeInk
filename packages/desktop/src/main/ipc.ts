import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"
import { basename, join } from "node:path"
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, systemPreferences } from "electron"
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron"
import type { DesktopMenuAction } from "@codeink/app/desktop-menu"
import { parseDesktopNativeBundle, type DesktopNativeBundle } from "@codeink/app/i18n/desktop-native"

import type { FatalRendererError, ServerReadyData, TitlebarTheme } from "../preload/types"
import { t } from "../shared/i18n"
import { runDesktopMenuAction } from "./desktop-menu-actions"
import { setForceFocus } from "./debug"
import { assertAttachmentBudget, createPickedFileAuthorizations } from "./attachment-picker"
import { getStore, removeStoreFileIfEmpty } from "./store"
import {
  getPinchZoomEnabled,
  getWindowID,
  openExternalURL,
  openLocalFileURL,
  setPinchZoomEnabled,
  setTitlebar,
  updateTitlebar,
} from "./windows"
import type { UpdaterController } from "./updater-controller"
import { createUpdaterSubscriptions } from "./updater-subscriptions"
import { createDesktopDraftStore } from "./draft-store"
import { nativeT } from "./native-translations"
import {
  addInstalledUserMcpServer,
  checkInstalledAgentUpdates,
  installInstalledUserSkill,
  listAgentRules,
  handoffPrompt,
  setAgentRules,
  listInstalledAgentExtensions,
  listInstalledAgents,
  readInstalledAgentInstructions,
  readInstalledAgentUsage,
  removeInstalledAgentExtension,
  saveInstalledAgent,
  setInstalledAgentExtensionEnabled,
  updateCodingAgent,
  writeInstalledAgentInstructions,
} from "./server"
import { agentSchema } from "./agent-store"
import { ensureDefaultProject } from "./onboarding"
import {
  createGitCheckpoint,
  listGitCheckpoints,
  quickGitCommit,
  readGitDiff,
  restoreGitCheckpoint,
  verifyProject,
} from "./git-tools"
import { setUsageMonitoringEnabled, usageMonitoringEnabled } from "./usage-monitoring"

const pickerFilters = (ext?: string[]) => {
  if (!ext || ext.length === 0) return undefined
  return [{ name: nativeT("desktop.dialog.files"), extensions: ext }]
}

const pickedFiles = createPickedFileAuthorizations()

type Deps = {
  killSidecar: () => Promise<void> | void
  relaunch: () => void
  awaitInitialization: () => Promise<ServerReadyData>
  consumeInitialDeepLinks: () => Promise<string[]> | string[]
  getDefaultServerUrl: () => Promise<string | null> | string | null
  setDefaultServerUrl: (url: string | null) => Promise<void> | void
  isFirstLaunchOnboardingPending: () => Promise<boolean> | boolean
  finishFirstLaunchOnboarding: (createDefaultProject: boolean) => Promise<string | null> | string | null
  isOldLayoutEligible: () => Promise<boolean> | boolean
  getDisplayBackend: () => Promise<string | null>
  setDisplayBackend: (backend: string | null) => Promise<void> | void
  checkAppExists: (appName: string) => Promise<boolean> | boolean
  resolveAppPath: (appName: string) => Promise<string | null>
  updater: UpdaterController
  showUpdater: () => Promise<void> | void
  setBackgroundColor: (color: string) => void
  exportDebugLogs: () => Promise<string>
  recordFatalRendererError: (error: FatalRendererError) => Promise<void> | void
  setNativeTranslations: (bundle: DesktopNativeBundle) => void
}

export function registerIpcHandlers(deps: Deps) {
  const drafts = createDesktopDraftStore(join(app.getPath("userData"), "drafts.sqlite"))
  const updaterSubscriptions = createUpdaterSubscriptions()
  app.once("will-quit", updaterSubscriptions.clear)
  app.on("before-quit", () => drafts.flush())
  app.once("will-quit", () => drafts.close())
  app.on("browser-window-created", (_event, win) => win.on("session-end", () => drafts.flush()))

  ipcMain.handle("agents-list", () => listInstalledAgents())
  ipcMain.handle("handoff-prompt", (_, sessionID: unknown) => {
    if (typeof sessionID !== "string" || !/^ses_[a-f0-9]{32}$/.test(sessionID)) throw new TypeError(t("unknownSession"))
    return handoffPrompt(sessionID)
  })
  ipcMain.handle("agents-save", (_, agent: unknown) => saveInstalledAgent(agentSchema.parse(agent)))
  ipcMain.handle("agents-extensions", (_, refresh: unknown) => listInstalledAgentExtensions(refresh === true))
  ipcMain.handle("agents-extension-toggle", (_, input: unknown) =>
    setInstalledAgentExtensionEnabled(extensionToggle(input)),
  )
  ipcMain.handle("agents-extension-remove", (_, input: unknown) =>
    removeInstalledAgentExtension(extensionRemove(input)),
  )
  ipcMain.handle("agents-rules", () => listAgentRules())
  ipcMain.handle("agents-rules-set", (_, agentID: unknown, rules: unknown) => {
    const value = rules !== null && typeof rules === "object" ? (rules as Record<string, unknown>) : {}
    const access = (["ask", "edits", "auto", "plan", "full"] as const).find((item) => item === value.access)
    if (typeof agentID !== "string" || !access || typeof value.fast !== "boolean")
      throw new TypeError("Invalid agent rules")
    return setAgentRules(agentID, { access, fast: value.fast })
  })
  ipcMain.handle("agents-usage", (_, refresh: unknown) => readInstalledAgentUsage(refresh === true))
  ipcMain.handle("agents-usage-enabled", () => usageMonitoringEnabled())
  ipcMain.handle("agents-usage-enable", (_, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new TypeError("Invalid usage preference")
    const next = setUsageMonitoringEnabled(enabled)
    BrowserWindow.getAllWindows().forEach((window) => window.webContents.send("agents-usage-changed", next))
    return next
  })
  ipcMain.handle("agents-instructions", () => readInstalledAgentInstructions())
  ipcMain.handle("agents-instructions-save", (_, agentID: unknown, content: unknown) => {
    if (typeof agentID !== "string" || typeof content !== "string") throw new TypeError("Invalid instructions")
    return writeInstalledAgentInstructions(agentID, content)
  })
  ipcMain.handle("agents-updates-check", (_, force: unknown) => checkInstalledAgentUpdates(force === true))
  ipcMain.handle("agents-updates-install", (_, agentID: unknown) => {
    if (typeof agentID !== "string" || !agentID.trim()) throw new TypeError("Invalid agent ID")
    return updateCodingAgent(agentID)
  })
  ipcMain.handle("agents-skill-install", (_, input: unknown) => {
    const value = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {}
    if (
      typeof value.agentID !== "string" ||
      typeof value.name !== "string" ||
      typeof value.description !== "string" ||
      typeof value.instructions !== "string"
    )
      throw new TypeError("Invalid skill payload")
    return installInstalledUserSkill({
      agentID: value.agentID,
      name: value.name,
      description: value.description,
      instructions: value.instructions,
    })
  })
  ipcMain.handle("agents-mcp-add", (_, input: unknown) => {
    const value = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {}
    if (typeof value.name !== "string") throw new TypeError("Invalid MCP payload")
    const args = Array.isArray(value.args) ? value.args.filter((item): item is string => typeof item === "string") : undefined
    return addInstalledUserMcpServer({
      name: value.name,
      command: typeof value.command === "string" ? value.command : undefined,
      args,
      url: typeof value.url === "string" ? value.url : undefined,
    })
  })
  ipcMain.handle("git-checkpoint-create", (_, directory: unknown, label: unknown) => {
    if (typeof directory !== "string") throw new TypeError("Invalid directory")
    return createGitCheckpoint(directory, typeof label === "string" ? label : "Manual checkpoint")
  })
  ipcMain.handle("git-checkpoint-list", (_, directory: unknown) => {
    if (typeof directory !== "string") throw new TypeError("Invalid directory")
    return listGitCheckpoints(directory)
  })
  ipcMain.handle("git-checkpoint-restore", (_, directory: unknown, id: unknown) => {
    if (typeof directory !== "string" || typeof id !== "string") throw new TypeError("Invalid checkpoint restore")
    return restoreGitCheckpoint(directory, id)
  })
  ipcMain.handle("git-diff-read", (_, directory: unknown, staged: unknown) => {
    if (typeof directory !== "string") throw new TypeError("Invalid directory")
    return readGitDiff(directory, staged === true)
  })
  ipcMain.handle("git-quick-commit", (_, directory: unknown, message: unknown) => {
    if (typeof directory !== "string" || typeof message !== "string") throw new TypeError("Invalid commit payload")
    return quickGitCommit(directory, message)
  })
  ipcMain.handle("project-verify", (_, directory: unknown) => {
    if (typeof directory !== "string") throw new TypeError("Invalid directory")
    return verifyProject(directory, process.env)
  })
  ipcMain.handle("kill-sidecar", () => deps.killSidecar())
  ipcMain.handle("await-initialization", () => deps.awaitInitialization())
  ipcMain.handle("consume-initial-deep-links", () => deps.consumeInitialDeepLinks())
  ipcMain.handle("get-default-server-url", () => deps.getDefaultServerUrl())
  ipcMain.handle("set-default-server-url", (_event: IpcMainInvokeEvent, url: string | null) =>
    deps.setDefaultServerUrl(url),
  )
  ipcMain.handle("is-first-launch-onboarding-pending", () => deps.isFirstLaunchOnboardingPending())
  ipcMain.handle("finish-first-launch-onboarding", (_event: IpcMainInvokeEvent, createDefaultProject: boolean) =>
    deps.finishFirstLaunchOnboarding(createDefaultProject),
  )
  ipcMain.handle("ensure-default-project", () => ensureDefaultProject())
  ipcMain.handle("is-old-layout-eligible", () => deps.isOldLayoutEligible())
  ipcMain.handle("get-display-backend", () => deps.getDisplayBackend())
  ipcMain.handle("set-display-backend", (_event: IpcMainInvokeEvent, backend: string | null) =>
    deps.setDisplayBackend(backend),
  )
  ipcMain.handle("check-app-exists", (_event: IpcMainInvokeEvent, appName: string) => deps.checkAppExists(appName))
  ipcMain.handle("resolve-app-path", (_event: IpcMainInvokeEvent, appName: string) => deps.resolveAppPath(appName))
  ipcMain.handle("updater-subscribe", (event) => {
    const id = event.sender.id
    updaterSubscriptions.set(
      id,
      deps.updater.subscribe((state) => {
        if (event.sender.isDestroyed()) return updaterSubscriptions.delete(id)
        event.sender.send("updater-state", state)
      }),
    )
    event.sender.once("destroyed", () => updaterSubscriptions.delete(id))
  })
  ipcMain.handle("updater-unsubscribe", (event) => updaterSubscriptions.delete(event.sender.id))
  ipcMain.handle("updater-check", () => deps.updater.check())
  ipcMain.handle("updater-open-download", () => deps.updater.openDownload())
  ipcMain.handle("updater-install", () => deps.updater.install())
  ipcMain.handle("set-background-color", (_event: IpcMainInvokeEvent, color: string) => deps.setBackgroundColor(color))
  ipcMain.handle("export-debug-logs", () => deps.exportDebugLogs())
  ipcMain.handle("get-system-accent-color", () => readSystemAccentColor())
  if (process.platform === "darwin" || process.platform === "win32") {
    systemPreferences.on("accent-color-changed", () => {
      const color = readSystemAccentColor()
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send("system-accent-color-changed", color)
      }
    })
  }
  ipcMain.handle("set-force-focus", (event: IpcMainInvokeEvent, enabled: boolean) =>
    setForceFocus(event.sender, enabled),
  )
  ipcMain.handle("record-fatal-renderer-error", (_event: IpcMainInvokeEvent, error: FatalRendererError) =>
    deps.recordFatalRendererError(error),
  )
  ipcMain.handle("set-native-translations", (event: IpcMainInvokeEvent, value: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Invalid native translation sender")
    }
    const bundle = parseDesktopNativeBundle(value)
    if (!bundle) throw new Error("Invalid native translation bundle")
    deps.setNativeTranslations(bundle)
  })
  ipcMain.handle("store-get", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    try {
      const store = getStore(name)
      const value = store.get(key)
      if (value === undefined || value === null) return null
      return typeof value === "string" ? value : JSON.stringify(value)
    } catch {
      return null
    }
  })
  ipcMain.handle("store-set", (_event: IpcMainInvokeEvent, name: string, key: string, value: string) => {
    getStore(name).set(key, value)
  })
  ipcMain.handle("store-delete", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    getStore(name).delete(key)
    void removeStoreFileIfEmpty(name)
  })
  ipcMain.handle("store-clear", (_event: IpcMainInvokeEvent, name: string) => {
    getStore(name).clear()
    void removeStoreFileIfEmpty(name)
  })
  ipcMain.handle("store-keys", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store)
  })
  ipcMain.handle("store-length", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store).length
  })
  ipcMain.handle("draft-get", (_event, key: string) => drafts.get(key))
  ipcMain.handle("draft-set", (_event, key: string, value: string) => drafts.set(key, value))
  ipcMain.handle("draft-delete", (_event, key: string) => drafts.set(key, null))
  ipcMain.handle("draft-blob-put", (_event, data: ArrayBuffer) => drafts.putBlob(new Uint8Array(data)))
  ipcMain.handle("draft-blob-get", (_event, id: string) => {
    const data = drafts.getBlob(id)
    return data ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : null
  })

  ipcMain.handle(
    "open-directory-picker",
    async (_event: IpcMainInvokeEvent, opts?: { multiple?: boolean; title?: string; defaultPath?: string }) => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", ...(opts?.multiple ? ["multiSelections" as const] : []), "createDirectory"],
        title: opts?.title ?? nativeT("desktop.dialog.chooseFolder"),
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  ipcMain.handle(
    "open-file-picker",
    async (
      event: IpcMainInvokeEvent,
      opts?: { multiple?: boolean; title?: string; defaultPath?: string; extensions?: string[] },
    ) => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", ...(opts?.multiple ? ["multiSelections" as const] : [])],
        title: opts?.title ?? nativeT("desktop.dialog.chooseFile"),
        defaultPath: opts?.defaultPath,
        filters: pickerFilters(opts?.extensions),
      })
      if (result.canceled) return null
      const files = await Promise.all(
        result.filePaths.map(async (filePath) => ({
          path: filePath,
          name: basename(filePath),
          size: (await stat(filePath)).size,
        })),
      )
      assertAttachmentBudget(files)
      const token = pickedFiles.add(event.sender.id, result.filePaths)
      return { token, files }
    },
  )

  ipcMain.handle("read-picked-file", async (event: IpcMainInvokeEvent, token: string, filePath: string) => {
    return pickedFiles.read(event.sender.id, token, filePath)
  })

  ipcMain.handle("release-picked-files", (event: IpcMainInvokeEvent, token: string) => {
    pickedFiles.release(event.sender.id, token)
  })

  ipcMain.handle(
    "save-file-picker",
    async (_event: IpcMainInvokeEvent, opts?: { title?: string; defaultPath?: string }) => {
      const result = await dialog.showSaveDialog({
        title: opts?.title ?? nativeT("desktop.dialog.saveFile"),
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return result.filePath ?? null
    },
  )

  ipcMain.on("open-external", (_event: IpcMainEvent, url: string) => {
    openExternalURL(url)
  })

  ipcMain.on("open-local-file", (_event: IpcMainEvent, url: string) => {
    openLocalFileURL(url)
  })

  ipcMain.handle("open-path", async (_event: IpcMainInvokeEvent, path: string, app?: string) => {
    if (!app) return shell.openPath(path)
    await new Promise<void>((resolve, reject) => {
      const [cmd, args] =
        process.platform === "darwin" ? (["open", ["-a", app, path]] as const) : ([app, [path]] as const)
      execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
    })
  })

  ipcMain.handle("reveal-path", async (_event: IpcMainInvokeEvent, path: string) => {
    const exists = await stat(path).then(
      () => true,
      () => false,
    )
    if (!exists) return false
    shell.showItemInFolder(path)
    return true
  })

  ipcMain.handle("read-clipboard-image", async () => {
    const items = await clipboard.read()
    for (const item of items) {
      const mime = item.types.find((type) => type === "image/png" || type.startsWith("image/"))
      if (!mime) continue
      const blob = await item.getType(mime)
      if (!(blob instanceof Blob)) continue
      const image = nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()))
      if (image.isEmpty()) continue
      const buffer = image.toPNG().buffer
      const size = image.getSize()
      return { buffer, width: size.width, height: size.height }
    }
    return null
  })

  ipcMain.handle("get-window-id", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error("Window not found")
    const id = getWindowID(win)
    if (!id) throw new Error("Window ID not found")
    return id
  })

  ipcMain.handle("get-window-focused", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle("get-window-fullscreen", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFullScreen() ?? false
  })

  ipcMain.handle("set-window-focus", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.focus()
  })

  ipcMain.handle("show-window", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.show()
  })

  ipcMain.on("relaunch", () => {
    deps.relaunch()
  })

  ipcMain.handle("get-zoom-factor", (event: IpcMainInvokeEvent) => event.sender.getZoomFactor())
  ipcMain.handle("set-zoom-factor", (event: IpcMainInvokeEvent, factor: number) => {
    event.sender.setZoomFactor(factor)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    updateTitlebar(win)
  })
  ipcMain.handle("get-pinch-zoom-enabled", () => getPinchZoomEnabled())
  ipcMain.handle("set-pinch-zoom-enabled", (_event: IpcMainInvokeEvent, enabled: boolean) => {
    setPinchZoomEnabled(enabled)
  })
  ipcMain.handle("set-titlebar", (event: IpcMainInvokeEvent, theme: TitlebarTheme) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    setTitlebar(win, theme)
  })
  ipcMain.handle("run-desktop-menu-action", (event: IpcMainInvokeEvent, action: DesktopMenuAction) => {
    runDesktopMenuAction(BrowserWindow.fromWebContents(event.sender), action, {
      checkForUpdates: () => void deps.showUpdater(),
      relaunch: deps.relaunch,
    })
  })
}

export function sendMenuCommand(win: BrowserWindow, id: string) {
  win.webContents.send("menu-command", id)
}

export function sendDeepLinks(win: BrowserWindow, urls: string[]) {
  win.webContents.send("deep-link", urls)
}

// Renderer input is untrusted; accept only the fields the toggle needs.
function extensionToggle(input: unknown) {
  const value = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {}
  const kind = (["skill", "plugin", "mcp"] as const).find((item) => item === value.kind)
  if (
    !kind ||
    typeof value.agentID !== "string" ||
    typeof value.id !== "string" ||
    typeof value.enabled !== "boolean" ||
    (value.path !== undefined && typeof value.path !== "string")
  )
    throw new TypeError("Invalid extension toggle")
  return { agentID: value.agentID, kind, id: value.id, path: value.path, enabled: value.enabled }
}

function extensionRemove(input: unknown) {
  const value = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {}
  const kind = (["skill", "plugin", "mcp"] as const).find((item) => item === value.kind)
  if (
    !kind ||
    typeof value.agentID !== "string" ||
    typeof value.id !== "string" ||
    (value.path !== undefined && typeof value.path !== "string") ||
    (value.source !== undefined && typeof value.source !== "string")
  )
    throw new TypeError("Invalid extension remove")
  return { agentID: value.agentID, kind, id: value.id, path: value.path, source: value.source }
}

function readSystemAccentColor(): string | null {
  if (typeof systemPreferences.getAccentColor !== "function") return null
  try {
    const raw = systemPreferences.getAccentColor().trim().replace(/^#/, "")
    if (!/^[0-9a-f]{6,8}$/i.test(raw)) return null
    return `#${raw.slice(0, 6)}`
  } catch {
    return null
  }
}
