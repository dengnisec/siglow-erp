import type { ReactNode } from "react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../i18n/useTranslation.js";
import { restoreWindowInteraction } from "./restoreWindowInteraction.js";

type Props = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Wider panel for tables / action bars. */
  wide?: boolean;
  /** Optional footer actions (ack/resolve buttons etc.). */
  footer?: ReactNode;
};

/**
 * Shared modal for list-row "详情" panels (ops alerts, audit, mobile uploads, …).
 */
export function DetailDialog({
  open,
  title,
  onClose,
  children,
  wide = true,
  footer,
}: Props) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      restoreWindowInteraction();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="floor-dialog-overlay"
      role="presentation"
      onClick={onClose}
    >
      <div
        className={[
          "floor-dialog",
          wide ? "floor-dialog--wide" : "",
          footer ? "floor-dialog--with-footer" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="detail-dialog__header">
          <h3 className="detail-dialog__title">{title}</h3>
          <button type="button" onClick={onClose}>
            {t("common.close")}
          </button>
        </header>
        <div className="detail-dialog__body">{children}</div>
        {footer ? <footer className="detail-dialog__footer">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}
