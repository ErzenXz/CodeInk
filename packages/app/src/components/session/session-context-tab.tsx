import { createDeferred, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import type { JSX } from "solid-js"
import { useSync } from "@/context/sync"
import { checksum } from "@codeink/core/util/encode"
import { findLast } from "@codeink/core/util/array"
import { same } from "@/utils/same"
import { Icon } from "@codeink/ui/v2/icon"
import { ProviderIcon } from "@codeink/ui/provider-icon"
import { File } from "@codeink/session-ui/file"
import { Markdown } from "@codeink/session-ui/markdown"
import { ScrollView } from "@codeink/ui/scroll-view"
import type { Message, Part, UserMessage } from "@codeink/sdk/v2/client"
import { showToast } from "@/utils/toast"
import { downloadSessionExport, fetchSessionExport, sessionExportFilename } from "@/utils/session-export"
import { useLanguage } from "@/context/language"
import { useProviders } from "@/hooks/use-providers"
import { useSDK } from "@/context/sdk"
import { useSessionLayout } from "@/pages/session/session-layout"
import { getSessionContext, getSessionCost } from "./session-context-metrics"
import { estimateSessionContextBreakdown, type SessionContextBreakdownKey } from "./session-context-breakdown"
import { createSessionContextFormatter } from "./session-context-format"

const BREAKDOWN_COLOR: Record<SessionContextBreakdownKey, string> = {
  system: "var(--syntax-info, #3b82f6)",
  user: "var(--syntax-success, #22c55e)",
  assistant: "var(--syntax-property, #a855f7)",
  tool: "var(--syntax-warning, #f59e0b)",
  other: "var(--syntax-comment, #71717a)",
}

function estimateCharsFromParts(parts: Part[]) {
  let chars = 0
  for (const part of parts) {
    if (part.type === "text" || part.type === "reasoning") {
      chars += part.text?.length ?? 0
      continue
    }
    if (part.type === "tool") {
      chars += JSON.stringify(part.state.input ?? "").length
      if ("output" in part.state && typeof part.state.output === "string") chars += part.state.output.length
    }
  }
  return chars
}

function messagePreview(parts: Part[]) {
  for (const part of parts) {
    if (part.type === "text" && part.text?.trim()) return part.text.trim().replace(/\s+/g, " ").slice(0, 80)
  }
  const toolCount = parts.filter((part) => part.type === "tool").length
  if (toolCount > 0) return `${toolCount} tool call${toolCount === 1 ? "" : "s"}`
  return ""
}

function StatCard(props: { label: string; value: JSX.Element; sub?: JSX.Element }) {
  return (
    <div class="flex min-w-0 flex-col gap-1 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3.5 py-2.5">
      <div class="truncate text-[11px] font-medium text-v2-text-text-faint">{props.label}</div>
      <div class="truncate text-[13.5px] font-semibold tabular-nums text-v2-text-text-base">{props.value}</div>
      <Show when={props.sub}>
        <div class="truncate text-[11px] tabular-nums text-v2-text-text-faint">{props.sub}</div>
      </Show>
    </div>
  )
}

function RawMessageContent(props: { message: Message; getParts: (id: string) => Part[]; onRendered: () => void }) {
  const file = createMemo(() => {
    const parts = props.getParts(props.message.id)
    const contents = JSON.stringify({ message: props.message, parts }, null, 2)
    return {
      name: `${props.message.role}-${props.message.id}.json`,
      contents,
      cacheKey: checksum(contents),
    }
  })

  return (
    <File
      mode="text"
      file={file()}
      overflow="wrap"
      class="select-text"
      onRendered={() => requestAnimationFrame(props.onRendered)}
    />
  )
}

function RawMessageRow(props: {
  message: Message
  getParts: (id: string) => Part[]
  onRendered: () => void
  time: (value: number | undefined) => string
}) {
  const [open, setOpen] = createSignal(false)
  const parts = () => props.getParts(props.message.id)
  const preview = createMemo(() => messagePreview(parts()))

  const copyJson = (event: MouseEvent) => {
    event.stopPropagation()
    const payload = JSON.stringify({ message: props.message, parts: parts() }, null, 2)
    void navigator.clipboard?.writeText(payload)
    showToast({ title: "Copied message JSON" })
  }

  return (
    <div style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 42px" }}>
      <button
        type="button"
        class="flex w-full min-w-0 items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-v2-background-bg-layer-02/60"
        aria-expanded={open()}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          class="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide"
          classList={{
            "bg-v2-background-bg-layer-02 text-v2-text-text-base": props.message.role === "user",
            "bg-v2-background-bg-base text-v2-text-text-muted border border-v2-border-border-muted":
              props.message.role !== "user",
          }}
        >
          {props.message.role}
        </span>
        <span class="min-w-0 flex-1 truncate text-[12px] text-v2-text-text-muted">
          {preview() || props.message.id}
        </span>
        <span class="shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">{parts().length}p</span>
        <span class="shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">
          {props.time(props.message.time.created)}
        </span>
        <span
          role="button"
          tabIndex={0}
          title="Copy JSON"
          class="flex size-6 shrink-0 items-center justify-center rounded text-v2-text-text-faint hover:bg-v2-background-bg-base hover:text-v2-text-text-base"
          onClick={copyJson}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return
            event.preventDefault()
            event.stopPropagation()
            const payload = JSON.stringify({ message: props.message, parts: parts() }, null, 2)
            void navigator.clipboard?.writeText(payload)
            showToast({ title: "Copied message JSON" })
          }}
        >
          <Icon name="copy" size="small" class="size-3" />
        </span>
        <span
          class="shrink-0 text-[10px] text-v2-text-text-faint transition-transform duration-150"
          classList={{ "rotate-90": open() }}
        >
          ▸
        </span>
      </button>
      <Show when={open()}>
        <div class="border-t border-v2-border-border-muted bg-v2-background-bg-base p-3">
          <RawMessageContent message={props.message} getParts={props.getParts} onRendered={props.onRendered} />
        </div>
      </Show>
    </div>
  )
}

