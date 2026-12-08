import { describe, expect, it } from "vitest";
import {
  buildConfigPayload,
  generateConfigQr,
  MobileConfigQrError,
  parseConfigQrJson,
} from "../src/services/mobile/MobileConfigQrService.js";

describe("MobileConfigQrService", () => {
  it("omits token by default", async () => {
    const result = await generateConfigQr({
      serverUrl: "http://192.168.1.10:8080",
      token: "secret-token-value",
    });
    expect(result.payload.token).toBeUndefined();
    expect(result.includesToken).toBe(false);
    expect(result.json).not.toContain("secret-token-value");
    expect(result.payload.schemaVersion).toBe(1);
    expect(result.payload.serverName).toBe("SIGLOW-WMS");
    expect(result.payload.generatedAt).toBeTruthy();
  });

  it("includes token when chosen", async () => {
    const result = await generateConfigQr({
      serverUrl: "http://192.168.1.10:8080",
      includeToken: true,
      token: "secret-token-value",
    });
    expect(result.payload.token).toBe("secret-token-value");
    expect(result.includesToken).toBe(true);
    expect(result.logSafeJson).not.toContain("secret-token-value");
    expect(result.logSafeJson).toContain("***REDACTED***");
  });

  it("rejects invalid serverUrl", () => {
    expect(() => buildConfigPayload({ serverUrl: "" })).toThrow(
      MobileConfigQrError,
    );
    expect(() => buildConfigPayload({ serverUrl: "ftp://x" })).toThrow(
      /INVALID_SERVER_URL|serverUrl/,
    );
    expect(() =>
      buildConfigPayload({ serverUrl: "http://user:pass@host/" }),
    ).toThrow(MobileConfigQrError);
  });

  it("rejects unsupported schemaVersion on parse", () => {
    expect(() =>
      parseConfigQrJson(
        JSON.stringify({
          type: "siglow-quickcount-config",
          schemaVersion: 99,
          serverUrl: "http://192.168.1.10:8080",
          apiVersion: 1,
          serverName: "X",
          generatedAt: new Date().toISOString(),
        }),
      ),
    ).toThrow(/UNSUPPORTED_SCHEMA|schemaVersion/);
  });

  it("parseConfigQrJson accepts valid payload and legacy apiToken", () => {
    const parsed = parseConfigQrJson({
      type: "siglow-quickcount-config",
      schemaVersion: 1,
      serverUrl: "http://192.168.1.10:8080/",
      apiVersion: 1,
      serverName: "PDA-LAB",
      generatedAt: "2026-01-01T00:00:00.000Z",
      apiToken: "legacy-token",
    });
    expect(parsed.serverUrl).toBe("http://192.168.1.10:8080");
    expect(parsed.token).toBe("legacy-token");
    expect(parsed.serverName).toBe("PDA-LAB");
  });
});
