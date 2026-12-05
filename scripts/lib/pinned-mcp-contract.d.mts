export interface PinnedContractSource { tag: string; expectedCommit: string; }
export function isPathInside(parent: string, candidate: string): boolean;
export function createContractCollectorEnvironment(environment?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function validatePinnedContractSource(source: PinnedContractSource): void;
export function verifyPinnedContractTag(options: PinnedContractSource & { projectRoot: string }): string;
export function verifyHistoricalContract(projectRoot: string): Promise<Record<string, unknown>>;
export function collectCurrentMcpContractInChild(projectRoot: string, timeoutMs?: number): Record<string, unknown>;
