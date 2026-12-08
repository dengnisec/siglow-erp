export type SalesFlowFocus = {
  module: string;
  entityId: number | null;
  orderId: number | null;
};

const STORAGE_KEY = "siglow:sales-flow-focus";

export function consumeSalesFlowFocus(module: string): SalesFlowFocus | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SalesFlowFocus>;
    if (parsed.module !== module) return null;
    localStorage.removeItem(STORAGE_KEY);
    return {
      module,
      entityId: typeof parsed.entityId === "number" ? parsed.entityId : null,
      orderId: typeof parsed.orderId === "number" ? parsed.orderId : null,
    };
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }
}
