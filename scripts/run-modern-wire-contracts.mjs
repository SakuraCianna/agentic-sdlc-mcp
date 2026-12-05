import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContractCollectorEnvironment, isPathInside } from "./lib/pinned-mcp-contract.mjs";
import { withContractTimeout } from "./lib/mcp-contract-client.mjs";
import { startInspectorHttpServer, assertInspectorOutputIsSafe } from "./run-inspector-contracts.mjs";
import { writeJsonArtifactAtomic } from "./lib/release-artifacts.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MODERN_WIRE_VERSION = "2026-07-28";
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const SERVER_KEY = "io.modelcontextprotocol/serverInfo";

function invariant(condition, message) { if (!condition) throw new Error(message); }
function modernParams(params = {}, version = MODERN_WIRE_VERSION) {
  return { ...params, _meta: { [VERSION_KEY]: version, [CAPABILITIES_KEY]: {} } };
}

export function assertModernWireResult(response, version, cached = true) {
  const result = response?.result;
  invariant(result?.resultType === "complete", "Modern wire result must explicitly include resultType.");
  invariant(result._meta?.[SERVER_KEY]?.name === "agentic-sdlc-mcp" && result._meta[SERVER_KEY].version === version, "Modern wire result omitted the exact server identity.");
  if (cached) invariant(result.ttlMs === 0 && result.cacheScope === "private", "Cacheable wire result omitted conservative cache fields.");
  return result;
}

