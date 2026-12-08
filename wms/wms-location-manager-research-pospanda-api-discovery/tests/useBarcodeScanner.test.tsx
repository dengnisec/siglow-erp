/** @vitest-environment jsdom */
import { cleanup, renderHook, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useBarcodeScanner } from "../src/ui/useBarcodeScanner";

afterEach(() => {
  cleanup();
});

function fireKey(
  key: string,
  target: EventTarget = document.body,
  timeStamp = performance.now(),
) {
  const ev = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(ev, "timeStamp", { value: timeStamp });
  const el = target as EventTarget & { dispatchEvent: (e: Event) => boolean };
  el.dispatchEvent(ev);
}

describe("useBarcodeScanner", () => {
  it("captures fast wedge input and submits on Enter", () => {
    const onScan = vi.fn();
    const { result, unmount } = renderHook(() =>
      useBarcodeScanner({ onScan }),
    );
    expect(result.current.mode).toBe("listening");

    let t = 1000;
    for (const ch of "8053630050015") {
      fireKey(ch, document.body, t);
      t += 10;
    }
    fireKey("Enter", document.body, t);
    expect(onScan).toHaveBeenCalledWith("8053630050015");
    unmount();
  });

  it("does not capture when paused", () => {
    const onScan = vi.fn();
    const { result } = renderHook(() => useBarcodeScanner({ onScan }));
    act(() => {
      result.current.setMode("paused");
    });
    let t = 2000;
    for (const ch of "8053630050015") {
      fireKey(ch, document.body, t);
      t += 10;
    }
    fireKey("Enter", document.body, t);
    expect(onScan).not.toHaveBeenCalled();
  });

  it("does not capture while focus is in an input", () => {
    const onScan = vi.fn();
    renderHook(() => useBarcodeScanner({ onScan }));
    const input = document.createElement("input");
    document.body.appendChild(input);
    let t = 3000;
    for (const ch of "8053630050015") {
      fireKey(ch, input, t);
      t += 10;
    }
    fireKey("Enter", input, t);
    expect(onScan).not.toHaveBeenCalled();
    input.remove();
  });

  it("stops listening after unmount", () => {
    const onScan = vi.fn();
    const { unmount } = renderHook(() => useBarcodeScanner({ onScan }));
    unmount();
    let t = 4000;
    for (const ch of "8053630050015") {
      fireKey(ch, document.body, t);
      t += 10;
    }
    fireKey("Enter", document.body, t);
    expect(onScan).not.toHaveBeenCalled();
  });

  it("Strict Mode double mount does not leave duplicate listeners", () => {
    const onScan = vi.fn();
    const { unmount } = renderHook(() => useBarcodeScanner({ onScan }));
    // Simulate remount
    unmount();
    const second = renderHook(() => useBarcodeScanner({ onScan }));
    let t = 5000;
    for (const ch of "12345678") {
      fireKey(ch, document.body, t);
      t += 10;
    }
    fireKey("Enter", document.body, t);
    expect(onScan).toHaveBeenCalledTimes(1);
    second.unmount();
  });

  it("resumes capture after unpausing", () => {
    const onScan = vi.fn();
    const { result } = renderHook(() => useBarcodeScanner({ onScan }));
    act(() => result.current.setMode("paused"));
    act(() => result.current.setMode("listening"));
    let t = 6000;
    for (const ch of "ABCD1234") {
      fireKey(ch, document.body, t);
      t += 10;
    }
    fireKey("Tab", document.body, t);
    expect(onScan).toHaveBeenCalledWith("ABCD1234");
  });
});
