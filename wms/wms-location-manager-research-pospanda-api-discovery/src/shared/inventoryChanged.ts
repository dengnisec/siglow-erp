/** Shared inventory-change event payload (Main → Renderer). */

export interface InventoryChangedPayload {
  revision: number;
  at: string;
}
