import { translateCode } from "../i18n/translateCode.js";
import type {
  OutboundOrderCoreEvent,
  OutboundOrderCoreRelation,
} from "../services/outbound/outboundOrderCoreTypes.js";

type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

function translateOrderStatus(t: TranslateFn, status: string | null | undefined): string {
  if (!status) return "—";
  const label = translateCode(t, "outboundCore.statusValues", status);
  return label || status;
}

function formatEventMessage(t: TranslateFn, message: string | null | undefined): string {
  const raw = message?.trim() ?? "";
  if (!raw) return "";

  const promoted = /^promoted from staging order (.+) \((\d+) line\(s\)\)$/i.exec(raw);
  if (promoted) {
    return t("outboundCore.eventMessages.promotedFromStaging", {
      orderNo: promoted[1]!,
      lines: promoted[2]!,
    });
  }

  const task = /^Task (.+)$/i.exec(raw);
  if (task) {
    return t("outboundCore.eventMessages.pickingTask", { taskNo: task[1]! });
  }

  const runAlloc = /^run (.+): requested=(\d+) allocated=(\d+) short=(\d+)$/i.exec(raw);
  if (runAlloc) {
    return t("outboundCore.eventMessages.allocationRun", {
      runNo: runAlloc[1]!,
      requested: runAlloc[2]!,
      allocated: runAlloc[3]!,
      short: runAlloc[4]!,
    });
  }

  return raw;
}

export function formatOutboundOrderEventLine(ev: OutboundOrderCoreEvent, t: TranslateFn): string {
  const eventLabel = translateCode(t, "outboundCore.eventTypes", ev.event_type);
  const fromLabel = translateOrderStatus(t, ev.from_status);
  const toLabel = translateOrderStatus(t, ev.to_status);
  const actor = ev.actor?.trim();
  const message = formatEventMessage(t, ev.message);
  const parts = [
    eventLabel,
    `${fromLabel} → ${toLabel}`,
    actor ? `(${actor})` : "",
    message,
  ].filter(Boolean);
  return parts.join(" ");
}

export function formatOutboundOrderRelationLine(rel: OutboundOrderCoreRelation, t: TranslateFn): string {
  const relationLabel = translateCode(t, "outboundCore.relationTypes", rel.relation_type);
  const fromType = translateCode(t, "outboundCore.entityTypes", rel.from_entity_type);
  const toType = translateCode(t, "outboundCore.entityTypes", rel.to_entity_type);
  return `${relationLabel}: ${fromType} #${rel.from_entity_id} → ${toType} #${rel.to_entity_id}`;
}
