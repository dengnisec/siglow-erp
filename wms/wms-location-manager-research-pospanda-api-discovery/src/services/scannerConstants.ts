/** Keyboard-wedge barcode scanner thresholds (Stage 6). */
export const SCANNER_MAX_KEY_INTERVAL_MS = 50;
export const SCANNER_TERMINATOR_KEYS = ["Enter", "Tab"] as const;
export const SCANNER_MIN_LENGTH = 4;
export const SCANNER_MAX_LENGTH = 100;
export const SCANNER_BUFFER_TIMEOUT_MS = 300;
export const MAX_SCAN_HISTORY = 20;

export type ScannerTerminatorKey = (typeof SCANNER_TERMINATOR_KEYS)[number];
