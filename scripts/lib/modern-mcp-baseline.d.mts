export function assertModernCandidateBaseline(value: unknown, version: string, wire: unknown): Record<string, unknown>;
export function loadModernCandidateBaseline(projectRoot: string, version: string, wire: unknown, required?: boolean): Promise<Record<string, unknown> | undefined>;
