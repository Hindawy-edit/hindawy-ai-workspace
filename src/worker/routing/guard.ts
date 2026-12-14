/**
 * Phase 3.6: the zero-spend guard at the final boundary.
 *
 * Route selection already refuses paid endpoints, but selection is a decision made earlier and
 * several paths can reach a provider call. This check runs immediately before the HTTP request and
 * reads the endpoint's own billing class from the registry, so a route that slipped through, a
 * stale in-memory route, or a future caller that skips the router still cannot spend money.
 */
import type { Env } from "../env";
import { first } from "../db";
import { ApiError } from "../lib/errors";
import { FREE_BILLING_STATUSES } from "./roles";

export interface GuardRoute {
  provider: string;
  model: string;
  endpointId?: string;
}

export interface GuardVerdict {
  allowed: boolean;
  reason?: string;
  billingStatus?: string;
}

/** The decision on its own, so it can be tested without a database. */
export function guardVerdict(row: { billing_status?: unknown; status?: unknown; enabled?: unknown } | null): GuardVerdict {
  if (!row) return { allowed: false, reason: "no endpoint row: the cost class of this route cannot be trusted" };
  const billing = String(row.billing_status ?? "");
  const status = String(row.status ?? "");
  const enabled = Number(row.enabled ?? 0) === 1;
  if (!enabled) return { allowed: false, reason: "endpoint disabled", billingStatus: billing };
  if (!FREE_BILLING_STATUSES.has(billing)) {
    return { allowed: false, reason: "billing status " + (billing || "unknown") + " is not a free class", billingStatus: billing };
  }
  if (status === "paid_locked" || status === "unavailable" || status === "unverified" || status === "inactive_user_replaced") {
    return { allowed: false, reason: "endpoint status " + status, billingStatus: billing };
  }
  return { allowed: true, billingStatus: billing };
}

export async function assertZeroSpendRoute(env: Env, route: GuardRoute): Promise<void> {
  if (route.provider === "mock" || (env.PROVIDER_MODE ?? "") === "mock") return;
  if ((env.FREE_ONLY ?? "true") !== "true") {
    throw new ApiError("paid_route_blocked", "FREE_ONLY is not enabled, so no provider request may be made.", 403);
  }
  const row = route.endpointId
    ? await first<{ billing_status: string; status: string; enabled: number }>(
        env.DB,
        "SELECT billing_status, status, enabled FROM model_endpoints WHERE endpoint_id = ?",
        route.endpointId,
      )
    : await first<{ billing_status: string; status: string; enabled: number }>(
        env.DB,
        "SELECT billing_status, status, enabled FROM model_endpoints WHERE provider_id = ? AND provider_model_id = ? ORDER BY priority ASC LIMIT 1",
        route.provider,
        route.model,
      );
  const verdict = guardVerdict(row);
  if (!verdict.allowed) {
    throw new ApiError(
      "paid_route_blocked",
      "Blocked before dispatch: " + (verdict.reason ?? "route not trusted"),
      403,
      false,
      {
        provider: route.provider,
        model: route.model,
        endpoint: route.endpointId ?? null,
        billingStatus: verdict.billingStatus ?? null,
      },
    );
  }
}
