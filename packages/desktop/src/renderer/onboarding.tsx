import { ServerConnection, useServer, useSettings, useTabs } from "@codeink/app"
import { showToast } from "@codeink/ui/toast"
import { onMount } from "solid-js"

let agentUpdatesPrompted = false

export function DesktopFirstLaunchOnboarding(props: { initialUrl: string; onLoaded: () => void }) {
  const server = useServer()
  const settings = useSettings()
  const tabs = useTabs()

  onMount(() => {
    void runFirstLaunchOnboarding().finally(props.onLoaded)
    if (!agentUpdatesPrompted) {
      agentUpdatesPrompted = true
      setTimeout(() => void checkAndPromptAgentUpdates(), 15_000)
    }
  })

  async function checkAndPromptAgentUpdates() {
    const list = await window.api.checkAgentUpdates(false).catch(() => [])
    const outdated = list.filter((item) => item.updateAvailable && item.canAutoUpdate)
    if (outdated.length === 0) return
    const summary = outdated
      .map((item) => `${item.name}${item.latestVersion ? ` (v${item.latestVersion})` : ""}`)
      .join(", ")
    showToast({
      title: outdated.length === 1 ? `${outdated[0].name} update available` : `${outdated.length} coding agent updates available`,
      description: summary,
      duration: 12_000,
      actions: [
        {
          label: outdated.length === 1 ? "Update now" : "Update all",
          onClick: () => {
            showToast({ title: "Updating coding agents...", description: summary, duration: 4_000 })
            void Promise.allSettled(outdated.map((item) => window.api.updateCodingAgent(item.agentID))).then((results) => {
              const failed = results.filter((result) => result.status === "rejected").length
              showToast({
                variant: failed === 0 ? "success" : "error",
                title: failed === 0 ? "Coding agents updated" : "Some agent updates failed",
                description:
                  failed === 0
                    ? "Latest versions and models are ready."
                    : `${outdated.length - failed} updated, ${failed} failed. Check Agents settings for details.`,
              })
            })
          },
        },
        { label: "Later", onClick: "dismiss" },
      ],
    })
  }

  async function runFirstLaunchOnboarding() {
    try {
      await Promise.all(
        [server.ready.promise, tabs.ready.promise, tabs.recentReady.promise].map((p) => p ?? Promise.resolve()),
      )
      const existingInstall = await window.api.isOldLayoutEligible()
      settings.general.setOldLayoutEligible(existingInstall)
      settings.general.initializeAgentVisibility(existingInstall)
      if (!server.isLocal()) return

      // Ensure a cloud-sync-free Default Project is open whenever no local projects exist yet.
      if (server.projects.list().length === 0) {
        const defaultDir = await window.api.ensureDefaultProject()
        if (defaultDir) {
          server.projects.open(defaultDir)
          server.projects.touch(defaultDir)
        }
      }

      const pending = await window.api.isFirstLaunchOnboardingPending()
      if (!pending) return

      const shouldTrigger =
        !existingInstall &&
        props.initialUrl === "/" &&
        tabs.store.length === 0 &&
        server.list.every(ServerConnection.builtin)

      console.info("[desktop-onboarding] first launch onboarding evaluated", {
        pending,
        shouldTrigger,
        existingInstall,
        initialUrl: props.initialUrl,
        tabs: tabs.store.length,
        servers: server.list.map(ServerConnection.key),
      })

      const directory = await window.api.finishFirstLaunchOnboarding(shouldTrigger)
      if (!shouldTrigger || !directory) return

      console.info("[desktop-onboarding] starting first launch draft", { directory })
      server.projects.open(directory)
      server.projects.touch(directory)
      tabs.select(await tabs.newDraft({ server: server.key, directory }))
    } catch (error) {
      console.error("[desktop-onboarding] first launch onboarding failed", error)
    }
  }

  return null
}
