import { describe, expect, it } from "vitest";
import { setRuntimeLanguage } from "../src/i18n/runtime.js";
import { translate } from "../src/i18n/translate.js";

describe("Phase 2 Electron UI i18n keys", () => {
  it("translates app menu labels in zh-CN and it-IT", () => {
    expect(translate("zh-CN", "appMenu.file")).toBe("文件");
    expect(translate("it-IT", "appMenu.file")).toBe("File");
    expect(translate("zh-CN", "appMenu.exit")).toBe("退出");
    expect(translate("it-IT", "appMenu.exit")).toBe("Esci");
    expect(translate("zh-CN", "appMenu.devTools")).toBe("开发者工具");
    expect(translate("it-IT", "appMenu.devTools")).toBe(
      "Strumenti per sviluppatori",
    );
  });

  it("translates about version with params", () => {
    expect(
      translate("zh-CN", "appMenu.aboutVersion", { version: "1.2.3" }),
    ).toBe("版本：1.2.3");
    expect(
      translate("it-IT", "appMenu.aboutVersion", { version: "1.2.3" }),
    ).toBe("Versione: 1.2.3");
  });

  it("translates print error wrappers while keeping detail intact", () => {
    const detail = "ENOENT: no such file";
    expect(
      translate("zh-CN", "print.errors.printFailedWithDetail", { detail }),
    ).toContain(detail);
    expect(
      translate("it-IT", "print.errors.printFailedWithDetail", { detail }),
    ).toContain(detail);
  });

  it("runtime language drives nativeT-equivalent lookups", () => {
    setRuntimeLanguage("it-IT");
    expect(translate("it-IT", "electron.filters.csv")).toBe("File CSV");
    setRuntimeLanguage("zh-CN");
    expect(translate("zh-CN", "electron.filters.csv")).toBe("CSV 文件");
  });
});
