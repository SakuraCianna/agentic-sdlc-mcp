import { describe, expect, it } from "vitest";
import { assertModernCandidateBaseline } from "../../../scripts/lib/modern-mcp-baseline.mjs";

const wire = { supportedVersions: ["2026-07-28"], legacy: "reject" };
const candidate = () => ({ schemaVersion: 1, source: {
  kind: "reviewed_candidate", tag: "candidate-2.0.0", commit: "a".repeat(40),
  releaseUrl: "https://github.com/SakuraCianna/agentic-sdlc-mcp/releases/tag/v2.0.0",
}, server: { name: "agentic-sdlc-mcp", version: "2.0.0" }, wire, tools: [], resources: [] });

describe("reviewed modern baseline provenance", () => {
  it("separates the reviewed candidate from immutable historical release data", () => {
    expect(assertModernCandidateBaseline(candidate(), "2.0.0", wire)).toMatchObject({ source: { kind: "reviewed_candidate" } });
  });
  it.each([
    (value: ReturnType<typeof candidate>) => { value.source.kind = "immutable_modern_release"; },
    (value: ReturnType<typeof candidate>) => { value.source.commit = "short"; },
    (value: ReturnType<typeof candidate>) => { value.server.version = "1.11.0"; },
    (value: ReturnType<typeof candidate>) => { value.wire = { supportedVersions: ["2025-11-25"], legacy: "reject" }; },
    (value: ReturnType<typeof candidate>) => { value.source.releaseUrl += "-wrong"; },
  ])("rejects wrong source, runtime or protocol identity", (mutate) => {
    const value = structuredClone(candidate()); mutate(value);
    expect(() => assertModernCandidateBaseline(value, "2.0.0", wire)).toThrow("provenance");
  });
});
