import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type { DataPurgeDomain, WmsUser, WmsUserRole } from "../services/auth/authTypes.js";
import { useAuth } from "../auth/AuthContext.js";
import { readAuthToken } from "../auth/authStorage.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { getWarehouseMapClient, userFacingError } from "./wmsApiClient.js";

const ALL_DOMAINS: DataPurgeDomain[] = [
  "erp_staging",
  "outbound_operations",
  "inbound_operations",
  "transfer_operations",
  "stocktake_operations",
  "integration_logs",
  "analytics_snapshots",
];

export function UserAdminPage() {
  const { t } = useTranslation();
  const { isSuperuser, refreshSession } = useAuth();
  const api = useMemo(() => getWarehouseMapClient(), []);
  const [users, setUsers] = useState<WmsUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createForm, setCreateForm] = useState({
    username: "",
    password: "",
    displayName: "",
    role: "operator" as WmsUserRole,
  });
  const [purgeDomains, setPurgeDomains] = useState<Record<DataPurgeDomain, boolean>>({
    erp_staging: false,
    outbound_operations: false,
    inbound_operations: false,
    transfer_operations: false,
    stocktake_operations: false,
    integration_logs: false,
    analytics_snapshots: false,
  });
  const [purgeConfirm, setPurgeConfirm] = useState("");

  const token = readAuthToken();

  const loadUsers = useCallback(async () => {
    if (!api.authUsersList) return;
    const res = await api.authUsersList({ sessionToken: token });
    if (!res.ok) {
      setError(userFacingError(res));
      return;
    }
    setUsers(res.data);
  }, [api, token]);

  useEffect(() => {
    if (isSuperuser) void loadUsers();
  }, [isSuperuser, loadUsers]);

  if (!isSuperuser) {
    return <p className="auth-admin-forbidden">{t("auth.superuserOnly")}</p>;
  }

  const onCreateUser = async () => {
    if (!api.authUsersCreate) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.authUsersCreate({
        sessionToken: token,
        ...createForm,
      });
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      setNotice(t("auth.userCreated"));
      setCreateForm({ username: "", password: "", displayName: "", role: "operator" });
      await loadUsers();
    } finally {
      setBusy(false);
    }
  };

  const onToggleActive = async (user: WmsUser) => {
    if (!api.authUsersUpdate) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.authUsersUpdate({
        sessionToken: token,
        userId: user.id,
        isActive: !user.isActive,
      });
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      await loadUsers();
      await refreshSession();
    } finally {
      setBusy(false);
    }
  };

  const onPurge = async () => {
    if (!api.authPurgeExecute) return;
    const domains = ALL_DOMAINS.filter((d) => purgeDomains[d]);
    if (domains.length === 0) {
      setError(t("auth.purgeSelectDomain"));
      return;
    }
    if (purgeConfirm.trim().toUpperCase() !== "PURGE") {
      setError(t("auth.purgeConfirmRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.authPurgeExecute({ sessionToken: token, domains });
      if (!res.ok) {
        setError(userFacingError(res));
        return;
      }
      setNotice(t("auth.purgeDone"));
      setPurgeConfirm("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-admin-page">
      <h1>{t("auth.adminTitle")}</h1>
      <p className="muted">{t("auth.adminSubtitle")}</p>
      <FeedbackStack error={error} notice={notice} />

      <section className="auth-admin-section">
        <h2>{t("auth.usersTitle")}</h2>
        <div className="auth-admin-create">
          <input
            placeholder={t("auth.username")}
            value={createForm.username}
            onChange={(e) => setCreateForm((f) => ({ ...f, username: e.target.value }))}
          />
          <input
            placeholder={t("auth.displayName")}
            value={createForm.displayName}
            onChange={(e) => setCreateForm((f) => ({ ...f, displayName: e.target.value }))}
          />
          <input
            type="password"
            placeholder={t("auth.password")}
            value={createForm.password}
            onChange={(e) => setCreateForm((f) => ({ ...f, password: e.target.value }))}
          />
          <select
            value={createForm.role}
            onChange={(e) => setCreateForm((f) => ({ ...f, role: e.target.value as WmsUserRole }))}
          >
            <option value="operator">{t("auth.roleOperator")}</option>
            <option value="superuser">{t("auth.roleSuperuser")}</option>
          </select>
          <button type="button" disabled={busy} onClick={() => void onCreateUser()}>
            {t("auth.createUser")}
          </button>
        </div>
        <table className="auth-admin-users">
          <thead>
            <tr>
              <th>{t("auth.username")}</th>
              <th>{t("auth.displayName")}</th>
              <th>{t("auth.roleLabel")}</th>
              <th>{t("auth.status")}</th>
              <th>{t("auth.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td>{user.username}</td>
                <td>{user.displayName}</td>
                <td>{t(`auth.role.${user.role}`)}</td>
                <td>{user.isActive ? t("auth.active") : t("auth.inactive")}</td>
                <td>
                  <button type="button" disabled={busy} onClick={() => void onToggleActive(user)}>
                    {user.isActive ? t("auth.deactivate") : t("auth.activate")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="auth-admin-section">
        <h2>{t("auth.purgeTitle")}</h2>
        <p className="muted">{t("auth.purgeHint")}</p>
        <div className="auth-admin-purge-domains">
          {ALL_DOMAINS.map((domain) => (
            <label key={domain}>
              <input
                type="checkbox"
                checked={purgeDomains[domain]}
                onChange={(e) => setPurgeDomains((prev) => ({ ...prev, [domain]: e.target.checked }))}
              />
              {t(`auth.purgeDomains.${domain}`)}
            </label>
          ))}
        </div>
        <label>
          {t("auth.purgeConfirmLabel")}
          <input value={purgeConfirm} onChange={(e) => setPurgeConfirm(e.target.value)} placeholder="PURGE" />
        </label>
        <button type="button" className="auth-admin-purge-btn" disabled={busy} onClick={() => void onPurge()}>
          {t("auth.purgeExecute")}
        </button>
      </section>
    </div>
  );
}
