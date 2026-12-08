/**
 * Stage 17.1: cancel / fail hygiene around label print jobs.
 */
import { describe, expect, it } from "vitest";
import { openMemoryDatabase } from "../src/db/index.js";
import { ProductLocationLabelService } from "../src/services/printing/index.js";
import { sanitizeFileName } from "../electron/printing/labelPrintIo.js";

describe("Stage 17.1 cancel and fail hygiene", () => {
  it("does not record cancelled jobs as success", () => {
    const service = new ProductLocationLabelService(openMemoryDatabase());
    expect(() =>
      service.recordJob({
        templateId: "pl_70x40",
        outputMode: "single_label",
        selectionCount: 1,
        labelCount: 1,
        result: "cancelled",
      }),
    ).toThrow(/CANCELLED_NOT_RECORDED/);
    expect(service.listJobsPage({ page: 1 }).totalRows).toBe(0);
  });

  it("records exported/printed with sort metadata in remark", () => {
    const service = new ProductLocationLabelService(openMemoryDatabase());
    const remark = JSON.stringify({
      sortField: "warehouse",
      sortDirection: "desc",
    });
    service.recordJob({
      templateId: "pl_70x40",
      outputMode: "a4_sheet",
      selectionCount: 2,
      labelCount: 4,
      result: "exported",
      remark,
    });
    service.recordJob({
      templateId: "pl_70x40",
      outputMode: "single_label",
      selectionCount: 2,
      labelCount: 4,
      result: "printed",
      remark,
    });
    const page = service.listJobsPage({ page: 1 });
    expect(page.totalRows).toBe(2);
    expect(page.rows.every((r) => r.result !== "cancelled")).toBe(true);
    for (const row of page.rows) {
      const parsed = JSON.parse(row.remark!) as {
        sortField: string;
        sortDirection: string;
      };
      expect(parsed.sortField).toBe("warehouse");
      expect(parsed.sortDirection).toBe("desc");
    }
  });

  it("sanitizeFileName keeps pdf extension and strips illegal chars", () => {
    expect(sanitizeFileName("labels?.pdf")).toBe("labels_.pdf");
    expect(sanitizeFileName("labels")).toBe("labels.pdf");
  });
});
