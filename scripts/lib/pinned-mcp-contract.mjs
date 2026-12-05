import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveContractTimeout } from "./mcp-contract-client.mjs";
import { V1_9_0_CONTRACT_SOURCE, V1_9_0_CONTRACT_SHA256 } from "./mcp-contract-source.mjs";

const ENVIRONMENT_NAMES = new Set(["COMSPEC", "DYLD_LIBRARY_PATH", "LANG", "LC_ALL", "LC_CTYPE", "LD_LIBRARY_PATH", "PATH", "PATHEXT", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "TZ", "WINDIR"]);

export function createContractCollectorEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([name, value]) => value !== undefined && ENVIRONMENT_NAMES.has(name.toUpperCase())));
}

export function isPathInside(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function validatePinnedContractSource({ tag, expectedCommit }) {
  if (typeof tag !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(tag)) throw new Error("Pinned MCP contract tag is required and must be a safe ref.");
  if (!/^[0-9a-f]{40}$/i.test(expectedCommit)) throw new Error("Pinned MCP contract commit must be a full 40-character SHA.");
}

export function verifyPinnedContractTag({ projectRoot, tag, expectedCommit }) {
  validatePinnedContractSource({ tag, expectedCommit });
  const resolved = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${tag}^{commit}`], { cwd: path.resolve(projectRoot), encoding: "utf8", windowsHide: true }).trim();
  if (resolved !== expectedCommit) throw new Error(`Tag ${tag} resolves to ${resolved}, expected ${expectedCommit}.`);
  return resolved;
}

export async function verifyHistoricalContract(projectRoot) {
  const text = await fs.readFile(path.join(projectRoot, "contracts", "mcp", "v1.9.0.json"), "utf8");
  if (createHash("sha256").update(text).digest("hex") !== V1_9_0_CONTRACT_SHA256) throw new Error("Historical MCP baseline digest differs from the immutable recorded manifest.");
  const manifest = JSON.parse(text);
  if (manifest.schemaVersion !== 1 || JSON.stringify(manifest.source) !== JSON.stringify(V1_9_0_CONTRACT_SOURCE)) throw new Error("Historical MCP baseline source provenance is invalid.");
  verifyPinnedContractTag({ projectRoot, tag: V1_9_0_CONTRACT_SOURCE.tag, expectedCommit: V1_9_0_CONTRACT_SOURCE.commit });
  return manifest;
}

/** Run only the current modern collector; never install or execute historical SDKs. */
export function collectCurrentMcpContractInChild(projectRoot, timeoutMs) {
  const timeout = resolveContractTimeout(timeoutMs);
  const script = fileURLToPath(new URL("../collect-mcp-contract.mjs", import.meta.url));
  const guard = fileURLToPath(new URL("../fixtures/deny-external-fetch.mjs", import.meta.url));
  const output = execFileSync(process.execPath, ["--import", pathToFileURL(guard).href, script, projectRoot, String(timeout)], {
    cwd: projectRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeout + 5000,
    maxBuffer: 10 * 1024 * 1024, windowsHide: true,
    env: { ...createContractCollectorEnvironment(), SDLC_CONFIG_MODE: "envonly", SDLC_READ_ONLY: "true" },
  });
  return JSON.parse(output);
}
