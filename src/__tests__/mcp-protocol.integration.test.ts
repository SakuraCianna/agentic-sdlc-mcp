import { afterEach, describe, expect, it, vi } from "vitest";

import { connectInMemoryMcp, MODERN_PROTOCOL_VERSION } from "./fixtures/mcp-client.js";
import { TOOL_NAMES } from "../catalog.js";
import { createMcpHttpHandler } from "../http-server.js";
import { createAgenticSdlcServer } from "../server.js";
import { SERVER_INFO } from "../version.js";

describe("real MCP protocol contract", () => {
  const closeCallbacks: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.allSettled(closeCallbacks.splice(0).map((close) => close()));
  });

  async function connectRealClient() {
    const fixture = await connectInMemoryMcp(createAgenticSdlcServer);
    closeCallbacks.push(fixture.close);
    return fixture;
  }

  it("discovers every tool through the production modern stdio entry", async () => {
    const { client } = await connectRealClient();

    expect(client.getProtocolEra()).toBe("modern");
    expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_PROTOCOL_VERSION);
    expect(client.getServerVersion()).toEqual(SERVER_INFO);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "agent_handoff_packet",
      "branch_protection_status",
      "create_issue_set",
      "create_pr_summary",
      "plan_from_context",
      "prepare_work_item",
      "quality_gate_status",
      "release_readiness_check",
      "repo_context",
      "review_pr_against_standard",
      "sdlc_evidence_packet",
      "security_triage",
      "workflow_permissions_audit",
    ]);
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(tools.every((tool) => tool.inputSchema.type === "object")).toBe(true);
    expect(
      tools.every(
        (tool) =>
          (tool.outputSchema as { type?: string } | undefined)?.type === "object"
      )
    ).toBe(true);

    const evidenceTool = tools.find(
      (tool) => tool.name === "sdlc_evidence_packet"
    );
    const evidenceProperties = (
      evidenceTool?.outputSchema as
        | { properties?: Record<string, unknown> }
        | undefined
    )?.properties;
    expect(evidenceProperties).toEqual(
      expect.objectContaining({
        schemaVersion: expect.any(Object),
        subject: expect.any(Object),
        evidence: expect.any(Object),
        contentDigest: expect.any(Object),
      })
    );

    const handoffTool = tools.find(
      (tool) => tool.name === "agent_handoff_packet"
    );
    const handoffProperties = (
      handoffTool?.outputSchema as
        | { properties?: Record<string, unknown> }
        | undefined
    )?.properties;
    expect(handoffProperties).toEqual(
      expect.objectContaining({
        evidencePacket: expect.any(Object),
        promptInjectionWarnings: expect.any(Object),
      })
    );
  });

  it("lists and reads every static resource through real MCP requests", async () => {
    const { client } = await connectRealClient();

    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      "sdlc://standards/agentic-sdlc",
      "sdlc://templates/handoff",
      "sdlc://templates/issue",
      "sdlc://templates/pr-summary",
      "sdlc://templates/release-readiness",
    ]);

    for (const resource of resources) {
      const result = await client.readResource({ uri: resource.uri });
      expect(result.contents).toHaveLength(1);
      expect(result.contents[0]).toMatchObject({
        uri: resource.uri,
        mimeType: "text/markdown",
      });
      expect("text" in result.contents[0] ? result.contents[0].text.length : 0).toBeGreaterThan(100);
    }

    const handoff = await client.readResource({ uri: "sdlc://templates/handoff" });
    const handoffText =
      "text" in handoff.contents[0] ? handoff.contents[0].text : "";
    for (const toolName of TOOL_NAMES) {
      expect(handoffText).toContain(toolName);
    }
    for (const contractField of [
      "Trust boundary",
      "Goal",
      "Non-goals",
      "Completed Actions",
      "Decisions and Rationale",
      "Release ref",
      "Evidence Packet",
      "Failed/pending/stale/partial/unverified evidence",
      "Omitted evidence",
      "Content digest",
    ]) {
      expect(handoffText).toContain(contractField);
    }

    const standard = await client.readResource({
      uri: "sdlc://standards/agentic-sdlc",
    });
    const standardText =
      "text" in standard.contents[0] ? standard.contents[0].text : "";
    expect(standardText).toContain("repository policy");
    expect(standardText).not.toContain("Every commit must reference an issue number");
  });

  it("returns a protocol error for an unknown resource without destabilizing the connection", async () => {
    const { client } = await connectRealClient();

    await expect(
      client.readResource({ uri: "sdlc://templates/does-not-exist" })
    ).rejects.toThrow();
    await expect(client.listResources()).resolves.toMatchObject({
      resources: expect.arrayContaining([
        expect.objectContaining({ uri: "sdlc://templates/handoff" }),
      ]),
    });
  });

  it("rejects an HTTP tool name header that disagrees with the body before creating a server", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    const handler = createMcpHttpHandler(factory);
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": "tools/call",
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        "mcp-name": "repo_context",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "create_issue_set",
          arguments: { issues: [{ title: "must not run", body: "no write" }], dryRun: false },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }));
    expect(response.status).toBe(400);
    const rejected = await response.json();
    expect(rejected).toMatchObject({ id: 1, error: { code: -32020 } });
    expect(rejected).not.toHaveProperty("result");
    expect(factory).not.toHaveBeenCalled();
  });
});
