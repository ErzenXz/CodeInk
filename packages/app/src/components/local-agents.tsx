import { createEffect, createMemo, createResource, createSignal, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@codeink/ui/button"
import { TextField } from "@codeink/ui/text-field"
import { Icon } from "@codeink/ui/icon"
import { ProviderIcon } from "@codeink/ui/provider-icon"
import { useDialog } from "@codeink/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { usePlatform, type AgentUpdateInfo, type LocalAgentConnection } from "@/context/platform"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"

// Cache across opens so reopening Local Agents paints immediately with zero flash.
let cachedAgents: LocalAgentConnection[] | undefined
let cachedUpdates: AgentUpdateInfo[] | undefined

export function LocalAgents(props: { selected?: string; onSelect: (id?: string) => void }) {
  const platform = usePlatform()
  const language = useLanguage()
  const dialog = useDialog()
  const sync = useServerSync()
  const [agents] = createResource(
    async () => (cachedAgents = (await platform.localAgents?.list()) ?? []),
    { initialValue: cachedAgents },
  )
  const [updates, { refetch: refetchUpdates, mutate: mutateUpdates }] = createResource(
    async (_, info): Promise<AgentUpdateInfo[]> =>
      (cachedUpdates = (await platform.agentWorkspace?.checkUpdates?.(info.refetching === true)) ?? []),
    { initialValue: cachedUpdates },
  )
  const [updatingID, setUpdatingID] = createSignal<string | undefined>()
  const updatesByID = createMemo(() => new Map((updates() ?? []).map((item) => [item.agentID, item])))
  const outdatedCount = createMemo(() => (updates() ?? []).filter((item) => item.updateAvailable).length)

  const runUpdate = async (info: AgentUpdateInfo) => {
    if (!platform.agentWorkspace?.updateAgent || updatingID()) return
    setUpdatingID(info.agentID)
    await platform.agentWorkspace
      .updateAgent(info.agentID)
      .then(async (fresh) => {
        mutateUpdates((prev) => (prev ?? []).map((item) => (item.agentID === info.agentID ? fresh : item)))
        await sync().refreshProviders()
        showToast({
          variant: "success",
          title: `Updated ${info.name}`,
          description: fresh.currentVersion ? `Now on v${fresh.currentVersion}` : undefined,
        })
      })
      .catch((cause: unknown) => {
        showToast({
          variant: "error",
          title: `Failed to update ${info.name}`,
          description: cause instanceof Error ? cause.message : String(cause),
        })
      })
      .finally(() => setUpdatingID(undefined))
  }
  const [form, setForm] = createStore({
    id: "",
    name: "",
    command: "",
    args: "[]",
    protocol: "codex" as LocalAgentConnection["protocol"],
    error: "",
    saving: false,
  })
  createEffect(() => {
    const selected = props.selected?.replace(/^local-/, "")
    const agent = agents()?.find((item) => item.id === selected)
    if (agent) setForm({ ...agent, args: JSON.stringify(agent.args), error: "" })
    if (selected === "_custom")
      setForm({ id: crypto.randomUUID(), name: "", command: "", args: "[]", protocol: "codex", error: "" })
  })
  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    setForm({ saving: true, error: "" })
    try {
      const args: unknown = JSON.parse(form.args)
      if (!Array.isArray(args) || args.some((value) => typeof value !== "string"))
        throw new Error(language.t("agents.invalidArguments"))
      if (!platform.localAgents) throw new Error(language.t("agents.desktopOnly"))
      await platform.localAgents.save({
        id: form.id,
        name: form.name,
        command: form.command,
        protocol: form.protocol,
        args,
      })
      await sync().refreshProviders()
      dialog.close()
    } catch (error) {
      setForm("error", error instanceof Error ? error.message : String(error))
    } finally {
      setForm("saving", false)
    }
  }
  return (
    <div class="flex flex-col gap-5 px-5 py-4 overflow-y-auto min-h-0">
      <p class="text-13-regular text-text-weak">{language.t("agents.description")}</p>
      <Show when={platform.localAgents} fallback={<p>{language.t("agents.desktopOnly")}</p>}>
        <Show
          when={props.selected}
          fallback={
            <div class="flex flex-col gap-1">
              <Show when={platform.agentWorkspace?.checkUpdates}>
                <div class="mb-2 flex items-center justify-between gap-2">
                  <span class="text-12-regular text-text-weak">
                    {outdatedCount() > 0
                      ? `${outdatedCount()} agent update(s) available`
                      : "All checked agents are up to date"}
                  </span>
                  <Button
                    variant="ghost"
                    size="small"
                    disabled={updates.loading}
                    onClick={() => void refetchUpdates()}
                  >
                    {updates.loading ? "Checking..." : "Check updates"}
                  </Button>
                </div>
              </Show>
              <For each={agents()}>
                {(agent) => {
                  const update = () => updatesByID().get(agent.id)
                  return (
                    <div
                      style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 48px" }}
                      class="flex items-center gap-2"
                    >
                      <Button
                        variant="ghost"
                        class="min-w-0 flex-1 !justify-between !h-auto !py-3"
                        onClick={() => props.onSelect(`local-${agent.id}`)}
                      >
                        <span class="flex min-w-0 items-center gap-3">
                          <ProviderIcon id={`local-${agent.id}`} />
                          <span class="truncate">{agent.name}</span>
                        </span>
                        <span class="flex shrink-0 items-center gap-2 text-12-regular text-text-weak">
                          <span>
                            {update()?.currentVersion
                              ? `v${update()!.currentVersion}`
                              : agent.executable
                                ? language.t("agents.installed")
                                : agent.command}
                          </span>
                          <Icon name="chevron-right" size="small" />
                        </span>
                      </Button>
                      <Show when={update()?.updateAvailable && platform.agentWorkspace?.updateAgent}>
                        <Button
                          variant="secondary"
                          size="small"
                          disabled={updatingID() === agent.id}
                          onClick={() => void runUpdate(update()!)}
                        >
                          {updatingID() === agent.id ? "Updating..." : `Update → v${update()!.latestVersion}`}
                        </Button>
                      </Show>
                    </div>
                  )
                }}
              </For>
              <Button
                variant="ghost"
                icon="plus-small"
                class="!justify-start"
                onClick={() => props.onSelect("_custom")}
              >
                {language.t("agents.add")}
              </Button>
            </div>
          }
        >
          <form class="flex flex-col gap-4" onSubmit={save}>
            <TextField
              label={language.t("agents.name")}
              value={form.name}
              onChange={(name) => setForm("name", name)}
              required
            />
            <label class="flex flex-col gap-2 text-12-medium">
              {language.t("agents.protocol")}
              <select
                class="rounded-md border border-border-base px-3 py-2 bg-surface-base"
                value={form.protocol}
                onChange={(event) => setForm("protocol", event.currentTarget.value as LocalAgentConnection["protocol"])}
              >
                <option value="codex">Codex app-server</option>
                <option value="claude">Claude Code</option>
                <option value="opencode">OpenCode</option>
                <option value="pi">Pi RPC</option>
                <option value="acp">ACP (Agent Client Protocol)</option>
              </select>
            </label>
            <TextField
              label={language.t("agents.executable")}
              value={form.command}
              onChange={(command) => setForm("command", command)}
              required
            />
            <TextField
              label={language.t("agents.arguments")}
              value={form.args}
              onChange={(args) => setForm("args", args)}
              required
            />
            <Show when={!agents()?.find((agent) => agent.id === form.id)?.executable}>
              <p class="text-12-regular text-text-weak">{language.t("agents.missing")}</p>
            </Show>
            <Show when={form.error}>
              <p role="alert" class="text-12-regular text-text-critical-base">
                {form.error}
              </p>
            </Show>
            <Button type="submit" variant="primary" disabled={form.saving}>
              {language.t("common.save")}
            </Button>
          </form>
        </Show>
      </Show>
    </div>
  )
}
