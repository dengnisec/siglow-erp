import { useTranslation } from "../i18n/useTranslation.js";
import { ErpSyncStagingOrdersPanel } from "./ErpSyncStagingOrdersPanel.js";
import { getWarehouseMapClient, type WarehouseMapClient } from "./wmsApiClient.js";

interface StagingOrdersPanelProps {
  open: boolean;
  onClose: () => void;
  client?: WarehouseMapClient;
  onPromoted: (result: { orderId: number; orderNo: string }) => void;
}

export function StagingOrdersPanel({ open, onClose, client, onPromoted }: StagingOrdersPanelProps) {
  const { t } = useTranslation();
  const api = client ?? getWarehouseMapClient();

  if (!open) return null;

  return (
    <div className="outbound-staging-embed">
      <header className="outbound-page__toolbar">
        <h2>{t("outboundCore.stagingOrdersTitle")}</h2>
        <button type="button" onClick={onClose}>
          {t("common.close")}
        </button>
      </header>
      <p className="muted">{t("outboundCore.stagingOrdersHint")}</p>
      <ErpSyncStagingOrdersPanel
        client={api}
        showListHeader={false}
        onPromoted={(orderId) => {
          void api.outboundCoreGet?.(orderId).then((res) => {
            if (res?.ok) {
              onPromoted({ orderId, orderNo: res.data.order.order_no });
            } else {
              onPromoted({ orderId, orderNo: String(orderId) });
            }
          });
        }}
      />
    </div>
  );
}
