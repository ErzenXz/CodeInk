import { execFile } from "node:child_process"
import { access, readFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import type { GitCheckpoint, ProjectVerifyResult } from "../shared/types"

const run = promisify(execFile)
const MAX_CHECKPOINTS_PER_DIR = 25
const MAX_DIFF_CHARS = 40_000

type StoredCheckpoint = GitCheckpoint & { isHead: boolean }
const checkpoints = new Map<string, StoredCheckpoint[]>()

async function git(directory: string, args: string[], timeout = 10_000) {
  const result = await run("git", args, {
    cwd: directory,
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  return result.stdout.trim()
}

async function isGitRepo(directory: string) {
  return git(directory, ["rev-parse", "--is-inside-work-tree"], 3_000)
    .then((out) => out === "true")
    .catch(() => false)
}

export async function createGitCheckpoint(directory: string, label: string): Promise<GitCheckpoint | null> {
  if (!(await isGitRepo(directory))) return null
  const status = await git(directory, ["status", "--porcelain"]).catch(() => "")
  const filesChanged = status ? status.split("\n").filter(Boolean).length : 0
  const stashRef = filesChanged > 0 ? await git(directory, ["stash", "create", label]).catch(() => "") : ""
  const headRef = !stashRef ? await git(directory, ["rev-parse", "HEAD"]).catch(() => "") : ""
  const ref = stashRef || headRef
  if (!ref) return null

  const entry: StoredCheckpoint = {
    id: `${Date.now()}-${ref.slice(0, 8)}`,
    ref,
    label: label.slice(0, 80) || "Checkpoint",
    createdAt: Date.now(),
    filesChanged,
    directory,
    isHead: !stashRef,
  }
  const list = checkpoints.get(directory) ?? []
  checkpoints.set(directory, [entry, ...list.filter((item) => item.ref !== ref)].slice(0, MAX_CHECKPOINTS_PER_DIR))
  const { isHead: _isHead, ...publicEntry } = entry
  return publicEntry
}

export function listGitCheckpoints(directory: string): GitCheckpoint[] {
  return (checkpoints.get(directory) ?? []).map(({ isHead: _isHead, ...item }) => item)
}

export async function restoreGitCheckpoint(directory: string, id: string): Promise<GitCheckpoint[]> {
  const list = checkpoints.get(directory) ?? []
  const target = list.find((item) => item.id === id)
  if (!target) throw new Error("Checkpoint not found")

  // Capture a safety backup before restoring so the user can always undo a rollback.
  await createGitCheckpoint(directory, "Before restore").catch(() => null)

  await git(directory, ["checkout", "--", "."], 15_000)
  if (!target.isHead) {
    await git(directory, ["stash", "apply", "--index", target.ref], 15_000).catch(() =>
      git(directory, ["stash", "apply", target.ref], 15_000),
    )
  }
  return listGitCheckpoints(directory)
}

export async function readGitDiff(directory: string, staged = false): Promise<{ diff: string; status: string; truncated: boolean }> {
  if (!(await isGitRepo(directory))) return { diff: "", status: "", truncated: false }
  const [status, rawDiff] = await Promise.all([
    git(directory, ["status", "--short"]).catch(() => ""),
    git(directory, staged ? ["diff", "--cached"] : ["diff"]).catch(() => ""),
  ])
  const truncated = rawDiff.length > MAX_DIFF_CHARS
  return {
    status,
    diff: truncated ? `${rawDiff.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated)` : rawDiff,
    truncated,
  }
}

export async function quickGitCommit(directory: string, message: string): Promise<{ hash: string; summary: string }> {
  const clean = message.trim()
  if (!clean) throw new Error("Commit message is required")
  if (!(await isGitRepo(directory))) throw new Error("Not a Git repository")
  await git(directory, ["add", "-A"], 15_000)
  const summary = await git(directory, ["commit", "-m", clean], 20_000)
  const hash = await git(directory, ["rev-parse", "--short", "HEAD"], 5_000).catch(() => "")
  return { hash, summary }
}

async function fileExists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  )
}

export async function verifyProject(directory: string, env: NodeJS.ProcessEnv): Promise<ProjectVerifyResult> {
  const started = Date.now()
  const pkgPath = join(directory, "package.json")
  let command = ""
  let args: string[] = []
  let display = ""

  if (await fileExists(pkgPath)) {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8").catch(() => "{}")) as {
      scripts?: Record<string, string>
    }
    const scripts = pkg.scripts ?? {}
    const scriptName = (["typecheck", "check", "lint", "test"] as const).find((name) => typeof scripts[name] === "string")
    if (scriptName) {
      const hasBunLock = (await fileExists(join(directory, "bun.lock"))) || (await fileExists(join(directory, "bun.lockb")))
      command = hasBunLock ? "bun" : process.platform === "win32" ? "npm.cmd" : "npm"
      args = ["run", scriptName]
      display = `${hasBunLock ? "bun" : "npm"} run ${scriptName}`
    }
  } else if (await fileExists(join(directory, "Cargo.toml"))) {
    command = "cargo"
    args = ["check"]
    display = "cargo check"
  } else if (await fileExists(join(directory, "go.mod"))) {
    command = "go"
    args = ["test", "./..."]
    display = "go test ./..."
  }

  if (!command) {
    return {
      ok: false,
      command: "",
      output: "No typecheck, lint, or test script detected in this project.",
      durationMs: Date.now() - started,
    }
  }

  try {
    const result = await run(command, args, {
      cwd: directory,
      env,
      encoding: "utf8",
      timeout: 45_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    })
    const combined = `${result.stdout}\n${result.stderr}`.trim()
    return {
      ok: true,
      command: display,
      output: combined.slice(-6_000),
      durationMs: Date.now() - started,
    }
  } catch (error: unknown) {
    const err = error as { stdout?: string; stderr?: string; message?: string }
    const combined = `${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.message ?? ""}`.trim()
    return {
      ok: false,
      command: display,
      output: combined.slice(-6_000),
      durationMs: Date.now() - started,
    }
  }
}
