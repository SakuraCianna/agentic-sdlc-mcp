import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectCurrentMcpContractInChild, verifyHistoricalContract } from "./lib/pinned-mcp-contract.mjs";
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
await verifyHistoricalContract(projectRoot);
const current = collectCurrentMcpContractInChild(projectRoot);
if (JSON.stringify(current.wire) !== JSON.stringify({ supportedVersions: ["2026-07-28"], legacy: "reject" }) || current.tools.length !== 13 || current.resources.length !== 5) {
  throw new Error("Current modern production discovery does not match its required wire/tool/resource contract.");
}
console.log("Immutable v1.9.0 data source/digest verified; current modern-only production discovery verified without historical execution.");
