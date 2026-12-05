import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

export function assertModernCandidateBaseline(value, version, wire) {
  if (value?.schemaVersion !== 1 || value?.source?.kind !== "reviewed_candidate" ||
    value.source.tag !== `candidate-${version}` || !/^[0-9a-f]{40}$/i.test(value.source.commit) ||
    value.source.releaseUrl !== `https://github.com/SakuraCianna/agentic-sdlc-mcp/releases/tag/v${version}` ||
    value.server?.name !== "agentic-sdlc-mcp" || value.server.version !== version ||
    JSON.stringify(value.wire) !== JSON.stringify(wire) ||
    !Array.isArray(value.tools) || !Array.isArray(value.resources)) {
    throw new Error("Modern candidate baseline has invalid source, identity or wire provenance.");
  }
  return value;
}

export async function loadModernCandidateBaseline(projectRoot, version, wire, required = false) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Modern baseline version must be an exact release version.");
  let text;
  try { text = await fs.readFile(path.join(projectRoot, "contracts", "mcp", `v${version}-candidate.json`), "utf8"); }
  catch (error) {
    if (error?.code !== "ENOENT") throw error;
    if (required) throw new Error("A reviewed modern candidate baseline is required before publication.");
    return undefined;
  }
  const baseline = assertModernCandidateBaseline(JSON.parse(text), version, wire);
  execFileSync("git", ["merge-base", "--is-ancestor", baseline.source.commit, "HEAD"], { cwd: projectRoot, windowsHide: true, stdio: "pipe" });
  return baseline;
}
