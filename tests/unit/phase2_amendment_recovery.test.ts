import { describe, expect, it } from "vitest";
import {
  ENDPOINT_COOLDOWN_MAX_MS,
  canProbe,
  cooldownMs,
  eligibleForRole,
  endpointState,
  isTemporaryEndpointFailure,
  type EndpointFacts,
} from "../../src/worker/routing/eligibility";

const now = Date.parse("2026-12-07T12:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

const healthy: EndpointFacts = {
  enabled: true,
  billingStatus: "free_active",
  endpointStatus: "free_active",
  consecutiveFailures: 0,
  lastFailureAt: null,
};

describe("bounded endpoint cooldown", () => {
  it("follows 30s, 60s, 120s, 240s and then caps at 300s", () => {
    expect(cooldownMs(1)).toBe(30_000);
    expect(cooldownMs(2)).toBe(60_000);
    expect(cooldownMs(3)).toBe(120_000);
    expect(cooldownMs(4)).toBe(240_000);
    expect(cooldownMs(5)).toBe(300_000);
    expect(cooldownMs(50)).toBe(ENDPOINT_COOLDOWN_MAX_MS);
  });

  it("puts a single 503 into cooldown rather than permanent failure", () => {
    const state = endpointState({ ...healthy, consecutiveFailures: 1, lastFailureAt: ago(1_000) }, now);
    expect(state).toBe("cooldown");
    expect(eligibleForRole(state)).toBe(false);
  });

  it("makes the endpoint probe-eligible once the cooldown expires", () => {
    const state = endpointState({ ...healthy, consecutiveFailures: 1, lastFailureAt: ago(30_001) }, now);
    expect(state).toBe("recovery_probe_pending");
    // Probe-eligible is not the same as eligible for ordinary work.
    expect(eligibleForRole(state)).toBe(false);
  });

  it("extends the cooldown on the next failure without ever exceeding 300s", () => {
    const two = endpointState({ ...healthy, consecutiveFailures: 2, lastFailureAt: ago(31_000) }, now);
    expect(two).toBe("cooldown"); // 60s window, only 31s elapsed
    const five = endpointState({ ...healthy, consecutiveFailures: 5, lastFailureAt: ago(299_000) }, now);
    expect(five).toBe("cooldown");
    const six = endpointState({ ...healthy, consecutiveFailures: 5, lastFailureAt: ago(301_000) }, now);
    expect(six).toBe("recovery_probe_pending");
  });
});

describe("legacy failure rows", () => {
  it("treats a failure with no recorded clock as probe-eligible, never as cooling forever", () => {
    const state = endpointState({ ...healthy, consecutiveFailures: 2, lastFailureAt: null }, now);
    expect(state).toBe("recovery_probe_pending");
    expect(canProbe({ ...healthy, consecutiveFailures: 2, lastFailureAt: null }, now).allowed).toBe(true);
  });
});

describe("recovery probe rules", () => {
  const pending: EndpointFacts = { ...healthy, consecutiveFailures: 1, lastFailureAt: ago(31_000) };

  it("permits exactly one probe after the cooldown", () => {
    expect(canProbe(pending, now)).toMatchObject({ allowed: true });
  });

  it("refuses a second probe while one is running", () => {
    expect(canProbe({ ...pending, probeState: "running" }, now).allowed).toBe(false);
  });

  it("caps scheduled probes at three per hour", () => {
    expect(canProbe({ ...pending, probesLastHour: 3 }, now)).toMatchObject({ allowed: false });
  });

  it("never probes during cooldown, or a healthy, blocked or disabled endpoint", () => {
    expect(canProbe({ ...healthy, consecutiveFailures: 1, lastFailureAt: ago(1_000) }, now).allowed).toBe(false);
    expect(canProbe(healthy, now).allowed).toBe(false);
    expect(canProbe({ ...pending, providerQuotaBlocked: true }, now).allowed).toBe(false);
    expect(canProbe({ ...pending, enabled: false }, now).allowed).toBe(false);
    expect(canProbe({ ...pending, billingStatus: "paid_locked" }, now).allowed).toBe(false);
  });
});

describe("state separation", () => {
  it("blocks the whole provider on quota exhaustion, whatever the cooldown says", () => {
    const state = endpointState({ ...healthy, providerQuotaBlocked: true }, now);
    expect(state).toBe("provider_quota_blocked");
    expect(eligibleForRole(state)).toBe(false);
  });

  it("keeps configuration failures permanent", () => {
    expect(endpointState({ ...healthy, enabled: false }, now)).toBe("disabled");
    expect(endpointState({ ...healthy, billingStatus: "free_trial" }, now)).toBe("configuration_blocked");
    expect(endpointState({ ...healthy, endpointStatus: "unverified" }, now)).toBe("configuration_blocked");
    expect(endpointState({ ...healthy, endpointStatus: "paid_locked" }, now)).toBe("configuration_blocked");
  });

  it("treats 502, 503, 504 and endpoint timeouts as temporary, but not a bare 429", () => {
    expect(isTemporaryEndpointFailure(503, "high demand")).toBe(true);
    expect(isTemporaryEndpointFailure(502, "bad gateway")).toBe(true);
    expect(isTemporaryEndpointFailure(504, "gateway timeout")).toBe(true);
    expect(isTemporaryEndpointFailure(undefined, "request timed out")).toBe(true);
    expect(isTemporaryEndpointFailure(429, "rate limit")).toBe(false);
    expect(isTemporaryEndpointFailure(400, "bad request")).toBe(false);
  });
});

describe("the incident that started this", () => {
  it("cools flash-lite down instead of removing it from research, coding and visual", () => {
    const flashLite: EndpointFacts = { ...healthy, consecutiveFailures: 1, lastFailureAt: ago(2_000) };
    const superVl: EndpointFacts = { ...healthy, consecutiveFailures: 0 };
    // The vision backup is at its daily cap: its provider is blocked, not its endpoint cooled.
    const visionBackupCapped: EndpointFacts = { ...healthy, providerQuotaBlocked: true };
    const otherProvider: EndpointFacts = { ...healthy };

    expect(endpointState(flashLite, now)).toBe("cooldown");
    expect(eligibleForRole(endpointState(superVl, now))).toBe(true);
    expect(eligibleForRole(endpointState(visionBackupCapped, now))).toBe(false);
    expect(eligibleForRole(endpointState(otherProvider, now))).toBe(true);
    // After 30 seconds flash-lite is probe-eligible again, never permanently gone.
    expect(endpointState({ ...flashLite, lastFailureAt: ago(30_500) }, now)).toBe("recovery_probe_pending");
  });
});
