import type { Env } from "../env";
import { all, run } from "../db";
import { ApiError } from "../lib/errors";
import { prefixed } from "../lib/ids";

/**
 * The free account pool is shared by every provider and every role: three concurrent interactive
 * calls and two background ones. The limit exists because the free tiers are per account, so
 * concurrency, not the number of providers, is what gets an account rate-limited or banned.
 *
 * Admission is one conditional UPDATE against a fixed slot registry (`pool_slot_registry`, seeded by
 * migration 0024). A count-then-insert could let two calls that read the same free count both take a
 * slot; here a slot is only taken if it is free or its lease has expired, and SQLite applies that
 * check inside the same statement that writes it.
 */
export const POOL_NAME = "shared";
export const POOL_LANES = { interactive: 3, background: 2 } as const;
export type PoolLane = keyof typeof POOL_LANES;

/** A lease that is not released in this window is treated as abandoned and can be taken over. */
export const LEASE_MS = 180_000;

export interface PoolSlot {
  leaseId: string;
  lane: PoolLane;
  slotNumber: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Take a slot in the shared pool. Returns the lease that must be passed back to release it.
 * Throws `pool_saturated` when every slot in the lane is held by a live lease.
 */
export async function acquirePoolSlot(
  env: Env,
  input: { runId: string | null; agentRunId?: string | null; lane?: PoolLane; waits?: number; holdMs?: number },
): Promise<PoolSlot> {
  const lane: PoolLane = input.lane ?? "interactive";
  const limit = POOL_LANES[lane];
  const waits = input.waits ?? 3;
  const leaseId = prefixed("lease");
  const ownerId = input.agentRunId ?? input.runId ?? null;

  for (let i = 0; i <= waits; i++) {
    const now = Date.now();
    const expiresAt = now + (input.holdMs ?? LEASE_MS);
    // One statement: claim the lowest free or expired slot, only if it is still free or expired.
    const claimed = await all<{ slot_number: number; lease_id: string }>(
      env.DB,
      `UPDATE pool_slot_registry
          SET lease_id = ?, owner_id = ?, expires_at = ?
        WHERE rowid = (
          SELECT rowid FROM pool_slot_registry
           WHERE pool_name = ? AND lane = ?
             AND (lease_id IS NULL OR expires_at IS NULL OR expires_at < ?)
           ORDER BY slot_number
           LIMIT 1
        )
          AND (lease_id IS NULL OR expires_at IS NULL OR expires_at < ?)
        RETURNING slot_number, lease_id`,
      leaseId,
      ownerId,
      expiresAt,
      POOL_NAME,
      lane,
      now,
      now,
    );
    const slot = claimed[0];
    if (slot) return { leaseId, lane, slotNumber: Number(slot.slot_number) };
    if (i < waits) await sleep(200 * (i + 1));
  }

  throw new ApiError(
    "pool_saturated",
    "The shared free pool is at capacity (" + limit + " concurrent " + lane + " calls). Nothing was sent to a provider.",
    429,
    true,
  );
}

/**
 * Release a slot. The lease id must match, so a request that overran its lease can never free a slot
 * that has since been handed to someone else.
 */
export async function releasePoolSlot(env: Env, slot: PoolSlot | null | undefined): Promise<void> {
  if (!slot) return;
  try {
    await run(
      env.DB,
      `UPDATE pool_slot_registry
          SET lease_id = NULL, owner_id = NULL, expires_at = NULL
        WHERE pool_name = ? AND lane = ? AND slot_number = ? AND lease_id = ?`,
      POOL_NAME,
      slot.lane,
      slot.slotNumber,
      slot.leaseId,
    );
  } catch {
    // Releasing must never mask the call's own result.
  }
}

/** How many slots in a lane are currently leased. Used by the registry page and the concurrency test. */
export async function poolUsage(env: Env, lane: PoolLane): Promise<{ leased: number; limit: number }> {
  const rows = await all<{ c: number }>(
    env.DB,
    `SELECT COUNT(*) AS c FROM pool_slot_registry
      WHERE pool_name = ? AND lane = ? AND lease_id IS NOT NULL AND (expires_at IS NULL OR expires_at >= ?)`,
    POOL_NAME,
    lane,
    Date.now(),
  );
  return { leased: Number(rows[0]?.c ?? 0), limit: POOL_LANES[lane] };
}

/** Lane for a call: background work (planning, research, review, synthesis) gets its own two slots. */
export function laneFor(agentSlug: string, role?: string | null): PoolLane {
  const value = (role ?? agentSlug ?? "").toLowerCase();
  if (value.includes("planner") || value.includes("research") || value.includes("review") || value.includes("synth")) {
    return "background";
  }
  return "interactive";
}
