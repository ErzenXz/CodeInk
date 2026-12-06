import { access } from "node:fs/promises"
import { constants } from "node:fs"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import { delimiter, dirname, isAbsolute, join } from "node:path"
import type { Agent, AgentAccess, AgentStatus } from "../shared/types"
import { codex } from "./adapters/codex"
import { claude } from "./adapters/claude"
import { opencode } from "./adapters/opencode"
import { pi } from "./adapters/pi"
import { acp } from "./adapters/acp"
import type { AdapterOptions } from "./adapters/types"

const require = createRequire(import.meta.url)
const executableCache = new Map<string, { value: string | undefined; expires: number }>()
const executableCacheTtlMs = 15_000
let bundledPikoCache: Promise<string | undefined> | undefined

export const defaults: Agent[] = [
  { id: "piko", name: "Piko", protocol: "acp", command: "piko", args: ["--acp"] },
  { id: "codex", name: "Codex", protocol: "codex", command: "codex", args: [] },
  { id: "claude", name: "Claude Code", protocol: "claude", command: "claude", args: [] },
  { id: "opencode", name: "OpenCode", protocol: "acp", command: "opencode", args: ["acp"] },
  { id: "pi", name: "Pi", protocol: "pi", command: "pi", args: [] },
  // Launch commands from the official ACP registry (see AGENT-SOURCES.md).
  // Only independently installed executables are resolved; never npx/uvx downloads.
  ...(
    [
      ["antigravity", "Antigravity", "agy", ["acp"]],
      ["cursor", "Cursor", "agent", ["acp"]],
      ["gemini", "Gemini CLI", "gemini", ["--acp"]],
      ["github-copilot-cli", "GitHub Copilot", "copilot", ["--acp"]],
      ["kiro", "Kiro", "kiro-cli", ["acp"]],
      ["openhands", "OpenHands", "openhands", ["acp"]],
      ["roo", "Roo Code", "roo", ["acp"]],
      ["windsurf", "Windsurf", "windsurf-acp", []],
      ["cline", "Cline", "cline", ["--acp"]],
      ["kimi", "Kimi CLI", "kimi", ["acp"]],
      ["qwen-code", "Qwen Code", "qwen", ["--acp"]],
      ["goose", "Goose", "goose", ["acp"]],
      ["mistral-vibe", "Mistral Vibe", "vibe-acp", []],
      ["auggie", "Auggie", "auggie", ["--acp"]],
      ["factory-droid", "Factory Droid", "droid", ["exec", "--output-format", "acp-daemon"]],
      ["kilo", "Kilo", "kilo", ["acp"]],
      ["devin", "Devin", "devin", ["acp"]],
      ["amp-acp", "Amp", "amp-acp", []],
      ["qoder", "Qoder", "qoder", ["--acp"]],
      ["codebuddy-code", "CodeBuddy", "codebuddy", ["--acp"]],
      ["cortex-code", "Cortex Code", "cortex", ["acp", "serve"]],
      ["junie", "Junie", "junie", ["--acp=true"]],
      ["deepagents", "DeepAgents", "deepagents-acp", []],
      ["minimax-code", "MiniMax Code", "mcode", ["acp"]],
      ["grok-build", "Grok Build", "grok", ["agent", "stdio"]],
      ["stakpak", "Stakpak", "stakpak", ["acp"]],
      ["nova", "Nova", "nova", ["acp"]],
    ] satisfies [string, string, string, string[]][]
  ).map(([id, name, command, args]) => ({ id, name, command, args, protocol: "acp" as const })),
]

/** Access levels each native protocol can express; other agents keep their own defaults. */
export const accessOptions: Partial<Record<Agent["protocol"], AgentAccess[]>> = {
  claude: ["ask", "edits", "auto", "plan", "full"],
  codex: ["ask", "auto", "plan", "full"],
  opencode: ["ask", "plan"],
  acp: ["ask", "edits", "plan", "full"],
}

async function resolveBundledPiko(): Promise<string | undefined> {
  if (bundledPikoCache) return bundledPikoCache
  bundledPikoCache = (async () => {
    const pkg = `@erzenx/piko-${process.platform}-${process.arch}/package.json`
    const ext = process.platform === "win32" ? ".exe" : ""
    const manifest = (() => {
      try {
        return require.resolve(pkg)
      } catch {
        return undefined
      }
    })()
    if (!manifest) return undefined
    const candidate = join(dirname(manifest), "bin", `piko${ext}`).replace("app.asar", "app.asar.unpacked")
    const ok = await access(candidate, constants.X_OK).then(
      () => true,
      () => false,
    )
    return ok ? candidate : undefined
  })()
  return bundledPikoCache
}

export function clearExecutableCache() {
  executableCache.clear()
}

const COMMAND_ALIASES: Record<string, string[]> = {
  agy: ["antigravity"],
  antigravity: ["agy"],
  agent: ["cursor-agent"],
  "cursor-agent": ["agent"],
  "kiro-cli": ["kiro"],
}

function extraCandidatePaths(command: string): string[] {
  const home = homedir()
  if (command === "agy" || command === "antigravity") {
    return [
      join(home, ".antigravity", "bin", "agy"),
      join(home, ".local", "bin", "agy"),
      "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
    ]
  }
  if (command === "agent" || command === "cursor-agent") {
    return [
      join(home, ".local", "bin", "agent"),
      join(home, ".local", "bin", "cursor-agent"),
      join(home, ".cursor", "bin", "agent"),
    ]
  }
  if (command === "kiro-cli" || command === "kiro") {
    return [join(home, ".local", "bin", "kiro-cli")]
  }
  return []
}

export async function resolveExecutable(command: string, env: NodeJS.ProcessEnv) {
  const pathValue = env.PATH ?? env.Path ?? ""
  const cacheKey = `${command}\0${pathValue}`
  const now = Date.now()
  const cached = executableCache.get(cacheKey)
  if (cached && cached.expires > now) return cached.value

  const extensions = process.platform === "win32" ? ["", ".exe", ".com", ".cmd", ".bat"] : [""]
  const names = [command, ...(COMMAND_ALIASES[command] ?? [])]
  // Never search the project's working directory for an agent binary.
  const pathDirs = pathValue.split(delimiter).filter(isAbsolute)
  const candidates = [
    ...names.flatMap((name) =>
      isAbsolute(name)
        ? [name]
        : pathDirs.flatMap((directory) => extensions.map((ext) => join(directory, name + ext))),
    ),
    ...extraCandidatePaths(command),
  ]

  // Check PATH candidates in parallel chunks instead of serial fs syscalls for fast startup.
  let found: string | undefined
  if (candidates.length > 0) {
    const results = await Promise.all(
      candidates.map((candidate) =>
        access(candidate, constants.X_OK).then(
          () => candidate,
          () => undefined,
        ),
      ),
    )
    found = results.find((item) => item !== undefined)
  }

  // Fall back to the bundled native Rust Piko binary when `piko` is not on PATH.
  if (!found && command === "piko") found = await resolveBundledPiko()

  executableCache.set(cacheKey, { value: found, expires: now + executableCacheTtlMs })
  return found
}

export async function detectAgents(agents: Agent[], env: NodeJS.ProcessEnv): Promise<AgentStatus[]> {
  return Promise.all(
    agents.map(async (agent) => ({
      ...agent,
      executable: await resolveExecutable(agent.command, env),
    })),
  )
}

export function connectAgent(options: AdapterOptions) {
  return { codex, claude, opencode, pi, acp }[options.agent.protocol](options)
}
