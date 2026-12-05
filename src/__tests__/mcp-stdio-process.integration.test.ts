import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vitest";

import { createContractCollectorEnvironment } from "../../scripts/lib/pinned-mcp-contract.mjs";
import { TOOL_NAMES } from "../catalog.js";
import { SERVER_INFO } from "../version.js";
import {
  LEGACY_PROTOCOL_VERSION,
  MODERN_PROTOCOL_VERSION,
  createModernClient,
} from "./fixtures/mcp-client.js";

const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SERVER_SCRIPT = path.join(
  PROJECT_ROOT,
  "scripts",
  "fixtures",
  "run-stdio-server.mjs"
);
const SECRET_CANARIES = {
  GITHUB_TOKEN: "placeholder-parent-github-token",
  OPENAI_API_KEY: "placeholder-parent-openai-key",
  NODE_OPTIONS: "--must-not-reach-stdio-child",
} as const;

function setParentSecretCanaries(): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(SECRET_CANARIES)) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

function isolatedChildEnvironment(root: string): Record<string, string> {
  const home = path.join(root, "home");
  const drive = path.parse(home).root.replace(/[\\/]$/, "");
  const homePath = drive && home.toLowerCase().startsWith(drive.toLowerCase())
    ? home.slice(drive.length)
    : home;
  return {
    ...createContractCollectorEnvironment(),
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: drive,
    HOMEPATH: homePath,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    TEMP: path.join(root, "temp"),
    TMP: path.join(root, "temp"),
    TMPDIR: path.join(root, "temp"),
    MCP_STORAGE_DIR: path.join(root, "storage"),
    MCP_TEST_HOME: home,
  };
}

async function withBuiltStdio(
  run: (transport: StdioClientTransport) => Promise<void>,
  expectedTransportErrors = 0
): Promise<void> {
  const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "agentic-sdlc-stdio-"));
  const childEnvironment = isolatedChildEnvironment(fixtureRoot);
  await Promise.all([
    fs.mkdir(childEnvironment["HOME"], { recursive: true }),
    fs.mkdir(childEnvironment["TEMP"], { recursive: true }),
    fs.mkdir(childEnvironment["MCP_STORAGE_DIR"], { recursive: true }),
  ]);
  await fs.writeFile(path.join(childEnvironment["HOME"], "empty.env"), "", "utf8");
  const restoreParentEnvironment = setParentSecretCanaries();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_SCRIPT],
    cwd: PROJECT_ROOT,
    env: childEnvironment,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  try {
    await run(transport);
  } finally {
    try {
      await transport.close();
    } finally {
      restoreParentEnvironment();
      await fs.rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5 });
    }
  }
  expect(stderr.trim().split(/\r?\n/u)).toEqual([
    "[agentic-sdlc-mcp] Server running via stdio transport",
    ...Array.from({ length: expectedTransportErrors }, () => "[agentic-sdlc-mcp] stdio transport error"),
  ]);
  for (const canary of Object.values(SECRET_CANARIES)) expect(stderr).not.toContain(canary);
}

async function rawRequest(
  transport: StdioClientTransport,
  message: Parameters<StdioClientTransport["send"]>[0]
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Built stdio response timed out")), 15_000);
      transport.onmessage = resolve;
      transport.onerror = reject;
      void transport.send(message).catch(reject);
    });
  } finally {
    clearTimeout(timer);
    transport.onmessage = undefined;
    transport.onerror = undefined;
  }
}

describe("built modern-only stdio process", () => {
  it("discovers the public contract through a pinned modern client", async () => {
    await withBuiltStdio(async (transport) => {
      const client = createModernClient();
      try {
        await client.connect(transport);
        expect(client.getProtocolEra()).toBe("modern");
        expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_PROTOCOL_VERSION);
        expect(client.getServerVersion()).toEqual(SERVER_INFO);
        const [tools, resources] = await Promise.all([client.listTools(), client.listResources()]);
        expect(tools.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
        expect(resources.resources).toHaveLength(5);
        await expect(client.readResource({ uri: "sdlc://templates/handoff" })).resolves.toMatchObject({
          contents: [expect.objectContaining({ uri: "sdlc://templates/handoff", mimeType: "text/markdown" })],
        });
      } finally {
        await client.close();
      }
    });
  }, 30_000);

  it("rejects a raw old handshake and then serves modern requests without a handshake", async () => {
    await withBuiltStdio(async (transport) => {
      await transport.start();
      const rejected = await rawRequest(transport, {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "unsupported-client", version: "1.0.0" } },
      });
      expect(rejected).toMatchObject({
        id: 1, error: { code: -32022, data: { supported: [MODERN_PROTOCOL_VERSION] } },
      });
      expect(rejected).not.toHaveProperty("result");
      const listed = await rawRequest(transport, {
        jsonrpc: "2.0", id: 2, method: "tools/list",
        params: { _meta: {
          "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
        } },
      });
      expect(listed).toMatchObject({
        id: 2, result: {
          resultType: "complete", ttlMs: 0, cacheScope: "private",
          _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
          tools: expect.arrayContaining(TOOL_NAMES.map((name) => expect.objectContaining({ name }))),
        },
      });
      expect((listed as { result: { tools: unknown[] } }).result.tools).toHaveLength(TOOL_NAMES.length);
    }, 1);
  }, 30_000);
});
