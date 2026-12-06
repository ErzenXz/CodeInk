import { useCommand, type CommandOption } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useLocal, type ModelSelection } from "@/context/local"
import { usePlatform } from "@/context/platform"
import { usePrompt } from "@/context/prompt"
import { useSDK } from "@/context/sdk"
import { showToast } from "@/utils/toast"
import { useDialog } from "@codeink/ui/context/dialog"
import { getCursorPosition, setCursorPosition } from "@/components/prompt-input/editor-dom"
import { useSessionLayout } from "./session-layout"
import { createSessionOwnership } from "./session-ownership"

const withCategory = (category: string) => {
  return (option: Omit<CommandOption, "category">): CommandOption => ({
    ...option,
    category,
  })
}

export const useComposerCommands = (input: { model?: ModelSelection } = {}) => {
  const command = useCommand()
  const dialog = useDialog()
  const language = useLanguage()
  const local = useLocal()
  const platform = usePlatform()
  const prompt = usePrompt()
  const sdk = useSDK()
  const { sessionKey } = useSessionLayout()
  const sessionOwnership = createSessionOwnership(sessionKey)
  const model = input.model ?? local.model
  const modelCommand = withCategory(language.t("command.category.model"))
  const agentCommand = withCategory(language.t("command.category.agent"))
  const devCommand = withCategory("Developer")

  const appendToPrompt = (block: string) => {
    const existing = prompt.current()
    const currentText = existing
      .map((part) => ("content" in part ? part.content : ""))
      .join("")
    const next = currentText ? `${currentText}\n\n${block}` : block
    prompt.set([{ type: "text", content: next, start: 0, end: next.length }], next.length)
  }

  const attachGitDiff = async (staged: boolean) => {
    const dir = sdk().directory
    if (!dir || !platform.agentWorkspace?.git) return
    const result = await platform.agentWorkspace.git.readDiff(dir, staged).catch(() => undefined)
    if (!result || (!result.diff && !result.status)) {
      showToast({ title: staged ? "No staged changes" : "Working tree is clean" })
      return
    }
    const header = staged ? "Staged git diff:" : "Uncommitted git diff:"
    const body = result.diff ? `\`\`\`diff\n${result.diff}\n\`\`\`` : `\`\`\`\n${result.status}\n\`\`\``
    appendToPrompt(`${header}\n${body}`)
    showToast({ variant: "success", title: staged ? "Attached staged diff" : "Attached git diff" })
  }

  const runVerifyCommand = async () => {
    const dir = sdk().directory
    if (!dir || !platform.agentWorkspace?.git) return
    showToast({ title: "Running project check...", duration: 2_500 })
    const result = await platform.agentWorkspace.git.verifyProject(dir).catch(() => undefined)
    if (!result) return
    if (result.ok) {
      showToast({
        variant: "success",
        title: `${result.command} passed`,
        description: `Completed in ${(result.durationMs / 1000).toFixed(1)}s`,
      })
      return
    }
    showToast({
      variant: "error",
      title: result.command ? `${result.command} failed` : "Verify failed",
      description: result.output.split("\n").slice(-3).join(" ").slice(0, 180),
      duration: 10_000,
      actions: [
        {
          label: "Send to prompt",
          onClick: () =>
            appendToPrompt(`Fix the following \`${result.command}\` error:\n\`\`\`\n${result.output}\n\`\`\``),
        },
        { label: "Dismiss", onClick: "dismiss" },
      ],
    })
  }

  const chooseModel = async () => {
    const owner = sessionOwnership.capture()
    const editor = document.querySelector<HTMLElement>('[data-component="prompt-input"]')
    const selection = window.getSelection()
    const cursor =
      editor && selection?.rangeCount && editor.contains(selection.anchorNode) ? getCursorPosition(editor) : null
    const restoreComposer = () => {
      // Kobalte restores focus during its teardown effect; defer past it so the
      // composer keeps focus and the caret returns to where the user left it.
      requestAnimationFrame(() => {
        const editor = document.querySelector<HTMLElement>('[data-component="prompt-input"]')
        if (!editor) return
        editor.focus()
        if (cursor !== null) setCursorPosition(editor, cursor)
      })
    }
    const { DialogSelectModel } = await import("@/components/dialog-select-model")
    owner.run(() => {
      void dialog.show(() => <DialogSelectModel model={model} />, restoreComposer)
    })
  }

  command.register("composer", () => [
    modelCommand({
      id: "model.choose",
      title: language.t("command.model.choose"),
      description: language.t("command.model.choose.description"),
      keybind: "mod+'",
      slash: "model",
      onSelect: chooseModel,
    }),
    modelCommand({
      id: "model.variant.cycle",
      title: language.t("command.model.variant.cycle"),
      description: language.t("command.model.variant.cycle.description"),
      keybind: "shift+mod+d",
      onSelect: () => model.variant.cycle(),
    }),
    agentCommand({
      id: "agent.cycle",
      title: language.t("command.agent.cycle"),
      description: language.t("command.agent.cycle.description"),
      keybind: "mod+.",
      slash: "agent",
      disabled: !local.agent.visible(),
      onSelect: () => local.agent.move(1),
    }),
    agentCommand({
      id: "agent.cycle.reverse",
      title: language.t("command.agent.cycle.reverse"),
      description: language.t("command.agent.cycle.reverse.description"),
      keybind: "shift+mod+.",
      disabled: !local.agent.visible(),
      onSelect: () => local.agent.move(-1),
    }),
    devCommand({
      id: "git.attachDiff",
      title: "Attach uncommitted Git diff",
      description: "Insert current working tree diff into the prompt",
      slash: "diff",
      disabled: !platform.agentWorkspace?.git || !sdk().directory,
      onSelect: () => void attachGitDiff(false),
    }),
    devCommand({
      id: "git.attachStaged",
      title: "Attach staged Git diff",
      description: "Insert staged changes (git diff --cached) into the prompt",
      slash: "staged",
      disabled: !platform.agentWorkspace?.git || !sdk().directory,
      onSelect: () => void attachGitDiff(true),
    }),
    devCommand({
      id: "project.verify",
      title: "Verify project (typecheck / test)",
      description: "Run detected project check script and send failures to prompt",
      slash: "verify",
      disabled: !platform.agentWorkspace?.git || !sdk().directory,
      onSelect: () => void runVerifyCommand(),
    }),
    devCommand({
      id: "git.checkpoint",
      title: "Save Git checkpoint",
      description: "Snapshot current working tree so you can roll back anytime",
      slash: "checkpoint",
      disabled: !platform.agentWorkspace?.git || !sdk().directory,
      onSelect: () => {
        const dir = sdk().directory
        if (!dir || !platform.agentWorkspace?.git) return
        void platform.agentWorkspace.git.createCheckpoint(dir, "Manual checkpoint").then((created) => {
          showToast({
            variant: created ? "success" : "default",
            title: created ? "Checkpoint saved" : "Not a Git repository",
            description: created ? `${created.filesChanged} changed file(s)` : undefined,
          })
        })
      },
    }),
    devCommand({
      id: "agents.checkUpdates",
      title: "Check coding agent updates",
      description: "Check installed coding agents (Piko, Claude, Codex, OpenCode, etc.) for newer versions",
      slash: "updates",
      disabled: !platform.agentWorkspace?.checkUpdates,
      onSelect: () => {
        if (!platform.agentWorkspace?.checkUpdates) return
        showToast({ title: "Checking coding agent updates...", duration: 2_500 })
        void platform.agentWorkspace.checkUpdates(true).then((list) => {
          const outdated = list.filter((item) => item.updateAvailable)
          showToast({
            variant: outdated.length === 0 ? "success" : "default",
            title:
              outdated.length === 0
                ? "All coding agents are up to date"
                : `${outdated.length} agent update(s) available`,
            description: outdated.map((item) => `${item.name} → v${item.latestVersion}`).join(", ") || undefined,
          })
        })
      },
    }),
  ])
}
