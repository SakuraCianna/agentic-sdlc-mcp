import { fork } from "node:child_process";
import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { startInspectorHttpServer } from "../../../scripts/run-inspector-contracts.mjs";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, fork: vi.fn(actual.fork) };
});

function mockFixtureChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.signalCode = "SIGTERM";
        child.emit("exit", null, "SIGTERM");
      }
      return true;
    }),
    send: vi.fn(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      return true;
    }),
  });
  vi.mocked(fork).mockReturnValueOnce(child as unknown as ReturnType<typeof fork>);
  return child;
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Inspector fixture startup lifecycle", () => {
  it("allows cold startup to take longer than five seconds without retrying", async () => {
    vi.useFakeTimers();
    const child = mockFixtureChild();
    const outcome = startInspectorHttpServer({ projectRoot: process.cwd(), environment: {} })
      .then((server) => ({ server, error: undefined }), (error: Error) => ({ server: undefined, error }));

    await vi.advanceTimersByTimeAsync(6_000);
    child.emit("message", { type: "ready", host: "127.0.0.1", port: 43123 });
    const result = await outcome;
    try {
      expect(result.error).toBeUndefined();
      expect(result.server?.serverUrl).toBe("http://127.0.0.1:43123/mcp");
      expect(fork).toHaveBeenCalledTimes(1);
      expect(child.kill).not.toHaveBeenCalled();
      expect(child.listenerCount("message")).toBe(0);
      expect(child.listenerCount("error")).toBe(0);
    } finally {
      await result.server?.close();
    }
    await result.server?.close();
    expect(child.send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still kills a fixture that never becomes ready and releases its listeners", async () => {
    vi.useFakeTimers();
    const child = mockFixtureChild();
    const rejected = expect(startInspectorHttpServer({
      projectRoot: process.cwd(), environment: {},
    })).rejects.toThrow("timed out before listening");

    await vi.advanceTimersByTimeAsync(14_999);
    expect(child.kill).not.toHaveBeenCalled();
    child.emit("message", { type: "ready", host: "external.example", port: 43123 });

    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(fork).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.listenerCount("message")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
    expect(child.listenerCount("exit")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects an early fixture exit immediately rather than waiting for the deadline", async () => {
    vi.useFakeTimers();
    const child = mockFixtureChild();
    const rejected = expect(startInspectorHttpServer({
      projectRoot: process.cwd(), environment: {},
    })).rejects.toThrow("exited before ready (3, null)");

    child.exitCode = 3;
    child.emit("exit", 3, null);
    await rejected;
    expect(child.listenerCount("message")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
    expect(child.listenerCount("exit")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
