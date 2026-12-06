// Verifies the bundled native Piko binary resolves and completes ACP handshake.
import { strict } from "node:assert"
import { resolveExecutable } from "../main/agents"
import { AgentProcess } from "../main/adapters/process"
import { tmpdir } from "node:os"

async function main() {
  const executable = await resolveExecutable("piko", process.env)
  strict.ok(executable, "Expected bundled Piko native binary to resolve")
  const proc = new AgentProcess({
    executable,
    directory: tmpdir(),
    env: process.env,
    args: ["--acp"],
    message: () => {},
    error: () => {},
  })
  try {
    const response = await proc.request(
      (id) => ({
        jsonrpc: "2.0",
        id,
        method: "initialize",
        params: { protocolVersion: 1, clientInfo: { name: "codeink", version: "0.1.0" } },
      }),
      10_000,
    )
    strict.ok(response.result, "Expected ACP initialize result from Piko")
    console.log(`Packaged Piko Agent: resolved ${executable} and passed ACP initialize handshake.`)
  } finally {
    proc.dispose()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
