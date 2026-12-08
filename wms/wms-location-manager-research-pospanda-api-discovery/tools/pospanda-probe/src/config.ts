export interface ProbeConfig {
  baseUrl: string;
  account: string;
  jobNumber: string;
  password: string;
  deviceId: string;
  clientAppId: string;
  clientAppKey: string;
  signatureKey: string;
  timeoutMs: number;
}

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ProbeConfig {
  return {
    baseUrl: (env.POSPANDA_BASE_URL ?? "").replace(/\/+$/, ""),
    account: env.POSPANDA_ACCOUNT ?? "",
    jobNumber: env.POSPANDA_JOB_NUMBER ?? "",
    password: env.POSPANDA_PASSWORD ?? "",
    deviceId: env.POSPANDA_DEVICE_ID ?? "",
    clientAppId: env.POSPANDA_CLIENT_APP_ID ?? "",
    clientAppKey: env.POSPANDA_CLIENT_APP_KEY ?? "",
    signatureKey: env.POSPANDA_SIGNATURE_KEY ?? "",
    timeoutMs: Number(env.POSPANDA_TIMEOUT_MS ?? "15000") || 15000,
  };
}

/** Safe for logs — never includes password/keys. */
export function publicConfigView(cfg: ProbeConfig): Record<string, unknown> {
  return {
    baseUrl: cfg.baseUrl || "(unset)",
    account: cfg.account ? "[SET]" : "(unset)",
    jobNumber: cfg.jobNumber ? "[SET]" : "(unset)",
    password: cfg.password ? "[REDACTED]" : "(unset)",
    deviceId: cfg.deviceId ? "[REDACTED]" : "(unset)",
    clientAppId: cfg.clientAppId ? "[SET]" : "(unset)",
    clientAppKey: cfg.clientAppKey ? "[REDACTED]" : "(unset)",
    signatureKey: cfg.signatureKey ? "[REDACTED]" : "(unset)",
    timeoutMs: cfg.timeoutMs,
  };
}
