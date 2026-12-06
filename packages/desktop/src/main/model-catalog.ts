import { existsSync, readFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { Provider } from "@codeink/sdk/v2/client"
import type { AgentStatus } from "../shared/types"
import { t } from "../shared/i18n"
import { discoverModels, type AgentModel } from "./adapters/model-discovery"

const CATALOG_TTL_MS = 10 * 60_000
const RETRY_TTL_MS = 30_000

type Entry = {
  agentID: string
  models: AgentModel[]
  status: "loading" | "ready" | "unavailable"
  expires: number
  pending?: Promise<void>
  controller?: AbortController
}

export class ModelCatalog {
  private entries = new Map<string, Entry>()
  private closed = false
  private saveTimer?: ReturnType<typeof setTimeout>
  constructor(
    private env: NodeJS.ProcessEnv,
    private changed: () => void,
    private cacheFile?: string,
  ) {
    this.hydrate()
  }

  list(agents: AgentStatus[], directory: string) {
    const all: Provider[] = []
    const defaults: Record<string, string> = {}
    for (const agent of agents) {
      const entry = agent.executable ? this.entry(agent, directory) : undefined
      const providerID = `local-${agent.id}`
      const models = entry?.models.length
        ? entry.models
        : agent.executable
          ? [
              {
                id: "default",
                name: t(entry?.status === "loading" ? "modelsLoadingDefault" : "modelsUnavailableDefault"),
                default: true,
              },
            ]
          : []
      all.push({
        id: providerID,
        name: agent.name,
        source: "env",
        env: [],
        options: { modelCatalogStatus: entry?.status ?? "missing" },
        models: Object.fromEntries(models.map((model, order) => [model.id, toModel(providerID, model, order)])),
      })
      defaults[providerID] = models.find((model) => model.default)?.id || models[0]?.id || "default"
    }
    return {
      all,
      default: defaults,
      connected: agents.filter((agent) => agent.executable).map((agent) => `local-${agent.id}`),
    }
  }

  /** Discovered model capabilities for an agent, merged across the projects it was listed for. */
  features(agentID: string) {
    const models = [...this.entries.values()]
      .filter((entry) => entry.agentID === agentID)
      .flatMap((entry) => entry.models)
    return {
      fast: [...new Set(models.filter((model) => model.fast).map((model) => model.id))],
      auto: [...new Set(models.filter((model) => model.autoReview).map((model) => model.id))],
      default: models.find((model) => model.default)?.id,
    }
  }

  invalidate(agentID?: string) {
    for (const [key, entry] of this.entries) {
      if (agentID && entry.agentID !== agentID) continue
      this.entries.delete(key)
      entry.controller?.abort()
    }
    this.schedulePersist()
  }

  dispose() {
    this.closed = true
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    this.invalidate()
  }

  private hydrate() {
    if (!this.cacheFile || !existsSync(this.cacheFile)) return
    try {
      const parsed = JSON.parse(readFileSync(this.cacheFile, "utf8")) as unknown
      if (!parsed || typeof parsed !== "object") return
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!value || typeof value !== "object") continue
        const record = value as { agentID?: unknown; models?: unknown }
        if (typeof record.agentID !== "string" || !Array.isArray(record.models) || record.models.length === 0) continue
        // Hydrate as stale (expires: 0) so the first read serves instantly AND triggers a live background refresh.
        this.entries.set(key, {
          agentID: record.agentID,
          models: record.models as AgentModel[],
          status: "ready",
          expires: 0,
        })
      }
    } catch {
      // Ignore corrupt disk cache and rediscover cleanly.
    }
  }

  private schedulePersist() {
    if (!this.cacheFile || this.closed || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      if (!this.cacheFile || this.closed) return
      const snapshot: Record<string, { agentID: string; models: AgentModel[] }> = {}
      for (const [key, entry] of this.entries) {
        if (entry.models.length > 0) snapshot[key] = { agentID: entry.agentID, models: entry.models }
      }
      void mkdir(dirname(this.cacheFile), { recursive: true })
        .then(() => writeFile(this.cacheFile!, JSON.stringify(snapshot), "utf8"))
        .catch(() => undefined)
    }, 500)
    this.saveTimer.unref()
  }

  private entry(agent: AgentStatus, directory: string) {
    const key = JSON.stringify([agent.id, agent.protocol, agent.executable, agent.args, directory])
    const cached = this.entries.get(key)
    if (cached?.pending || (cached && cached.expires > Date.now()) || this.closed) return cached
    // Limit retained project catalogs; cancelling eviction also releases its process.
    if (!cached && this.entries.size >= 256) {
      const oldest = this.entries.entries().next().value
      if (oldest) {
        this.entries.delete(oldest[0])
        oldest[1].controller?.abort()
      }
    }
    const entry: Entry = cached ?? { agentID: agent.id, models: [], status: "loading", expires: 0 }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    entry.controller = controller
    this.entries.set(key, entry)
    entry.pending = discoverModels({
      agent,
      directory,
      env: this.env,
      signal: controller.signal,
    })
      .then((models) => {
        if (models.length > 0) {
          entry.models = models.sort((a, b) => Number(b.default === true) - Number(a.default === true))
          entry.status = "ready"
          entry.expires = Date.now() + CATALOG_TTL_MS
          this.schedulePersist()
          return
        }
        // Keep previously discovered models if a refresh returns empty transiently.
        if (entry.models.length === 0) entry.status = "unavailable"
        entry.expires = Date.now() + RETRY_TTL_MS
      })
      .catch(() => {
        if (entry.models.length === 0) entry.status = "unavailable"
        entry.expires = Date.now() + RETRY_TTL_MS
      })
      .finally(() => {
        clearTimeout(timer)
        entry.pending = undefined
        entry.controller = undefined
        if (!this.closed && this.entries.get(key) === entry) this.changed()
      })
    return entry
  }
}

function toModel(providerID: string, model: AgentModel, order: number): Provider["models"][string] {
  return {
    id: model.id,
    providerID,
    name: model.name,
    family: model.id,
    api: { id: model.id, url: "", npm: "" },
    capabilities: {
      temperature: false,
      reasoning: model.reasoning === true,
      attachment: model.image === true,
      toolcall: true,
      input: { text: true, image: model.image === true, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: model.cost ?? { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: model.context ?? 0, output: model.output ?? 0 },
    status: "active",
    options: { codeinkOrder: order, ...(model.tag ? { codeinkTag: model.tag } : {}) },
    headers: {},
    // The agent already filters availability. Do not hide its models by release age.
    release_date: "",
    variants: Object.fromEntries((model.variants ?? []).map((variant) => [variant, {}])),
  }
}
