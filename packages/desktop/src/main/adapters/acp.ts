import { count } from "./usage"
import { readFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import type { AgentAccess, AgentRules } from "../../shared/types"
import { t } from "../../shared/i18n"
import { AgentProcess } from "./process"
import { array, detail, object, string, type Adapter, type AdapterOptions } from "./types"
import { toolInfo } from "./tool-info"
import type { AgentModel, ModelDiscoveryOptions } from "./model-discovery"

function choices(option: Record<string, unknown>): Record<string, unknown>[] {
  return array(option.options)
    .map(object)
    .flatMap((item) => (Array.isArray(item.options) ? choices(item) : [item]))
}

const MODE_PATTERNS: Record<AgentAccess, RegExp[]> = {
  plan: [/^plan$/i, /\bplan\b/i, /architect/i, /read[-_ ]?only/i, /^ask$/i],
  edits: [/auto[-_ ]?edit/i, /accept[-_ ]?edit/i, /\bedits?\b/i, /^code$/i, /^build$/i, /^default$/i],
  full: [/yolo/i, /bypass/i, /full[-_ ]?access/i, /unrestricted/i, /danger/i, /^auto$/i, /^agent$/i, /^code$/i, /^build$/i],
  auto: [/auto[-_ ]?approve/i, /^auto$/i, /accept[-_ ]?edit/i, /^default$/i],
  ask: [/^default$/i, /^ask$/i, /^normal$/i, /^code$/i, /^build$/i],
}

function matchModeCandidate(candidates: { id: string; label: string }[], access: AgentAccess) {
  for (const pattern of MODE_PATTERNS[access]) {
    const hit = candidates.find((item) => pattern.test(item.id) || pattern.test(item.label))
    if (hit) return hit.id
  }
  return undefined
}

const READ_ONLY_KINDS = new Set(["read", "search", "grep", "glob", "list", "find"])
const EDIT_SAFE_KINDS = new Set([...READ_ONLY_KINDS, "edit", "write", "patch", "notebook_edit"])

function autoApprovePermission(access: AgentAccess, tool: Record<string, unknown>) {
  if (access === "full") return true
  const kind = string(tool.kind).toLowerCase()
  if (access === "edits") return !!kind && EDIT_SAFE_KINDS.has(kind)
  if (access === "plan") return !!kind && READ_ONLY_KINDS.has(kind)
  return false
}

function findThoughtOption(config: Record<string, unknown>[]) {
  return config.find(
    (option) =>
      option.type === "select" &&
      (option.category === "thought_level" ||
        option.id === "reasoning_effort" ||
        option.id === "thought_level" ||
        option.id === "thinking"),
  )
}

function connection(
  options: Pick<AdapterOptions, "agent" | "executable" | "directory" | "env"> & {
    message: (message: Record<string, unknown>) => void
    error: (text: string) => void
  },
) {
  const proc = new AgentProcess({ ...options, args: options.agent.args })
  const rpc = async (method: string, params: unknown, timeout?: number) =>
    object((await proc.request((id) => ({ jsonrpc: "2.0", id, method, params }), timeout)).result)
  return {
    proc,
    rpc,
    async initialize() {
      const result = await rpc(
        "initialize",
        {
          protocolVersion: 1,
          // Agents keep ownership of filesystem and command tools. Never advertise
          // client capabilities that this bridge does not implement.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "codeink", title: "CodeInk", version: "0.1.0" },
        },
        15000,
      )
      if (result.protocolVersion !== 1) throw new Error(t("acpVersionUnsupported"))
      return object(result.agentCapabilities)
    },
    reject(message: Record<string, unknown>) {
      if (message.id === undefined) return
      proc.send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: t("unsupportedRequest") } })
    },
  }
}

export async function acpModels(options: ModelDiscoveryOptions): Promise<AgentModel[]> {
  const peer = connection({
    ...options,
    executable: options.agent.executable!,
    message: (message) => {
      if (message.method === "session/request_permission")
        peer.proc.send({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "cancelled" } } })
      else peer.reject(message)
    },
    error: () => {},
  })
  const dispose = () => peer.proc.dispose()
  options.signal.addEventListener("abort", dispose, { once: true })
  if (options.signal.aborted) dispose()
  try {
    const capabilities = await peer.initialize()
    const session = await peer.rpc("session/new", { cwd: options.directory, mcpServers: [] })
    const config = array(session.configOptions).map(object)
    const model = config.find((option) => option.category === "model" && option.type === "select")
    const reasoning = findThoughtOption(config)
    const native = object(session.models)
    const variants = (item: Record<string, unknown>): string[] => {
      const efforts = object(object(item._meta).harness).reasoningEfforts
      if (Array.isArray(efforts))
        return [
          ...new Set(
            efforts.filter(
              (effort): effort is string => typeof effort === "string" && effort.length > 0 && effort !== "default",
            ),
          ),
        ]
      return reasoning
        ? choices(reasoning)
            .map((choice) => string(choice.value))
            .filter((effort) => effort && effort !== "default")
        : []
    }
    const models = model
      ? choices(model).map((item) => ({
          id: string(item.value),
          name: string(item.name) || string(item.value),
          default: item.value === model.currentValue,
          variants: variants(item),
        }))
      : array(native.availableModels)
          .map(object)
          .map((item) => ({
            id: string(item.modelId),
            name: string(item.name) || string(item.modelId),
            default: item.modelId === native.currentModelId,
            variants: variants(item),
          }))
    // Catalog probing never prompts. Remove its empty session when the agent
    // supports deletion; older ACP agents may retain an empty native session.
    if (object(capabilities.sessionCapabilities).delete && session.sessionId)
      await peer.rpc("session/delete", { sessionId: session.sessionId }).catch(() => {})
    return models.length
      ? models
          .filter((item) => item.id)
          .map((item) => ({
            ...item,
            reasoning: item.variants.length > 0,
          }))
      : [{ id: "default", name: t("agentDefaultModel"), default: true }]
  } finally {
    options.signal.removeEventListener("abort", dispose)
    dispose()
  }
}

