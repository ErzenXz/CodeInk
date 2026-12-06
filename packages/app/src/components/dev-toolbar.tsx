import { createResource, createSignal, For, Show } from "solid-js"
import { Icon } from "@codeink/ui/v2/icon"
import { MenuV2 } from "@codeink/ui/v2/menu-v2"
import { usePlatform, type GitCheckpoint, type ProjectVerifyResult } from "@/context/platform"
import { showToast } from "@/utils/toast"

const EDITORS = [
  { id: "Visual Studio Code", label: "VS Code" },
  { id: "Cursor", label: "Cursor" },
  { id: "Zed", label: "Zed" },
  { id: "Ghostty", label: "Ghostty" },
  { id: "Warp", label: "Warp" },
  { id: "Terminal", label: "Terminal" },
] as const

let cachedApps: { id: string; label: string }[] | undefined

export function DevToolbar(props: { directory: () => string | undefined }) {
  const platform = usePlatform()
  const [apps] = createResource(async () => {
    if (cachedApps) return cachedApps
    if (!platform.checkAppExists) return []
    const checks = await Promise.all(
      EDITORS.map(async (editor) => ((await platform.checkAppExists?.(editor.id).catch(() => false)) ? editor : null)),
    )
    return (cachedApps = checks.filter((item): item is (typeof EDITORS)[number] => item !== null))
  })
  const [checkpoints, setCheckpoints] = createSignal<GitCheckpoint[]>([])
  const [commitMessage, setCommitMessage] = createSignal("")
  const [committing, setCommitting] = createSignal(false)
  const [verifying, setVerifying] = createSignal(false)
  const [verifyResult, setVerifyResult] = createSignal<ProjectVerifyResult | undefined>()

  const refreshCheckpoints = async () => {
    const dir = props.directory()
    if (!dir || !platform.agentWorkspace?.git) return
    const list = await platform.agentWorkspace.git.listCheckpoints(dir).catch(() => [])
    setCheckpoints(list)
  }

  const createCheckpoint = async () => {
    const dir = props.directory()
    if (!dir || !platform.agentWorkspace?.git) return
    const created = await platform.agentWorkspace.git.createCheckpoint(dir, "Manual checkpoint").catch(() => null)
    if (!created) {
      showToast({ title: "Not a Git repository", description: "Initialize git in this project to use checkpoints." })
      return
    }
    await refreshCheckpoints()
    showToast({ variant: "success", title: "Checkpoint saved", description: `${created.filesChanged} changed file(s)` })
  }

  const restoreCheckpoint = async (item: GitCheckpoint) => {
    const dir = props.directory()
    if (!dir || !platform.agentWorkspace?.git) return
    await platform.agentWorkspace.git
      .restoreCheckpoint(dir, item.id)
      .then((list) => {
        setCheckpoints(list)
        showToast({ variant: "success", title: "Restored checkpoint", description: item.label })
      })
      .catch((cause: unknown) => {
        showToast({
          variant: "error",
          title: "Restore failed",
          description: cause instanceof Error ? cause.message : String(cause),
        })
      })
  }

  const commit = async (event: SubmitEvent) => {
    event.preventDefault()
    const dir = props.directory()
    const msg = commitMessage().trim()
    if (!dir || !msg || !platform.agentWorkspace?.git || committing()) return
    setCommitting(true)
    await platform.agentWorkspace.git
      .quickCommit(dir, msg)
      .then((result) => {
        setCommitMessage("")
        showToast({ variant: "success", title: `Committed ${result.hash}`, description: msg })
      })
      .catch((cause: unknown) => {
        showToast({
          variant: "error",
          title: "Commit failed",
          description: cause instanceof Error ? cause.message : String(cause),
        })
      })
      .finally(() => setCommitting(false))
  }

  const runVerify = async () => {
    const dir = props.directory()
    if (!dir || !platform.agentWorkspace?.git || verifying()) return
    setVerifying(true)
    const result = await platform.agentWorkspace.git.verifyProject(dir).catch(
      (cause: unknown): ProjectVerifyResult => ({
        ok: false,
        command: "verify",
        output: cause instanceof Error ? cause.message : String(cause),
        durationMs: 0,
      }),
    )
    setVerifyResult(result)
    setVerifying(false)
    if (!result.ok) {
      showToast({
        variant: "error",
        title: result.command ? `${result.command} failed` : "Verify failed",
        description: result.output.split("\n").slice(-3).join(" ").slice(0, 180),
        duration: 8_000,
        actions: [
          {
            label: "Copy error",
            onClick: () => void navigator.clipboard?.writeText(result.output),
          },
          { label: "Dismiss", onClick: "dismiss" },
        ],
      })
    }
  }

  return (
    <Show when={props.directory() && platform.platform === "desktop"}>
      <div class="mr-1.5 flex items-center gap-0.5" style={{ "-webkit-app-region": "no-drag" }}>
        <Show when={platform.agentWorkspace?.git}>
          <button
            type="button"
            disabled={verifying()}
            title={
              verifyResult()?.command
                ? `${verifyResult()!.command} (${(verifyResult()!.durationMs / 1000).toFixed(1)}s)`
                : "Run project typecheck / tests"
            }
            class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border-0 bg-transparent px-2 text-[12px] font-[480] text-v2-text-text-muted transition-colors duration-120 hover:bg-[var(--v2-glass-surface-hover)] hover:text-v2-text-text-base disabled:opacity-60"
            classList={{
              "!text-v2-state-fg-danger": verifyResult()?.ok === false,
            }}
            onClick={() => void runVerify()}
          >
            <Show
              when={!verifying()}
              fallback={<Icon name="reset" size="small" class="size-3.5 animate-spin" />}
            >
              <span
                class="size-1.5 shrink-0 rounded-full"
                style={{
                  background:
                    verifyResult()?.ok === true
                      ? "var(--v2-state-fg-success, #22c55e)"
                      : verifyResult()?.ok === false
                        ? "var(--v2-state-fg-danger, #ef4444)"
                        : "var(--v2-text-text-faint)",
                }}
              />
            </Show>
            <span class="leading-none">
              {verifying()
                ? "Checking"
                : verifyResult()
                  ? verifyResult()!.ok
                    ? `${(verifyResult()!.durationMs / 1000).toFixed(1)}s`
                    : "Failed"
                  : "Check"}
            </span>
          </button>

          <MenuV2 placement="bottom-end" gutter={6} onOpenChange={(open) => open && void refreshCheckpoints()}>
            <MenuV2.Trigger
              as="button"
              type="button"
              title="Git Checkpoints & Quick Commit"
              class="inline-flex h-7 items-center gap-1.5 rounded-[6px] border-0 bg-transparent px-2 text-[12px] font-[480] text-v2-text-text-muted transition-colors duration-120 hover:bg-[var(--v2-glass-surface-hover)] hover:text-v2-text-text-base"
            >
              <Icon name="branch" size="small" class="size-3.5 shrink-0" />
              <span class="leading-none">Git</span>
            </MenuV2.Trigger>
            <MenuV2.Portal>
              <MenuV2.Content class="w-[300px] !p-2">
                <form class="mb-2 flex items-center gap-1.5" onSubmit={(event) => void commit(event)}>
                  <input
                    placeholder="Quick commit message..."
                    value={commitMessage()}
                    onInput={(event) => setCommitMessage(event.currentTarget.value)}
                    onKeyDown={(event) => event.stopPropagation()}
                    class="h-7 min-w-0 flex-1 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2 text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                  />
                  <button
                    type="submit"
                    disabled={committing() || !commitMessage().trim()}
                    class="h-7 shrink-0 rounded-md bg-v2-background-bg-inverse px-2.5 text-[11.5px] font-medium text-v2-text-text-inverse disabled:opacity-40"
                  >
                    {committing() ? "..." : "Commit"}
                  </button>
                </form>
                <div class="mb-1.5 flex items-center justify-between px-1">
                  <span class="text-[11px] font-medium text-v2-text-text-faint">Turn Checkpoints</span>
                  <button
                    type="button"
                    class="text-[11px] font-medium text-v2-text-text-muted hover:text-v2-text-text-base"
                    onClick={() => void createCheckpoint()}
                  >
                    + Save now
                  </button>
                </div>
                <Show
                  when={checkpoints().length > 0}
                  fallback={
                    <div class="rounded-md px-2 py-2 text-[11.5px] text-v2-text-text-faint">
                      Auto-saved before each agent turn.
                    </div>
                  }
                >
                  <div class="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
                    <For each={checkpoints()}>
                      {(item) => (
                        <div class="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-v2-background-bg-layer-01">
                          <div class="min-w-0 flex-1">
                            <div class="truncate text-[12px] font-medium text-v2-text-text-base">{item.label}</div>
                            <div class="text-[10.5px] text-v2-text-text-faint">
                              {new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ·{" "}
                              {item.filesChanged} file(s)
                            </div>
                          </div>
                          <button
                            type="button"
                            class="shrink-0 rounded border border-v2-border-border-muted bg-v2-background-bg-base px-2 py-0.5 text-[11px] font-medium text-v2-text-text-muted hover:border-v2-border-border-base hover:text-v2-text-text-base"
                            onClick={() => void restoreCheckpoint(item)}
                          >
                            Restore
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </MenuV2.Content>
            </MenuV2.Portal>
          </MenuV2>
        </Show>

        <MenuV2 placement="bottom-end" gutter={6}>
          <MenuV2.Trigger
            as="button"
            type="button"
            title="Open project in editor or terminal"
            class="inline-flex h-7 items-center gap-1 rounded-[6px] border-0 bg-transparent px-2 text-[12px] font-[480] text-v2-text-text-muted transition-colors duration-120 hover:bg-[var(--v2-glass-surface-hover)] hover:text-v2-text-text-base"
          >
            <span class="leading-none">Open</span>
            <Icon name="chevron-down" size="small" class="size-3 opacity-70" />
          </MenuV2.Trigger>
          <MenuV2.Portal>
            <MenuV2.Content class="min-w-[160px]">
              <For each={apps() ?? []}>
                {(app) => (
                  <MenuV2.Item onSelect={() => void platform.openPath?.(props.directory()!, app.id)}>
                    {app.label}
                  </MenuV2.Item>
                )}
              </For>
              <Show when={(apps() ?? []).length > 0}>
                <MenuV2.Separator />
              </Show>
              <MenuV2.Item onSelect={() => void platform.revealPath?.(props.directory()!)}>
                {platform.os === "macos" ? "Finder" : "File Manager"}
              </MenuV2.Item>
              <MenuV2.Item
                onSelect={() => {
                  void navigator.clipboard?.writeText(props.directory()!)
                  showToast({ title: "Copied project path" })
                }}
              >
                Copy path
              </MenuV2.Item>
            </MenuV2.Content>
          </MenuV2.Portal>
        </MenuV2>
        <div class="mx-1 h-3.5 w-px bg-v2-border-border-muted/70" />
      </div>
    </Show>
  )
}
