import {
  SCANNER_BUFFER_TIMEOUT_MS,
  SCANNER_MAX_KEY_INTERVAL_MS,
  SCANNER_MAX_LENGTH,
  SCANNER_MIN_LENGTH,
  SCANNER_TERMINATOR_KEYS,
} from "../services/scannerConstants.js";

export type ScanBufferEvent =
  | { type: "ignored" }
  | { type: "capturing"; buffer: string }
  | { type: "cleared"; reason: "timeout" | "slow_input" | "reset" | "reject" }
  | { type: "submit"; barcode: string }
  | { type: "reject"; reason: "too_long" | "too_short"; buffer: string };

/**
 * Pure keyboard-wedge buffer. No DOM / React dependencies — unit-testable.
 */
export class BarcodeScanBuffer {
  private buffer = "";
  private lastKeyAt: number | null = null;
  private timeoutId: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;
  private readonly schedule: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearSchedule: (id: ReturnType<typeof setTimeout>) => void;
  private onTimeoutClear: (() => void) | null = null;

  constructor(options?: {
    now?: () => number;
    schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearSchedule?: (id: ReturnType<typeof setTimeout>) => void;
  }) {
    this.now = options?.now ?? (() => Date.now());
    this.schedule = options?.schedule ?? setTimeout;
    this.clearSchedule = options?.clearSchedule ?? clearTimeout;
  }

  get value(): string {
    return this.buffer;
  }

  setTimeoutHandler(handler: (() => void) | null): void {
    this.onTimeoutClear = handler;
  }

  reset(
    reason: "timeout" | "slow_input" | "reset" | "reject" = "reset",
  ): ScanBufferEvent {
    this.clearTimeout();
    this.buffer = "";
    this.lastKeyAt = null;
    return { type: "cleared", reason };
  }

  /**
   * Process a keydown-like event. Returns whether the caller should preventDefault.
   */
  handleKey(input: {
    key: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
    timestamp?: number;
  }): { event: ScanBufferEvent; preventDefault: boolean } {
    const { key } = input;
    if (input.ctrlKey || input.altKey || input.metaKey) {
      return { event: { type: "ignored" }, preventDefault: false };
    }

    const at = input.timestamp ?? this.now();

    if ((SCANNER_TERMINATOR_KEYS as readonly string[]).includes(key)) {
      return this.submit(at);
    }

    if (key === "Backspace") {
      if (this.buffer.length === 0) {
        return { event: { type: "ignored" }, preventDefault: false };
      }
      // Backspace mid-scan: treat as human edit — clear wedge buffer.
      return {
        event: this.reset("slow_input"),
        preventDefault: false,
      };
    }

    if (!isScannerChar(key)) {
      return { event: { type: "ignored" }, preventDefault: false };
    }

    if (
      this.lastKeyAt !== null &&
      at - this.lastKeyAt > SCANNER_MAX_KEY_INTERVAL_MS
    ) {
      this.buffer = "";
    }

    this.buffer += key;
    this.lastKeyAt = at;
    this.armTimeout();

    if (this.buffer.length > SCANNER_MAX_LENGTH) {
      const tooLong = this.buffer;
      this.reset("reject");
      return {
        event: { type: "reject", reason: "too_long", buffer: tooLong },
        preventDefault: true,
      };
    }

    return {
      event: { type: "capturing", buffer: this.buffer },
      preventDefault: true,
    };
  }

  private submit(at: number): {
    event: ScanBufferEvent;
    preventDefault: boolean;
  } {
    this.clearTimeout();
    const barcode = this.buffer;
    this.buffer = "";
    this.lastKeyAt = at;

    if (barcode.length === 0) {
      return { event: { type: "ignored" }, preventDefault: false };
    }
    if (barcode.length < SCANNER_MIN_LENGTH) {
      return {
        event: { type: "reject", reason: "too_short", buffer: barcode },
        preventDefault: true,
      };
    }
    if (barcode.length > SCANNER_MAX_LENGTH) {
      return {
        event: { type: "reject", reason: "too_long", buffer: barcode },
        preventDefault: true,
      };
    }
    return {
      event: { type: "submit", barcode },
      preventDefault: true,
    };
  }

  private armTimeout(): void {
    this.clearTimeout();
    this.timeoutId = this.schedule(() => {
      this.buffer = "";
      this.lastKeyAt = null;
      this.timeoutId = null;
      this.onTimeoutClear?.();
    }, SCANNER_BUFFER_TIMEOUT_MS);
  }

  private clearTimeout(): void {
    if (this.timeoutId !== null) {
      this.clearSchedule(this.timeoutId);
      this.timeoutId = null;
    }
  }

  dispose(): void {
    this.clearTimeout();
    this.buffer = "";
    this.lastKeyAt = null;
    this.onTimeoutClear = null;
  }
}

export function isScannerChar(key: string): boolean {
  return key.length === 1 && /^[A-Za-z0-9\-_./]$/.test(key);
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const contentEditable = target.getAttribute("contenteditable");
  if (
    target.isContentEditable ||
    contentEditable === "true" ||
    contentEditable === ""
  ) {
    return true;
  }
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return (
    target.closest(
      '[contenteditable="true"], [contenteditable=""], [contenteditable]',
    ) != null
  );
}
