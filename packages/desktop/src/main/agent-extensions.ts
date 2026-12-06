import { execFile } from "node:child_process"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import type {
  AgentExtension,
  AgentExtensionReport,
  AgentInstructions,
  AgentLimitWindow,
  AgentStatus,
  AgentUsageReport,
  Session,
} from "../shared/types"
import { t } from "../shared/i18n"
import { AgentProcess } from "./adapters/process"
import { array, object, string } from "./adapters/types"
import { sessionSummary } from "./session-summary"

const run = promisify(execFile)

// Reading extensions or plan limits spawns agent CLIs (1-2s), so keep per-agent results
// in memory and on disk, serving stale data immediately while refreshing in the background.
const extensionCache = new Map<
  string,
  { at: number; value: AgentExtensionReport; refresh?: Promise<AgentExtensionReport> }
>()
const EXTENSION_TTL_MS = 5 * 60_000
let diskCacheLoaded = false
const usageCache = new Map<
  string,
  { at: number; value: Pick<AgentUsageReport, "plan" | "windows" | "source" | "fetchedAt" | "error">; refresh?: Promise<void> }
>()

// Agents whose skills, plugins, and MCP servers CodeInk can read through an official API or CLI.
const managed = new Set(["codex", "claude"])

const agentCacheKey = (agent: AgentStatus) => `${agent.id}=${agent.executable ?? ""}`

async function hydrateDiskCache(cacheFile: string | undefined) {
  if (diskCacheLoaded || !cacheFile) return
  diskCacheLoaded = true
  const raw = await readFile(cacheFile, "utf8").catch(() => "")
  if (!raw) return
  const parsed = object(
    (() => {
      try {
        return JSON.parse(raw) as unknown
      } catch {
        return {}
      }
    })(),
  )
  for (const [key, entry] of Object.entries(parsed)) {
    if (extensionCache.has(key)) continue
    const record = object(entry)
    const report = record.value as AgentExtensionReport | undefined
    if (!report || typeof report.agentID !== "string" || !Array.isArray(report.extensions)) continue
    // Mark disk-hydrated entries as stale (at: 0) so the first read returns instantly and triggers a background refresh.
    extensionCache.set(key, { at: 0, value: report })
  }
}

async function persistDiskCache(cacheFile: string | undefined) {
  if (!cacheFile) return
  const snapshot: Record<string, { at: number; value: AgentExtensionReport }> = {}
  for (const [key, entry] of extensionCache.entries()) {
    if (!entry.value.error) snapshot[key] = { at: entry.at, value: entry.value }
  }
  await mkdir(dirname(cacheFile), { recursive: true }).catch(() => undefined)
  await writeFile(cacheFile, JSON.stringify(snapshot), "utf8").catch(() => undefined)
}

export async function listAgentExtensions(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  refresh = false,
  cacheFile?: string,
) {
  await hydrateDiskCache(cacheFile)
  const eligible = agents.filter((agent) => managed.has(agent.protocol) && agent.executable)
  return Promise.all(eligible.map((agent) => cachedAgentExtensions(agent, env, refresh, cacheFile)))
}

async function cachedAgentExtensions(
  agent: AgentStatus,
  env: NodeJS.ProcessEnv,
  force: boolean,
  cacheFile?: string,
): Promise<AgentExtensionReport> {
  const key = agentCacheKey(agent)
  const hit = extensionCache.get(key)
  if (hit && !force && Date.now() - hit.at < EXTENSION_TTL_MS) return hit.value
  if (hit?.refresh) {
    if (force) return hit.refresh
    return hit.value
  }
  const load = fetchAgentExtensions(agent, env).then((report) => {
    const next = report.error && hit ? { ...hit.value, error: report.error } : report
    extensionCache.set(key, { at: Date.now(), value: next })
    void persistDiskCache(cacheFile)
    return next
  })
  if (hit) {
    hit.refresh = load
    load.finally(() => {
      const current = extensionCache.get(key)
      if (current?.refresh === load) current.refresh = undefined
    })
    return force ? load : hit.value
  }
  return load
}

async function fetchAgentExtensions(agent: AgentStatus, env: NodeJS.ProcessEnv): Promise<AgentExtensionReport> {
  const extensions = await (
    agent.protocol === "codex" ? codexExtensions(agent, env) : claudeExtensions(agent, env)
  )
    .then((extensions) => ({ extensions }))
    .catch((error: unknown) => ({ extensions: [], error: message(error) }))
  return { agentID: agent.id, name: agent.name, ...extensions }
}

