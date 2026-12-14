import { describe, expect, it } from "vitest";
import { runWithTimeout } from "../../src/worker/agents/call";

describe("runWithTimeout", () => {
  it("returns the answer when the call finishes in time", async () => {
    const value = await runWithTimeout(async () => "done", 50, "Analyst");
    expect(value).toBe("done");
  });

  it("aborts the provider request when the timeout fires", async () => {
    let seen: AbortSignal | null = null;
    let aborted = false;
    const pending = runWithTimeout(
      (signal) =>
        new Promise<string>(() => {
          seen = signal;
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
      20,
      "Analyst",
    );
    await expect(pending).rejects.toThrow(/Analyst timed out after 20ms/);
    expect(seen).not.toBeNull();
    expect(aborted).toBe(true);
    expect((seen as unknown as AbortSignal).aborted).toBe(true);
  });

  it("reports the timeout, not a success, when the aborted request rejects late", async () => {
    const pending = runWithTimeout(
      (signal) =>
        new Promise<string>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      15,
      "Vision",
    );
    await expect(pending).rejects.toThrow(/timed out/);
  });

  it("passes a provider failure straight through", async () => {
    await expect(runWithTimeout(async () => {
      throw new Error("402 paid endpoint");
    }, 100, "Analyst")).rejects.toThrow(/402 paid endpoint/);
  });
});
