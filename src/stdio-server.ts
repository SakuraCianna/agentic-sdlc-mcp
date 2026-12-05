import type { McpServerFactory } from "@modelcontextprotocol/server";
import {
  serveStdio,
  type ServeStdioOptions,
  type StdioServerHandle,
} from "@modelcontextprotocol/server/stdio";

import { createAgenticSdlcServer } from "./server.js";

/** Serve one local stdio connection using only the modern MCP protocol. */
export function serveMcpStdio(
  createServer: McpServerFactory = createAgenticSdlcServer,
  options?: Omit<ServeStdioOptions, "legacy">
): StdioServerHandle {
  return serveStdio(createServer, { ...options, legacy: "reject" });
}
