import { createDeferred, createEffect, createMemo, createResource, createSignal, For, onCleanup, Show, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { Icon } from "@codeink/ui/v2/icon"
import { IconButtonV2 } from "@codeink/ui/v2/icon-button-v2"
import { MenuV2 } from "@codeink/ui/v2/menu-v2"
import { Switch } from "@codeink/ui/v2/switch-v2"
import { TextInputV2 } from "@codeink/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { usePlatform, type AgentExtension, type AgentExtensionReport } from "@/context/platform"
import { showToast } from "@/utils/toast"
import { AgentIcon, HubEmpty, HubPage } from "./hub-page"

const kinds = ["skill", "plugin", "mcp"] as const
const scopes = ["user", "system", "repo", "admin"] as const
const statuses = ["connected", "starting", "failed", "authenticationRequired", "disabled"] as const
const STORAGE_KEY = "codeink:hub:extensions:v1"

// Hydrate from localStorage so even a cold app launch paints extensions on frame 0 while revalidating.
let lastReports: AgentExtensionReport[] | undefined = readStoredReports()

function readStoredReports(): AgentExtensionReport[] | undefined {
  if (typeof window === "undefined") return undefined
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return undefined
    return parsed as AgentExtensionReport[]
  } catch {
    return undefined
  }
}

function writeStoredReports(reports: AgentExtensionReport[]) {
  lastReports = reports
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(reports))
  } catch {
    // Ignore quota / private-mode storage errors.
  }
}

type IndexedExtension = {
  item: AgentExtension
  haystack: string
}

type IndexedReport = Omit<AgentExtensionReport, "extensions"> & {
  extensions: IndexedExtension[]
}