const emptyMessages: Message[] = []
const emptyUserMessages: UserMessage[] = []

export function SessionContextTab() {
  const sync = useSync()
  const language = useLanguage()
  const sdk = useSDK()
  const providers = useProviders(() => sdk().directory)
  const { params, view } = useSessionLayout()

  const info = createMemo(() => (params.id ? sync().session.get(params.id) : undefined))

  const messages = createMemo(
    () => {
      const id = params.id
      if (!id) return emptyMessages
      return (sync().data.message[id] ?? []) as Message[]
    },
    emptyMessages,
    { equals: same },
  )

  const userMessages = createMemo(
    () => messages().filter((m) => m.role === "user") as UserMessage[],
    emptyUserMessages,
    { equals: same },
  )

  const visibleUserMessages = createMemo(
    () => {
      const revert = info()?.revert?.messageID
      if (!revert) return userMessages()
      const boundary = userMessages().findIndex((message) => message.id === revert)
      return boundary < 0 ? userMessages() : userMessages().slice(0, boundary)
    },
    emptyUserMessages,
    { equals: same },
  )

  const usd = createMemo(
    () =>
      new Intl.NumberFormat(language.intl(), {
        style: "currency",
        currency: "USD",
      }),
  )

  const providerList = createMemo(() => [...providers.all().values()])
  const ctx = createMemo(() => getSessionContext(messages(), providerList()))
  const formatter = createMemo(() => createSessionContextFormatter(language.intl()))

  // Fallback to the latest user message's model/provider so ACP & brand-new sessions never show empty dashes.
  const fallbackModel = createMemo(() => {
    const lastUser = findLast(visibleUserMessages(), (m) => !!m.model?.providerID)
    if (!lastUser?.model) return undefined
    const provider = providerList().find((item) => item.id === lastUser.model.providerID)
    const model = provider?.models[lastUser.model.modelID]
    return {
      providerID: lastUser.model.providerID,
      providerLabel: provider?.name ?? lastUser.model.providerID.replace(/^local-/, ""),
      modelLabel: model?.name ?? lastUser.model.modelID,
      limit: model?.limit.context || undefined,
    }
  })

  const activeProviderID = createMemo(() => ctx()?.provider?.id ?? ctx()?.message.providerID ?? fallbackModel()?.providerID)
  const providerLabel = createMemo(() => ctx()?.providerLabel ?? fallbackModel()?.providerLabel ?? "—")
  const modelLabel = createMemo(() => ctx()?.modelLabel ?? fallbackModel()?.modelLabel ?? "—")
  const contextLimit = createMemo(() => ctx()?.limit ?? fallbackModel()?.limit)

  const cost = createMemo(() => {
    const value = getSessionCost(info())
    return value === undefined ? "—" : usd().format(value)
  })

  const getParts = (id: string) => (sync().data.part[id] ?? []) as Part[]

  const counts = createDeferred(
    createMemo(() => {
      let user = 0
      let assistant = 0
      let tools = 0
      let estimatedChars = 0
      for (const msg of messages()) {
        if (msg.role === "user") user += 1
        else if (msg.role === "assistant") assistant += 1
        const parts = getParts(msg.id)
        for (const part of parts) {
          if (part.type === "tool") tools += 1
        }
        estimatedChars += estimateCharsFromParts(parts)
      }
      return {
        all: messages().length,
        user,
        assistant,
        tools,
        estimatedTokens: Math.ceil(estimatedChars / 4),
      }
    }),
    { timeoutMs: 250 },
  )

  const systemPrompt = createMemo(() => {
    const msg = findLast(visibleUserMessages(), (m) => !!m.system)
    const system = msg?.system
    if (!system) return
    const trimmed = system.trim()
    if (!trimmed) return
    return trimmed
  })

  // Use reported input/total tokens when available; fall back to character-based estimate so ALL ACP agents work!
  const effectiveTokens = createMemo(() => {
    const reported = ctx()?.total || ctx()?.input
    if (reported && reported > 0) return { count: reported, estimated: false }
    if (counts().estimatedTokens > 0) return { count: counts().estimatedTokens, estimated: true }
    return { count: undefined, estimated: false }
  })

  const usagePercent = createMemo(() => {
    if (ctx()?.usage !== null && ctx()?.usage !== undefined) return ctx()!.usage!
    const limit = contextLimit()
    const used = effectiveTokens().count
    if (!limit || !used) return undefined
    return Math.min(100, Math.round((used / limit) * 100))
  })

  const breakdown = createDeferred(
    createMemo(
      on(
        () => [ctx()?.message.id, ctx()?.input, effectiveTokens().count, messages().length, systemPrompt()],
        () => {
          const input = ctx()?.input || effectiveTokens().count
          if (!input || input <= 0) return []
          return estimateSessionContextBreakdown({
            messages: messages(),
            parts: sync().data.part as Record<string, Part[] | undefined>,
            input,
            systemPrompt: systemPrompt(),
          })
        },
      ),
    ),
    { timeoutMs: 300 },
  )

  const breakdownLabel = (key: SessionContextBreakdownKey) => {
    if (key === "system") return language.t("context.breakdown.system")
    if (key === "user") return language.t("context.breakdown.user")
    if (key === "assistant") return language.t("context.breakdown.assistant")
    if (key === "tool") return language.t("context.breakdown.tool")
    return language.t("context.breakdown.other")
  }

  const exportSession = async () => {
    const sessionID = params.id
    if (!sessionID) return
    try {
      const data = await fetchSessionExport({
        sessionID,
        client: sdk().client,
      })
      const filename = sessionExportFilename(data.info)
      downloadSessionExport(filename, data)
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("toast.session.export.success.title"),
        description: language.t("toast.session.export.success.description", { filename }),
      })
    } catch (err) {
      showToast({
        variant: "error",
        title: language.t("toast.session.export.failed.title"),
        description: err instanceof Error ? err.message : language.t("toast.session.export.failed.description"),
      })
    }
  }

  let scroll: HTMLDivElement | undefined
  let frame: number | undefined
  let pending: { x: number; y: number } | undefined

  const restoreScroll = () => {
    const el = scroll
    if (!el) return
    const s = view().scroll("context")
    if (!s) return
    if (el.scrollTop !== s.y) el.scrollTop = s.y
    if (el.scrollLeft !== s.x) el.scrollLeft = s.x
  }

  const handleScroll = (event: Event & { currentTarget: HTMLDivElement }) => {
    pending = {
      x: event.currentTarget.scrollLeft,
      y: event.currentTarget.scrollTop,
    }
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      const next = pending
      pending = undefined
      if (!next) return
      view().setScroll("context", next)
    })
  }

  createEffect(
    on(
      () => messages().length,
      () => {
        requestAnimationFrame(restoreScroll)
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    if (frame === undefined) return
    cancelAnimationFrame(frame)
  })

  return (
    <ScrollView
      class="@container h-full bg-v2-background-bg-base"
      viewportRef={(el) => {
        scroll = el
        restoreScroll()
      }}
      onScroll={handleScroll}
    >
      <div class="flex flex-col gap-5 px-5 pt-4 pb-10">
        {/* Header + Context Meter Card */}
        <div class="flex flex-col gap-3.5 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4">
          <div class="flex items-start justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <Show when={activeProviderID()}>
                {(id) => (
                  <div class="flex size-8 shrink-0 items-center justify-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-base">
                    <ProviderIcon id={id()} class="size-4" />
                  </div>
                )}
              </Show>
              <div class="flex min-w-0 flex-col">
                <div class="truncate text-[13.5px] font-semibold text-v2-text-text-base">
                  {info()?.title ?? params.id ?? "Session Context"}
                </div>
                <div class="truncate text-[12px] text-v2-text-text-muted">
                  {providerLabel()} · {modelLabel()}
                </div>
              </div>
            </div>
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2.5 text-[11.5px] font-medium text-v2-text-text-muted transition-colors hover:border-v2-border-border-base hover:text-v2-text-text-base"
              onClick={() => void exportSession()}
            >
              <Icon name="download" size="small" class="size-3.5" />
              <span>Export</span>
            </button>
          </div>

          <div class="flex flex-col gap-1.5">
            <div class="flex items-baseline justify-between gap-2 text-[12px]">
              <span class="font-medium text-v2-text-text-muted">
                {effectiveTokens().estimated ? "Estimated context" : language.t("context.breakdown.title")}
              </span>
              <span class="tabular-nums text-v2-text-text-base">
                {effectiveTokens().count !== undefined
                  ? `${effectiveTokens().estimated ? "~" : ""}${formatter().number(effectiveTokens().count)}`
                  : "0"}
                <Show when={contextLimit()}>
                  {(limit) => <span class="text-v2-text-text-faint"> / {formatter().number(limit())}</span>}
                </Show>
                <Show when={usagePercent() !== undefined}>
                  <span class="ml-1.5 text-v2-text-text-faint">({usagePercent()}%)</span>
                </Show>
              </span>
            </div>

            <div class="flex h-2 w-full overflow-hidden rounded-full bg-v2-background-bg-base">
              <Show
                when={breakdown().length > 0}
                fallback={
                  <Show when={usagePercent() !== undefined}>
                    <div
                      class="h-full rounded-full bg-v2-text-text-muted transition-all duration-300"
                      style={{ width: `${usagePercent()}%` }}
                    />
                  </Show>
                }
              >
                <For each={breakdown()}>
                  {(segment) => (
                    <div
                      class="h-full transition-all duration-300"
                      style={{
                        width: `${segment.width}%`,
                        "background-color": BREAKDOWN_COLOR[segment.key],
                      }}
                    />
                  )}
                </For>
              </Show>
            </div>

            <Show when={breakdown().length > 0}>
              <div class="mt-0.5 flex flex-wrap gap-x-3 gap-y-1">
                <For each={breakdown()}>
                  {(segment) => (
                    <div class="flex items-center gap-1.5 text-[11px] text-v2-text-text-muted">
                      <span
                        class="size-2 shrink-0 rounded-[2px]"
                        style={{ "background-color": BREAKDOWN_COLOR[segment.key] }}
                      />
                      <span>{breakdownLabel(segment.key)}</span>
                      <span class="tabular-nums text-v2-text-text-faint">
                        {segment.percent.toLocaleString(language.intl())}%
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </div>

        {/* Clean Compact Metrics Grid */}
        <div class="grid grid-cols-2 @[28rem]:grid-cols-3 gap-2.5">
          <StatCard
            label={language.t("context.stats.messages")}
            value={counts().all.toLocaleString(language.intl())}
            sub={`${counts().user} user · ${counts().assistant} assistant`}
          />
          <StatCard
            label="Tool calls"
            value={counts().tools.toLocaleString(language.intl())}
            sub={ctx()?.reasoning ? `${formatter().number(ctx()?.reasoning)} reasoning tok` : undefined}
          />
          <StatCard
            label={language.t("context.stats.totalCost")}
            value={cost()}
            sub={
              ctx()?.cacheRead || ctx()?.cacheWrite
                ? `Cache ${formatter().number(ctx()?.cacheRead)} / ${formatter().number(ctx()?.cacheWrite)}`
                : undefined
            }
          />
          <Show when={ctx()?.input || ctx()?.output}>
            <StatCard
              label="Input / Output"
              value={`${formatter().number(ctx()?.input)} / ${formatter().number(ctx()?.output)}`}
            />
          </Show>
          <StatCard
            label={language.t("context.stats.sessionCreated")}
            value={formatter().time(info()?.time.created)}
          />
          <StatCard
            label={language.t("context.stats.lastActivity")}
            value={formatter().time(info()?.time.updated)}
          />
        </div>

        <Show when={systemPrompt()}>
          {(prompt) => (
            <div class="flex flex-col gap-2">
              <div class="text-[11.5px] font-medium text-v2-text-text-faint">
                {language.t("context.systemPrompt.title")}
              </div>
              <div class="rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3.5 py-2.5">
                <Markdown text={prompt()} class="text-12-regular" />
              </div>
            </div>
          )}
        </Show>

        {/* Fast Lazy Message Inspector */}
        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[11.5px] font-medium text-v2-text-text-faint">
              {language.t("context.rawMessages.title")} ({messages().length})
            </span>
          </div>
          <div class="overflow-hidden rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 divide-y divide-v2-border-border-muted">
            <Show
              when={messages().length > 0}
              fallback={
                <div class="px-4 py-6 text-center text-[12px] text-v2-text-text-faint">
                  No messages in this session yet.
                </div>
              }
            >
              <For each={messages()}>
                {(message) => (
                  <RawMessageRow
                    message={message}
                    getParts={getParts}
                    onRendered={restoreScroll}
                    time={formatter().time}
                  />
                )}
              </For>
            </Show>
          </div>
        </div>
      </div>
    </ScrollView>
  )
}
