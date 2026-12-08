/** Endpoint allowlist / denylist for POSPanda probe. */

export const PERMANENT_DENY = ["Api/Debug/V1/SqlExecution"] as const;

/**
 * Allowlist: capture-confirmed reads/auth + static-confirmed business reads.
 * Nonexistent QueryPagination paths are intentionally omitted.
 */
export const DEFAULT_ALLOWLIST = [
  // capture-confirmed
  "Api/User/V2/SignIn",
  "Api/Version/V1/Get",
  "Api/DeliveryNote/V2/Query",
  "Api/ProductHistory/V1/Query",
  "Api/Ticket/V4/Query",
  "Api/Sync/V1/Request",
  "Api/Sync/V1/GetDatas",
  "Api/Report/V1/Query",
  "Api/Promotion/V1/Query",
  "Api/PromotionCampaign/V1/Query",
  // static-confirmed business reads (wire body still needs capture)
  "Api/Product/V2/Query",
  "Api/ProductStockReport/V1/Get",
  "Api/SalesOrder/V1/Query",
  "Api/SalesOrderDraft/V1/Query",
  "Api/SalesOrderDraft/V1/QueryPagination",
  "Api/ProductLotMovements/V1/Query",
  "Api/Position/V1/Query",
] as const;

const DENY_ACTION_RE =
  /(InsertOrUpdate|Insert|Update|Upsert|Delete|Action|Convert|Complete|Confirm|Post|SqlExecution|Generate|Create|Import|Upload|Recharge|Checkout|BatchUpdate|Migration|Execute|Register|PasswordReset|Cancellation)/i;

export type AllowDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

export function normalizeEndpoint(path: string): string {
  return path.replace(/^\/+/, "").replace(/\\/g, "/");
}

export function isPermanentDeny(path: string): boolean {
  const n = normalizeEndpoint(path);
  return PERMANENT_DENY.some((d) => n.toLowerCase() === d.toLowerCase());
}

export function hasDeniedAction(path: string): boolean {
  const n = normalizeEndpoint(path);
  const action = n.split("/").pop() ?? "";
  // SignIn is auth, not a generic write verb match for "In" etc. — check full action tokens
  if (/^SignIn$/i.test(action)) return false;
  if (
    /^(Query|Query2|QueryPagination|Get|GetDatas|GetDatasByVersion|Request|Variety|Validate)$/i.test(
      action,
    )
  ) {
    return false;
  }
  return DENY_ACTION_RE.test(action);
}

export function isAllowlisted(
  path: string,
  allowlist: readonly string[] = DEFAULT_ALLOWLIST,
): AllowDecision {
  const n = normalizeEndpoint(path);
  if (isPermanentDeny(n)) {
    return { allowed: false, reason: "PERMANENT_DENY:SqlExecution" };
  }
  if (hasDeniedAction(n)) {
    return { allowed: false, reason: "DENY_ACTION" };
  }
  const ok = allowlist.some((a) => normalizeEndpoint(a).toLowerCase() === n.toLowerCase());
  if (!ok) {
    return { allowed: false, reason: "NOT_ON_ALLOWLIST" };
  }
  return { allowed: true };
}
