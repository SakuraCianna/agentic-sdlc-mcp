import type { AddressInfo } from "node:net";
import { request, type Server } from "node:http";
import type { Express } from "express";

import { afterEach, describe, expect, it, vi } from "vitest";

import { TOOL_NAMES } from "../catalog.js";
import {
  closeMcpHttp,
  createMcpHttpApp,
  listenMcpHttp,
  parseMcpHttpPort,
} from "../http-server.js";
import { createAgenticSdlcServer } from "../server.js";
import {
  MODERN_PROTOCOL_VERSION,
  connectHttpMcp,
} from "./fixtures/mcp-client.js";

describe("real MCP HTTP request lifecycle", () => {
  const closeCallbacks: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.allSettled(closeCallbacks.splice(0).map((close) => close()));
  });

  const startApp = async (
    app: Express
  ): Promise<{ baseUrl: string; address: AddressInfo; listener: Server }> => {
    const listener = listenMcpHttp(app, 0);
    await new Promise<void>((resolve, reject) => {
      listener.once("listening", resolve);
      listener.once("error", reject);
    });
    closeCallbacks.push(
      () => closeMcpHttp(listener)
    );
    const address = listener.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${address.port}`, address, listener };
  };

  const listTools = (baseUrl: string, id: number, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": "tools/list",
        "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: `http-test-${id}`, version: "1.0.0" },
          },
        },
      }),
    });

  const requestWithHost = (baseUrl: string, host: string): Promise<number> => {
    const url = new URL("/mcp", baseUrl);
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "GET",
        headers: { host },
      }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.once("error", reject);
      req.end();
    });
  };

  const postJsonWithHeaders = (
    baseUrl: string,
    headers: Record<string, string>,
    body: string
  ): Promise<{ status: number; text: string }> => {
    const url = new URL("/mcp", baseUrl);
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body).toString(),
          ...headers,
        },
      }, (res) => {
        res.setEncoding("utf8");
        let text = "";
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.once("end", () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.once("error", reject);
      req.end(body);
    });
  };

  it("isolates concurrent stateless requests with one server per request", async () => {
    const serverFactory = vi.fn(createAgenticSdlcServer);
    const app = createMcpHttpApp(serverFactory);
    const { baseUrl, address } = await startApp(app);

    expect(address.address).toBe("127.0.0.1");
    const responses = await Promise.all(Array.from({ length: 5 }, (_, index) => listTools(baseUrl, index + 1)));
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    const payloads = await Promise.all(responses.map((response) => response.json()));
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ result: expect.objectContaining({ tools: expect.any(Array), resultType: "complete" }) }),
      ])
    );
    expect(serverFactory).toHaveBeenCalledTimes(5);
  });

  it("serves the modern protocol over the real loopback HTTP adapter", async () => {
      const { baseUrl } = await startApp(createMcpHttpApp());
      const fixture = await connectHttpMcp(new URL(`${baseUrl}/mcp`));
      try {
        expect(fixture.client.getProtocolEra()).toBe("modern");
        expect(fixture.client.getNegotiatedProtocolVersion()).toBe(MODERN_PROTOCOL_VERSION);
        const [tools, resources] = await Promise.all([
          fixture.client.listTools(),
          fixture.client.listResources(),
        ]);
        expect(tools.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
        expect(resources.resources).toHaveLength(5);
      } finally {
        await fixture.close();
      }
  });

  it("refuses an old handshake over real HTTP without constructing a server", async () => {
    const factory = vi.fn(createAgenticSdlcServer);
    const { baseUrl } = await startApp(createMcpHttpApp(factory));
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "unsupported-client", version: "1.0.0" },
      } }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32022, data: { supported: [MODERN_PROTOCOL_VERSION] } } });
    expect(factory).not.toHaveBeenCalled();
  });

  it("rejects untrusted Host and Origin headers while allowing non-browser and localhost clients", async () => {
    const { baseUrl } = await startApp(createMcpHttpApp());

    expect(await requestWithHost(baseUrl, "attacker.example")).toBe(403);

    const untrustedOrigin = await listTools(baseUrl, 2, { origin: "https://attacker.example" });
    expect(untrustedOrigin.status).toBe(403);
    expect(await untrustedOrigin.json()).toEqual(expect.objectContaining({
      error: expect.objectContaining({ message: "Forbidden origin" }),
    }));

    const malformedOrigin = await listTools(baseUrl, 3, { origin: "not-a-valid-origin" });
    expect(malformedOrigin.status).toBe(403);
    const nonHttpOrigin = await listTools(baseUrl, 4, { origin: "ftp://localhost" });
    expect(nonHttpOrigin.status).toBe(403);

    const localhostOrigin = await listTools(baseUrl, 5, { origin: "http://localhost:5173" });
    expect(localhostOrigin.status).toBe(200);
    const ipv6LoopbackOrigin = await listTools(baseUrl, 6, { origin: "https://[::1]:8443" });
    expect(ipv6LoopbackOrigin.status).toBe(200);
    const noOrigin = await listTools(baseUrl, 7);
    expect(noOrigin.status).toBe(200);
  });

  it.each(["GET", "DELETE"])("returns a JSON-RPC 405 response for unsupported %s requests", async (method) => {
    const { baseUrl } = await startApp(createMcpHttpApp());

    const response = await fetch(`${baseUrl}/mcp`, { method });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  });

  it("returns bounded protocol errors without leaking internal failures or malformed bodies", async () => {
    const failingApp = createMcpHttpApp(() => {
      throw new Error("secret-internal-detail");
    });
    const { baseUrl: failingBaseUrl } = await startApp(failingApp);
    const internalError = await listTools(failingBaseUrl, 1);
    expect(internalError.status).toBe(500);
    const internalText = await internalError.text();
    expect(internalText).toContain("Internal server error");
    expect(internalText).not.toContain("secret-internal-detail");

    const { baseUrl } = await startApp(createMcpHttpApp());
    const malformed = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: "{not-json",
    });
    expect(malformed.status).toBe(400);
    const malformedText = await malformed.text();
    expect(malformedText).toContain("Invalid JSON request body");
    expect(malformedText).not.toContain("SyntaxError");
  });

  it("rejects an oversized JSON body before constructing an MCP server", async () => {
    const serverFactory = vi.fn(createAgenticSdlcServer);
    const { baseUrl } = await startApp(createMcpHttpApp(serverFactory));
    const oversized = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ padding: "sensitive-payload".repeat(8_000) }),
    });

    expect(oversized.status).toBe(413);
    const text = await oversized.text();
    expect(text).toContain("Request body too large");
    expect(text).not.toContain("sensitive-payload");
    expect(serverFactory).not.toHaveBeenCalled();
  });

  it("rejects untrusted Host and Origin before parsing an oversized JSON body", async () => {
    const serverFactory = vi.fn(createAgenticSdlcServer);
    const { baseUrl } = await startApp(createMcpHttpApp(serverFactory));
    const oversizedBody = JSON.stringify({ padding: "sensitive-payload".repeat(8_000) });

    const untrustedHost = await postJsonWithHeaders(
      baseUrl,
      { host: "attacker.example" },
      oversizedBody
    );
    expect(untrustedHost.status).toBe(403);
    expect(untrustedHost.text).not.toContain("Request body too large");
    expect(untrustedHost.text).not.toContain("sensitive-payload");

    const untrustedOrigin = await postJsonWithHeaders(
      baseUrl,
      { origin: "https://attacker.example" },
      oversizedBody
    );
    expect(untrustedOrigin.status).toBe(403);
    expect(untrustedOrigin.text).toContain("Forbidden origin");
    expect(untrustedOrigin.text).not.toContain("Request body too large");
    expect(untrustedOrigin.text).not.toContain("sensitive-payload");
    expect(serverFactory).not.toHaveBeenCalled();
  });

  it("shares one idempotent listener shutdown across repeated callers", async () => {
    const { listener } = await startApp(createMcpHttpApp());

    const firstClose = closeMcpHttp(listener);
    const repeatedClose = closeMcpHttp(listener);

    expect(repeatedClose).toBe(firstClose);
    await expect(firstClose).resolves.toBeUndefined();
    expect(listener.listening).toBe(false);
    await expect(closeMcpHttp(listener)).resolves.toBeUndefined();
  });

  it("accepts only bounded integer ports from runtime configuration", () => {
    expect(parseMcpHttpPort(undefined)).toBe(3000);
    expect(parseMcpHttpPort("4312")).toBe(4312);
    for (const value of ["", "0", "65536", "3000abc", "1.5", "NaN"]) {
      expect(() => parseMcpHttpPort(value)).toThrow("PORT must be an integer between 1 and 65535");
    }
  });
});