export async function setAgentExtensionEnabled(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  input: { agentID: string; kind: AgentExtension["kind"]; id: string; path?: string; enabled: boolean },
  cacheFile?: string,
) {
  const agent = agents.find((item) => item.id === input.agentID)
  if (!agent?.executable) throw new Error(t("missingAgent"))
  if (agent.protocol === "codex" && input.kind === "skill") {
    await withCodex(agent, env, (rpc) =>
      rpc("skills/config/write", {
        enabled: input.enabled,
        ...(input.path ? { path: input.path } : { name: input.id }),
      }),
    )
    patchCachedExtension(agent, input, cacheFile)
    return
  }
  if (agent.protocol === "claude" && input.kind === "plugin") {
    await run(agent.executable, [...agent.args, "plugin", input.enabled ? "enable" : "disable", input.id], {
      env,
      timeout: 15_000,
    })
    patchCachedExtension(agent, input, cacheFile)
    return
  }
  throw new Error(t("unsupportedFeature"))
}

function patchCachedExtension(
  agent: AgentStatus,
  input: { kind: AgentExtension["kind"]; id: string; enabled: boolean },
  cacheFile?: string,
) {
  const key = agentCacheKey(agent)
  const hit = extensionCache.get(key)
  if (!hit) return
  // Patch the toggled item in-place and mark stale so only this agent refreshes in the background.
  const updated: AgentExtensionReport = {
    ...hit.value,
    extensions: hit.value.extensions.map((ext) =>
      ext.id === input.id && ext.kind === input.kind ? { ...ext, enabled: input.enabled } : ext,
    ),
  }
  extensionCache.set(key, { at: 0, value: updated })
  void persistDiskCache(cacheFile)
}

function userSkillRoots(env: NodeJS.ProcessEnv) {
  const home = homedir()
  return [
    resolve(join(claudeHome(env), "skills")),
    resolve(join(env.CODEX_HOME || join(home, ".codex"), "skills")),
    resolve(join(home, ".agents", "skills")),
  ]
}

// Only allow deleting a user-owned skill folder that is a direct child of a known user skills root.
function removableUserSkillDir(skillPath: string | undefined, env: NodeJS.ProcessEnv) {
  if (!skillPath) return undefined
  const resolved = resolve(skillPath)
  if (basename(resolved) !== "SKILL.md") return undefined
  const skillDir = dirname(resolved)
  const parent = dirname(skillDir)
  if (!userSkillRoots(env).includes(parent)) return undefined
  return skillDir
}

async function moveToTrashOrRemove(target: string) {
  try {
    const electron = await import("electron")
    if (electron.shell?.trashItem) {
      await electron.shell.trashItem(target)
      return
    }
  } catch {
    // Fallback for non-Electron environments (e.g. unit tests).
  }
  await rm(target, { recursive: true, force: false })
}

export async function removeAgentExtension(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  input: { agentID: string; kind: AgentExtension["kind"]; id: string; path?: string; source?: string },
  cacheFile?: string,
) {
  const agent = agents.find((item) => item.id === input.agentID)
  if (!agent?.executable) throw new Error(t("missingAgent"))

  if (input.kind === "plugin" && agent.protocol === "claude") {
    await run(agent.executable, [...agent.args, "plugin", "uninstall", input.id], {
      env,
      timeout: 15_000,
    })
    evictCachedExtension(agent, input, cacheFile)
    return
  }

  if (input.kind === "skill" && input.source === "user") {
    const skillDir = removableUserSkillDir(input.path, env)
    if (!skillDir) throw new Error(t("unsupportedFeature"))
    await moveToTrashOrRemove(skillDir)
    evictCachedExtension(agent, input, cacheFile)
    return
  }

  if (input.kind === "mcp" && agent.protocol === "claude" && input.source === "user" && input.id.startsWith("mcp:user:")) {
    const serverName = input.id.slice("mcp:user:".length)
    if (!serverName) throw new Error(t("unsupportedFeature"))
    const configPath = claudeConfigFile(env)
    const raw = await readFile(configPath, "utf8")
    const parsed = object(JSON.parse(raw) as unknown)
    const servers = { ...object(parsed.mcpServers) }
    if (!(serverName in servers)) return
    delete servers[serverName]
    await writeFile(configPath, `${JSON.stringify({ ...parsed, mcpServers: servers }, null, 2)}\n`, "utf8")
    evictCachedExtension(agent, input, cacheFile)
    return
  }

  throw new Error(t("unsupportedFeature"))
}