async function connectStdio(environment) {
  const child = spawn(process.execPath, [path.join(ROOT, "dist", "index.js")], {
    cwd: ROOT, env: environment, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  const exited = once(child, "exit");
  const pending = new Map();
  let nextId = 0, buffer = "", stderr = "", outputError;
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
    if (Buffer.byteLength(stderr) > 1024 * 1024) { outputError = new Error("Modern stdio stderr exceeded its limit."); child.kill(); }
  });
  child.stdout.on("data", (chunk) => {
    buffer += String(chunk);
    if (Buffer.byteLength(buffer) > 1024 * 1024) { outputError = new Error("Modern stdio output exceeded its limit."); child.kill(); return; }
    let boundary;
    while ((boundary = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 1);
      try { assertInspectorOutputIsSafe(line, ""); const response = JSON.parse(line); pending.get(response.id)?.(response); pending.delete(response.id); }
      catch { outputError = new Error("Modern stdio emitted non-JSON output."); child.kill(); }
    }
  });
  return {
    async request(method, params) {
      const id = ++nextId;
      const response = new Promise((resolve, reject) => {
        pending.set(id, resolve);
        exited.then(() => reject(new Error("Modern stdio closed before its response.")), reject);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return withContractTimeout(response, 15_000, "Modern stdio request");
    },
    async close() {
      child.stdin.end();
      try { const [code, signal] = await withContractTimeout(exited, 5_000, "Modern stdio close"); invariant(code === 0 && signal === null, "Modern stdio did not close cleanly."); }
      finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
      assertInspectorOutputIsSafe(buffer, stderr);
      if (outputError) throw outputError;
    },
  };
}

export async function verifyModernWireExchange(request, version) {
  const negative = async (method, params) => {
    const response = await request(method, params);
    invariant(response?.error?.code === -32022 && response.result === undefined, "Legacy or claim-less request was not explicitly rejected.");
  };
  await negative("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "rejected-legacy-probe", version: "1" } });
  await negative("tools/call", { name: "create_issue_set", arguments: { dryRun: false, issues: [{ title: "Must never execute", body: "Rejected envelope." }] } });
  await negative("tools/list", modernParams({}, "2025-11-25"));
  // No discover handshake or optional client identity is required first.
  const tools = assertModernWireResult(await request("tools/list", modernParams()), version);
  invariant(tools.tools?.length === 13, "Modern tool discovery count changed.");
  const discovery = assertModernWireResult(await request("server/discover", modernParams()), version);
  invariant(JSON.stringify(discovery.supportedVersions) === JSON.stringify([MODERN_WIRE_VERSION]), "Modern discovery advertised an unsupported revision.");
  const resources = assertModernWireResult(await request("resources/list", modernParams()), version);
  invariant(resources.resources?.length === 5, "Modern resource discovery count changed.");
  for (const resource of resources.resources) {
    const result = assertModernWireResult(await request("resources/read", modernParams({ uri: resource.uri })), version);
    invariant(result.contents?.[0]?.uri === resource.uri && result.contents[0].mimeType === "text/markdown", "Modern resource read lost its identity or MIME type.");
  }
  const preview = assertModernWireResult(await request("tools/call", modernParams({ name: "create_issue_set", arguments: {
    owner: "inspector-fixture-owner", repo: "inspector-fixture-repo", issues: [{ title: "Modern contract preview", body: "Read-only default preview contract." }],
  } })), version, false);
  invariant(preview.structuredContent?.dryRun === true && preview.structuredContent.issues?.length === 0, "Modern preview unexpectedly enabled a live write.");
  return { protocolVersion: MODERN_WIRE_VERSION, tools: 13, resources: 5, resourcesRead: 5, defaultPreview: true, legacyRejected: true, missingEnvelopeRejected: true, wrongVersionRejected: true, rawMetadataVerified: true, discoveryOptional: true };
}

export async function runModernWireContracts() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "agentic-sdlc-modern-wire-"));
  invariant(isPathInside(os.tmpdir(), tempRoot), "Modern contract temp directory escaped its root.");
  const environment = {
    ...createContractCollectorEnvironment(),
    NODE_OPTIONS: `--import=${new URL("./fixtures/deny-external-fetch.mjs", import.meta.url).href}`,
    SDLC_CONFIG_MODE: "envonly", SDLC_READ_ONLY: "true", MCP_INSPECTOR_NETWORK_MODE: "deny",
    GITHUB_TOKEN: "test-only-not-a-github-credential", GITHUB_OWNER: "inspector-fixture-owner", GITHUB_REPO: "inspector-fixture-repo",
    MCP_STORAGE_DIR: tempRoot,
  };
  const version = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8")).version;
  let stdio, http;
  try {
    stdio = await connectStdio(environment);
    const stdioResult = await verifyModernWireExchange(stdio.request, version);
    await stdio.close(); stdio = undefined;
    http = await startInspectorHttpServer({ projectRoot: ROOT, environment: { ...environment, MCP_INSPECTOR_NETWORK_MODE: "loopback" } });
    let nextId = 0;
    const httpResult = await verifyModernWireExchange(async (method, params) => {
      const response = await fetch(http.serverUrl, {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-method": method,
          ...(params?._meta?.[VERSION_KEY] ? { "mcp-protocol-version": params._meta[VERSION_KEY] } : {}),
          ...(method === "tools/call" ? { "mcp-name": params.name } : method === "resources/read" ? { "mcp-name": params.uri } : {}),
        }, body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }), signal: AbortSignal.timeout(15_000),
      });
      return response.json();
    }, version);
    await http.close(); http = undefined;
    const artifact = { schemaVersion: "1.0", serverVersion: version, complete: true, stdio: stdioResult, http: httpResult, externalNetwork: false, createdIssues: 0 };
    await writeJsonArtifactAtomic(path.join(ROOT, "artifacts", "contracts", "modern-wire.json"), artifact);
    return artifact;
  } finally {
    try { await stdio?.close(); } finally {
      try { await http?.close(); } finally {
        invariant(isPathInside(os.tmpdir(), tempRoot), "Refusing to remove a modern contract directory outside its root.");
        await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5 });
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runModernWireContracts().then((summary) => process.stdout.write(`${JSON.stringify(summary)}\n`)).catch(() => {
    process.stderr.write("Modern wire contract verification failed; raw child output was withheld.\n"); process.exitCode = 1;
  });
}
