import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n/runtime.js";
import { MAX_SCAN_HISTORY } from "../services/scannerConstants.js";
import type {
  ProductLocationSummary,
  ProductSearchResult,
} from "../services/productSearchTypes.js";
import {
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";

export type ScannerWorkflowState =
  | "idle"
  | "listening"
  | "capturing"
  | "searching"
  | "locating"
  | "success"
  | "not_found"
  | "multiple_locations"
  | "unassigned"
  | "error"
  | "paused";

export type ScanHistoryStatus =
  | "success"
  | "not_found"
  | "multiple_locations"
  | "unassigned"
  | "error";

export interface ScanHistoryItem {
  id: string;
  barcode: string;
  scannedAt: string;
  status: ScanHistoryStatus;
  productId?: number;
  reference?: string;
  productName?: string;
  locationCode?: string;
  message?: string;
}

export interface UseBarcodeScanWorkflowArgs {
  client: WarehouseMapClient;
  scannerMode: "listening" | "paused";
  capturing: boolean;
  navigateTo: (location: ProductLocationSummary) => void;
  cancelNavigation: () => void;
  onLocateStarted: (source: "scanner") => void;
  onCloseSearchDropdown: () => void;
}

export interface UseBarcodeScanWorkflowResult {
  state: ScannerWorkflowState;
  message: string | null;
  lastBarcode: string | null;
  activeProduct: ProductSearchResult | null;
  history: ScanHistoryItem[];
  handleScan: (barcode: string) => Promise<void>;
  handleReject: (reason: "too_long" | "too_short", buffer: string) => void;
  chooseLocation: (location: ProductLocationSummary) => void;
  relocateFromHistory: (item: ScanHistoryItem) => Promise<void>;
  clearResult: () => void;
  markLocating: () => void;
  markSuccess: (locationCode: string) => void;
  markLocateError: (message: string) => void;
  invalidate: () => void;
  markInventoryStale: () => void;
}

function pushHistory(
  prev: ScanHistoryItem[],
  item: ScanHistoryItem,
): ScanHistoryItem[] {
  return [item, ...prev].slice(0, MAX_SCAN_HISTORY);
}

function historyItem(
  partial: ScanHistoryItem,
): ScanHistoryItem {
  const item: ScanHistoryItem = {
    id: partial.id,
    barcode: partial.barcode,
    scannedAt: partial.scannedAt,
    status: partial.status,
  };
  if (partial.productId !== undefined) item.productId = partial.productId;
  if (partial.reference !== undefined) item.reference = partial.reference;
  if (partial.productName !== undefined) item.productName = partial.productName;
  if (partial.locationCode !== undefined) item.locationCode = partial.locationCode;
  if (partial.message !== undefined) item.message = partial.message;
  return item;
}

/**
 * Scanner business workflow: exact barcode IPC + locate orchestration hooks.
 * Race-safe via scan sequence id.
 */
export function useBarcodeScanWorkflow({
  client,
  scannerMode,
  capturing,
  navigateTo,
  cancelNavigation,
  onLocateStarted,
  onCloseSearchDropdown,
}: UseBarcodeScanWorkflowArgs): UseBarcodeScanWorkflowResult {
  const [state, setState] = useState<ScannerWorkflowState>("listening");
  const [message, setMessage] = useState<string | null>(null);
  const [lastBarcode, setLastBarcode] = useState<string | null>(null);
  const [activeProduct, setActiveProduct] = useState<ProductSearchResult | null>(
    null,
  );
  const [history, setHistory] = useState<ScanHistoryItem[]>([]);
  const scanIdRef = useRef(0);
  const activeProductRef = useRef<ProductSearchResult | null>(null);

  useEffect(() => {
    activeProductRef.current = activeProduct;
  }, [activeProduct]);

  const invalidate = useCallback(() => {
    scanIdRef.current += 1;
    cancelNavigation();
  }, [cancelNavigation]);

  const markInventoryStale = useCallback(() => {
    scanIdRef.current += 1;
    cancelNavigation();
    setActiveProduct(null);
    setMessage(t("inventory.staleScanner"));
    setState("error");
  }, [cancelNavigation]);

  const clearResult = useCallback(() => {
    setActiveProduct(null);
    setMessage(null);
    setState(scannerMode === "paused" ? "paused" : "listening");
  }, [scannerMode]);

  const handleReject = useCallback(
    (reason: "too_long" | "too_short", buffer: string) => {
      const scanId = ++scanIdRef.current;
      cancelNavigation();
      const text =
        reason === "too_long"
          ? t("scanner.msgInvalidLengthTooLong")
          : t("scanner.msgInvalidLengthTooShort");
      setLastBarcode(buffer || null);
      setActiveProduct(null);
      setMessage(text);
      setState("error");
      setHistory((prev) =>
        pushHistory(
          prev,
          historyItem({
            id: `scan-${scanId}`,
            barcode: buffer || "(empty)",
            scannedAt: new Date().toISOString(),
            status: "error",
            message: text,
          }),
        ),
      );
    },
    [cancelNavigation],
  );

  const handleScan = useCallback(
    async (barcode: string) => {
      const scanId = ++scanIdRef.current;
      cancelNavigation();
      onCloseSearchDropdown();
      setLastBarcode(barcode);
      setActiveProduct(null);
      setMessage(null);
      setState("searching");

      try {
        const result = await client.findProductByBarcode(barcode);
        if (scanId !== scanIdRef.current) {
          return;
        }
        if (!result.ok) {
          const text = userFacingError(result);
          setState("error");
          setMessage(text || t("scanner.msgProcessFailed"));
          setHistory((prev) =>
            pushHistory(
              prev,
              historyItem({
                id: `scan-${scanId}`,
                barcode,
                scannedAt: new Date().toISOString(),
                status: "error",
                message: text || t("scanner.msgProcessFailed"),
              }),
            ),
          );
          return;
        }

        if (result.data === null) {
          setState("not_found");
          setMessage(t("scanner.msgNotFound", { barcode }));
          setHistory((prev) =>
            pushHistory(
              prev,
              historyItem({
                id: `scan-${scanId}`,
                barcode,
                scannedAt: new Date().toISOString(),
                status: "not_found",
                message: t("scanner.msgNotFound", { barcode }),
              }),
            ),
          );
          return;
        }

        const found = result.data;
        setActiveProduct(found);

        if (found.locationCount === 0) {
          setState("unassigned");
          setMessage(t("scanner.msgUnassigned"));
          setHistory((prev) =>
            pushHistory(
              prev,
              historyItem({
                id: `scan-${scanId}`,
                barcode,
                scannedAt: new Date().toISOString(),
                status: "unassigned",
                productId: found.productId,
                reference: found.reference,
                productName: found.name,
                message: t("scanner.msgUnassigned"),
              }),
            ),
          );
          return;
        }

        if (found.locationCount > 1) {
          setState("multiple_locations");
          setMessage(t("scanner.msgMultiSelect"));
          setHistory((prev) =>
            pushHistory(
              prev,
              historyItem({
                id: `scan-${scanId}`,
                barcode,
                scannedAt: new Date().toISOString(),
                status: "multiple_locations",
                productId: found.productId,
                reference: found.reference,
                productName: found.name,
                message: t("scanner.msgLocationsCount", {
                  count: found.locationCount,
                }),
              }),
            ),
          );
          return;
        }

        const only = found.locations[0]!;
        setState("locating");
        onLocateStarted("scanner");
        setHistory((prev) =>
          pushHistory(
            prev,
            historyItem({
              id: `scan-${scanId}`,
              barcode,
              scannedAt: new Date().toISOString(),
              status: "success",
              productId: found.productId,
              reference: found.reference,
              productName: found.name,
              locationCode: only.locationCode,
            }),
          ),
        );
        navigateTo(only);
      } catch {
        if (scanId !== scanIdRef.current) {
          return;
        }
        setState("error");
        setMessage(t("scanner.msgProcessFailed"));
        setHistory((prev) =>
          pushHistory(
            prev,
            historyItem({
              id: `scan-${scanId}`,
              barcode,
              scannedAt: new Date().toISOString(),
              status: "error",
              message: t("scanner.msgProcessFailed"),
            }),
          ),
        );
      }
    },
    [
      client,
      cancelNavigation,
      onCloseSearchDropdown,
      onLocateStarted,
      navigateTo,
    ],
  );

  const chooseLocation = useCallback(
    (location: ProductLocationSummary) => {
      const scanId = ++scanIdRef.current;
      const found = activeProductRef.current;
      setState("locating");
      setMessage(null);
      onLocateStarted("scanner");
      setHistory((prev) =>
        pushHistory(
          prev,
          historyItem({
            id: `scan-choose-${scanId}`,
            barcode: found?.barcode ?? lastBarcode ?? "",
            scannedAt: new Date().toISOString(),
            status: "success",
            ...(found
              ? {
                  productId: found.productId,
                  reference: found.reference,
                  productName: found.name,
                }
              : {}),
            locationCode: location.locationCode,
          }),
        ),
      );
      navigateTo(location);
    },
    [lastBarcode, navigateTo, onLocateStarted],
  );

  const relocateFromHistory = useCallback(
    async (item: ScanHistoryItem) => {
      if (item.status !== "success" || !item.barcode || !item.locationCode) {
        return;
      }
      const scanId = ++scanIdRef.current;
      cancelNavigation();
      onCloseSearchDropdown();
      setLastBarcode(item.barcode);
      setMessage(null);
      setState("searching");

      try {
        const result = await client.findProductByBarcode(item.barcode);
        if (scanId !== scanIdRef.current) {
          return;
        }
        if (!result.ok || result.data === null) {
          setState("error");
          setMessage(t("scanner.msgProcessFailed"));
          return;
        }
        const found = result.data;
        setActiveProduct(found);
        const location = found.locations.find(
          (loc) => loc.locationCode === item.locationCode,
        );
        if (!location) {
          setState("error");
          setMessage(t("scanner.msgTargetMissing"));
          return;
        }
        setState("locating");
        onLocateStarted("scanner");
        setHistory((prev) =>
          pushHistory(
            prev,
            historyItem({
              id: `scan-hist-${scanId}`,
              barcode: item.barcode,
              scannedAt: new Date().toISOString(),
              status: "success",
              productId: found.productId,
              reference: found.reference,
              productName: found.name,
              locationCode: location.locationCode,
            }),
          ),
        );
        navigateTo(location);
      } catch {
        if (scanId !== scanIdRef.current) {
          return;
        }
        setState("error");
        setMessage(t("scanner.msgProcessFailed"));
      }
    },
    [
      client,
      cancelNavigation,
      onCloseSearchDropdown,
      onLocateStarted,
      navigateTo,
    ],
  );

  const markLocating = useCallback(() => {
    setState("locating");
  }, []);

  const markSuccess = useCallback((locationCode: string) => {
    setState("success");
    setMessage(t("scanner.msgLocated", { code: locationCode }));
  }, []);

  const markLocateError = useCallback((text: string) => {
    setState("error");
    setMessage(text);
  }, []);

  const busyStates: ScannerWorkflowState[] = [
    "searching",
    "locating",
    "capturing",
  ];
  const derivedState: ScannerWorkflowState =
    scannerMode === "paused"
      ? "paused"
      : capturing && !busyStates.includes(state)
        ? "capturing"
        : state === "idle"
          ? "listening"
          : state;

  return {
    state: derivedState,
    message,
    lastBarcode,
    activeProduct,
    history,
    handleScan,
    handleReject,
    chooseLocation,
    relocateFromHistory,
    clearResult,
    markLocating,
    markSuccess,
    markLocateError,
    invalidate,
    markInventoryStale,
  };
}