function evictCachedExtension(
  agent: AgentStatus,
  input: { kind: AgentExtension["kind"]; id: string },
  cacheFile?: string,
) {
  const key = agentCacheKey(agent)
  const hit = extensionCache.get(key)
  if (!hit) return
  const updated: AgentExtensionReport = {
    ...hit.value,
    extensions: hit.value.extensions.filter((ext) => {
      if (ext.id === input.id && ext.kind === input.kind) return false
      // When uninstalling a plugin, also drop its bundled skills and MCP servers from cache.
      if (input.kind === "plugin" && ext.source === input.id) return false
      return true
    }),
  }
  extensionCache.set(key, { at: 0, value: updated })
  void persistDiskCache(cacheFile)
}

export async function installUserSkill(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  input: { agentID: string; name: string; description: string; instructions: string },
  cacheFile?: string,
) {
  const agent = agents.find((item) => item.id === input.agentID)
  if (!agent) throw new Error(t("missingAgent"))
  const slug = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!slug) throw new Error("Skill name must contain letters or numbers")
  const root =
    agent.protocol === "codex"
      ? join(env.CODEX_HOME || join(homedir(), ".codex"), "skills")
      : join(claudeHome(env), "skills")
  const skillDir = join(root, slug)
  const skillPath = join(skillDir, "SKILL.md")
  await mkdir(skillDir, { recursive: true })
  const safeName = input.name.trim().replace(/\r?\n/g, " ")
  const safeDesc = input.description.trim().replace(/\r?\n/g, " ")
  const body = `---\nname: ${JSON.stringify(safeName)}\ndescription: ${JSON.stringify(safeDesc)}\n---\n\n${input.instructions.trim()}\n`
  await writeFile(skillPath, body, "utf8")
  extensionCache.delete(agentCacheKey(agent))
  void persistDiskCache(cacheFile)
  return skillPath
}

export async function addUserMcpServer(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  input: { name: string; command?: string; args?: string[]; url?: string },
  cacheFile?: string,
) {
  const cleanName = input.name.trim()
  if (!cleanName) throw new Error("MCP server name is required")
  const configPath = claudeConfigFile(env)
  const raw = await readFile(configPath, "utf8").catch(() => "{}")
  const parsed = object(JSON.parse(raw) as unknown)
  const servers = { ...object(parsed.mcpServers) }
  servers[cleanName] = input.url?.trim()
    ? { type: "http", url: input.url.trim() }
    : { command: input.command?.trim() ?? "", args: input.args ?? [] }
  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, `${JSON.stringify({ ...parsed, mcpServers: servers }, null, 2)}\n`, "utf8")
  for (const agent of agents) {
    if (agent.protocol === "claude") extensionCache.delete(agentCacheKey(agent))
  }
  void persistDiskCache(cacheFile)
}

export async function readAgentUsage(
  agents: AgentStatus[],
  sessions: Session[],
  env: NodeJS.ProcessEnv,
  refresh = false,
  skipLimits = new Set<string>(),
) {
  // Keep quota probes separate so a slow provider does not delay another provider's next refresh.
  const limits = await Promise.all(agents.map((agent) =>
    skipLimits.has(agent.id) ? Promise.resolve({ windows: [] as AgentLimitWindow[] }) : cachedAgentLimits(agent, env, refresh)))
  const grouped = sessions.reduce((items, session) => {
    const group = items.get(session.agentID) ?? []
    group.push(session)
    items.set(session.agentID, group)
    return items
  }, new Map<string, Session[]>())
  return Promise.all(
    agents
      .map((agent, index) => ({ agent, limits: limits[index]! }))
      .filter((entry) => entry.agent.executable || grouped.has(entry.agent.id))
      .map(async ({ agent, limits }): Promise<AgentUsageReport> => {
        return {
          agentID: agent.id,
          name: agent.name,
          installed: !!agent.executable,
          ...limits,
          totals: usageTotals(grouped.get(agent.id) ?? []),
        }
      }),
  )
}

