import { useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import { useAuth } from "../auth/AuthContext.js";
import { FeedbackStack } from "./FeedbackBanner.js";

export function ChangePasswordDialog() {
  const { t } = useTranslation();
  const { user, changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user?.mustChangePassword) return null;

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await changePassword(currentPassword, newPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.changePasswordFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-password-overlay">
      <form className="auth-password-dialog" onSubmit={(e) => void onSubmit(e)}>
        <h2>{t("auth.changePasswordTitle")}</h2>
        <p className="muted">{t("auth.changePasswordRequired")}</p>
        <FeedbackStack error={error} />
        <label>
          {t("auth.currentPassword")}
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          {t("auth.newPassword")}
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          {t("auth.confirmPassword")}
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={busy}
          />
        </label>
        <button type="submit" disabled={busy}>
          {t("auth.changePasswordAction")}
        </button>
      </form>
    </div>
  );
}
