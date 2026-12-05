export interface ContractTimeoutOptions {
  timeoutMs?: number;
}

export const MODERN_PROTOCOL_VERSION: "2026-07-28";

export function resolveContractTimeout(timeoutMs?: number): number;

export function withContractTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T>;

export function collectRawMcpContract(
  projectRoot: string,
  options?: ContractTimeoutOptions
): Promise<{
  wire: { supportedVersions: string[]; legacy: "reject" };
  server: {
    name: string;
    version: string;
  };
  tools: Array<Record<string, unknown>>;
  resources: Array<Record<string, unknown>>;
}>;
