import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_CONTRACT_TIMEOUT_MS = 15_000;
const MAX_CONTRACT_TIMEOUT_MS = 120_000;

function moduleUrl(projectRoot, ...segments) {
  return pathToFileURL(path.join(projectRoot, ...segments)).href;
}

async function loadContractSdk(projectRoot) {
  const clientModule = await import(moduleUrl(projectRoot, "node_modules", "@modelcontextprotocol", "client", "dist", "index.mjs"));
  return { Client: clientModule.Client, InMemoryTransport: clientModule.InMemoryTransport };
}

export const MODERN_PROTOCOL_VERSION = "2026-07-28";

function assertContractTimeout(timeoutMs) {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_CONTRACT_TIMEOUT_MS
  ) {
    throw new Error(
      `MCP contract timeout must be a positive integer no greater than ${MAX_CONTRACT_TIMEOUT_MS}.`
    );
  }
}

export function resolveContractTimeout(timeoutMs) {
  const resolvedTimeoutMs = timeoutMs ?? DEFAULT_CONTRACT_TIMEOUT_MS;
  assertContractTimeout(resolvedTimeoutMs);
  return resolvedTimeoutMs;
}

export async function withContractTimeout(operation, timeoutMs, label) {
  assertContractTimeout(timeoutMs);
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function listAll(client, method) {
  const items = [];
  let cursor;
  do {
    const result = await client[method](cursor ? { cursor } : undefined);
    items.push(...result[method === "listTools" ? "tools" : "resources"]);
    cursor = result.nextCursor;
  } while (cursor);
  return items;
}

/**
 * Collect the public MCP contract from one already-built checkout.
 *
 * SDK client, in-memory transport, and server are all loaded from that same
 * checkout so nominal SDK objects never cross dependency roots.
 */
export async function collectRawMcpContract(projectRoot, options = {}) {
  const timeoutMs = resolveContractTimeout(options.timeoutMs);
  const normalizedRoot = path.resolve(projectRoot);
  const [{ Client, InMemoryTransport }, { createAgenticSdlcServer }, { serveMcpStdio }] =
    await Promise.all([
      loadContractSdk(normalizedRoot),
      import(moduleUrl(normalizedRoot, "dist", "server.js")),
      import(moduleUrl(normalizedRoot, "dist", "stdio-server.js")),
    ]);

  const client = new Client({
    name: "mcp-contract-collector",
    version: "2.0.0",
  }, { versionNegotiation: { mode: { pin: MODERN_PROTOCOL_VERSION } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let factoryCalls = 0;
  const handle = serveMcpStdio((...args) => {
    factoryCalls += 1;
    return createAgenticSdlcServer(...args);
  }, { transport: serverTransport });

  try {
    return await withContractTimeout(
      (async () => {
        const legacyResponse = new Promise((resolve) => { clientTransport.onmessage = resolve; });
        await clientTransport.start();
        await clientTransport.send({ jsonrpc: "2.0", id: "legacy-contract-probe", method: "initialize", params: {
          protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "rejected-contract-probe", version: "1" },
        } });
        const rejected = await legacyResponse;
        if (rejected?.error?.code !== -32022 || factoryCalls !== 0) {
          throw new Error("Production contract entry did not reject legacy before creating a server.");
        }
        await client.connect(clientTransport);
        const discovery = client.getDiscoverResult();
        if (client.getProtocolEra() !== "modern" || discovery?.supportedVersions?.length !== 1 || discovery.supportedVersions[0] !== MODERN_PROTOCOL_VERSION) {
          throw new Error("MCP contract discovery did not establish the modern-only wire revision.");
        }
        const [tools, resources] = await Promise.all([
          listAll(client, "listTools"),
          listAll(client, "listResources"),
        ]);
        const serverVersion = client.getServerVersion();
        if (!serverVersion) {
          throw new Error(
            "MCP server did not expose version information through server/discover."
          );
        }

        return {
          wire: { supportedVersions: [...discovery.supportedVersions], legacy: "reject" },
          server: {
            name: serverVersion.name,
            version: serverVersion.version,
          },
          tools: tools.map((tool) => ({
            name: tool.name,
            ...(tool.title === undefined ? {} : { title: tool.title }),
            ...(tool.description === undefined
              ? {}
              : { description: tool.description }),
            inputSchema: tool.inputSchema,
            ...(tool.outputSchema === undefined
              ? {}
              : { outputSchema: tool.outputSchema }),
            ...(tool.annotations === undefined
              ? {}
              : { annotations: tool.annotations }),
          })),
          resources: resources.map((resource) => ({
            uri: resource.uri,
            name: resource.name,
            ...(resource.title === undefined ? {} : { title: resource.title }),
            ...(resource.description === undefined
              ? {}
              : { description: resource.description }),
            ...(resource.mimeType === undefined
              ? {}
              : { mimeType: resource.mimeType }),
          })),
        };
      })(),
      timeoutMs,
      "MCP contract discovery"
    );
  } finally {
    await withContractTimeout(
      Promise.allSettled([
        Promise.resolve().then(() => client.close()),
        Promise.resolve().then(() => handle.close()),
      ]),
      Math.min(timeoutMs, 1_000),
      "MCP contract cleanup"
    ).catch(() => undefined);
  }
}