async function cachedAgentLimits(agent: AgentStatus, env: NodeJS.ProcessEnv, force: boolean) {
  const key = `${agent.id}=${agent.executable ?? ""}`
  const hit = usageCache.get(key)
  if (hit && !force && Date.now() - hit.at < 5 * 60_000) return hit.value
  if (hit?.refresh) {
    if (force || !hit.value.fetchedAt) await hit.refresh
    return usageCache.get(key)?.value ?? hit.value
  }
  const refresh = agentLimits(agent, env)
    .then((value) => {
      usageCache.set(key, { at: Date.now(), value })
    })
    .catch((error: unknown) => {
      usageCache.set(key, {
        at: Date.now(),
        value: { ...hit?.value, windows: hit?.value.windows ?? [], error: message(error) },
      })
    })
  usageCache.set(key, { at: hit?.at ?? 0, value: hit?.value ?? { windows: [] }, refresh })
  // Return last-good data immediately for ordinary reads. Explicit refresh waits for a fresh answer.
  if (force || !hit?.value.fetchedAt) await refresh
  return usageCache.get(key)!.value
}

export async function readAgentInstructions(agents: AgentStatus[], env: NodeJS.ProcessEnv) {
  return Promise.all(
    Object.entries(instructionFiles(env)).flatMap(([id, path]) => {
      const agent = agents.find((item) => item.id === id)
      if (!agent) return []
      return [
        readFile(path, "utf8").then(
          (content): AgentInstructions => ({
            agentID: id,
            name: agent.name,
            installed: !!agent.executable,
            path,
            content,
            exists: true,
          }),
          (): AgentInstructions => ({
            agentID: id,
            name: agent.name,
            installed: !!agent.executable,
            path,
            content: "",
            exists: false,
          }),
        ),
      ]
    }),
  )
}

export async function writeAgentInstructions(env: NodeJS.ProcessEnv, agentID: string, content: string) {
  const path = instructionFiles(env)[agentID]
  if (!path) throw new Error(t("unknownAgent"))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, "utf8")
}

async function codexExtensions(agent: AgentStatus, env: NodeJS.ProcessEnv): Promise<AgentExtension[]> {
  return withCodex(agent, env, async (rpc) => {
    const [skills, plugins, servers] = await Promise.all([
      rpc("skills/list", { cwds: [homedir()] }),
      rpc("plugin/list", {}),
      rpc("mcpServerStatus/list", { detail: "toolsAndAuthOnly", limit: 200 }),
    ])
    return [
      ...array(skills.data)
        .flatMap((entry) => array(object(entry).skills))
        .map(object)
        .map((skill): AgentExtension => {
          const ui = object(skill.interface)
          return {
            id: string(skill.path) || string(skill.name),
            agentID: agent.id,
            kind: "skill",
            name: string(ui.displayName) || string(skill.name),
            description: string(ui.shortDescription) || string(skill.description) || undefined,
            source: string(skill.pluginId) || string(skill.scope) || undefined,
            path: string(skill.path) || undefined,
            enabled: skill.enabled !== false,
            toggleable: !!string(skill.path),
            removable:
              !string(skill.pluginId) &&
              string(skill.scope) === "user" &&
              !!removableUserSkillDir(string(skill.path), env),
          }
        }),
      ...array(plugins.marketplaces)
        .map(object)
        .flatMap((market) =>
          array(market.plugins)
            .map(object)
            .filter((plugin) => plugin.installed === true)
            .map((plugin): AgentExtension => {
              const ui = object(plugin.interface)
              return {
                id: string(plugin.id),
                agentID: agent.id,
                kind: "plugin",
                name: string(ui.displayName) || string(plugin.name),
                description: string(ui.shortDescription) || undefined,
                source: string(market.name) || undefined,
                version: string(plugin.version) || string(plugin.localVersion) || undefined,
                path: string(object(plugin.source).path) || undefined,
                enabled: plugin.enabled !== false,
                toggleable: false,
              }
            }),
        ),
      ...array(servers.data)
        .map(object)
        .map(
          (server): AgentExtension => ({
            id: `mcp:${string(server.name)}`,
            agentID: agent.id,
            kind: "mcp",
            name: string(server.name),
            description: string(object(server.serverInfo).title) || undefined,
            source: string(server.pluginId) || undefined,
            status: string(server.runtimeStatus) || string(server.authStatus) || undefined,
            tools: Object.keys(object(server.tools)).length,
            toggleable: false,
          }),
        ),
    ]
  })
}

