const TOKEN_KEY = "wms_auth_token";

export function readAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  const value = window.localStorage.getItem(TOKEN_KEY);
  return value?.trim() ? value.trim() : null;
}

export function writeAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (!token) window.localStorage.removeItem(TOKEN_KEY);
  else window.localStorage.setItem(TOKEN_KEY, token);
}
