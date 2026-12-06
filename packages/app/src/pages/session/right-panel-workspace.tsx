import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js"
import { Icon } from "@codeink/ui/v2/icon"
import { Markdown } from "@codeink/session-ui/markdown"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { usePlatform } from "@/context/platform"
import { useLocal } from "@/context/local"
import { showToast } from "@/utils/toast"
import type { Message, Part } from "@codeink/sdk/v2/client"

export const RIGHT_NEW_TAB = "codeink:new-tab"
export const RIGHT_SIDE_CHAT_TAB = "codeink:side-chat"
export const RIGHT_BROWSER_PREFIX = "codeink:browser:"

export function isRightWorkspaceTab(tab: string) {
  return tab === RIGHT_NEW_TAB || tab === RIGHT_SIDE_CHAT_TAB || tab.startsWith(RIGHT_BROWSER_PREFIX)
}

export function browserUrlFromTab(tab: string) {
  if (!tab.startsWith(RIGHT_BROWSER_PREFIX)) return "http://localhost:3000"
  return tab.slice(RIGHT_BROWSER_PREFIX.length) || "http://localhost:3000"
}

export function normalizeUrlInput(raw: string): string | undefined {
  const value = raw.trim()
  if (!value) return undefined
  if (/^https?:\/\//i.test(value)) return value
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/.*)?$/i.test(value)) return `http://${value}`
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(value) && !value.includes(" ")) return `https://${value}`
  return undefined
}

const SUGGESTED_URLS = [
  { label: "Localhost :3000", sub: "Web app dev server", url: "http://localhost:3000" },
  { label: "Localhost :8080", sub: "Local preview server", url: "http://localhost:8080" },
  { label: "Localhost :4000", sub: "Local app server", url: "http://localhost:4000" },
] as const

function isSelfOrigin(target: string) {
  try {
    return new URL(target).origin === window.location.origin
  } catch {
    return false
  }
}

