import type { DesktopMenuAction } from "@codeink/app/desktop-menu"
import type { WslServersPlatform } from "@codeink/app/wsl/types"
import type { UpdaterState } from "@codeink/app/updater"
import type { DesktopNativeBundle } from "@codeink/app/i18n/desktop-native"
export type {
  WslDistroProbe,
  WslInstalledDistro,
  WslJob,
  WslOnlineDistro,
  WslOpencodeCheck,
  WslRuntimeCheck,
  WslServerConfig,
  WslServerItem,
  WslServerRuntime,
  WslServersEvent,
  WslServersState,
} from "@codeink/app/wsl/types"

export type ServerReadyData = {
  url: string
  username: string | null
  password: string | null
}

export type WslServersAPI = WslServersPlatform
export type UpdaterAPI = {
  subscribe: (cb: (state: UpdaterState) => void) => Promise<() => void>
  check: () => Promise<UpdaterState>
  openDownload: () => Promise<void>
  install: () => Promise<void>
}

export type LinuxDisplayBackend = "wayland" | "auto"
export type TitlebarTheme = {
  mode: "light" | "dark"
  scheme?: "system" | "light" | "dark"
}
export type FatalRendererError = {
  error: string
  url: string
  version?: string
  platform: string
  os?: string
}

export type ElectronAPI = {
  killSidecar: () => Promise<void>
  listInstalledAgents: () => Promise<import("../shared/types").AgentStatus[]>
  saveInstalledAgent: (agent: import("../shared/types").Agent) => Promise<import("../shared/types").AgentStatus[]>
  handoffPrompt: (sessionID: string) => Promise<string | undefined>
  listAgentExtensions: (refresh?: boolean) => Promise<import("../shared/types").AgentExtensionReport[]>
  setAgentExtensionEnabled: (input: {
    agentID: string
    kind: import("../shared/types").AgentExtension["kind"]
    id: string
    path?: string
    enabled: boolean
  }) => Promise<void>
  removeAgentExtension: (input: {
    agentID: string
    kind: import("../shared/types").AgentExtension["kind"]
    id: string
    path?: string
    source?: string
  }) => Promise<void>
  listAgentRules: () => Promise<import("../shared/types").AgentRulesReport[]>
  setAgentRules: (
    agentID: string,
    rules: import("../shared/types").AgentRules,
  ) => Promise<import("../shared/types").AgentRulesReport[]>
  readAgentUsage: (refresh?: boolean) => Promise<import("../shared/types").AgentUsageReport[]>
  usageMonitoringEnabled: () => Promise<boolean>
  setUsageMonitoringEnabled: (enabled: boolean) => Promise<boolean>
  onUsageMonitoringChange: (callback: (enabled: boolean) => void) => () => void
  readAgentInstructions: () => Promise<import("../shared/types").AgentInstructions[]>
  writeAgentInstructions: (agentID: string, content: string) => Promise<void>
  checkAgentUpdates: (force?: boolean) => Promise<import("../shared/types").AgentUpdateInfo[]>
  updateCodingAgent: (agentID: string) => Promise<import("../shared/types").AgentUpdateInfo>
  installUserSkill: (input: { agentID: string; name: string; description: string; instructions: string }) => Promise<string>
  addUserMcpServer: (input: { name: string; command?: string; args?: string[]; url?: string }) => Promise<void>
  createGitCheckpoint: (directory: string, label?: string) => Promise<import("../shared/types").GitCheckpoint | null>
  listGitCheckpoints: (directory: string) => Promise<import("../shared/types").GitCheckpoint[]>
  restoreGitCheckpoint: (directory: string, id: string) => Promise<import("../shared/types").GitCheckpoint[]>
  readGitDiff: (directory: string, staged?: boolean) => Promise<{ diff: string; status: string; truncated: boolean }>
  quickGitCommit: (directory: string, message: string) => Promise<{ hash: string; summary: string }>
  verifyProject: (directory: string) => Promise<import("../shared/types").ProjectVerifyResult>
  awaitInitialization: () => Promise<ServerReadyData>
  wslServers: WslServersAPI
  updater: UpdaterAPI
  consumeInitialDeepLinks: () => Promise<string[]>
  getDefaultServerUrl: () => Promise<string | null>
  setDefaultServerUrl: (url: string | null) => Promise<void>
  isFirstLaunchOnboardingPending: () => Promise<boolean>
  finishFirstLaunchOnboarding: (createDefaultProject: boolean) => Promise<string | null>
  ensureDefaultProject: () => Promise<string>
  isOldLayoutEligible: () => Promise<boolean>
  getDisplayBackend: () => Promise<LinuxDisplayBackend | null>
  setDisplayBackend: (backend: LinuxDisplayBackend | null) => Promise<void>
  checkAppExists: (appName: string) => Promise<boolean>
  resolveAppPath: (appName: string) => Promise<string | null>
  storeGet: (name: string, key: string) => Promise<string | null>
  storeSet: (name: string, key: string, value: string) => Promise<void>
  storeDelete: (name: string, key: string) => Promise<void>
  storeClear: (name: string) => Promise<void>
  storeKeys: (name: string) => Promise<string[]>
  storeLength: (name: string) => Promise<number>
  draftGet: (key: string) => Promise<string | null>
  draftSet: (key: string, value: string) => Promise<void>
  draftDelete: (key: string) => Promise<void>
  draftBlobPut: (data: ArrayBuffer) => Promise<string>
  draftBlobGet: (id: string) => Promise<ArrayBuffer | null>

  getWindowID: () => Promise<string>
  onMenuCommand: (cb: (id: string) => void) => () => void
  onDeepLink: (cb: (urls: string[]) => void) => () => void

  openDirectoryPicker: (opts?: {
    multiple?: boolean
    title?: string
    defaultPath?: string
  }) => Promise<string | string[] | null>
  openFilePicker: (opts?: {
    multiple?: boolean
    title?: string
    defaultPath?: string
    extensions?: string[]
  }) => Promise<{ token: string; files: { path: string; name: string; size: number }[] } | null>
  readPickedFile: (token: string, path: string) => Promise<ArrayBuffer>
  releasePickedFiles: (token: string) => Promise<void>
  getPathForFile: (file: File) => string
  saveFilePicker: (opts?: { title?: string; defaultPath?: string }) => Promise<string | null>
  openExternal: (url: string) => void
  openLocalFile: (url: string) => void
  openPath: (path: string, app?: string) => Promise<void>
  revealPath: (path: string) => Promise<boolean>
  readClipboardImage: () => Promise<{ buffer: ArrayBuffer; width: number; height: number } | null>
  getWindowFocused: () => Promise<boolean>
  getWindowFullscreen: () => Promise<boolean>
  onWindowFullscreenChanged: (cb: (fullscreen: boolean) => void) => () => void
  setWindowFocus: () => Promise<void>
  showWindow: () => Promise<void>
  relaunch: () => void
  getZoomFactor: () => Promise<number>
  setZoomFactor: (factor: number) => Promise<void>
  getPinchZoomEnabled: () => Promise<boolean>
  setPinchZoomEnabled: (enabled: boolean) => Promise<void>
  onPinchZoomEnabledChanged: (cb: (enabled: boolean) => void) => () => void
  onZoomFactorChanged: (cb: (factor: number) => void) => () => void
  setTitlebar: (theme: TitlebarTheme) => Promise<void>
  runDesktopMenuAction: (action: DesktopMenuAction) => Promise<void>
  setBackgroundColor: (color: string) => Promise<void>
  exportDebugLogs: () => Promise<string>
  setForceFocus: (enabled: boolean) => Promise<void>
  recordFatalRendererError: (error: FatalRendererError) => Promise<void>
  setNativeTranslations: (bundle: DesktopNativeBundle) => Promise<void>
  getSystemAccentColor: () => Promise<string | null>
  onSystemAccentColorChange: (cb: (color: string | null) => void) => () => void
}
