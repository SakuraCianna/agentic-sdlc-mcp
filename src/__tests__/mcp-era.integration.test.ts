import { InMemoryTransport, SdkErrorCode } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TOOL_NAMES } from "../catalog.js";
import { createMcpHttpHandler } from "../http-server.js";
import { createAgenticSdlcServer } from "../server.js";
import { serveMcpStdio } from "../stdio-server.js";
import { SERVER_INFO } from "../version.js";
import { MODERN_PROTOCOL_VERSION, connectDirectFetchMcp, connectStdioMcp, type HttpWireObservation } from "./fixtures/mcp-client.js";

const RESOURCE_URIS = [
  "sdlc://standards/agentic-sdlc", "sdlc://templates/handoff", "sdlc://templates/issue",
  "sdlc://templates/pr-summary", "sdlc://templates/release-readiness",
] as const;

function settleWithin<T>(promise: Promise<T>, timeoutMs = 500): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Promise did not settle within ${timeoutMs}ms`)), timeoutMs);
    void promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); }
    );
  });
}

function modernParams(): Record<string, unknown> {
  return { _meta: {
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
  } };
}

function rawRequest(id: number, signal?: AbortSignal, method = "tools/list", params = modernParams()): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream", "content-type": "application/json",
      "mcp-method": method, "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    ...(signal ? { signal } : {}),
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  expect(value).toBeTypeOf("object");
  expect(value).not.toBeNull();
  expect(Array.isArray(value)).toBe(false);
  return value as Record<string, unknown>;
}

function observationFor(observations: HttpWireObservation[], method: string): HttpWireObservation {
  const observation = observations.find((entry) => entry.requestMethod === method);
  expect(observation, `missing ${method} wire observation`).toBeDefined();
  return observation!;
}

function expectCompleteWireResult(message: unknown): Record<string, unknown> {
  const result = asRecord(asRecord(message)["result"]);
  expect(result).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private" });
  expect(asRecord(result["_meta"])["io.modelcontextprotocol/serverInfo"]).toEqual(SERVER_INFO);
  return result;
}

describe("MCP modern-only transport boundary", () => {
  const closeCallbacks: Array<() => Promise<void>> = [];
  afterEach(async () => { await Promise.allSettled(closeCallbacks.splice(0).map((close) => close())); });

  it("serves the public contract through the modern stdio entry", async () => {
    const fixture = await connectStdioMcp(createAgenticSdlcServer);
    closeCallbacks.push(fixture.close);
    expect(fixture.client.getProtocolEra()).toBe("modern");
    expect(fixture.client.getNegotiatedProtocolVersion()).toBe(MODERN_PROTOCOL_VERSION);
    const [tools, resources] = await Promise.all([fixture.client.listTools(), fixture.client.listResources()]);
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(resources.resources.map((resource) => resource.uri).sort()).toEqual([...RESOURCE_URIS].sort());
  });

  it("preserves cache and server metadata in raw discover, list and read HTTP results", async () => {
    const fixture = await connectDirectFetchMcp(createMcpHttpHandler());
    closeCallbacks.push(fixture.close);
    await fixture.client.listTools();
    await fixture.client.listResources();
    await fixture.client.readResource({ uri: RESOURCE_URIS[0] });
    expect(fixture.observations.map((entry) => entry.requestMethod)).not.toContain("initialize");
    for (const method of ["server/discover", "tools/list", "resources/list", "resources/read"]) {
      const observation = observationFor(fixture.observations, method);
      expect(observation.protocolVersionHeader).toBe(MODERN_PROTOCOL_VERSION);
      expect(observation.mcpMethodHeader).toBe(method);
      const metadata = asRecord(asRecord(asRecord(observation.requestBody)["params"])["_meta"]);
      expect(metadata["io.modelcontextprotocol/protocolVersion"]).toBe(MODERN_PROTOCOL_VERSION);
      expect(metadata["io.modelcontextprotocol/clientCapabilities"]).toEqual({});
      expectCompleteWireResult(observation.responseBody);
    }
  });

  it("serves a first modern HTTP request without discover or optional clientInfo", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    const handler = createMcpHttpHandler(factory);
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(rawRequest(1));
    expect(response.status).toBe(200);
    const result = expectCompleteWireResult(await response.json());
    expect((result["tools"] as Array<{ name: string }>).map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith(expect.objectContaining({ era: "modern" }));
  });

  it("rejects old stdio openings despite an options override, then serves modern without discover", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    const [wire, transport] = InMemoryTransport.createLinkedPair();
    const messages: unknown[] = [];
    wire.onmessage = (message) => messages.push(message);
    const handle = serveMcpStdio(factory, Object.assign({ transport }, { legacy: "serve" }));
    closeCallbacks.push(async () => { await Promise.allSettled([wire.close(), handle.close()]); });
    await wire.start();
    for (const [index, request] of [
      { method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "unsupported-client", version: "1.0.0" } } },
      { method: "tools/list", params: {} },
      { method: "tools/list", params: { _meta: { "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/protocolVersion": "2025-11-25" } } },
    ].entries()) {
      await wire.send({ jsonrpc: "2.0", id: index + 1, ...request });
      await expect.poll(() => messages.length).toBe(index + 1);
      expect(messages[index]).toMatchObject({ error: { code: -32022, data: { supported: [MODERN_PROTOCOL_VERSION] } } });
      expect(factory).not.toHaveBeenCalled();
    }
    await wire.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await wire.send({ jsonrpc: "2.0", id: 4, method: "tools/list", params: modernParams() });
    await expect.poll(() => messages.length).toBe(4);
    expect(expectCompleteWireResult(messages[3])["tools"]).toHaveLength(13);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "legacy initialize", method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "unsupported-client", version: "1.0.0" } } },
    { name: "envelope-less tool call", method: "tools/call", params: { name: "create_issue_set", arguments: { issues: [{ title: "must not run", body: "no write" }], dryRun: false } } },
    { name: "obsolete envelope revision", method: "tools/list", params: { _meta: { "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/protocolVersion": "2025-11-25" } } },
  ])("rejects $name over HTTP before constructing a server", async ({ method, params }) => {
    const factory = vi.fn(createAgenticSdlcServer);
    const handler = createMcpHttpHandler(factory);
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(new Request("http://localhost/mcp", {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32022, data: { supported: [MODERN_PROTOCOL_VERSION] } } });
    expect(factory).not.toHaveBeenCalled();
  });

  it("drops a legacy HTTP notification without constructing a server", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    const handler = createMcpHttpHandler(factory);
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(new Request("http://localhost/mcp", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    }));
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
    expect(factory).not.toHaveBeenCalled();
  });

  it("rejects unsupported modern pins without invoking the server factory", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    await expect(connectStdioMcp(factory, "2099-01-01")).rejects.toThrow(/protocol|version/i);
    await expect(connectDirectFetchMcp(createMcpHttpHandler(factory), "2099-01-01")).rejects.toThrow(/protocol|version/i);
    expect(factory).not.toHaveBeenCalled();
  });

  it.each([
    { name: "modern body with an old version header", code: -32020, params: modernParams(), version: "2025-11-25", methodHeader: "tools/list" },
    { name: "modern header without an envelope", code: -32602, params: {}, version: MODERN_PROTOCOL_VERSION, methodHeader: "tools/list" },
    { name: "envelope without required client capabilities", code: -32602, params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION } }, version: MODERN_PROTOCOL_VERSION, methodHeader: "tools/list" },
    { name: "method header/body disagreement", code: -32020, params: modernParams(), version: MODERN_PROTOCOL_VERSION, methodHeader: "resources/list" },
  ])("rejects $name without invoking the server factory", async ({ code, params, version, methodHeader }) => {
    const factory = vi.fn(createAgenticSdlcServer);
    const handler = createMcpHttpHandler(factory);
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(new Request("http://localhost/mcp", {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-method": methodHeader, "mcp-protocol-version": version },
      body: JSON.stringify({ jsonrpc: "2.0", id: 8001, method: "tools/list", params }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(factory).not.toHaveBeenCalled();
  });

  it("returns method-not-found for an unknown modern method", async () => {
    const handler = createMcpHttpHandler();
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(rawRequest(9001, undefined, "unknown/method"));
    const payload = asRecord(await response.json());
    expect(payload["error"]).toMatchObject({ code: -32601 });
    expect(payload["result"]).toBeUndefined();
  });

  it.each(["stdio", "http"] as const)("propagates in-flight modern cancellation over %s", async (transport) => {
    let resolveStarted: (() => void) | undefined;
    let resolveCancelled: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const cancelled = new Promise<void>((resolve) => { resolveCancelled = resolve; });
    const createServer = () => {
      const server = new McpServer({ name: "cancellation-test", version: "1.0.0" });
      server.registerTool("wait_for_cancel", {
        inputSchema: z.object({}), outputSchema: z.object({ cancelled: z.boolean() }),
      }, async (_args, context) => {
        resolveStarted?.();
        await new Promise<void>((resolve) => {
          const abort = () => { resolveCancelled?.(); resolve(); };
          if (context.mcpReq.signal.aborted) abort();
          else context.mcpReq.signal.addEventListener("abort", abort, { once: true });
        });
        return { content: [{ type: "text", text: "cancelled" }], structuredContent: { cancelled: true } };
      });
      return server;
    };
    const fixture = transport === "stdio" ? await connectStdioMcp(createServer) : await connectDirectFetchMcp(createMcpHttpHandler(createServer));
    closeCallbacks.push(fixture.close);
    await fixture.client.listTools();
    const controller = new AbortController();
    const call = fixture.client.callTool({ name: "wait_for_cancel", arguments: {} }, { signal: controller.signal });
    await started;
    controller.abort();
    await expect(call).rejects.toMatchObject({ name: "SdkError", code: SdkErrorCode.RequestTimeout, message: expect.stringContaining("AbortError") });
    await settleWithin(cancelled);
    await expect(fixture.client.listTools()).resolves.toMatchObject({ tools: expect.any(Array) });
  });

  it("aborts an in-flight modern HTTP request when its handler closes", async () => {
    let resolveStarted: (() => void) | undefined;
    let resolveCancelled: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const cancelled = new Promise<void>((resolve) => { resolveCancelled = resolve; });
    const handler = createMcpHttpHandler(() => {
      const server = new McpServer({ name: "shutdown-test", version: "1.0.0" });
      server.registerTool("wait_for_shutdown", {
        inputSchema: z.object({}), outputSchema: z.object({ cancelled: z.boolean() }),
      }, async (_args, context) => {
        resolveStarted?.();
        await new Promise<void>((resolve) => {
          const abort = () => { resolveCancelled?.(); resolve(); };
          if (context.mcpReq.signal.aborted) abort();
          else context.mcpReq.signal.addEventListener("abort", abort, { once: true });
        });
        return { content: [{ type: "text", text: "cancelled" }], structuredContent: { cancelled: true } };
      });
      return server;
    });
    const fixture = await connectDirectFetchMcp(handler);
    closeCallbacks.push(fixture.close);
    const rejection = expect(fixture.client.callTool({ name: "wait_for_shutdown", arguments: {} })).rejects.toBeDefined();
    await started;
    const close = handler.close();
    await settleWithin(cancelled);
    await settleWithin(close);
    await rejection;
  });

  it("does not construct a server for a pre-aborted modern HTTP request", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    const handler = createMcpHttpHandler(factory);
    closeCallbacks.push(handler.close);
    const controller = new AbortController();
    controller.abort();
    await expect(settleWithin(handler.fetch(rawRequest(7000, controller.signal)))).resolves.toMatchObject({ status: 499 });
    expect(factory).not.toHaveBeenCalled();
  });

  it("settles cancellation while a modern HTTP factory remains pending and closes its late product", async () => {
    let resolveStarted: (() => void) | undefined;
    let releaseFactory: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const release = new Promise<void>((resolve) => { releaseFactory = resolve; });
    const lateServer = new McpServer({ name: "pre-cancel-test", version: "1.0.0" });
    const closeLateServer = vi.spyOn(lateServer, "close");
    const handler = createMcpHttpHandler(async () => { resolveStarted?.(); await release; return lateServer; });
    closeCallbacks.push(handler.close);
    const controller = new AbortController();
    const response = handler.fetch(rawRequest(7001, controller.signal));
    await started;
    controller.abort();
    try { await expect(settleWithin(response)).resolves.toMatchObject({ status: 499 }); }
    finally { releaseFactory?.(); }
    await expect.poll(() => closeLateServer.mock.calls.length).toBe(1);
  });

  it("settles handler close while a modern HTTP factory remains pending", async () => {
    let resolveStarted: (() => void) | undefined;
    let releaseFactory: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const release = new Promise<void>((resolve) => { releaseFactory = resolve; });
    const lateServer = new McpServer({ name: "factory-close-test", version: "1.0.0" });
    const closeLateServer = vi.spyOn(lateServer, "close");
    const handler = createMcpHttpHandler(async () => { resolveStarted?.(); await release; return lateServer; });
    const response = handler.fetch(rawRequest(7003));
    await started;
    const close = handler.close();
    try {
      const [closedResponse] = await settleWithin(Promise.all([response, close]));
      expect(closedResponse.status).toBe(499);
    } finally { releaseFactory?.(); await Promise.allSettled([response, close]); }
    await expect.poll(() => closeLateServer.mock.calls.length).toBe(1);
  });

  it("does not connect a modern factory product handed off in the same tick as close", async () => {
    let resolveStarted: (() => void) | undefined;
    let resolveFactory: (() => void) | undefined;
    let resolveConnect: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const connectRelease = new Promise<void>((resolve) => { resolveConnect = resolve; });
    const lateServer = new McpServer({ name: "factory-handoff-test", version: "1.0.0" });
    const product = new Promise<McpServer>((resolve) => { resolveFactory = () => resolve(lateServer); });
    const connectLateServer = vi.spyOn(lateServer, "connect").mockImplementation(async () => { await connectRelease; });
    const closeLateServer = vi.spyOn(lateServer, "close").mockResolvedValue();
    const handler = createMcpHttpHandler(() => { resolveStarted?.(); return product; });
    const response = handler.fetch(rawRequest(7004));
    await started;
    resolveFactory?.();
    let close: Promise<void> | undefined;
    await new Promise<void>((resolve) => { queueMicrotask(() => { close = handler.close(); resolve(); }); });
    try {
      const [closedResponse] = await settleWithin(Promise.all([response, close!]));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(closedResponse.status).toBe(499);
      expect(connectLateServer).not.toHaveBeenCalled();
      expect(closeLateServer).toHaveBeenCalledTimes(1);
    } finally { resolveConnect?.(); await Promise.allSettled([response, close ?? handler.close()]); }
  });

  it("bounds modern HTTP factory failures without exposing internal details", async () => {
    const handler = createMcpHttpHandler(() => { throw new Error("secret-factory-detail"); });
    closeCallbacks.push(handler.close);
    const response = await handler.fetch(rawRequest(7002));
    const body = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" } });
    expect(body).not.toContain("secret-factory-detail");
  });
});
