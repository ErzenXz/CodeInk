import { expect, test } from "bun:test"
import { compareSemver, extractSemver } from "./agent-updates"

test("extractSemver parses CLI version output cleanly", () => {
  expect(extractSemver("piko 0.7.1")).toBe("0.7.1")
  expect(extractSemver("v2.2.7\n")).toBe("2.2.7")
  expect(extractSemver("codex-cli 0.118.0-beta.1")).toBe("0.118.0-beta.1")
  expect(extractSemver("no version here")).toBeUndefined()
})

test("compareSemver orders versions accurately including prereleases", () => {
  expect(compareSemver("0.7.1", "0.7.2")).toBeLessThan(0)
  expect(compareSemver("0.7.1", "0.7.1")).toBe(0)
  expect(compareSemver("1.0.0", "0.99.99")).toBeGreaterThan(0)
  expect(compareSemver("1.0.0-beta.1", "1.0.0")).toBeLessThan(0)
})
