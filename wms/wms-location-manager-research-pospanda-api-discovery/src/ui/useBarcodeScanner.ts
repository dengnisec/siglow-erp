import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarcodeScanBuffer,
  isEditableKeyboardTarget,
  type ScanBufferEvent,
} from "./barcodeScanBuffer";

export type ScannerMode = "listening" | "paused";

export interface UseBarcodeScannerOptions {
  enabled?: boolean;
  onScan: (barcode: string) => void;
  onReject?: (reason: "too_long" | "too_short", buffer: string) => void;
}

export interface UseBarcodeScannerResult {
  mode: ScannerMode;
  setMode: (mode: ScannerMode) => void;
  capturing: boolean;
  bufferPreview: string;
}

/**
 * Document-level keyboard-wedge listener.
 * Does not call IPC — only emits complete barcodes after terminator.
 */
export function useBarcodeScanner({
  enabled = true,
  onScan,
  onReject,
}: UseBarcodeScannerOptions): UseBarcodeScannerResult {
  const [mode, setMode] = useState<ScannerMode>("listening");
  const [capturing, setCapturing] = useState(false);
  const [bufferPreview, setBufferPreview] = useState("");
  const bufferRef = useRef<BarcodeScanBuffer | null>(null);
  const onScanRef = useRef(onScan);
  const onRejectRef = useRef(onReject);
  const modeRef = useRef(mode);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    onRejectRef.current = onReject;
  }, [onReject]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const applyEvent = useCallback((event: ScanBufferEvent) => {
    if (event.type === "capturing") {
      setCapturing(true);
      setBufferPreview(event.buffer);
      return;
    }
    if (event.type === "cleared") {
      setCapturing(false);
      setBufferPreview("");
      return;
    }
    if (event.type === "submit") {
      setCapturing(false);
      setBufferPreview("");
      onScanRef.current(event.barcode);
      return;
    }
    if (event.type === "reject") {
      setCapturing(false);
      setBufferPreview("");
      onRejectRef.current?.(event.reason, event.buffer);
    }
  }, []);

  useEffect(() => {
    if (mode === "paused") {
      bufferRef.current?.reset("reset");
      setCapturing(false);
      setBufferPreview("");
    }
  }, [mode]);

  useEffect(() => {
    const buffer = new BarcodeScanBuffer();
    bufferRef.current = buffer;
    buffer.setTimeoutHandler(() => {
      setCapturing(false);
      setBufferPreview("");
    });

    const onKeyDown = (ev: KeyboardEvent) => {
      if (!enabledRef.current || modeRef.current === "paused") {
        return;
      }
      if (isEditableKeyboardTarget(ev.target)) {
        buffer.reset("reset");
        setCapturing(false);
        setBufferPreview("");
        return;
      }

      const { event, preventDefault } = buffer.handleKey({
        key: ev.key,
        ctrlKey: ev.ctrlKey,
        altKey: ev.altKey,
        metaKey: ev.metaKey,
        timestamp: ev.timeStamp || Date.now(),
      });

      if (preventDefault) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      applyEvent(event);
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      buffer.dispose();
      bufferRef.current = null;
    };
  }, [applyEvent]);

  return {
    mode,
    setMode,
    capturing,
    bufferPreview,
  };
}
