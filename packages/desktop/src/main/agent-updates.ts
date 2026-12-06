import { execFile } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { promisify } from "node:util"
import type { AgentStatus, AgentUpdateInfo } from "../shared/types"
import { clearExecutableCache } from "./agents"

const run = promisify(execFile)
const CHECK_TTL_MS = 4 * 60 * 60_000

type UpdateSpec = {
  npm: string
  /** Custom update executable + args; defaults to `npm install -g <npm>@latest`. */
  update?: (executable: string) => { command: string; args: string[]; display: string }
}

const REGISTRY: Record<string, UpdateSpec> = {
  piko: { npm: "@erzenx/piko" },
  codex: { npm: "@openai/codex" },
  claude: {
    npm: "@anthropic-ai/claude-code",
    update: (executable) => ({ command: executable, args: ["update"], display: "claude update" }),
  },
  opencode: {
    npm: "opencode-ai",
    update: (executable) => ({ command: executable, args: ["upgrade"], display: "opencode upgrade" }),
  },
  gemini: { npm: "@google/gemini-cli" },
  pi: { npm: "@mariozechner/pi-coding-agent" },
  "github-copilot-cli": { npm: "@github/copilot" },
  cline: { npm: "cline" },
  "qwen-code": { npm: "@qwen-code/qwen-code" },
  kilo: { npm: "@kilocode/cli" },
  auggie: { npm: "@augmentcode/auggie" },
}

const cache = new Map<string, AgentUpdateInfo>()
let diskLoaded = false

export function extractSemver(text: string): string | undefined {
  const match = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(text)
  return match?.[1]
}

export function compareSemver(a: string, b: string): number {
  const parse = (value: string) => {
    const [core, pre] = value.split("-", 2)
    const parts = core.split(".").map((n) => Number(n) || 0)
    return { major: parts[0] ?? 0, minor: parts[1] ?? 0, patch: parts[2] ?? 0, pre: pre ?? "" }
  }
  const left = parse(a)
  const right = parse(b)
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  if (left.patch !== right.patch) return left.patch - right.patch
  if (left.pre === right.pre) return 0
  if (!left.pre) return 1
  if (!right.pre) return -1
  return left.pre.localeCompare(right.pre)
}

async function hydrateDisk(cacheFile: string | undefined) {
  if (diskLoaded || !cacheFile) return
  diskLoaded = true
  const raw = await readFile(cacheFile, "utf8").catch(() => "")
  if (!raw) return
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue
      const record = item as AgentUpdateInfo
      if (typeof record.agentID === "string" && typeof record.checkedAt === "number") {
        cache.set(record.agentID, record)
      }
    }
  } catch {
    // Ignore corrupt cache.
  }
}

async function persistDisk(cacheFile: string | undefined) {
  if (!cacheFile) return
  await mkdir(dirname(cacheFile), { recursive: true }).catch(() => undefined)
  await writeFile(cacheFile, JSON.stringify([...cache.values()]), "utf8").catch(() => undefined)
}

async function readInstalledVersion(executable: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const output = await run(executable, ["--version"], {
    env,
    timeout: 3_500,
    maxBuffer: 256 * 1024,
    windowsHide: true,
  })
    .then((result) => `${result.stdout}\n${result.stderr}`)
    .catch(() => "")
  return extractSemver(output)
}

async function fetchNpmLatest(pkg: string): Promise<string | undefined> {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, {
    headers: { Accept: "application/vnd.npm.install-v1+json, application/json" },
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined)
  if (!response?.ok) return undefined
  const data = (await response.json().catch(() => undefined)) as { version?: unknown } | undefined
  return typeof data?.version === "string" ? extractSemver(data.version) : undefined
}

function updateCommandFor(agent: AgentStatus, spec: UpdateSpec) {
  if (spec.update && agent.executable) return spec.update(agent.executable)
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm"
  return {
    command: npmCmd,
    args: ["install", "-g", `${spec.npm}@latest`],
    display: `npm install -g ${spec.npm}@latest`,
  }
}

export async function checkAgentUpdates(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  force = false,
  cacheFile?: string,
): Promise<AgentUpdateInfo[]> {
  await hydrateDisk(cacheFile)
  const now = Date.now()
  const eligible = agents.filter((agent) => agent.executable && REGISTRY[agent.id])

  const results = await Promise.all(
    eligible.map(async (agent): Promise<AgentUpdateInfo> => {
      const hit = cache.get(agent.id)
      if (hit && !force && now - hit.checkedAt < CHECK_TTL_MS) return hit
      const spec = REGISTRY[agent.id]!
      const [currentVersion, latestVersion] = await Promise.all([
        readInstalledVersion(agent.executable!, env),
        fetchNpmLatest(spec.npm),
      ])
      const updateAvailable =
        !!currentVersion && !!latestVersion && compareSemver(currentVersion, latestVersion) < 0
      const cmd = updateCommandFor(agent, spec)
      const info: AgentUpdateInfo = {
        agentID: agent.id,
        name: agent.name,
        currentVersion,
        latestVersion,
        updateAvailable,
        canAutoUpdate: true,
        command: cmd.display,
        checkedAt: Date.now(),
      }
      cache.set(agent.id, info)
      return info
    }),
  )

  void persistDisk(cacheFile)
  return results
}

export async function updateInstalledCodingAgent(
  agents: AgentStatus[],
  env: NodeJS.ProcessEnv,
  agentID: string,
  cacheFile?: string,
): Promise<AgentUpdateInfo> {
  const agent = agents.find((item) => item.id === agentID)
  const spec = REGISTRY[agentID]
  if (!agent?.executable || !spec) throw new Error(`Cannot auto-update ${agentID}`)
  const cmd = updateCommandFor(agent, spec)
  await run(cmd.command, cmd.args, {
    env,
    timeout: 90_000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  clearExecutableCache()
  cache.delete(agentID)
  const [fresh] = await checkAgentUpdates([agent], env, true, cacheFile)
  return (
    fresh ?? {
      agentID: agent.id,
      name: agent.name,
      updateAvailable: false,
      canAutoUpdate: true,
      command: cmd.display,
      checkedAt: Date.now(),
    }
  )
}