export default function SkillsPage() {
  const platform = usePlatform()
  const language = useLanguage()
  const [reports, { refetch, mutate }] = createResource(
    async (_, info): Promise<AgentExtensionReport[]> => {
      const next = (await platform.agentWorkspace?.extensions(info.refetching === true)) ?? []
      writeStoredReports(next)
      return next
    },
    { initialValue: lastReports },
  )
  // Prefer the latest resolved list (or hydrated cache) so navigation never flashes a blank skeleton.
  const loaded = () => (reports.state === "ready" || reports.state === "refreshing" ? reports.latest : lastReports)
  const [state, setState] = createStore({
    kind: "skill" as AgentExtension["kind"],
    agent: "all",
    query: "",
    // Optimistic enabled state while the agent applies a toggle.
    overrides: {} as Record<string, boolean>,
  })
  const [selected, setSelected] = createSignal<{ item: AgentExtension; agentName: string } | undefined>()
  const [addOpen, setAddOpen] = createSignal(false)

  // Defer search filtering so typing stays 60fps even with large skill/plugin catalogs.
  const deferredNeedle = createDeferred(() => state.query.trim().toLowerCase())

  // Pre-compute lowercase search haystacks and alphabetical order once per report update.
  const indexed = createMemo<IndexedReport[]>(() =>
    (loaded() ?? []).map((report) => ({
      ...report,
      extensions: [...report.extensions]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((item) => ({
          item,
          haystack: `${item.name}\n${item.description ?? ""}\n${item.source ?? ""}`.toLowerCase(),
        })),
    })),
  )

  const scoped = createMemo(() =>
    indexed().filter((report) => state.agent === "all" || report.agentID === state.agent),
  )

  // Single linear pass for all tab counts instead of re-filtering per tab on every render.
  const counts = createMemo(() => {
    const needle = deferredNeedle()
    const totals: Record<AgentExtension["kind"], number> = { skill: 0, plugin: 0, mcp: 0 }
    for (const report of scoped()) {
      for (const entry of report.extensions) {
        if (!needle || entry.haystack.includes(needle)) totals[entry.item.kind] += 1
      }
    }
    return totals
  })

  const sections = createMemo(() => {
    const needle = deferredNeedle()
    const kind = state.kind
    return scoped()
      .map((report) => ({
        agentID: report.agentID,
        name: report.name,
        error: report.error,
        items: report.extensions
          .filter((entry) => entry.item.kind === kind && (!needle || entry.haystack.includes(needle)))
          .map((entry) => entry.item),
      }))
      .filter((report) => report.items.length > 0)
  })

  const toggle = async (item: AgentExtension, enabled: boolean) => {
    const key = `${item.agentID}\n${item.id}`
    setState("overrides", key, enabled)
    await platform.agentWorkspace
      ?.setExtensionEnabled({ agentID: item.agentID, kind: item.kind, id: item.id, path: item.path, enabled })
      .then(() => {
        const current = loaded()
        if (!current) return
        const next = current.map((report) =>
          report.agentID !== item.agentID
            ? report
            : {
                ...report,
                extensions: report.extensions.map((ext) =>
                  ext.id === item.id && ext.kind === item.kind ? { ...ext, enabled } : ext,
                ),
              },
        )
        writeStoredReports(next)
        mutate(next)
      })
      .catch((cause: unknown) => {
        setState("overrides", key, !enabled)
        showToast({
          title: language.t("common.requestFailed"),
          description: cause instanceof Error ? cause.message : String(cause),
        })
      })
  }

  const remove = async (item: AgentExtension) => {
    await platform.agentWorkspace?.removeExtension?.({
      agentID: item.agentID,
      kind: item.kind,
      id: item.id,
      path: item.path,
      source: item.source,
    })
    const current = loaded()
    if (current) {
      const next = current.map((report) =>
        report.agentID !== item.agentID
          ? report
          : {
              ...report,
              extensions: report.extensions.filter((ext) => {
                if (ext.id === item.id && ext.kind === item.kind) return false
                if (item.kind === "plugin" && ext.source === item.id) return false
                return true
              }),
            },
      )
      writeStoredReports(next)
      mutate(next)
    }
    setSelected(undefined)
    showToast({
      title: item.kind === "plugin" ? `Uninstalled ${item.name}` : `Removed ${item.name}`,
      description: item.kind === "skill" ? "Moved skill folder to Trash." : undefined,
    })
  }

  const sourceLabel = (item: AgentExtension) => {
    const scope = scopes.find((value) => value === item.source)
    if (scope) return language.t(`hub.skills.scope.${scope}`)
    // Marketplace ids read as `plugin@marketplace`; the plugin name is the useful part.
    return item.source?.split("@")[0]
  }

  return (
    <HubPage
      title={language.t("hub.skills.title")}
      description={language.t("hub.skills.description")}
      actions={
        <>
          <TextInputV2
            class="!w-60"
            leadingIcon={<Icon name="magnifying-glass" size="small" />}
            placeholder={language.t("hub.skills.search")}
            aria-label={language.t("hub.skills.search")}
            value={state.query}
            onInput={(event) => setState("query", event.currentTarget.value)}
          />
          <Show when={platform.agentWorkspace?.installSkill || platform.agentWorkspace?.addMcpServer}>
            <button
              type="button"
              class="inline-flex h-8 items-center gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 text-[12.5px] font-medium text-v2-text-text-base transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02"
              onClick={() => setAddOpen(true)}
            >
              <Icon name="plus" size="small" />
              Add
            </button>
          </Show>
          <IconButtonV2
            variant="ghost"
            icon={<Icon name="reset" size="small" class={reports.loading ? "animate-spin" : undefined} />}
            aria-label={language.t("hub.refresh")}
            disabled={reports.loading}
            onClick={() => refetch()}
          />
        </>
      }
    >
      <Show when={platform.agentWorkspace} fallback={<HubEmpty>{language.t("hub.desktopOnly")}</HubEmpty>}>
        <div class="mb-6 flex items-end justify-between gap-4 border-b border-v2-border-border-muted">
          <div class="flex items-end gap-5" role="tablist">
            <For each={kinds}>
              {(kind) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={state.kind === kind}
                  class="-mb-px flex h-10 items-center gap-1.5 border-b-2 text-[13px] font-[530] transition-colors duration-150"
                  classList={{
                    "border-v2-text-text-base text-v2-text-text-base": state.kind === kind,
                    "border-transparent text-v2-text-text-muted hover:text-v2-text-text-base": state.kind !== kind,
                  }}
                  onClick={() => void startTransition(() => setState("kind", kind))}
                >
                  {language.t(`hub.skills.tab.${kind}`)}
                  <span class="rounded-md bg-v2-background-bg-layer-02 px-1.5 py-0.5 text-[11px] leading-none tabular-nums text-v2-text-text-muted">
                    {counts()[kind]}
                  </span>
                </button>
              )}
            </For>
          </div>
          <MenuV2 placement="bottom-end" gutter={4}>
            <MenuV2.Trigger
              as="button"
              type="button"
              class="mb-1.5 flex h-8 items-center gap-1.5 rounded-md border border-transparent px-2.5 text-[13px] text-v2-text-text-muted transition-colors hover:border-v2-border-border-muted hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base"
            >
              <Show when={state.agent !== "all"}>
                <AgentIcon agentID={state.agent} class="size-3.5 shrink-0" />
              </Show>
              {(loaded() ?? []).find((report) => report.agentID === state.agent)?.name ?? language.t("hub.allAgents")}
              <Icon name="chevron-down" size="small" />
            </MenuV2.Trigger>
            <MenuV2.Portal>
              <MenuV2.Content class="min-w-[180px]">
                <MenuV2.RadioGroup
                  value={state.agent}
                  onChange={(value) => void startTransition(() => setState("agent", value))}
                >
                  <MenuV2.RadioItem value="all">{language.t("hub.allAgents")}</MenuV2.RadioItem>
                  <For each={loaded() ?? []}>
                    {(report) => <MenuV2.RadioItem value={report.agentID}>{report.name}</MenuV2.RadioItem>}
                  </For>
                </MenuV2.RadioGroup>
              </MenuV2.Content>
            </MenuV2.Portal>
          </MenuV2>
        </div>
        <For each={(loaded() ?? []).filter((report) => report.error)}>
          {(report) => (
            <p class="mb-4 rounded-lg border border-v2-state-border-danger/30 bg-v2-state-bg-danger px-3 py-2 text-12-regular text-v2-state-fg-danger">
              {language.t("hub.loadFailed", { name: report.name, error: report.error ?? "" })}
            </p>
          )}
        </For>
        <Show when={loaded()} fallback={<SkeletonGrid />}>
          <Show when={(loaded() ?? []).length > 0} fallback={<HubEmpty>{language.t("hub.skills.noAgents")}</HubEmpty>}>
            <Show when={sections().length > 0} fallback={<HubEmpty>{language.t("hub.skills.empty")}</HubEmpty>}>
              <div class="flex flex-col gap-7 [--v2-background-bg-accent:var(--v2-background-bg-inverse)]">
                <For each={sections()}>
                  {(section) => (
                    <section class="flex flex-col gap-2.5">
                      <h2 class="flex items-center gap-2 px-0.5 text-[13px] font-[560] text-v2-text-text-base">
                        <AgentIcon agentID={section.agentID} />
                        {section.name}
                        <span class="font-[440] tabular-nums text-v2-text-text-faint">{section.items.length}</span>
                      </h2>
                      <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                        <For each={section.items}>
                          {(item) => (
                            <ExtensionCard
                              item={item}
                              source={sourceLabel(item)}
                              enabled={state.overrides[`${item.agentID}\n${item.id}`] ?? item.enabled ?? true}
                              onSelect={() => setSelected({ item, agentName: section.name })}
                              onToggle={(enabled) => void toggle(item, enabled)}
                            />
                          )}
                        </For>
                      </div>
                    </section>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </Show>
        <Show when={selected()}>
          {(current) => (
            <ExtensionDetailModal
              item={current().item}
              agentName={current().agentName}
              source={sourceLabel(current().item)}
              enabled={state.overrides[`${current().item.agentID}\n${current().item.id}`] ?? current().item.enabled ?? true}
              onClose={() => setSelected(undefined)}
              onToggle={(enabled) => void toggle(current().item, enabled)}
              onRemove={() => remove(current().item)}
            />
          )}
        </Show>
        <Show when={addOpen()}>
          <AddExtensionModal
            agents={(loaded() ?? []).map((report) => ({ id: report.agentID, name: report.name }))}
            defaultTab={state.kind === "mcp" ? "mcp" : "skill"}
            onClose={() => setAddOpen(false)}
            onCreated={() => {
              setAddOpen(false)
              void refetch()
            }}
          />
        </Show>
      </Show>
    </HubPage>
  )
}

function statusDotClass(status: (typeof statuses)[number]) {
  if (status === "connected") return "bg-emerald-500"
  if (status === "failed") return "bg-red-500"
  if (status === "starting" || status === "authenticationRequired") return "bg-amber-500"
  return "bg-v2-text-text-faint"
}

function ExtensionCard(props: {
  item: AgentExtension
  source?: string
  enabled: boolean
  onSelect: () => void
  onToggle: (enabled: boolean) => void
}) {
  const language = useLanguage()
  const status = () => statuses.find((value) => value === props.item.status)
  const meta = () =>
    [
      props.source,
      props.item.version && `v${props.item.version}`,
      props.item.kind === "mcp" && props.item.tools !== undefined
        ? language.t("hub.skills.tools", { count: String(props.item.tools) })
        : undefined,
    ]
      .filter(Boolean)
      .join(" · ")

  return (
    <div
      role="button"
      tabIndex={0}
      style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 92px" }}
      class="group flex min-w-0 cursor-pointer flex-col gap-2.5 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3.5 text-left transition-[border-color,background-color,opacity] duration-150 hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-v2-border-border-strong"
      classList={{ "opacity-55": !props.enabled }}
      onClick={props.onSelect}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        props.onSelect()
      }}
    >
      <div class="flex min-w-0 items-start gap-3">
        <div class="flex size-8 shrink-0 items-center justify-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-base text-[13px] font-semibold uppercase text-v2-text-text-muted">
          {props.item.name.replace(/[^a-z0-9]/gi, "").charAt(0)}
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="truncate text-[13px] font-[560] leading-5 text-v2-text-text-base">{props.item.name}</span>
          <Show when={meta()}>
            <span class="truncate text-[11.5px] leading-4 text-v2-text-text-faint">{meta()}</span>
          </Show>
        </div>
        <Show when={props.item.toggleable}>
          <div onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            <Switch checked={props.enabled} onChange={props.onToggle} hideLabel>
              {language.t("hub.skills.toggle", { name: props.item.name })}
            </Switch>
          </div>
        </Show>
        <Show when={!props.item.toggleable && status()}>
          {(value) => (
            <span class="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2 py-0.5 text-[11px] font-[530] text-v2-text-text-muted">
              <span class={`size-1.5 rounded-full ${statusDotClass(value())}`} />
              {language.t(`hub.skills.status.${value()}`)}
            </span>
          )}
        </Show>
        <Show when={!props.item.toggleable && !status() && !props.enabled}>
          <span class="shrink-0 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2 py-0.5 text-[11px] font-[530] text-v2-text-text-muted">
            {language.t("hub.skills.off")}
          </span>
        </Show>
      </div>
      <Show when={props.item.description}>
        <p class="line-clamp-2 text-12-regular leading-[18px] text-v2-text-text-muted">{props.item.description}</p>
      </Show>
    </div>
  )
}

