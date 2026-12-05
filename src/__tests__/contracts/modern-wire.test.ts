import { describe, expect, it } from "vitest";
import { assertModernWireResult, runModernWireContracts } from "../../../scripts/run-modern-wire-contracts.mjs";

describe("modern-only black-box wire contract", () => {
  const complete = () => ({ result: {
    resultType: "complete", ttlMs: 0, cacheScope: "private",
    _meta: { "io.modelcontextprotocol/serverInfo": { name: "agentic-sdlc-mcp", version: "2.0.0" } },
  } });

  it("requires explicit raw result and cache metadata rather than client defaults", () => {
    expect(assertModernWireResult(complete(), "2.0.0")).toMatchObject({ resultType: "complete" });
    const missingType = complete();
    delete (missingType.result as Record<string, unknown>).resultType;
    expect(() => assertModernWireResult(missingType, "2.0.0")).toThrow("resultType");
    const missingCache = complete();
    delete (missingCache.result as Record<string, unknown>).ttlMs;
    expect(() => assertModernWireResult(missingCache, "2.0.0")).toThrow("cache fields");
    expect(() => assertModernWireResult(complete(), "different-runtime")).toThrow("identity");
    expect(() => assertModernWireResult({ error: { code: -32603 } }, "2.0.0")).toThrow();
  });

  it("checks actual built stdio and loopback HTTP, including explicit old-protocol rejection", async () => {
    const result = await runModernWireContracts();
    expect(result).toMatchObject({ complete: true, externalNetwork: false, createdIssues: 0,
      stdio: { protocolVersion: "2026-07-28", legacyRejected: true, defaultPreview: true, rawMetadataVerified: true, discoveryOptional: true },
      http: { protocolVersion: "2026-07-28", legacyRejected: true, missingEnvelopeRejected: true, wrongVersionRejected: true },
    });
  }, 60_000);
});