export function acp(options: AdapterOptions): Adapter {
  let session = options.remoteID
  let ready: Promise<void> | undefined
  let loading = true
  let selection = { model: options.model, variant: options.variant }
  let config: Record<string, unknown>[] = []
  let models: Record<string, unknown> = {}
  let modes: Record<string, unknown> = {}
  let messageID = randomUUID()
  let textSegment = 0
  let disposed = false
  const requests = new Map<string, Record<string, unknown>>()
  const tools = new Map<string, ReturnType<typeof toolInfo>>()
  const currentRules = (): AgentRules => options.rules?.() ?? { access: "ask", fast: false }
  const peer = connection({
    ...options,
    error: (text) => options.emit({ type: "error", text }),
    message: (message) => {
      const params = object(message.params)
      if (params.sessionId && session && params.sessionId !== session) return peer.reject(message)
      if (message.method === "session/request_permission") {
        if (loading) {
          peer.proc.send({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "cancelled" } } })
          return
        }
        const tool = object(params.toolCall)
        const access = currentRules().access
        if (autoApprovePermission(access, tool)) {
          const permChoices = array(params.options).map(object)
          const preferred =
            (access === "full" ? permChoices.find((option) => option.kind === "allow_always") : undefined) ??
            permChoices.find((option) => option.kind === "allow_once") ??
            permChoices.find((option) => option.kind === "allow_always")
          if (preferred) {
            peer.proc.send({
              jsonrpc: "2.0",
              id: message.id,
              result: { outcome: { outcome: "selected", optionId: preferred.optionId } },
            })
            return
          }
        }
        const id = String(message.id)
        requests.set(id, message)
        options.emit({
          type: "approval",
          approval: { id, title: string(tool.title) || t("permission"), detail: detail(tool.rawInput ?? tool) },
        })
        return
      }
      if (message.method !== "session/update") return peer.reject(message)
      const update = object(params.update)
      if (update.sessionUpdate === "config_option_update") config = array(update.configOptions).map(object)
      if (update.sessionUpdate === "current_mode_update" && update.currentModeId) modes.currentModeId = update.currentModeId
      if (loading) return
      if (update.sessionUpdate === "usage_update")
        options.emit({
          type: "usage",
          id: messageID,
          usage: { contextUsed: count(update.used), contextLimit: count(update.size) },
          sessionCost: object(update.cost).currency === "USD" ? count(object(update.cost).amount) : undefined,
        })
      if (update.sessionUpdate === "agent_message_chunk" && object(update.content).type === "text")
        options.emit({
          type: "text",
          id: `${string(update.messageId) || messageID}:${textSegment}`,
          text: string(object(update.content).text),
        })
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        const id = string(update.toolCallId)
        const previous = tools.get(id)
        if (!previous) textSegment++
        const name =
          (
            { execute: "bash", read: "read", edit: "edit", search: "grep", fetch: "webfetch" } as Record<string, string>
          )[string(update.kind)] ||
          string(update.title) ||
          previous?.name ||
          "tool"
        const output =
          update.rawOutput === undefined
            ? array(update.content)
                .map(object)
                .map((part) => string(object(part.content).text))
                .filter(Boolean)
                .join("\n") || previous?.output
            : detail(update.rawOutput)
        const tool = {
          ...toolInfo(previous?.name ?? name, update.rawInput ?? previous?.input),
          metadata: { ...previous?.metadata, locations: update.locations ?? previous?.metadata?.locations },
          title: string(update.title) || previous?.title || name,
          status: (update.status === "failed"
            ? "error"
            : update.status === "completed"
              ? "completed"
              : (previous?.status ?? "running")) as "error" | "completed" | "running",
          output,
        }
        const location = object(array(update.locations)[0])
        if (location.path && !tool.input?.filePath && ["read", "edit", "write"].includes(tool.name))
          tool.input = { ...tool.input, filePath: location.path }
        if (typeof update.rawInput === "string" && tool.name === "bash") tool.input = { command: update.rawInput }
        tools.set(id, tool)
        options.emit({ type: "tool", id, text: output || tool.title, tool })
      }
    },
  })
  const initialize = async () => {
    const capabilities = await peer.initialize()
    const method = session
      ? object(capabilities.sessionCapabilities).resume
        ? "session/resume"
        : capabilities.loadSession
          ? "session/load"
          : undefined
      : "session/new"
    if (!method) throw new Error(t("acpResumeUnsupported"))
    const result = await peer.rpc(method, {
      cwd: options.directory,
      mcpServers: [],
      ...(session ? { sessionId: session } : {}),
    })
    session = session || string(result.sessionId)
    if (!session) throw new Error(t("malformedProtocol"))
    config = array(result.configOptions).map(object)
    models = object(result.models)
    modes = object(result.modes)
    loading = false
    options.emit({ type: "session", id: session })
  }
  const setOption = async (option: Record<string, unknown>, value: string) => {
    if (!choices(option).some((item) => item.value === value)) throw new Error(t("acpModelUnavailable"))
    if (option.currentValue === value) return
    const result = await peer.rpc("session/set_config_option", { sessionId: session, configId: option.id, value })
    if (Array.isArray(result.configOptions)) config = result.configOptions.map(object)
    else option.currentValue = value
  }
  const applyAccessMode = async (rules: AgentRules) => {
    if (!session) return
    const modeConfig = config.find((option) => option.category === "mode" && option.type === "select")
    if (modeConfig) {
      const candidates = choices(modeConfig)
        .map((item) => ({ id: string(item.value), label: string(item.name) || string(item.value) }))
        .filter((item) => item.id)
      const target = matchModeCandidate(candidates, rules.access)
      if (target && modeConfig.currentValue !== target) {
        await setOption(modeConfig, target).catch(() => {})
      }
      return
    }
    const availableModes = array(modes.availableModes)
      .map(object)
      .map((item) => ({ id: string(item.id), label: string(item.name) || string(item.id) }))
      .filter((item) => item.id)
    if (!availableModes.length) return
    const target = matchModeCandidate(availableModes, rules.access)
    if (target && modes.currentModeId !== target) {
      await peer.rpc("session/set_mode", { sessionId: session, modeId: target }).then(
        () => {
          modes.currentModeId = target
        },
        () => {},
      )
    }
  }
  const cancelPermissions = () => {
    for (const [id, request] of requests) {
      try {
        peer.proc.send({ jsonrpc: "2.0", id: request.id, result: { outcome: { outcome: "cancelled" } } })
      } catch {
        /* Agent may already have exited. */
      }
      options.emit({ type: "approval-resolved", id })
    }
    requests.clear()
  }
  return {
    configure(model, variant) {
      selection = { model, variant }
    },
    setRules(rules) {
      if (session && !loading) void applyAccessMode(rules)
      return true
    },
    async prompt(text, attachments = []) {
      await (ready ??= initialize())
      await applyAccessMode(currentRules())
      const model = config.find((option) => option.category === "model" && option.type === "select")
      if (selection.model) {
        if (model) await setOption(model, selection.model)
        else if (array(models.availableModels).some((value) => object(value).modelId === selection.model)) {
          await peer.rpc("session/set_model", { sessionId: session, modelId: selection.model })
          models.currentModelId = selection.model
        } else throw new Error(t("acpModelUnavailable"))
      }
      const thought = findThoughtOption(config)
      // The picker supplies its own Default row and represents that selection as undefined.
      const variant =
        selection.variant ??
        (thought && choices(thought).some((option) => option.value === "default") ? "default" : undefined)
      if (variant && thought) await setOption(thought, variant)
      const promptText = [text, ...attachments.filter((item) => !item.mime.startsWith("image/")).map((item) => `@${item.path}`)].filter(Boolean).join("\n")
      messageID = randomUUID()
      tools.clear()
      void peer
        .rpc("session/prompt", {
          sessionId: session,
          prompt: [
            ...(promptText ? [{ type: "text", text: promptText }] : []),
            ...(await Promise.all(attachments.filter((item) => item.mime.startsWith("image/")).map(async (item) => ({
              type: "image", data: (await readFile(item.path)).toString("base64"), mimeType: item.mime,
            })))),
          ],
        }, 0)
        .then(() => {
          if (!disposed) options.emit({ type: "done" })
        })
        .catch((error: Error) => {
          if (!disposed)
            options.emit({
              type: "error",
              text: /auth/i.test(error.message) ? `${error.message}\n${t("externalSignIn")}` : error.message,
            })
        })
    },
    async stop() {
      cancelPermissions()
      if (session) peer.proc.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: session } })
    },
    async answer(id, answer) {
      const request = requests.get(id)
      if (!request) throw new Error(t("noApproval"))
      const choices = array(object(request.params).options).map(object)
      // A one-time UI approval must not silently grant persistent permission.
      const selected = choices.find((option) => option.kind === (answer.allow ? "allow_once" : "reject_once"))
      peer.proc.send({
        jsonrpc: "2.0",
        id: request.id,
        result: { outcome: selected ? { outcome: "selected", optionId: selected.optionId } : { outcome: "cancelled" } },
      })
      requests.delete(id)
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelPermissions()
      peer.proc.dispose()
    },
  }
}