function ExtensionDetailModal(props: {
  item: AgentExtension
  agentName: string
  source?: string
  enabled: boolean
  onClose: () => void
  onToggle: (enabled: boolean) => void
  onRemove: () => Promise<void>
}) {
  const platform = usePlatform()
  const language = useLanguage()
  const [confirming, setConfirming] = createSignal(false)
  const [removing, setRemoving] = createSignal(false)
  const status = () => statuses.find((value) => value === props.item.status)

  createEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !removing()) props.onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  const copy = async (label: string, text: string) => {
    await navigator.clipboard?.writeText(text).catch(() => undefined)
    showToast({ title: `Copied ${label}` })
  }

  const removeLabel = () => {
    if (props.item.kind === "plugin") return "Uninstall plugin"
    if (props.item.kind === "skill") return "Move to Trash"
    return "Remove from config"
  }

  const managedNote = () => {
    if (props.item.source?.includes("@")) return "Bundled with a plugin — uninstall the parent plugin to remove."
    if (props.item.source === "system" || props.item.source === "admin") return "Built-in system extension (protected)."
    if (props.item.source === "repo") return "Managed inside a repository."
    return "Managed by the agent CLI (protected)."
  }

  const handleConfirmRemove = async () => {
    setRemoving(true)
    await props.onRemove().catch((cause: unknown) => {
      setRemoving(false)
      setConfirming(false)
      showToast({
        title: language.t("common.requestFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
    })
  }

  return (
    <Portal>
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={() => {
          if (!removing()) props.onClose()
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={props.item.name}
          class="flex w-full max-w-[520px] flex-col overflow-hidden rounded-lg border border-v2-border-border-base bg-v2-background-bg-base text-v2-text-text-base shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div class="flex items-start justify-between gap-3 border-b border-v2-border-border-muted px-5 py-4">
            <div class="flex min-w-0 items-start gap-3">
              <div class="flex size-9 shrink-0 items-center justify-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-[14px] font-semibold uppercase text-v2-text-text-muted">
                {props.item.name.replace(/[^a-z0-9]/gi, "").charAt(0)}
              </div>
              <div class="flex min-w-0 flex-col gap-1">
                <h3 class="truncate text-[15px] font-semibold leading-5 text-v2-text-text-base">{props.item.name}</h3>
                <div class="flex flex-wrap items-center gap-1.5 text-[11.5px] text-v2-text-text-muted">
                  <span class="inline-flex items-center gap-1 rounded border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-1.5 py-0.5">
                    <AgentIcon agentID={props.item.agentID} class="size-3 shrink-0" />
                    {props.agentName}
                  </span>
                  <span class="rounded border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-1.5 py-0.5 uppercase">
                    {props.item.kind}
                  </span>
                  <Show when={props.item.version}>
                    <span class="rounded border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-1.5 py-0.5 tabular-nums">
                      v{props.item.version}
                    </span>
                  </Show>
                  <Show when={status()}>
                    {(value) => (
                      <span class="inline-flex items-center gap-1.5 rounded border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-1.5 py-0.5">
                        <span class={`size-1.5 rounded-full ${statusDotClass(value())}`} />
                        {language.t(`hub.skills.status.${value()}`)}
                      </span>
                    )}
                  </Show>
                </div>
              </div>
            </div>
            <IconButtonV2
              variant="ghost"
              icon={<Icon name="close" size="small" />}
              aria-label="Close"
              disabled={removing()}
              onClick={props.onClose}
            />
          </div>

          <div class="flex flex-col gap-4 px-5 py-4">
            <Show when={props.item.description}>
              <p class="text-[13px] leading-5 text-v2-text-text-muted">{props.item.description}</p>
            </Show>

            <div class="flex flex-col divide-y divide-v2-border-border-muted rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-[12px]">
              <Show when={props.source}>
                <div class="flex items-center justify-between gap-3 px-3 py-2">
                  <span class="text-v2-text-text-faint">Source</span>
                  <span class="truncate font-medium text-v2-text-text-base">{props.source}</span>
                </div>
              </Show>
              <Show when={props.item.kind === "mcp" && props.item.tools !== undefined}>
                <div class="flex items-center justify-between gap-3 px-3 py-2">
                  <span class="text-v2-text-text-faint">Tools</span>
                  <span class="tabular-nums font-medium text-v2-text-text-base">{props.item.tools}</span>
                </div>
              </Show>
              <div class="flex items-center justify-between gap-3 px-3 py-2">
                <span class="shrink-0 text-v2-text-text-faint">ID</span>
                <button
                  type="button"
                  class="min-w-0 truncate font-mono text-[11.5px] text-v2-text-text-muted hover:text-v2-text-text-base"
                  title="Copy ID"
                  onClick={() => void copy("ID", props.item.id)}
                >
                  {props.item.id}
                </button>
              </div>
              <Show when={props.item.path}>
                {(filePath) => (
                  <div class="flex items-center justify-between gap-3 px-3 py-2">
                    <span class="shrink-0 text-v2-text-text-faint">Path</span>
                    <button
                      type="button"
                      class="min-w-0 truncate font-mono text-[11.5px] text-v2-text-text-muted hover:text-v2-text-text-base"
                      title={filePath()}
                      onClick={() => void copy("path", filePath())}
                    >
                      {filePath()}
                    </button>
                  </div>
                )}
              </Show>
              <Show when={props.item.toggleable}>
                <div class="flex items-center justify-between gap-3 px-3 py-2 [--v2-background-bg-accent:var(--v2-background-bg-inverse)]">
                  <span class="text-v2-text-text-faint">Enabled</span>
                  <Switch checked={props.enabled} onChange={props.onToggle} hideLabel>
                    {language.t("hub.skills.toggle", { name: props.item.name })}
                  </Switch>
                </div>
              </Show>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-v2-border-border-muted bg-v2-background-bg-layer-01/60 px-5 py-3">
            <div class="flex items-center gap-2">
              <Show when={props.item.path && platform.openPath}>
                <button
                  type="button"
                  class="inline-flex h-8 items-center gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2.5 text-[12px] font-medium text-v2-text-text-base transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02"
                  onClick={() => void platform.openPath?.(props.item.path!)}
                >
                  Open
                </button>
              </Show>
              <Show when={props.item.path && platform.revealPath}>
                <button
                  type="button"
                  class="inline-flex h-8 items-center gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2.5 text-[12px] font-medium text-v2-text-text-base transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02"
                  onClick={() => void platform.revealPath?.(props.item.path!)}
                >
                  Reveal in Finder
                </button>
              </Show>
            </div>

            <div class="flex items-center gap-2">
              <Show
                when={props.item.removable && platform.agentWorkspace?.removeExtension}
                fallback={<span class="text-[11.5px] text-v2-text-text-faint">{managedNote()}</span>}
              >
                <Show
                  when={confirming()}
                  fallback={
                    <button
                      type="button"
                      class="inline-flex h-8 items-center gap-1.5 rounded-md border border-v2-state-border-danger/40 bg-v2-state-bg-danger px-2.5 text-[12px] font-medium text-v2-state-fg-danger transition-colors hover:border-v2-state-border-danger"
                      onClick={() => setConfirming(true)}
                    >
                      {removeLabel()}
                    </button>
                  }
                >
                  <button
                    type="button"
                    disabled={removing()}
                    class="inline-flex h-8 items-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2.5 text-[12px] font-medium text-v2-text-text-muted hover:text-v2-text-text-base disabled:opacity-50"
                    onClick={() => setConfirming(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={removing()}
                    class="inline-flex h-8 items-center rounded-md bg-red-600 px-3 text-[12px] font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                    onClick={() => void handleConfirmRemove()}
                  >
                    {removing() ? "Removing..." : "Confirm"}
                  </button>
                </Show>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </Portal>
  )
}

function SkeletonGrid() {
  return (
    <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
      <For each={[0, 1, 2, 3, 4, 5]}>
        {() => (
          <div class="flex h-[92px] animate-pulse flex-col gap-3 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3.5">
            <div class="flex items-center gap-3">
              <div class="size-8 rounded-md bg-v2-background-bg-layer-02" />
              <div class="h-3 w-32 rounded bg-v2-background-bg-layer-02" />
            </div>
            <div class="h-2.5 w-4/5 rounded bg-v2-background-bg-layer-02/70" />
          </div>
        )}
      </For>
    </div>
  )
}

function AddExtensionModal(props: {
  agents: { id: string; name: string }[]
  defaultTab: "skill" | "mcp"
  onClose: () => void
  onCreated: () => void
}) {
  const platform = usePlatform()
  const [tab, setTab] = createSignal<"skill" | "mcp">(props.defaultTab)
  const [saving, setSaving] = createSignal(false)
  const [form, setForm] = createStore({
    agentID: props.agents[0]?.id ?? "claude",
    skillName: "",
    skillDescription: "",
    skillInstructions: "",
    mcpName: "",
    mcpMode: "command" as "command" | "url",
    mcpCommand: "npx",
    mcpArgs: "-y @modelcontextprotocol/server-filesystem .",
    mcpUrl: "",
  })

  createEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving()) props.onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (saving()) return
    setSaving(true)
    try {
      if (tab() === "skill") {
        await platform.agentWorkspace?.installSkill?.({
          agentID: form.agentID,
          name: form.skillName,
          description: form.skillDescription,
          instructions: form.skillInstructions,
        })
        showToast({ variant: "success", title: `Created skill "${form.skillName.trim()}"` })
      } else {
        const args = form.mcpArgs
          .trim()
          .split(/\s+/)
          .filter(Boolean)
        await platform.agentWorkspace?.addMcpServer?.({
          name: form.mcpName,
          ...(form.mcpMode === "url" ? { url: form.mcpUrl } : { command: form.mcpCommand, args }),
        })
        showToast({ variant: "success", title: `Added MCP server "${form.mcpName.trim()}"` })
      }
      props.onCreated()
    } catch (cause: unknown) {
      showToast({
        variant: "error",
        title: "Failed to save",
        description: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Portal>
      <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => !saving() && props.onClose()}>
        <form
          role="dialog"
          aria-modal="true"
          class="flex w-full max-w-[480px] flex-col overflow-hidden rounded-lg border border-v2-border-border-base bg-v2-background-bg-base text-v2-text-text-base shadow-xl"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => void submit(event)}
        >
          <div class="flex items-center justify-between border-b border-v2-border-border-muted px-5 py-3.5">
            <div class="flex items-center gap-1 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-0.5">
              <button
                type="button"
                class="rounded px-2.5 py-1 text-[12px] font-medium transition-colors"
                classList={{
                  "bg-v2-background-bg-base text-v2-text-text-base": tab() === "skill",
                  "text-v2-text-text-muted hover:text-v2-text-text-base": tab() !== "skill",
                }}
                onClick={() => setTab("skill")}
              >
                New Skill
              </button>
              <button
                type="button"
                class="rounded px-2.5 py-1 text-[12px] font-medium transition-colors"
                classList={{
                  "bg-v2-background-bg-base text-v2-text-text-base": tab() === "mcp",
                  "text-v2-text-text-muted hover:text-v2-text-text-base": tab() !== "mcp",
                }}
                onClick={() => setTab("mcp")}
              >
                Add MCP Server
              </button>
            </div>
            <IconButtonV2
              variant="ghost"
              icon={<Icon name="close" size="small" />}
              aria-label="Close"
              disabled={saving()}
              onClick={props.onClose}
            />
          </div>

          <div class="flex flex-col gap-3 px-5 py-4 text-[12.5px]">
            <Show
              when={tab() === "skill"}
              fallback={
                <>
                  <label class="flex flex-col gap-1">
                    <span class="text-v2-text-text-muted">Server name</span>
                    <input
                      required
                      placeholder="e.g. github, postgres, filesystem"
                      value={form.mcpName}
                      onInput={(event) => setForm("mcpName", event.currentTarget.value)}
                      class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                    />
                  </label>
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      class="rounded-md border px-2.5 py-1 text-[12px]"
                      classList={{
                        "border-v2-border-border-strong bg-v2-background-bg-layer-02 text-v2-text-text-base":
                          form.mcpMode === "command",
                        "border-v2-border-border-muted text-v2-text-text-muted": form.mcpMode !== "command",
                      }}
                      onClick={() => setForm("mcpMode", "command")}
                    >
                      Stdio command
                    </button>
                    <button
                      type="button"
                      class="rounded-md border px-2.5 py-1 text-[12px]"
                      classList={{
                        "border-v2-border-border-strong bg-v2-background-bg-layer-02 text-v2-text-text-base":
                          form.mcpMode === "url",
                        "border-v2-border-border-muted text-v2-text-text-muted": form.mcpMode !== "url",
                      }}
                      onClick={() => setForm("mcpMode", "url")}
                    >
                      Remote URL
                    </button>
                  </div>
                  <Show
                    when={form.mcpMode === "command"}
                    fallback={
                      <label class="flex flex-col gap-1">
                        <span class="text-v2-text-text-muted">HTTP / SSE URL</span>
                        <input
                          required
                          placeholder="https://mcp.example.com/sse"
                          value={form.mcpUrl}
                          onInput={(event) => setForm("mcpUrl", event.currentTarget.value)}
                          class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                        />
                      </label>
                    }
                  >
                    <div class="grid grid-cols-3 gap-2">
                      <label class="flex flex-col gap-1">
                        <span class="text-v2-text-text-muted">Command</span>
                        <input
                          required
                          value={form.mcpCommand}
                          onInput={(event) => setForm("mcpCommand", event.currentTarget.value)}
                          class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                        />
                      </label>
                      <label class="col-span-2 flex flex-col gap-1">
                        <span class="text-v2-text-text-muted">Arguments</span>
                        <input
                          value={form.mcpArgs}
                          onInput={(event) => setForm("mcpArgs", event.currentTarget.value)}
                          class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                        />
                      </label>
                    </div>
                  </Show>
                </>
              }
            >
              <Show when={props.agents.length > 1}>
                <label class="flex flex-col gap-1">
                  <span class="text-v2-text-text-muted">Install for agent</span>
                  <select
                    value={form.agentID}
                    onChange={(event) => setForm("agentID", event.currentTarget.value)}
                    class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2 text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                  >
                    <For each={props.agents}>{(agent) => <option value={agent.id}>{agent.name}</option>}</For>
                  </select>
                </label>
              </Show>
              <label class="flex flex-col gap-1">
                <span class="text-v2-text-text-muted">Skill name</span>
                <input
                  required
                  placeholder="e.g. pr-reviewer"
                  value={form.skillName}
                  onInput={(event) => setForm("skillName", event.currentTarget.value)}
                  class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-v2-text-text-muted">Short description</span>
                <input
                  required
                  placeholder="When should the agent activate this skill?"
                  value={form.skillDescription}
                  onInput={(event) => setForm("skillDescription", event.currentTarget.value)}
                  class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-2.5 text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-v2-text-text-muted">Instructions (Markdown)</span>
                <textarea
                  required
                  rows={5}
                  placeholder="Step-by-step instructions for the agent..."
                  value={form.skillInstructions}
                  onInput={(event) => setForm("skillInstructions", event.currentTarget.value)}
                  class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-2.5 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
                />
              </label>
            </Show>
          </div>

          <div class="flex items-center justify-end gap-2 border-t border-v2-border-border-muted bg-v2-background-bg-layer-01/60 px-5 py-3">
            <button
              type="button"
              disabled={saving()}
              class="h-8 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-3 text-[12px] font-medium text-v2-text-text-muted hover:text-v2-text-text-base"
              onClick={props.onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving()}
              class="h-8 rounded-md bg-v2-background-bg-inverse px-3.5 text-[12px] font-medium text-v2-text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {saving() ? "Saving..." : tab() === "skill" ? "Create Skill" : "Add Server"}
            </button>
          </div>
        </form>
      </div>
    </Portal>
  )
}
