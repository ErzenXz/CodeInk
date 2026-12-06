import { createDeferred, createEffect, createMemo, createSignal, For, onCleanup, Show, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@codeink/ui/v2/icon"
import { MenuV2 } from "@codeink/ui/v2/menu-v2"
import { TextInputV2 } from "@codeink/ui/v2/text-input-v2"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { ServerConnection } from "@/context/server"
import { useTabs } from "@/context/tabs"
import { displayName, roots } from "@/pages/layout/helpers"
import { HubCard, HubEmpty, HubPage } from "./hub-page"

const DAY_MS = 24 * 60 * 60 * 1000
const INITIAL_VISIBLE = 60
const PAGE_SIZE = 80
const buckets = ["today", "yesterday", "week", "month", "older"] as const
type Bucket = (typeof buckets)[number]

type IndexedChat = {
  key: string
  server: ServerConnection.Key
  id: string
  title: string
  project: string
  projectName: string
  updated: number
  bucket: Bucket
  haystack: string
  relativeTime: string
}

function formatRelativeMs(
  diffMs: number,
  t: (
    key:
      | "common.time.justNow"
      | "common.time.minutesAgo.short"
      | "common.time.hoursAgo.short"
      | "common.time.daysAgo.short",
    params?: Record<string, string | number>,
  ) => string,
) {
  const seconds = Math.floor(diffMs / 1000)
  if (seconds < 60) return t("common.time.justNow")
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t("common.time.minutesAgo.short", { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t("common.time.hoursAgo.short", { count: hours })
  return t("common.time.daysAgo.short", { count: Math.floor(hours / 24) })
}

function classifyBucket(updated: number, startOfToday: number): Bucket {
  if (updated >= startOfToday) return "today"
  if (updated >= startOfToday - DAY_MS) return "yesterday"
  if (updated >= startOfToday - 7 * DAY_MS) return "week"
  if (updated >= startOfToday - 30 * DAY_MS) return "month"
  return "older"
}

export default function LibraryPage() {
  const global = useGlobal()
  const tabs = useTabs()
  const language = useLanguage()
  const [state, setState] = createStore({ query: "", project: "all" })
  const [visibleLimit, setVisibleLimit] = createSignal(INITIAL_VISIBLE)
  let sentinel: HTMLDivElement | undefined

  const deferredNeedle = createDeferred(() => state.query.trim().toLowerCase())

  // Reset pagination window when filters change so the top results always paint in < 2ms.
  createEffect(() => {
    deferredNeedle()
    state.project
    setVisibleLimit(INITIAL_VISIBLE)
  })

  // Collect, pre-index, pre-bucket, and sort ONCE instead of per-directory and per-keystroke.
  const chats = createMemo<IndexedChat[]>(() => {
    const now = Date.now()
    const startOfToday = new Date(now).setHours(0, 0, 0, 0)
    const fallbackTitle = language.t("session.tab.unknown")
    const items: IndexedChat[] = []

    for (const conn of global.servers.list()) {
      const server = ServerConnection.key(conn)
      const ctx = global.ensureServerCtx(conn)
      for (const info of ctx.projects.list()) {
        const project = `${server}\n${info.worktree}`
        const projectName = displayName(info)
        const directories = new Set([info.worktree, ...(info.sandboxes ?? [])])
        for (const directory of directories) {
          const store = ctx.sync.child(directory, { bootstrap: false })[0]
          for (const session of roots(store)) {
            const title = session.title || fallbackTitle
            const updated = session.time.updated ?? session.time.created
            items.push({
              key: `${server}\n${session.id}`,
              server,
              id: session.id,
              title,
              project,
              projectName,
              updated,
              bucket: classifyBucket(updated, startOfToday),
              haystack: `${title}\n${projectName}`.toLowerCase(),
              relativeTime: formatRelativeMs(now - updated, language.t),
            })
          }
        }
      }
    }

    items.sort((a, b) => b.updated - a.updated)
    return items
  })

  const projects = createMemo(() => {
    const map = new Map<string, string>()
    for (const chat of chats()) {
      if (!map.has(chat.project)) map.set(chat.project, chat.projectName)
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  })

  // Single linear pass over pre-sorted chats: no re-sorting, no 5x re-filtering, no toLowerCase per keystroke.
  const filtered = createMemo(() => {
    const needle = deferredNeedle()
    const project = state.project
    const grouped: Record<Bucket, IndexedChat[]> = {
      today: [],
      yesterday: [],
      week: [],
      month: [],
      older: [],
    }
    let total = 0
    for (const chat of chats()) {
      if (project !== "all" && chat.project !== project) continue
      if (needle && !chat.haystack.includes(needle)) continue
      grouped[chat.bucket].push(chat)
      total += 1
    }
    return {
      total,
      groups: buckets
        .map((key) => ({ key, items: grouped[key] }))
        .filter((group) => group.items.length > 0),
    }
  })

  // Only mount rows up to visibleLimit so even 5,000+ chats open instantaneously.
  const visibleGroups = createMemo(() => {
    let remaining = visibleLimit()
    const result: { key: Bucket; total: number; items: IndexedChat[] }[] = []
    for (const group of filtered().groups) {
      if (remaining <= 0) break
      const slice = group.items.length <= remaining ? group.items : group.items.slice(0, remaining)
      remaining -= slice.length
      result.push({ key: group.key, total: group.items.length, items: slice })
    }
    return result
  })

  const hasMore = () => filtered().total > visibleLimit()

  // Automatically expand the visible window as the user scrolls near the bottom.
  createEffect(() => {
    if (!hasMore() || !sentinel || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleLimit((limit) => limit + PAGE_SIZE)
        }
      },
      { rootMargin: "400px 0px" },
    )
    observer.observe(sentinel)
    onCleanup(() => observer.disconnect())
  })

  const open = (chat: { server: ServerConnection.Key; id: string }) =>
    tabs.select(tabs.addSessionTab({ server: chat.server, sessionId: chat.id }))

  return (
    <HubPage title={language.t("hub.library.title")} description={language.t("hub.library.description")}>
      <div class="mb-6 flex items-center gap-2">
        <TextInputV2
          class="!w-auto !flex-1"
          appearance="large"
          leadingIcon={<Icon name="magnifying-glass" size="small" />}
          placeholder={language.t("hub.library.search")}
          aria-label={language.t("hub.library.search")}
          value={state.query}
          onInput={(event) => setState("query", event.currentTarget.value)}
        />
        <MenuV2 placement="bottom-end" gutter={4}>
          <MenuV2.Trigger
            as="button"
            type="button"
            class="flex h-8 max-w-56 shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2.5 text-[13px] text-v2-text-text-muted transition-colors hover:border-v2-border-border-muted hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base"
          >
            <span class="truncate">
              {projects().find(([key]) => key === state.project)?.[1] ?? language.t("hub.library.allProjects")}
            </span>
            <Icon name="chevron-down" size="small" class="shrink-0" />
          </MenuV2.Trigger>
          <MenuV2.Portal>
            <MenuV2.Content class="max-h-80 min-w-[200px] overflow-y-auto">
              <MenuV2.RadioGroup
                value={state.project}
                onChange={(value) => void startTransition(() => setState("project", value))}
              >
                <MenuV2.RadioItem value="all">{language.t("hub.library.allProjects")}</MenuV2.RadioItem>
                <For each={projects()}>{([key, name]) => <MenuV2.RadioItem value={key}>{name}</MenuV2.RadioItem>}</For>
              </MenuV2.RadioGroup>
            </MenuV2.Content>
          </MenuV2.Portal>
        </MenuV2>
      </div>
      <Show
        when={filtered().total > 0}
        fallback={
          <HubEmpty>
            {chats().length > 0 ? language.t("hub.library.noResults") : language.t("hub.library.empty")}
          </HubEmpty>
        }
      >
        <div class="flex flex-col gap-7">
          <For each={visibleGroups()}>
            {(group) => (
              <section class="flex flex-col gap-2">
                <h2 class="flex items-center gap-2 px-1 text-12-medium text-v2-text-text-faint">
                  <span>{language.t(`hub.library.${group.key}`)}</span>
                  <span class="tabular-nums opacity-70">{group.total}</span>
                </h2>
                <HubCard>
                  <For each={group.items}>
                    {(chat) => (
                      <button
                        type="button"
                        style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 48px" }}
                        class="flex h-12 w-full min-w-0 items-center gap-3 border-b-[0.5px] border-v2-border-border-muted px-4 text-left transition-colors duration-100 last:border-b-0 hover:bg-v2-background-bg-layer-02/70"
                        onClick={() => open(chat)}
                      >
                        <span class="min-w-0 flex-1 truncate text-[13px] font-[450] text-v2-text-text-base">
                          {chat.title}
                        </span>
                        <span class="flex shrink-0 items-center gap-1.5 text-12-regular text-v2-text-text-faint">
                          <Icon name="folder" size="small" />
                          <span class="max-w-40 truncate">{chat.projectName}</span>
                        </span>
                        <span class="w-16 shrink-0 text-right text-12-regular tabular-nums text-v2-text-text-faint">
                          {chat.relativeTime}
                        </span>
                      </button>
                    )}
                  </For>
                </HubCard>
              </section>
            )}
          </For>
          <Show when={hasMore()}>
            <div ref={sentinel} class="flex justify-center py-2">
              <button
                type="button"
                class="rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-1.5 text-[12px] font-medium text-v2-text-text-muted transition-colors hover:border-v2-border-border-base hover:text-v2-text-text-base"
                onClick={() => setVisibleLimit((limit) => limit + PAGE_SIZE)}
              >
                Show more ({filtered().total - visibleLimit()} remaining)
              </button>
            </div>
          </Show>
        </div>
      </Show>
    </HubPage>
  )
}
