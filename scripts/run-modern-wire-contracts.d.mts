export const MODERN_WIRE_VERSION: "2026-07-28";
export function assertModernWireResult(response: unknown, version: string, cached?: boolean): Record<string, unknown>;
export function verifyModernWireExchange(request: (method: string, params: Record<string, unknown>) => Promise<unknown>, version: string): Promise<Record<string, unknown>>;
export function runModernWireContracts(): Promise<Record<string, unknown>>;
