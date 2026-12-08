import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AuthSession, WmsUser } from "../services/auth/authTypes.js";
import { getWarehouseMapClient, userFacingError } from "../ui/wmsApiClient.js";
import { readAuthToken, writeAuthToken } from "./authStorage.js";

type AuthContextValue = {
  ready: boolean;
  session: AuthSession | null;
  user: WmsUser | null;
  isSuperuser: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  actor: string;
  operatorId: string;
  operatorName: string;
  permissionRole: "supervisor" | "operator";
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<AuthSession | null>(null);

  const refreshSession = useCallback(async () => {
    const token = readAuthToken();
    if (!token || !window.wmsApi?.authSession) {
      setSession(null);
      return;
    }
    const res = await window.wmsApi.authSession({ sessionToken: token });
    if (!res.ok || !res.data) {
      writeAuthToken(null);
      setSession(null);
      return;
    }
    writeAuthToken(res.data.token);
    setSession(res.data);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        if (!window.wmsApi?.authSession) {
          setSession(null);
          return;
        }
        await refreshSession();
      } finally {
        setReady(true);
      }
    })();
  }, [refreshSession]);

  const login = useCallback(async (username: string, password: string) => {
    const api = getWarehouseMapClient();
    if (!api.authLogin) throw new Error("authLogin unavailable");
    const res = await api.authLogin({ username, password });
    if (!res.ok) {
      throw new Error(userFacingError(res) || res.error.message);
    }
    writeAuthToken(res.data.token);
    setSession({
      token: res.data.token,
      user: res.data.user,
      expiresAt: res.data.expiresAt,
    });
  }, []);

  const logout = useCallback(async () => {
    const token = readAuthToken();
    if (token && window.wmsApi?.authLogout) {
      await window.wmsApi.authLogout({ sessionToken: token });
    }
    writeAuthToken(null);
    setSession(null);
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      const token = readAuthToken();
      const api = getWarehouseMapClient();
      if (!api.authChangePassword) throw new Error("authChangePassword unavailable");
      const res = await api.authChangePassword({
        sessionToken: token,
        currentPassword,
        newPassword,
      });
      if (!res.ok) {
        throw new Error(userFacingError(res) || res.error.message);
      }
      await refreshSession();
    },
    [refreshSession],
  );

  const user = session?.user ?? null;
  const value = useMemo<AuthContextValue>(() => {
    const actor = user?.displayName?.trim() || user?.username || "";
    return {
      ready,
      session,
      user,
      isSuperuser: user?.role === "superuser",
      login,
      logout,
      refreshSession,
      changePassword,
      actor,
      operatorId: user?.username ?? "",
      operatorName: actor,
      permissionRole: user?.role === "superuser" ? "supervisor" : "operator",
    };
  }, [ready, session, user, login, logout, refreshSession, changePassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export function useOperatorIdentity() {
  const { actor, operatorId, operatorName, permissionRole, user } = useAuth();
  return { actor, operatorId, operatorName, permissionRole, user };
}
