/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BarcodeScanBuffer,
  isEditableKeyboardTarget,
  isScannerChar,
} from "../src/ui/barcodeScanBuffer.js";
import {
  SCANNER_BUFFER_TIMEOUT_MS,
  SCANNER_MAX_KEY_INTERVAL_MS,
  SCANNER_MAX_LENGTH,
  SCANNER_MIN_LENGTH,
} from "../src/services/scannerConstants.js";

describe("BarcodeScanBuffer", () => {
  let now = 0;
  let timeouts: Array<{ id: number; fn: () => void; at: number }> = [];
  let nextId = 1;
  let buffer: BarcodeScanBuffer;

  beforeEach(() => {
    now = 0;
    timeouts = [];
    nextId = 1;
    buffer = new BarcodeScanBuffer({
      now: () => now,
      schedule: (fn, ms) => {
        const id = nextId++;
        timeouts.push({ id, fn, at: now + ms });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearSchedule: (id) => {
        timeouts = timeouts.filter((t) => t.id !== (id as unknown as number));
      },
    });
  });

  afterEach(() => {
    buffer.dispose();
  });

  function flushTimeouts(): void {
    const due = timeouts.filter((t) => t.at <= now).sort((a, b) => a.at - b.at);
    timeouts = timeouts.filter((t) => t.at > now);
    for (const t of due) t.fn();
  }

  function typeFast(chars: string, start = now): void {
    now = start;
    for (const ch of chars) {
      buffer.handleKey({ key: ch, timestamp: now });
      now += 10;
    }
  }

  it("submits on fast input + Enter", () => {
    typeFast("8053630050015");
    const { event, preventDefault } = buffer.handleKey({
      key: "Enter",
      timestamp: now,
    });
    expect(event).toEqual({ type: "submit", barcode: "8053630050015" });
    expect(preventDefault).toBe(true);
    expect(buffer.value).toBe("");
  });

  it("submits on fast input + Tab", () => {
    typeFast("ABC905001XYZ");
    const { event } = buffer.handleKey({ key: "Tab", timestamp: now });
    expect(event).toEqual({ type: "submit", barcode: "ABC905001XYZ" });
  });

  it("does not submit slow human typing as one scan", () => {
    now = 0;
    buffer.handleKey({ key: "8", timestamp: now });
    now += SCANNER_MAX_KEY_INTERVAL_MS + 1;
    buffer.handleKey({ key: "0", timestamp: now });
    now += SCANNER_MAX_KEY_INTERVAL_MS + 1;
    buffer.handleKey({ key: "5", timestamp: now });
    now += SCANNER_MAX_KEY_INTERVAL_MS + 1;
    buffer.handleKey({ key: "3", timestamp: now });
    const { event } = buffer.handleKey({ key: "Enter", timestamp: now + 1 });
    // Only last char remains after slow gaps → too short
    expect(event).toEqual({ type: "reject", reason: "too_short", buffer: "3" });
  });

  it("clears buffer on timeout without terminator", () => {
    let cleared = false;
    buffer.setTimeoutHandler(() => {
      cleared = true;
    });
    typeFast("12345");
    now += SCANNER_BUFFER_TIMEOUT_MS;
    flushTimeouts();
    expect(cleared).toBe(true);
    expect(buffer.value).toBe("");
  });

  it("ignores too-short submit", () => {
    typeFast("12");
    const { event } = buffer.handleKey({ key: "Enter", timestamp: now });
    expect(event).toEqual({ type: "reject", reason: "too_short", buffer: "12" });
  });

  it("rejects too-long buffer", () => {
    const long = "A".repeat(SCANNER_MAX_LENGTH + 1);
    typeFast(long);
    // last key already rejected inside loop; check final event of last char
    const last = buffer.handleKey({
      key: "B",
      timestamp: now,
    });
    // buffer was cleared after too_long; adding B starts fresh
    expect(last.event.type).toBe("capturing");
  });

  it("rejects when exceeding max length mid-capture", () => {
    typeFast("A".repeat(SCANNER_MAX_LENGTH));
    const { event } = buffer.handleKey({ key: "Z", timestamp: now });
    expect(event.type).toBe("reject");
    if (event.type === "reject") {
      expect(event.reason).toBe("too_long");
      expect(event.buffer.length).toBe(SCANNER_MAX_LENGTH + 1);
    }
    expect(buffer.value).toBe("");
  });

  it("ignores non-scanner keys and modifiers", () => {
    expect(buffer.handleKey({ key: "ArrowLeft", timestamp: 0 }).event.type).toBe(
      "ignored",
    );
    expect(
      buffer.handleKey({ key: "a", ctrlKey: true, timestamp: 0 }).event.type,
    ).toBe("ignored");
    expect(isScannerChar("Enter")).toBe(false);
    expect(isScannerChar("A")).toBe(true);
  });

  it("clears on Backspace mid-buffer", () => {
    typeFast("ABCD");
    const { event } = buffer.handleKey({ key: "Backspace", timestamp: now });
    expect(event).toEqual({ type: "cleared", reason: "slow_input" });
    expect(buffer.value).toBe("");
  });

  it("clears buffer after successful submit", () => {
    typeFast("12345");
    buffer.handleKey({ key: "Enter", timestamp: now });
    expect(buffer.value).toBe("");
  });

  it("meets minimum length boundary", () => {
    typeFast("A".repeat(SCANNER_MIN_LENGTH));
    const { event } = buffer.handleKey({ key: "Enter", timestamp: now });
    expect(event.type).toBe("submit");
  });
});

describe("isEditableKeyboardTarget", () => {
  it("detects input / textarea / contenteditable", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const div = document.createElement("div");
    div.setAttribute("contenteditable", "true");
    expect(isEditableKeyboardTarget(input)).toBe(true);
    expect(isEditableKeyboardTarget(textarea)).toBe(true);
    expect(isEditableKeyboardTarget(div)).toBe(true);
    expect(isEditableKeyboardTarget(document.body)).toBe(false);
  });
});
