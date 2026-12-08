/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInventoryChanged } from "../src/ui/useInventoryChanged.js";
import type { InventoryChangedPayload } from "../src/shared/inventoryChanged.js";
import type { WmsApi } from "../electron/preload.js";

function Probe({
  onEvent,
}: {
  onEvent: (p: InventoryChangedPayload) => void;
}) {
  useInventoryChanged(onEvent);
  return null;
}

describe("useInventoryChanged", () => {
  afterEach(() => {
    cleanup();
    delete window.wmsApi;
  });

  it("subscribes once and cleans up on unmount", () => {
    const unsub = vi.fn();
    const onInventoryChanged = vi.fn(
      (_listener: (payload: InventoryChangedPayload) => void) => unsub,
    );
    window.wmsApi = {
      onInventoryChanged,
    } as unknown as WmsApi;

    const calls: number[] = [];
    const { unmount, rerender } = render(
      <Probe onEvent={(p) => calls.push(p.revision)} />,
    );
    expect(onInventoryChanged).toHaveBeenCalledTimes(1);

    rerender(<Probe onEvent={(p) => calls.push(p.revision + 100)} />);
    expect(onInventoryChanged).toHaveBeenCalledTimes(1);

    const listener = onInventoryChanged.mock.calls[0]?.[0];
    expect(listener).toBeTypeOf("function");
    // Latest handler is used via ref (revision + 100).
    listener!({ revision: 7, at: "t" });
    expect(calls).toEqual([107]);

    unmount();
    expect(unsub).toHaveBeenCalledTimes(1);
  });

  it("no-ops when onInventoryChanged is missing", () => {
    window.wmsApi = {} as unknown as WmsApi;
    expect(() => render(<Probe onEvent={() => undefined} />)).not.toThrow();
  });
});