async function claudeExtensions(agent: AgentStatus, env: NodeJS.ProcessEnv): Promise<AgentExtension[]> {
  const home = claudeHome(env)
  // Run CLI plugin listing, config read, and user skills directory scan in parallel.
  const [listed, settings, userSkills] = await Promise.all([
    run(agent.executable!, [...agent.args, "plugin", "list", "--json"], {
      env,
      timeout: 12_000,
      maxBuffer: 8 * 1024 * 1024,
    }),
    readFile(claudeConfigFile(env), "utf8").then(
      (text) => object(JSON.parse(text) as unknown),
      () => object({}),
    ),
    readSkills(join(home, "skills"), agent.id, { source: "user", enabled: true }),
  ])
  const plugins = array(JSON.parse(listed.stdout)).map(object)
  const pluginSkills = await Promise.all(
    plugins.map((plugin) =>
      readSkills(join(string(plugin.installPath), "skills"), agent.id, {
        source: string(plugin.id),
        enabled: plugin.enabled !== false,
      }),
    ),
  )
  return [
    ...(userSkills.map((skill) => ({ ...skill, removable: !!removableUserSkillDir(skill.path, env) }))),
    ...pluginSkills.flat(),
    ...plugins.map(
      (plugin): AgentExtension => ({
        id: string(plugin.id),
        agentID: agent.id,
        kind: "plugin",
        name: string(plugin.id).split("@")[0] || string(plugin.id),
        source: string(plugin.id).split("@")[1] || string(plugin.scope) || undefined,
        version: string(plugin.version) || undefined,
        path: string(plugin.installPath) || undefined,
        enabled: plugin.enabled !== false,
        toggleable: true,
        removable: true,
      }),
    ),
    ...plugins.flatMap((plugin) =>
      Object.entries(object(plugin.mcpServers)).map(
        ([name, config]): AgentExtension => ({
          id: `mcp:${string(plugin.id)}:${name}`,
          agentID: agent.id,
          kind: "mcp",
          name,
          description: string(object(config).url) || string(object(config).command) || undefined,
          source: string(plugin.id),
          enabled: plugin.enabled !== false,
          toggleable: false,
        }),
      ),
    ),
    ...Object.entries(object(settings.mcpServers)).map(
      ([name, config]): AgentExtension => ({
        id: `mcp:user:${name}`,
        agentID: agent.id,
        kind: "mcp",
        name,
        description: string(object(config).url) || string(object(config).command) || undefined,
        source: "user",
        toggleable: false,
        removable: true,
      }),
    ),
  ]
}

async function readSkills(
  directory: string,
  agentID: string,
  owner: { source: string; enabled: boolean },
): Promise<AgentExtension[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const skills = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map(async (entry) => {
        const path = join(directory, entry.name, "SKILL.md")
        const meta = frontmatter(await readFile(path, "utf8").catch(() => ""))
        if (!meta) return []
        return [
          {
            id: path,
            agentID,
            kind: "skill" as const,
            name: meta.name || entry.name,
            description: meta.description || undefined,
            source: owner.source,
            path,
            enabled: owner.enabled,
            toggleable: false,
          },
        ]
      }),
  )
  return skills.flat()
}