export function RightPanelLaunchpad(props: {
  diffs: () => { file: string; additions: number; deletions: number }[]
  onOpenSideChat: () => void
  onOpenChanges: () => void
  onOpenTerminal: () => void
  onOpenBrowser: (url?: string) => void
  onOpenFile: (path: string) => void
}) {
  const sdk = useSDK()
  const [query, setQuery] = createSignal("")
  let inputRef: HTMLInputElement | undefined

  const [matchingFiles] = createResource(
    () => {
      const q = query().trim()
      if (!q || normalizeUrlInput(q)) return ""
      return q
    },
    async (q) => {
      if (!q) return []
      const res = await sdk().client.find.files({ query: q, limit: 12 }).catch(() => undefined)
      return (res?.data ?? []) as string[]
    },
  )

  onMount(() => {
    requestAnimationFrame(() => inputRef?.focus())
  })

  const urlMatch = createMemo(() => normalizeUrlInput(query()))

  const handleSubmit = (event: SubmitEvent) => {
    event.preventDefault()
    const url = urlMatch()
    if (url) {
      props.onOpenBrowser(url)
      return
    }
    const firstFile = matchingFiles()?.[0]
    if (firstFile) {
      props.onOpenFile(firstFile)
    }
  }

  return (
    <div class="flex h-full w-full flex-col overflow-y-auto bg-v2-background-bg-base px-6 py-10">
      <div class="mx-auto flex w-full max-w-[600px] flex-col gap-7 pt-6">
        {/* Search files or enter a URL */}
        <form onSubmit={handleSubmit} class="relative">
          <div class="flex h-11 items-center gap-2.5 rounded-full border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-4 transition-colors focus-within:border-v2-border-border-strong">
            <Icon name="magnifying-glass" size="small" class="size-4 shrink-0 text-v2-text-text-faint" />
            <input
              ref={inputRef}
              type="text"
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
              placeholder="Search files or enter a URL"
              spellcheck={false}
              autocomplete="off"
              class="h-full min-w-0 flex-1 border-0 bg-transparent text-[13.5px] text-v2-text-text-base outline-none placeholder:text-v2-text-text-faint"
            />
            <Show when={urlMatch()}>
              {(url) => (
                <button
                  type="submit"
                  class="shrink-0 rounded-full bg-v2-background-bg-inverse px-2.5 py-1 text-[11px] font-medium text-v2-text-text-inverse"
                >
                  Open {new URL(url()).host}
                </button>
              )}
            </Show>
          </div>

          <Show when={(matchingFiles() ?? []).length > 0}>
            <div class="mt-2 overflow-hidden rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 divide-y divide-v2-border-border-muted">
              <For each={matchingFiles() ?? []}>
                {(filePath) => (
                  <button
                    type="button"
                    class="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[12.5px] text-v2-text-text-base transition-colors hover:bg-v2-background-bg-layer-02/70"
                    onClick={() => props.onOpenFile(filePath)}
                  >
                    <Icon name="document" size="small" class="size-3.5 shrink-0 text-v2-text-text-faint" />
                    <span class="min-w-0 flex-1 truncate font-mono text-[12px]">{filePath}</span>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </form>

        {/* Open quick-action cards */}
        <div class="flex flex-col gap-2.5">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[12.5px] font-medium text-v2-text-text-muted">Open</span>
          </div>
          <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <button
              type="button"
              class="flex flex-col items-start gap-3 rounded-xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3.5 text-left transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02/70"
              onClick={props.onOpenSideChat}
            >
              <Icon name="plus" size="small" class="size-4 text-v2-text-text-muted" />
              <span class="text-[13px] font-medium text-v2-text-text-base">Side chat</span>
            </button>
            <button
              type="button"
              class="flex flex-col items-start gap-3 rounded-xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3.5 text-left transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02/70"
              onClick={props.onOpenChanges}
            >
              <Icon name="branch" size="small" class="size-4 text-v2-text-text-muted" />
              <span class="text-[13px] font-medium text-v2-text-text-base">Changes</span>
            </button>
            <button
              type="button"
              class="flex flex-col items-start gap-3 rounded-xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3.5 text-left transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02/70"
              onClick={props.onOpenTerminal}
            >
              <Icon name="terminal" size="small" class="size-4 text-v2-text-text-muted" />
              <span class="text-[13px] font-medium text-v2-text-text-base">Terminal</span>
            </button>
            <button
              type="button"
              class="flex flex-col items-start gap-3 rounded-xl border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-3.5 text-left transition-colors hover:border-v2-border-border-base hover:bg-v2-background-bg-layer-02/70"
              onClick={() => props.onOpenBrowser("http://localhost:3000")}
            >
              <Icon name="globe" size="small" class="size-4 text-v2-text-text-muted" />
              <span class="text-[13px] font-medium text-v2-text-text-base">Browser</span>
            </button>
          </div>
        </div>

        {/* Suggested files & dev previews */}
        <div class="flex flex-col gap-2">
          <span class="px-0.5 text-[12.5px] font-medium text-v2-text-text-muted">Suggested</span>
          <div class="flex flex-col divide-y divide-v2-border-border-muted/60">
            <For each={props.diffs().slice(0, 6)}>
              {(diff) => (
                <button
                  type="button"
                  class="flex items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-v2-background-bg-layer-01"
                  onClick={() => props.onOpenFile(diff.file)}
                >
                  <div class="flex size-8 shrink-0 items-center justify-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-v2-text-text-muted">
                    <Icon name="document" size="small" class="size-4" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-[13px] font-medium text-v2-text-text-base">
                      {diff.file.split("/").at(-1) ?? diff.file}
                    </div>
                    <div class="truncate text-[11.5px] text-v2-text-text-faint">{diff.file}</div>
                  </div>
                  <span class="shrink-0 text-[11px] tabular-nums text-v2-text-text-faint">
                    +{diff.additions} -{diff.deletions}
                  </span>
                </button>
              )}
            </For>
            <For each={SUGGESTED_URLS}>
              {(item) => (
                <button
                  type="button"
                  class="flex items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-v2-background-bg-layer-01"
                  onClick={() => props.onOpenBrowser(item.url)}
                >
                  <div class="flex size-8 shrink-0 items-center justify-center rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-v2-text-text-muted">
                    <Icon name="globe" size="small" class="size-4" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="truncate text-[13px] font-medium text-v2-text-text-base">{item.label}</div>
                    <div class="truncate text-[11.5px] text-v2-text-text-faint">{item.sub}</div>
                  </div>
                </button>
              )}
            </For>
          </div>
        </div>
      </div>
    </div>
  )
}

export function RightBrowserTab(props: { initialUrl: string; onUrlChange?: (url: string) => void }) {
  const platform = usePlatform()
  const [url, setUrl] = createSignal(props.initialUrl)
  const [address, setAddress] = createSignal(props.initialUrl)
  const [reloadKey, setReloadKey] = createSignal(0)

  const navigate = (event: SubmitEvent) => {
    event.preventDefault()
    const normalized = normalizeUrlInput(address())
    if (!normalized) return
    setUrl(normalized)
    setAddress(normalized)
    props.onUrlChange?.(normalized)
  }

  return (
    <div class="flex h-full w-full flex-col bg-v2-background-bg-base">
      <form
        onSubmit={navigate}
        class="flex h-10 shrink-0 items-center gap-1.5 border-b border-v2-border-border-muted bg-v2-background-bg-layer-01/60 px-2.5"
      >
        <button
          type="button"
          title="Reload"
          class="flex size-7 shrink-0 items-center justify-center rounded-md text-v2-text-text-muted hover:bg-v2-background-bg-layer-02 hover:text-v2-text-text-base"
          onClick={() => setReloadKey((k) => k + 1)}
        >
          <Icon name="reset" size="small" class="size-3.5" />
        </button>
        <input
          type="text"
          value={address()}
          onInput={(event) => setAddress(event.currentTarget.value)}
          spellcheck={false}
          class="h-7 min-w-0 flex-1 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2.5 font-mono text-[12px] text-v2-text-text-base outline-none focus:border-v2-border-border-strong"
        />
        <button
          type="button"
          title="Open in default browser"
          class="flex h-7 shrink-0 items-center gap-1 rounded-md border border-v2-border-border-muted bg-v2-background-bg-base px-2 text-[11.5px] text-v2-text-text-muted hover:border-v2-border-border-base hover:text-v2-text-text-base"
          onClick={() => platform.openExternal(url())}
        >
          External
        </button>
      </form>
      <div class="relative min-h-0 flex-1 bg-v2-background-bg-base">
        <Show
          when={!isSelfOrigin(url())}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center">
              <div class="text-[13px] font-medium text-v2-text-text-base">Cannot preview CodeInk inside itself</div>
              <div class="max-w-[320px] text-[12px] text-v2-text-text-muted">
                {url()} is CodeInk&apos;s own app server. Enter your project&apos;s local dev URL (for example{" "}
                <span class="font-mono text-v2-text-text-base">http://localhost:3000</span>) or open it externally.
              </div>
              <button
                type="button"
                class="mt-1 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-3 py-1.5 text-[12px] font-medium text-v2-text-text-base hover:bg-v2-background-bg-layer-02"
                onClick={() => platform.openExternal(url())}
              >
                Open in External Browser
              </button>
            </div>
          }
        >
          <Show when={reloadKey() >= 0} keyed>
            <iframe
              src={url()}
              title="Built-in Browser"
              class="size-full border-0 bg-white"
            />
          </Show>
        </Show>
      </div>
    </div>
  )
}

export function RightSideChat() {
  const sdk = useSDK()
  const sync = useSync()
  const local = useLocal()
  const [sessionID, setSessionID] = createSignal<string | undefined>()
  const [draft, setDraft] = createSignal("")
  const [sending, setSending] = createSignal(false)
  let scroller: HTMLDivElement | undefined

  const messages = createMemo(() => {
    const id = sessionID()
    if (!id) return [] as Message[]
    return (sync().data.message[id] ?? []) as Message[]
  })

  const messageText = (msg: Message) => {
    const parts = (sync().data.part[msg.id] ?? []) as Part[]
    return parts
      .filter((part): part is Extract<Part, { type: "text" }> => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      .trim()
  }

  const send = async (event: SubmitEvent) => {
    event.preventDefault()
    const text = draft().trim()
    if (!text || sending()) return
    setSending(true)
    setDraft("")
    try {
      let id = sessionID()
      if (!id) {
        const created = await sdk().client.session.create({ title: `Side: ${text.slice(0, 40)}` })
        id = created.data?.id
        if (!id) throw new Error("Could not create side chat session")
        setSessionID(id)
      }
      const current = local.model.current()
      await sdk().client.session.promptAsync({
        sessionID: id,
        parts: [{ type: "text", text }],
        ...(current ? { model: { providerID: current.provider.id, modelID: current.id } } : {}),
      })
      requestAnimationFrame(() => {
        if (scroller) scroller.scrollTop = scroller.scrollHeight
      })
    } catch (cause: unknown) {
      setDraft(text)
      showToast({
        variant: "error",
        title: "Side chat failed",
        description: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <div class="flex h-full w-full flex-col bg-v2-background-bg-base">
      <div class="flex h-10 shrink-0 items-center justify-between border-b border-v2-border-border-muted px-3.5">
        <span class="text-[12.5px] font-medium text-v2-text-text-base">Side chat</span>
        <Show when={sessionID()}>
          <button
            type="button"
            class="rounded-md px-2 py-1 text-[11.5px] text-v2-text-text-muted hover:bg-v2-background-bg-layer-01 hover:text-v2-text-text-base"
            onClick={() => setSessionID(undefined)}
          >
            New
          </button>
        </Show>
      </div>

      <div ref={scroller} class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        <Show
          when={messages().length > 0}
          fallback={
            <div class="my-auto flex flex-col items-center gap-1.5 text-center text-[12.5px] text-v2-text-text-faint">
              <span class="font-medium text-v2-text-text-muted">Parallel Side Chat</span>
              <span>Ask a quick question or run a side task without leaving your main thread.</span>
            </div>
          }
        >
          <For each={messages()}>
            {(msg) => {
              const text = () => messageText(msg)
              return (
                <Show when={text()}>
                  <div
                    class="flex flex-col gap-1 rounded-lg px-3 py-2 text-[13px]"
                    classList={{
                      "self-end max-w-[85%] bg-v2-background-bg-layer-02 text-v2-text-text-base": msg.role === "user",
                      "self-start w-full border border-v2-border-border-muted bg-v2-background-bg-layer-01 text-v2-text-text-base":
                        msg.role !== "user",
                    }}
                  >
                    <Markdown text={text()} class="text-[13px]" />
                  </div>
                </Show>
              )
            }}
          </For>
        </Show>
      </div>

      <form onSubmit={(event) => void send(event)} class="shrink-0 border-t border-v2-border-border-muted p-3">
        <div class="flex items-center gap-2 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-1.5 focus-within:border-v2-border-border-strong">
          <input
            type="text"
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
            placeholder="Ask anything in side chat..."
            class="h-7 min-w-0 flex-1 border-0 bg-transparent text-[13px] text-v2-text-text-base outline-none placeholder:text-v2-text-text-faint"
          />
          <button
            type="submit"
            disabled={sending() || !draft().trim()}
            class="flex size-7 shrink-0 items-center justify-center rounded-md bg-v2-background-bg-inverse text-v2-text-text-inverse disabled:opacity-40"
          >
            <Icon name="arrow-up" size="small" class="size-3.5" />
          </button>
        </div>
      </form>
    </div>
  )
}
