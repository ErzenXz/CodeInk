import { ProviderIcon } from "@codeink/ui/provider-icon"
import { compareModels, ModelLabel } from "./model-presentation"
import { Popover as Kobalte } from "@kobalte/core/popover"
import { Component, ComponentProps, createDeferred, createEffect, createMemo, For, JSX, Show, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { useLocal } from "@/context/local"
import { useDialog } from "@codeink/ui/context/dialog"
import { isRetiredModelProvider, popularProviders } from "@/hooks/use-providers"
import { Button } from "@codeink/ui/button"
import { IconButton } from "@codeink/ui/icon-button"
import { ScrollView } from "@codeink/ui/scroll-view"
import { Tag } from "@codeink/ui/tag"
import { Dialog } from "@codeink/ui/dialog"
import { List } from "@codeink/ui/list"
import { Tooltip } from "@codeink/ui/tooltip"
import { Icon } from "@codeink/ui/v2/icon"
import { Tag as TagV2 } from "@codeink/ui/v2/badge-v2"
import { MenuV2 } from "@codeink/ui/v2/menu-v2"
import { ModelTooltip } from "./model-tooltip"
import { useLanguage } from "@/context/language"
import { decode64 } from "@/utils/base64"
import { handleDocumentSearchKeydown } from "@/utils/search-keydown"
import { createMenuDismissController } from "@/utils/menu-dismiss-controller"
import { createEventListener } from "@solid-primitives/event-listener"
import { matchesModelSearch } from "./dialog-select-model-search"

const isFree = (cost: { input: number; output: number } | undefined) => cost?.input === 0 && cost.output === 0

type ModelState = ReturnType<typeof useLocal>["model"]
type ModelItem = ReturnType<ModelState["list"]>[number]

const modelKey = (model: ModelItem) => `${model.provider.id}:${model.id}`
const manageKey = "action:manage"
const PREVIEW_PER_PROVIDER = 6
const INITIAL_VISIBLE_ROWS = 40
const PAGE_VISIBLE_ROWS = 60

const sortModelGroups = (a: { category: string; items: ModelItem[] }, b: { category: string; items: ModelItem[] }) => {
  const aIndex = popularProviders.indexOf(a.category)
  const bIndex = popularProviders.indexOf(b.category)
  const aPopular = aIndex >= 0
  const bPopular = bIndex >= 0

  if (aPopular && !bPopular) return -1
  if (!aPopular && bPopular) return 1
  if (aPopular && bPopular) return aIndex - bIndex
  return a.items[0].provider.name.localeCompare(b.items[0].provider.name)
}

const ModelList: Component<{
  provider?: string
  class?: string
  onSelect: () => void
  action?: JSX.Element
  model?: ModelState
}> = (props) => {
  const model = props.model ?? useLocal().model
  const language = useLanguage()

  const models = createMemo(() =>
    model
      .list()
      .filter((m) => !isRetiredModelProvider(m.provider.id))
      .filter((m) => model.visible({ modelID: m.id, providerID: m.provider.id }))
      .filter((m) => (props.provider ? m.provider.id === props.provider : true)),
  )

  return (
    <List
      class={`flex-1 px-3 min-h-0 [&_[data-slot=list-scroll]]:flex-1 [&_[data-slot=list-scroll]]:min-h-0 ${props.class ?? ""}`}
      search={{ placeholder: language.t("dialog.model.search.placeholder"), autofocus: true, action: props.action }}
      emptyMessage={language.t("dialog.model.empty")}
      key={(x) => `${x.provider.id}:${x.id}`}
      items={models}
      current={model.current()}
      filterKeys={["provider.name", "name", "id"]}
      sortBy={compareModels}
      groupBy={(x) => x.provider.name}
      sortGroupsBy={(a, b) => {
        const aProvider = a.items[0].provider.id
        const bProvider = b.items[0].provider.id
        if (popularProviders.includes(aProvider) && !popularProviders.includes(bProvider)) return -1
        if (!popularProviders.includes(aProvider) && popularProviders.includes(bProvider)) return 1
        return popularProviders.indexOf(aProvider) - popularProviders.indexOf(bProvider)
      }}
      itemWrapper={(item, node) => (
        <Tooltip
          class="w-full"
          placement="right-start"
          gutter={12}
          openDelay={0}
          value={<ModelTooltip model={item} latest={item.latest} free={isFree(item.cost)} />}
        >
          {node}
        </Tooltip>
      )}
      onSelect={(x) => {
        model.set(x ? { modelID: x.id, providerID: x.provider.id } : undefined, {
          recent: true,
        })
        props.onSelect()
      }}
    >
      {(i) => (
        <div class="w-full flex items-center gap-x-2 text-13-regular">
          <ModelLabel model={i} />
          <Show when={isFree(i.cost)}>
            <Tag>{language.t("model.tag.free")}</Tag>
          </Show>
          <Show when={i.latest}>
            <Tag>{language.t("model.tag.latest")}</Tag>
          </Show>
        </div>
      )}
    </List>
  )
}

type ModelSelectorTriggerProps = Omit<ComponentProps<typeof Kobalte.Trigger>, "as" | "ref">
type ModelSelectorTrigger = (props: ModelSelectorTriggerProps) => JSX.Element
type Dismiss = "escape" | "outside" | "select" | "manage" | "provider"

export function ModelSelectorPopover(props: {
  provider?: string
  model?: ModelState
  trigger: ModelSelectorTrigger
  onClose?: (cause: "escape" | "select") => void
}) {
  const [store, setStore] = createStore<{
    open: boolean
    dismiss: Dismiss | null
  }>({
    open: false,
    dismiss: null,
  })
  const dialog = useDialog()
  const local = useLocal()
  const directory = () => decode64(local.slug())

  const close = (dismiss: Dismiss) => {
    setStore("dismiss", dismiss)
    setStore("open", false)
  }

  const handleManage = () => {
    close("manage")
    void import("./dialog-manage-models").then((x) => {
      dialog.show(() => <x.DialogManageModels />)
    })
  }

  const handleConnectProvider = () => {
    close("provider")
    void import("./dialog-connect-provider").then((x) => {
      void dialog.show(() => <x.DialogConnectProvider directory={directory} />)
    })
  }
  const language = useLanguage()

  return (
    <Kobalte
      open={store.open}
      onOpenChange={(next) => {
        if (next) setStore("dismiss", null)
        setStore("open", next)
      }}
      modal={false}
      placement="top-start"
      gutter={4}
    >
      <Kobalte.Trigger as={props.trigger} />
      <Kobalte.Portal>
        <Kobalte.Content
          class="w-72 h-80 flex flex-col p-2 rounded-md border border-border-base bg-surface-raised-stronger-non-alpha shadow-md z-50 outline-none overflow-hidden"
          onEscapeKeyDown={(event) => {
            close("escape")
            event.preventDefault()
            event.stopPropagation()
          }}
          onPointerDownOutside={() => close("outside")}
          onFocusOutside={() => close("outside")}
          onCloseAutoFocus={(event) => {
            const dismiss = store.dismiss
            if (dismiss === "outside") event.preventDefault()
            if (dismiss === "escape" || dismiss === "select") {
              event.preventDefault()
              props.onClose?.(dismiss)
            }
            setStore("dismiss", null)
          }}
        >
          <Kobalte.Title class="sr-only">{language.t("dialog.model.select.title")}</Kobalte.Title>
          <ModelList
            provider={props.provider}
            model={props.model}
            onSelect={() => close("select")}
            class="p-1"
            action={
              <div class="flex items-center gap-1">
                <Tooltip placement="top" value={language.t("command.provider.connect")}>
                  <IconButton
                    icon="plus-small"
                    variant="ghost"
                    iconSize="normal"
                    class="size-6"
                    aria-label={language.t("command.provider.connect")}
                    onClick={handleConnectProvider}
                  />
                </Tooltip>
                <Tooltip placement="top" value={language.t("dialog.model.manage")}>
                  <IconButton
                    icon="sliders"
                    variant="ghost"
                    iconSize="normal"
                    class="size-6"
                    aria-label={language.t("dialog.model.manage")}
                    onClick={handleManage}
                  />
                </Tooltip>
              </div>
            }
          />
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}

export function ModelSelectorPopoverV2(props: {
  provider?: string
  model?: ModelState
  trigger: ModelSelectorTrigger
  onClose?: () => void
}) {
  const dialog = useDialog()
  const controller = createModelSelectorController({
    model: props.model,
    provider: () => props.provider,
    onSelect: () => props.onClose?.(),
  })

  return (
    <ModelSelectorPopoverV2View
      trigger={props.trigger}
      models={controller.models}
      providers={controller.providers}
      groups={controller.groups}
      current={controller.current}
      select={controller.select}
      onManage={() => {
        void import("./dialog-manage-models").then((module) => {
          void dialog.show(() => <module.DialogManageModelsV2 />)
        })
      }}
      onClose={() => props.onClose?.()}
    />
  )
}

function createModelSelectorController(input: {
  provider: () => string | undefined
  model?: ModelState
  onSelect: () => void
}) {
  const model = input.model ?? useLocal().model
  // Pre-sort once whenever the catalog changes instead of sorting on every keystroke.
  const allModels = createMemo(() =>
    model
      .list()
      .filter((item) => !isRetiredModelProvider(item.provider.id))
      .filter((item) => model.visible({ modelID: item.id, providerID: item.provider.id }))
      .filter((item) => (input.provider() ? item.provider.id === input.provider() : true))
      .sort(compareModels),
  )

  const providers = createMemo(() => {
    const byProvider = new Map<string, { id: string; name: string; count: number; sample: ModelItem }>()
    for (const item of allModels()) {
      const existing = byProvider.get(item.provider.id)
      if (existing) {
        existing.count += 1
        continue
      }
      byProvider.set(item.provider.id, { id: item.provider.id, name: item.provider.name, count: 1, sample: item })
    }
    return Array.from(byProvider.values())
      .sort((a, b) => sortModelGroups({ category: a.id, items: [a.sample] }, { category: b.id, items: [b.sample] }))
      .map(({ id, name, count }) => ({ id, name, count }))
  })

  return {
    providers,
    models: (search: string | undefined, providerFilter: string | undefined) => {
      const query = (search ?? "").trim()
      const provider = providerFilter ?? "all"
      const scoped = provider === "all" ? allModels() : allModels().filter((item) => item.provider.id === provider)
      if (!query) return scoped
      return scoped.filter((item) => matchesModelSearch(query, [item.name, item.id, item.provider.name]))
    },
    groups: (models: ModelItem[]) => {
      const byProvider = new Map<string, ModelItem[]>()
      for (const item of models) {
        const list = byProvider.get(item.provider.id)
        if (list) {
          list.push(item)
          continue
        }
        byProvider.set(item.provider.id, [item])
      }
      return Array.from(byProvider, ([category, items]) => ({ category, items })).sort(sortModelGroups)
    },
    current: () => {
      const value = model.current()
      return value ? modelKey(value) : undefined
    },
    select: (item: ModelItem) => {
      model.set({ modelID: item.id, providerID: item.provider.id }, { recent: true })
      input.onSelect()
    },
  }
}

function ModelSelectorPopoverV2View(props: {
  trigger: ModelSelectorTrigger
  providers: () => { id: string; name: string; count: number }[]
  models: (search: string, providerFilter: string) => ModelItem[]
  groups: (models: ModelItem[]) => { category: string; items: ModelItem[] }[]
  current: () => string | undefined
  select: (item: ModelItem) => void
  onManage: () => void
  onClose: () => void
}) {
  const language = useLanguage()
  const [store, setStore] = createStore({
    open: false,
    search: "",
    provider: "all",
    active: "",
    detail: undefined as { key: string; top: number; left: number } | undefined,
    visibleLimit: INITIAL_VISIBLE_ROWS,
  })
  let searchRef: HTMLInputElement | undefined
  let contentRef: HTMLDivElement | undefined
  const dismiss = createMenuDismissController(() => contentRef)

  const deferredSearch = createDeferred(() => (store.search ?? "").trim())
  const models = createMemo(() => props.models(deferredSearch() ?? "", store.provider ?? "all"))
  const groups = createMemo(() => props.groups(models()))
  const isOverview = () => (store.provider ?? "all") === "all" && !(deferredSearch() ?? "") && props.providers().length > 1

  // In "All" overview mode, cap huge providers to PREVIEW_PER_PROVIDER rows (always keeping the current model visible).
  // In single-provider or search mode, window rows incrementally so even 500-model providers open in < 2ms.
  const displayGroups = createMemo(() => {
    const currentKey = props.current()
    if (isOverview()) {
      return groups().map((group) => {
        if (group.items.length <= PREVIEW_PER_PROVIDER) {
          return { ...group, total: group.items.length, shown: group.items }
        }
        const preview = group.items.slice(0, PREVIEW_PER_PROVIDER)
        if (currentKey && !preview.some((item) => modelKey(item) === currentKey)) {
          const selected = group.items.find((item) => modelKey(item) === currentKey)
          if (selected) preview[preview.length - 1] = selected
        }
        return { ...group, total: group.items.length, shown: preview }
      })
    }
    let remaining = store.visibleLimit
    const windowed: { category: string; items: ModelItem[]; total: number; shown: ModelItem[] }[] = []
    for (const group of groups()) {
      if (remaining <= 0) break
      const shown = group.items.length <= remaining ? group.items : group.items.slice(0, remaining)
      remaining -= shown.length
      windowed.push({ ...group, total: group.items.length, shown })
    }
    return windowed
  })

  const visibleModels = createMemo(() => displayGroups().flatMap((group) => group.shown))
  const hasMoreRows = () => !isOverview() && models().length > store.visibleLimit
  const keys = createMemo(() => [...visibleModels().map(modelKey), manageKey])

  const initialActive = () => {
    const selected = props.current()
    const options = keys()
    if (selected && options.includes(selected)) return selected
    return options[0] ?? ""
  }
  const activeItem = () =>
    store.active ? contentRef?.querySelector<HTMLElement>(`[data-option-key="${CSS.escape(store.active)}"]`) : undefined

  const setOpen = (open: boolean) => {
    if (open) {
      dismiss.allowTriggerRestore()
      setStore({
        open: true,
        provider: "all",
        visibleLimit: INITIAL_VISIBLE_ROWS,
        active: initialActive(),
        detail: undefined,
      })
      requestAnimationFrame(() => {
        searchRef?.focus()
        activeItem()?.scrollIntoView({ block: "nearest" })
      })
      return
    }
    setStore({ open: false, search: "", provider: "all", active: "", detail: undefined, visibleLimit: INITIAL_VISIBLE_ROWS })
  }
  const selectModel = (item: ModelItem) => {
    dismiss.preventTriggerRestore()
    setOpen(false)
    dismiss.afterClose(() => props.select(item))
  }
  const manage = () => {
    dismiss.preventTriggerRestore()
    setOpen(false)
    dismiss.afterClose(props.onManage)
  }
  const selectActive = () => {
    const item = visibleModels().find((item) => modelKey(item) === store.active)
    if (item) {
      selectModel(item)
      return
    }
    if (store.active === manageKey) manage()
  }
  const moveActive = (delta: number) => {
    const options = keys()
    if (options.length === 0) return
    const index = options.indexOf(store.active)
    const start = index === -1 ? 0 : index
    setStore("active", options[(start + delta + options.length) % options.length])
    queueMicrotask(() => activeItem()?.scrollIntoView({ block: "nearest" }))
  }
  const setSearch = (value: string) => {
    setStore({ search: value, visibleLimit: INITIAL_VISIBLE_ROWS })
  }
  const selectProvider = (providerID: string) => {
    const next = store.provider === providerID ? "all" : providerID
    void startTransition(() => {
      setStore({ provider: next, visibleLimit: INITIAL_VISIBLE_ROWS, detail: undefined })
    })
    requestAnimationFrame(() => searchRef?.focus())
  }

  // Keep active highlight synced when filtered results change.
  createEffect(() => {
    if (!store.open) return
    const options = keys()
    if (options.length === 0) return
    if (store.active && options.includes(store.active)) return
    setStore("active", initialActive())
  })

  createEffect(() => {
    if (!store.open) return
    createEventListener(
      document,
      "keydown",
      (event: KeyboardEvent) => handleDocumentSearchKeydown(searchRef, event, store.search, setSearch),
      true,
    )
  })

  return (
    <MenuV2 open={store.open} modal={false} placement="top-start" gutter={6} onOpenChange={setOpen}>
      <MenuV2.Trigger as={props.trigger} />
      <MenuV2.Portal>
        <MenuV2.Content
          ref={(element: HTMLDivElement) => (contentRef = element)}
          class="w-[320px] overflow-hidden rounded-lg border border-v2-border-border-base bg-v2-background-bg-base !p-0 shadow-lg focus:outline-none"
          onPointerDownOutside={dismiss.preventTriggerRestore}
          onFocusOutside={dismiss.preventTriggerRestore}
          onCloseAutoFocus={dismiss.onCloseAutoFocus}
          onPointerLeave={() => setStore("detail", undefined)}
        >
          <div class="flex flex-col p-1">
            <div class="flex h-8 items-center gap-2 rounded-md bg-v2-background-bg-layer-01 px-2.5 text-v2-icon-icon-muted">
              <Icon name="magnifying-glass" size="small" class="shrink-0" />
              <input
                ref={(el) => (searchRef = el)}
                value={store.search}
                placeholder={language.t("dialog.model.search.placeholder")}
                class="h-7 min-w-0 flex-1 border-0 bg-transparent text-[13px] font-[440] leading-5 tracking-[-0.04px] text-v2-text-text-base outline-none placeholder:text-v2-text-text-faint"
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
                autocapitalize="off"
                onInput={(event) => setSearch(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Tab") return
                  event.stopPropagation()
                  if (event.key === "Escape") {
                    event.preventDefault()
                    dismiss.preventTriggerRestore()
                    setOpen(false)
                    dismiss.afterClose(props.onClose)
                    return
                  }
                  if (event.altKey || event.metaKey) return
                  if (event.key === "ArrowDown") {
                    event.preventDefault()
                    moveActive(1)
                    return
                  }
                  if (event.key === "ArrowUp") {
                    event.preventDefault()
                    moveActive(-1)
                    return
                  }
                  if (event.key === "Enter" && !event.isComposing) {
                    event.preventDefault()
                    selectActive()
                  }
                }}
              />
              <Show when={store.search.trim()}>
                <button
                  type="button"
                  class="flex size-5 items-center justify-center rounded-sm text-v2-icon-icon-muted hover:bg-v2-overlay-simple-overlay-hover"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => setSearch("")}
                  aria-label={language.t("common.clear")}
                >
                  <Icon name="close" size="small" />
                </button>
              </Show>
            </div>
            <Show when={props.providers().length > 1}>
              <div class="mt-1 flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <button
                  type="button"
                  class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium transition-colors"
                  classList={{
                    "border-v2-border-border-strong bg-v2-background-bg-layer-02 text-v2-text-text-base":
                      store.provider === "all",
                    "border-transparent bg-transparent text-v2-text-text-muted hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base":
                      store.provider !== "all",
                  }}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => selectProvider("all")}
                >
                  All
                </button>
                <For each={props.providers()}>
                  {(provider) => (
                    <button
                      type="button"
                      class="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-colors"
                      classList={{
                        "border-v2-border-border-strong bg-v2-background-bg-layer-02 text-v2-text-text-base":
                          store.provider === provider.id,
                        "border-transparent bg-transparent text-v2-text-text-muted hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base":
                          store.provider !== provider.id,
                      }}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => selectProvider(provider.id)}
                    >
                      <ProviderIcon id={provider.id} class="size-3 shrink-0" />
                      <span class="max-w-24 truncate">{provider.name}</span>
                      <span class="tabular-nums text-[10.5px] text-v2-text-text-faint">{provider.count}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <div class="h-px bg-v2-border-border-muted" />
          <ScrollView
            data-slot="model-selector-scroll"
            class="max-h-[300px] min-h-0"
            onScroll={(event) => {
              setStore("detail", undefined)
              const el = event.currentTarget
              if (hasMoreRows() && el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
                setStore("visibleLimit", (limit) => limit + PAGE_VISIBLE_ROWS)
              }
            }}
          >
            <div class="flex flex-col p-1 pt-0">
              <Show
                when={displayGroups().length > 0}
                fallback={
                  <div class="flex h-12 items-center px-3 text-[13px] font-[440] leading-5 tracking-[-0.04px] text-v2-text-text-faint">
                    {language.t("dialog.model.empty")}
                  </div>
                }
              >
                <For each={displayGroups()}>
                  {(group) => (
                    <MenuV2.Group>
                      <MenuV2.GroupLabel class="sticky top-0 z-10 flex items-center gap-2 bg-v2-background-bg-base px-2.5 py-1.5">
                        <ProviderIcon id={group.category} class="size-3.5 shrink-0" />
                        <span class="min-w-0 flex-1 truncate">{group.items[0].provider.name}</span>
                        <span class="shrink-0 text-[11px] font-normal tabular-nums text-v2-text-text-faint">
                          {group.total}
                        </span>
                      </MenuV2.GroupLabel>
                      <MenuV2.RadioGroup value={props.current()}>
                        <For each={group.shown}>
                          {(item) => (
                            <MenuV2.RadioItem
                              value={modelKey(item)}
                              data-option-key={modelKey(item)}
                              data-selected-model={props.current() === modelKey(item) ? true : undefined}
                              style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 30px" }}
                              class="scroll-my-6 w-full"
                              classList={{
                                "!bg-[var(--v2-glass-surface-hover)]":
                                  store.active === modelKey(item) && props.current() !== modelKey(item),
                              }}
                              onMouseEnter={(event: MouseEvent & { currentTarget: HTMLElement }) => {
                                const row = event.currentTarget.getBoundingClientRect()
                                const menu = contentRef?.getBoundingClientRect()
                                setStore({
                                  active: modelKey(item),
                                  detail: menu && { key: modelKey(item), top: row.top, left: menu.right + 6 },
                                })
                              }}
                              onSelect={() => selectModel(item)}
                            >
                              <ModelLabel model={item} />
                              <Show when={isFree(item.cost)}>
                                <TagV2 class="shrink-0">{language.t("model.tag.free")}</TagV2>
                              </Show>
                              <Show when={item.latest}>
                                <TagV2 class="shrink-0">{language.t("model.tag.latest")}</TagV2>
                              </Show>
                            </MenuV2.RadioItem>
                          )}
                        </For>
                      </MenuV2.RadioGroup>
                      <Show when={isOverview() && group.total > group.shown.length}>
                        <button
                          type="button"
                          class="mt-0.5 flex h-7 w-full items-center justify-between rounded-md px-2.5 text-[11.5px] font-medium text-v2-text-text-muted transition-colors hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base"
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => selectProvider(group.category)}
                        >
                          <span>Show all {group.total} models</span>
                          <Icon name="chevron-right" size="small" class="size-3 text-v2-text-text-faint" />
                        </button>
                      </Show>
                    </MenuV2.Group>
                  )}
                </For>
                <Show when={hasMoreRows()}>
                  <button
                    type="button"
                    class="mt-1 flex h-7 w-full items-center justify-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-[11.5px] font-medium text-v2-text-text-muted transition-colors hover:border-v2-border-border-base hover:text-v2-text-text-base"
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => setStore("visibleLimit", (limit) => limit + PAGE_VISIBLE_ROWS)}
                  >
                    Show more ({models().length - store.visibleLimit} remaining)
                  </button>
                </Show>
              </Show>
            </div>
          </ScrollView>
          <div class="h-px bg-v2-border-border-muted" />
          <div class="flex flex-col p-1">
            <MenuV2.Item
              data-option-key={manageKey}
              classList={{ "!bg-[var(--v2-glass-surface-hover)]": store.active === manageKey }}
              onMouseEnter={() => setStore({ active: manageKey, detail: undefined })}
              onSelect={manage}
            >
              <Icon name="outline-sliders" size="small" />
              <span class="min-w-0 flex-1 truncate leading-5">{language.t("dialog.model.manage")}</span>
            </MenuV2.Item>
          </div>
        </MenuV2.Content>
      </MenuV2.Portal>
      {/* One shared detail panel instead of a tooltip per row keeps opening the menu cheap. */}
      <Show when={store.open && store.detail}>
        {(detail) => (
          <Show when={visibleModels().find((item) => modelKey(item) === detail().key)}>
            {(item) => (
              <Portal>
                <div
                  data-component="tooltip-v2"
                  class="pointer-events-none fixed z-[70]"
                  style={{ top: `${Math.min(detail().top, window.innerHeight - 240)}px`, left: `${detail().left}px` }}
                >
                  <ModelTooltip
                    model={item()}
                    latest={item().latest}
                    free={isFree(item().cost)}
                    v2
                  />
                </div>
              </Portal>
            )}
          </Show>
        )}
      </Show>
    </MenuV2>
  )
}

export const DialogSelectModel: Component<{ provider?: string; model?: ModelState }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const local = useLocal()
  const directory = () => decode64(local.slug())

  const provider = () => {
    void import("./dialog-connect-provider").then((x) => {
      void dialog.show(() => <x.DialogConnectProvider directory={directory} />)
    })
  }

  const manage = () => {
    void import("./dialog-manage-models").then((x) => {
      dialog.show(() => <x.DialogManageModels />)
    })
  }

  return (
    <Dialog
      title={language.t("dialog.model.select.title")}
      action={
        <Button class="h-7 -my-1 text-14-medium" icon="plus-small" tabIndex={-1} onClick={provider}>
          {language.t("command.provider.connect")}
        </Button>
      }
    >
      <ModelList provider={props.provider} model={props.model} onSelect={() => dialog.close()} />
      <Button variant="ghost" class="ml-3 mt-5 mb-6 text-text-base self-start" onClick={manage}>
        {language.t("dialog.model.manage")}
      </Button>
    </Dialog>
  )
}