// SKILL.md files open with YAML frontmatter; only single-line `name` and `description` are needed here.
function frontmatter(text: string) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  if (!block) return
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.*)$`, "m")
      .exec(block)?.[1]
      ?.trim()
      .replace(/^(["'])(.*)\1$/, "$2")
  return { name: field("name"), description: field("description") }
}

async function agentLimits(
  agent: AgentStatus,
  env: NodeJS.ProcessEnv,
): Promise<Pick<AgentUsageReport, "plan" | "windows" | "source" | "fetchedAt" | "error">> {
  if (agent.protocol === "codex" && agent.executable) {
    return withCodex(agent, env, async (rpc) => {
      const [account, limits] = await Promise.all([rpc("account/read", {}), rpc("account/rateLimits/read", {})])
      const rate = object(limits.rateLimits)
      const byID = Object.entries(object(limits.rateLimitsByLimitId))
      const buckets: [string, unknown][] = byID.length ? byID : [[string(rate.limitId) || "default", rate]]
      return {
        plan: planName(string(object(account.account).planType) || string(rate.planType)),
        source: "live",
        fetchedAt: Date.now(),
        windows: buckets.flatMap(([id, value]) =>
          (["primary", "secondary"] as const).flatMap((key) => {
            const window = object(object(value)[key])
            if (typeof window.usedPercent !== "number") return []
            const minutes = typeof window.windowDurationMins === "number" ? window.windowDurationMins : 0
            return [
              {
                id: `${id}:${key}`,
                kind: minutes >= 7 * 24 * 60 ? "weekly" : minutes > 0 && minutes <= 24 * 60 ? "session" : "other",
                usedPercent: window.usedPercent,
                resetsAt: typeof window.resetsAt === "number" ? window.resetsAt * 1000 : undefined,
                label: byID.length > 1 ? string(object(value).limitName) || id : undefined,
              } satisfies AgentLimitWindow,
            ]
          }),
        ),
      }
    })
  }
  if (agent.protocol === "claude") {
    // The saved utilization is a fallback. Claude Code's live account response can be newer.
    const live = await claudeLiveUsage(env).catch(() => undefined)
    if (live) return live
    const config = object(JSON.parse(await readFile(claudeConfigFile(env), "utf8").catch(() => "{}")))
    const cached = object(config.cachedUsageUtilization)
    const utilization = object(cached.utilization)
    const limits = array(utilization.limits).map(object)
    const windows: AgentLimitWindow[] = limits.length
      ? limits.flatMap((limit) =>
          typeof limit.percent === "number"
            ? [
                {
                  id: string(limit.kind) || string(limit.group),
                  kind: limit.group === "session" ? "session" : limit.group === "weekly" ? "weekly" : "other",
                  usedPercent: limit.percent,
                  resetsAt: Date.parse(string(limit.resets_at)) || undefined,
                  label: string(object(object(limit.scope).model).display_name) || undefined,
                  warning: limit.severity === "warning" || limit.severity === "critical" || undefined,
                },
              ]
            : [],
        )
      : (["five_hour", "seven_day"] as const).flatMap((key) => {
          const window = object(utilization[key])
          if (typeof window.utilization !== "number") return []
          return [
            {
              id: key,
              kind: key === "five_hour" ? "session" : "weekly",
              usedPercent: window.utilization,
              resetsAt: Date.parse(string(window.resets_at)) || undefined,
            } satisfies AgentLimitWindow,
          ]
        })
    return {
      plan: planName(string(object(config.oauthAccount).organizationType)),
      source: windows.length ? "cache" : undefined,
      fetchedAt: typeof cached.fetchedAtMs === "number" ? cached.fetchedAtMs : undefined,
      windows,
    }
  }
  return { windows: [] }
}

export async function readAgentWeeklyLimit(agent: AgentStatus, env: NodeJS.ProcessEnv) {
  const report = await agentLimits(agent, env)
  if (report.source !== "live") return
  const windows = report.windows.filter((window) => window.kind === "weekly" && !window.label)
  if (windows.length !== 1) return
  const window = windows[0]
  return { id: window.id, usedPercent: window.usedPercent, resetsAt: window.resetsAt, sampledAt: Date.now() }
}

async function claudeLiveUsage(env: NodeJS.ProcessEnv) {
  const keychain = process.platform === "darwin" && !env.CLAUDE_CONFIG_DIR
    ? [
        ["find-generic-password", "-a", env.USER || userInfo().username, "-s", "Claude Code-credentials", "-w"],
        ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
      ]
    : []
  for (const args of keychain) {
    const stored = await run("security", args, { timeout: 10_000, maxBuffer: 256 * 1024 })
      .then((result) => result.stdout, () => "")
    if (!stored) continue
    const result = await claudeLiveUsageFromCredential(stored, env).catch(() => undefined)
    if (result) return result
  }
  const file = await readFile(join(claudeHome(env), ".credentials.json"), "utf8").catch(() => "")
  return file ? claudeLiveUsageFromCredential(file, env).catch(() => undefined) : undefined
}

async function claudeLiveUsageFromCredential(stored: string, env: NodeJS.ProcessEnv) {
  const raw = stored.trim()
  const decoded = /^0x(?:[0-9a-f]{2})+$/i.test(raw) ? Buffer.from(raw.slice(2), "hex").toString("utf8") : raw
  const oauth = object(object(JSON.parse(decoded)).claudeAiOauth)
  const token = string(oauth.accessToken).trim()
  if (!token) return
  const configured = env.CLAUDE_CODE_CUSTOM_OAUTH_URL
  const local = configured && new URL(configured)
  if (local && !["localhost", "127.0.0.1", "::1"].includes(local.hostname)) return
  const endpoint = new URL("/api/oauth/usage", local || "https://api.anthropic.com")
  endpoint.searchParams.set("cedar_ember", "1")
  const response = await fetch(endpoint, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "claude-cli/2.1.280 (external, cli)",
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) return
  const usage = object(await response.json())
  const windows = (["five_hour", "seven_day", "seven_day_sonnet"] as const).flatMap((id): AgentLimitWindow[] => {
    const window = object(usage[id])
    const used = usagePercent(window.utilization)
    if (used === undefined) return []
    return [{
      id,
      kind: id === "five_hour" ? "session" : "weekly",
      usedPercent: used,
      resetsAt: Date.parse(string(window.resets_at)) || undefined,
      label: id === "seven_day_sonnet" ? "Sonnet" : undefined,
    }]
  })
  windows.push(...array(usage.limits).map(object).flatMap((limit): AgentLimitWindow[] => {
    const used = usagePercent(limit.percent)
    if (limit.kind !== "weekly_scoped" || used === undefined) return []
    const label = string(object(object(limit.scope).model).display_name)
    return [{
      id: `weekly_scoped:${label}`,
      kind: "weekly",
      usedPercent: used,
      resetsAt: Date.parse(string(limit.resets_at)) || undefined,
      label: label || undefined,
    }]
  }))
  if (!windows.length) return
  return {
    plan: planName(string(oauth.subscriptionType)),
    source: "live" as const,
    fetchedAt: Date.now(),
    windows,
  }
}

function usagePercent(value: unknown) {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

function usageTotals(sessions: Session[]): AgentUsageReport["totals"] {
  return sessions.reduce<AgentUsageReport["totals"]>((totals, session) => {
    totals.sessions++
    totals.lastUsed = Math.max(totals.lastUsed ?? 0, session.updatedAt)
    if (session.reportedCost !== undefined) totals.cost = (totals.cost ?? 0) + session.reportedCost
    const summary = sessionSummary(session)
    totals.messages += summary.messages
    totals.input += summary.input
    totals.output += summary.output
    totals.cacheRead += summary.cacheRead
    totals.cacheWrite += summary.cacheWrite
    return totals
  }, {
    sessions: 0,
    messages: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  })
}

type Rpc = (method: string, params: unknown) => Promise<Record<string, unknown>>

async function withCodex<T>(agent: AgentStatus, env: NodeJS.ProcessEnv, use: (rpc: Rpc) => Promise<T>) {
  const proc = new AgentProcess({
    executable: agent.executable!,
    args: [...agent.args, "app-server"],
    directory: homedir(),
    env,
    message: () => {},
    error: () => {},
  })
  try {
    await proc.request(
      (id) => ({ id, method: "initialize", params: { clientInfo: { name: "codeink", version: "0.1.0" } } }),
      10_000,
    )
    proc.send({ method: "initialized", params: {} })
    return await use((method, params) =>
      proc.request((id) => ({ id, method, params }), 12_000).then((value) => object(value.result)),
    )
  } finally {
    proc.dispose()
  }
}

function instructionFiles(env: NodeJS.ProcessEnv): Record<string, string> {
  const home = homedir()
  return {
    codex: join(env.CODEX_HOME || join(home, ".codex"), "AGENTS.md"),
    claude: join(claudeHome(env), "CLAUDE.md"),
    opencode: join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "AGENTS.md"),
    gemini: join(home, ".gemini", "GEMINI.md"),
  }
}

function claudeHome(env: NodeJS.ProcessEnv) {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")
}

// Claude Code keeps `.claude.json` beside the config directory by default, or inside a custom CLAUDE_CONFIG_DIR.
function claudeConfigFile(env: NodeJS.ProcessEnv) {
  return env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(homedir(), ".claude.json")
}

function planName(value: string) {
  const plan = value.replace(/^claude_/, "")
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : undefined
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
