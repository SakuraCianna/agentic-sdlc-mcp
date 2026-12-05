import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { collectRawMcpContract } from "./lib/mcp-contract-client.mjs";
import { V1_9_0_CONTRACT_SOURCE } from "./lib/mcp-contract-source.mjs";
import { verifyHistoricalContract } from "./lib/pinned-mcp-contract.mjs";
import { loadModernCandidateBaseline } from "./lib/modern-mcp-baseline.mjs";
import {
  createManifestDiffArtifact,
  writeJsonArtifactAtomic,
} from "./lib/release-artifacts.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const baselinePath = path.join(projectRoot, "contracts", "mcp", "v1.9.0.json");

function printChanges(label, changes) {
  if (changes.length === 0) return;
  console.log(`${label}:`);
  for (const change of changes) {
    console.log(`- [${change.code}] ${change.path}: ${change.message}`);
  }
}

async function main() {
  if (process.argv.slice(2).some((argument) => argument !== "--require-candidate")) throw new Error("Unknown contract-check argument.");
  await verifyHistoricalContract(projectRoot);
  const baselineText = await fs.readFile(baselinePath, "utf8");
  const baseline = JSON.parse(baselineText);
  if (
    baseline.schemaVersion !== 1 ||
    baseline.source?.tag !== V1_9_0_CONTRACT_SOURCE.tag ||
    baseline.source?.commit !== V1_9_0_CONTRACT_SOURCE.commit ||
    baseline.source?.releaseUrl !== V1_9_0_CONTRACT_SOURCE.releaseUrl
  ) {
    throw new Error("MCP contract baseline has invalid schema or source provenance.");
  }

  const contractModule = await import(
    pathToFileURL(
      path.join(projectRoot, "dist", "contracts", "mcp-manifest.js")
    ).href
  );
  const rawCurrent = await collectRawMcpContract(projectRoot);
  const wire = JSON.parse(await fs.readFile(path.join(projectRoot, "contracts", "mcp", "modern-wire.json"), "utf8"));
  if (JSON.stringify(rawCurrent.wire.supportedVersions) !== JSON.stringify(wire.supportedVersions) || wire.legacy !== "reject") {
    throw new Error("Modern wire contract does not match production discovery.");
  }
  const current = contractModule.createMcpContractManifest(
    rawCurrent,
    baseline.source
  );
  const comparison = contractModule.compareMcpContracts(baseline, current);
  const modernBaseline = await loadModernCandidateBaseline(projectRoot, rawCurrent.server.version, rawCurrent.wire, process.argv.includes("--require-candidate"));
  const modernComparison = modernBaseline ? contractModule.compareMcpContracts(modernBaseline, contractModule.createMcpContractManifest(rawCurrent, modernBaseline.source)) : undefined;

  await writeJsonArtifactAtomic(
    path.join(projectRoot, "artifacts", "contracts", "manifest-diff.json"),
    { ...createManifestDiffArtifact({
      baseline: baseline.source,
      toolCount: current.tools.length,
      resourceCount: current.resources.length,
      breaking: comparison.breaking,
      nonBreaking: comparison.nonBreaking,
    }), compatible: false, schemaCompatible: comparison.breaking.length === 0 && (modernComparison?.breaking.length ?? 0) === 0,
      ...(modernBaseline ? { activeModernBaseline: modernBaseline.source, modernSchemaDiff: modernComparison } : {}),
      wire: { ...wire, compatibleWithHistoricalProtocol: false } }
  );

  printChanges("Breaking contract changes", comparison.breaking);
  printChanges("Compatible contract changes", comparison.nonBreaking);
  if (modernComparison) printChanges("Breaking modern candidate schema changes", modernComparison.breaking);
  if (comparison.breaking.length > 0 || (modernComparison?.breaking.length ?? 0) > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `MCP tool/resource schemas compatible: ${current.tools.length} tools, ${current.resources.length} resources; wire BREAKING: modern 2026-07-28 only, legacy rejected. Historical schema data ${baseline.source.tag}@${baseline.source.commit}.`
  );
}

await main();
