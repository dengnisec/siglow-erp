import type { AuditIssue } from "../services/audit/auditTypes.js";
import type { AuditRuleId } from "../services/audit/auditConstants.js";
import type { TFunction } from "./provider.js";
import { translate, type TranslationKey } from "./translate.js";
import type { LanguageCode } from "./types.js";

export function auditRuleTitleKey(ruleId: AuditRuleId): TranslationKey {
  return `audit.rules.${ruleId}` as TranslationKey;
}

export function auditRuleTitle(
  language: LanguageCode,
  ruleId: AuditRuleId,
): string {
  return translate(language, auditRuleTitleKey(ruleId));
}

/**
 * Prefer i18n templates from ruleId + issue fields; fall back to stored message.
 */
export function formatAuditIssueMessage(
  issue: AuditIssue,
  t: TFunction,
): string {
  const key = `audit.messages.${issue.ruleId}` as TranslationKey;
  const details = issue.details ?? {};
  const params: Record<string, string | number | null | undefined> = {
    reference: issue.reference,
    barcode: issue.barcode,
    locationCode: issue.locationCode,
    warehouseCode: issue.warehouseCode,
    quantity: issue.quantity,
    productId: issue.productId,
    locationId: issue.locationId,
    status: details.status as string | undefined,
    allowed: details.allowed as string | undefined,
    normalized: details.normalized as string | undefined,
    expected: details.expected as string | undefined,
    coords: details.coords as string | undefined,
    ids:
      (details.ids as string | undefined) ??
      (details.conflictingIds as string | undefined),
    detail:
      (details.detail as string | undefined) ??
      (typeof details.reason === "string" ? details.reason : undefined),
    ...Object.fromEntries(
      Object.entries(details).map(([k, v]) => [k, v as string | number | null]),
    ),
  };

  const translated = t(key, params);
  // If key missing, translate() returns the key path — use stored message.
  if (translated === key || translated.startsWith("audit.messages.")) {
    return issue.message;
  }
  // For templates that are static and identical, fine; if params empty and
  // template still has {{ }}, prefer stored message when it looks richer.
  if (/\{\{/.test(translated) && issue.message) {
    return issue.message;
  }
  return translated;
}

export function formatAuditIssueTitle(issue: AuditIssue, t: TFunction): string {
  return t(auditRuleTitleKey(issue.ruleId));
}
