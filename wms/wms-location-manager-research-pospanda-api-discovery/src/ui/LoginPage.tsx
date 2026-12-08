import { useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import { useAuth } from "../auth/AuthContext.js";
import { FeedbackStack } from "./FeedbackBanner.js";

export function LoginPage() {
  const { t } = useTranslation();
  const { login } = useAuth();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("auth.loginFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-login-page">
      <form className="auth-login-card" onSubmit={(e) => void onSubmit(e)}>
        <h1>{t("auth.loginTitle")}</h1>
        <p className="muted">{t("auth.loginSubtitle")}</p>
        <FeedbackStack error={error} />
        <label>
          {t("auth.username")}
          <input
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={busy}
          />
        </label>
        <label>
          {t("auth.password")}
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
          />
        </label>
        <button type="submit" className="auth-login-card__submit" disabled={busy}>
          {busy ? t("auth.loggingIn") : t("auth.loginAction")}
        </button>
        <p className="auth-login-card__hint muted">{t("auth.defaultSuperuserHint")}</p>
      </form>
    </div>
  );
}
