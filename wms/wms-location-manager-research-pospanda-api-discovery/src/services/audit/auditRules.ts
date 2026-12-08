import type { SqliteDatabase } from "../../db/connection.js";
import { buildLocationCode } from "../../db/locationCode.js";
import {
  ALLOWED_LOCATION_STATUSES,
  normalizeAisle,
  normalizeBarcode,
  normalizeBatchNo,
  normalizeProductReference,
  STOCK_BLOCKING_LOCATION_STATUSES,
  validatePositiveInt,
  ValidationError,
} from "../../db/validation.js";
import {
  AUDIT_RULE_DEFAULT_SEVERITY,
  AUDIT_RULE_TITLES,
  type AuditRuleId,
} from "./auditConstants.js";
import type { AuditIssue, AuditNavigationTarget } from "./auditTypes.js";

export interface AuditContext {
  db: SqliteDatabase;
  warehouseId: number | null;
  /** Returns false when truncated — callers should stop emitting. */
  emit: (issue: AuditIssue) => boolean;
  nextIssueId: (ruleId: AuditRuleId, suffix: string) => string;
}

export interface AuditRule {
  id: AuditRuleId;
  title: string;
  defaultSeverity: AuditIssue["severity"];
  run: (ctx: AuditContext) => void;
}

function locationNav(row: {
  warehouse_id: number;
  aisle: string;
  zone: number;
  location_id: number;
}): AuditNavigationTarget {
  return {
    type: "location",
    warehouseId: row.warehouse_id,
    aisle: row.aisle,
    zone: row.zone,
    locationId: row.location_id,
  };
}

function productNav(row: {
  product_id: number;
  reference: string;
}): AuditNavigationTarget {
  return {
    type: "product",
    productId: row.product_id,
    reference: row.reference,
  };
}

function issue(
  ctx: AuditContext,
  ruleId: AuditRuleId,
  suffix: string,
  message: string,
  extra: Partial<AuditIssue> = {},
): boolean {
  return ctx.emit({
    id: ctx.nextIssueId(ruleId, suffix),
    ruleId,
    severity: AUDIT_RULE_DEFAULT_SEVERITY[ruleId],
    title: AUDIT_RULE_TITLES[ruleId],
    message,
    navigationTarget: { type: "none" },
    ...extra,
  });
}

const productWithoutLocation: AuditRule = {
  id: "PRODUCT_WITHOUT_LOCATION",
  title: AUDIT_RULE_TITLES.PRODUCT_WITHOUT_LOCATION,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.PRODUCT_WITHOUT_LOCATION,
  run(ctx) {
    const rows = ctx.db
      .prepare(
        `
        SELECT p.id AS product_id, p.reference, p.barcode, p.name AS product_name
        FROM products p
        LEFT JOIN product_locations pl ON pl.product_id = p.id
        WHERE pl.id IS NULL
        ORDER BY p.reference COLLATE NOCASE
        `,
      )
      .all() as Array<{
      product_id: number;
      reference: string;
      barcode: string | null;
      product_name: string;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "PRODUCT_WITHOUT_LOCATION",
          String(row.product_id),
          "产品存在，但未分配货位",
          {
            productId: row.product_id,
            reference: row.reference,
            barcode: row.barcode,
            productName: row.product_name,
            quantity: 0,
            navigationTarget: productNav(row),
          },
        )
      ) {
        return;
      }
    }
  },
};

const zeroQuantity: AuditRule = {
  id: "ZERO_QUANTITY_PRODUCT_LOCATION",
  title: AUDIT_RULE_TITLES.ZERO_QUANTITY_PRODUCT_LOCATION,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.ZERO_QUANTITY_PRODUCT_LOCATION,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          pl.id AS pl_id,
          pl.quantity,
          pl.batch_no,
          p.id AS product_id,
          p.reference,
          p.barcode,
          p.name AS product_name,
          l.id AS location_id,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM product_locations pl
        INNER JOIN products p ON p.id = pl.product_id
        INNER JOIN locations l ON l.id = pl.location_id
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE pl.quantity = 0
        ${whSql}
        ORDER BY w.code, l.location_code, p.reference
        `,
      )
      .all(...params) as Array<{
      pl_id: number;
      quantity: number;
      batch_no: string | null;
      product_id: number;
      reference: string;
      barcode: string | null;
      product_name: string;
      location_id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "ZERO_QUANTITY_PRODUCT_LOCATION",
          String(row.pl_id),
          `零库存关系：${row.reference} @ ${row.location_code}`,
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            productId: row.product_id,
            reference: row.reference,
            barcode: row.barcode,
            productName: row.product_name,
            locationId: row.location_id,
            locationCode: row.location_code,
            aisle: row.aisle,
            zone: row.zone,
            level: row.level,
            position: row.position,
            quantity: row.quantity,
            batchNo: row.batch_no,
            navigationTarget: locationNav(row),
          },
        )
      ) {
        return;
      }
    }
  },
};

const negativeQuantity: AuditRule = {
  id: "NEGATIVE_QUANTITY",
  title: AUDIT_RULE_TITLES.NEGATIVE_QUANTITY,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.NEGATIVE_QUANTITY,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND (l.warehouse_id = ? OR l.id IS NULL)";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          pl.id AS pl_id,
          pl.quantity,
          pl.batch_no,
          pl.product_id,
          pl.location_id,
          p.reference,
          p.barcode,
          p.name AS product_name,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM product_locations pl
        LEFT JOIN products p ON p.id = pl.product_id
        LEFT JOIN locations l ON l.id = pl.location_id
        LEFT JOIN warehouses w ON w.id = l.warehouse_id
        WHERE pl.quantity < 0
        ${whSql}
        ORDER BY pl.id
        `,
      )
      .all(...params) as Array<{
      pl_id: number;
      quantity: number;
      batch_no: string | null;
      product_id: number;
      location_id: number;
      reference: string | null;
      barcode: string | null;
      product_name: string | null;
      location_code: string | null;
      aisle: string | null;
      zone: number | null;
      level: number | null;
      position: number | null;
      warehouse_id: number | null;
      warehouse_code: string | null;
      warehouse_name: string | null;
    }>;

    for (const row of rows) {
      const nav: AuditNavigationTarget =
        row.warehouse_id != null &&
        row.aisle != null &&
        row.zone != null &&
        row.location_id != null
          ? locationNav({
              warehouse_id: row.warehouse_id,
              aisle: row.aisle,
              zone: row.zone,
              location_id: row.location_id,
            })
          : { type: "none" };
      if (
        !issue(
          ctx,
          "NEGATIVE_QUANTITY",
          String(row.pl_id),
          `发现负库存：quantity=${row.quantity}`,
          {
            ...(row.warehouse_id != null
              ? {
                  warehouseId: row.warehouse_id,
                  ...(row.warehouse_code != null
                    ? { warehouseCode: row.warehouse_code }
                    : {}),
                  ...(row.warehouse_name != null
                    ? { warehouseName: row.warehouse_name }
                    : {}),
                }
              : {}),
            productId: row.product_id,
            ...(row.reference != null ? { reference: row.reference } : {}),
            barcode: row.barcode,
            ...(row.product_name != null
              ? { productName: row.product_name }
              : {}),
            locationId: row.location_id,
            ...(row.location_code != null
              ? { locationCode: row.location_code }
              : {}),
            ...(row.aisle != null ? { aisle: row.aisle } : {}),
            ...(row.zone != null ? { zone: row.zone } : {}),
            ...(row.level != null ? { level: row.level } : {}),
            ...(row.position != null ? { position: row.position } : {}),
            quantity: row.quantity,
            batchNo: row.batch_no,
            navigationTarget: nav,
          },
        )
      ) {
        return;
      }
    }
  },
};

const orphanProduct: AuditRule = {
  id: "ORPHAN_PRODUCT_LOCATION_PRODUCT",
  title: AUDIT_RULE_TITLES.ORPHAN_PRODUCT_LOCATION_PRODUCT,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.ORPHAN_PRODUCT_LOCATION_PRODUCT,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND (l.warehouse_id = ? OR l.id IS NULL)";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          pl.id AS pl_id,
          pl.product_id,
          pl.location_id,
          pl.quantity,
          pl.batch_no,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM product_locations pl
        LEFT JOIN products p ON p.id = pl.product_id
        LEFT JOIN locations l ON l.id = pl.location_id
        LEFT JOIN warehouses w ON w.id = l.warehouse_id
        WHERE p.id IS NULL
        ${whSql}
        ORDER BY pl.id
        `,
      )
      .all(...params) as Array<{
      pl_id: number;
      product_id: number;
      location_id: number;
      quantity: number;
      batch_no: string | null;
      location_code: string | null;
      aisle: string | null;
      zone: number | null;
      level: number | null;
      position: number | null;
      warehouse_id: number | null;
      warehouse_code: string | null;
      warehouse_name: string | null;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "ORPHAN_PRODUCT_LOCATION_PRODUCT",
          String(row.pl_id),
          `库存关系引用了不存在的产品 ID ${row.product_id}`,
          {
            productId: row.product_id,
            locationId: row.location_id,
            quantity: row.quantity,
            batchNo: row.batch_no,
            ...(row.warehouse_id != null
              ? {
                  warehouseId: row.warehouse_id,
                  ...(row.warehouse_code != null
                    ? { warehouseCode: row.warehouse_code }
                    : {}),
                  ...(row.warehouse_name != null
                    ? { warehouseName: row.warehouse_name }
                    : {}),
                }
              : {}),
            ...(row.location_code != null
              ? { locationCode: row.location_code }
              : {}),
            navigationTarget: { type: "none" },
          },
        )
      ) {
        return;
      }
    }
  },
};

const orphanLocation: AuditRule = {
  id: "ORPHAN_PRODUCT_LOCATION_LOCATION",
  title: AUDIT_RULE_TITLES.ORPHAN_PRODUCT_LOCATION_LOCATION,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.ORPHAN_PRODUCT_LOCATION_LOCATION,
  run(ctx) {
    // When scoped to a warehouse, orphans with missing location cannot be
    // attributed — still report them only for full-DB runs.
    if (ctx.warehouseId !== null) {
      return;
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          pl.id AS pl_id,
          pl.product_id,
          pl.location_id,
          pl.quantity,
          pl.batch_no,
          p.reference,
          p.barcode,
          p.name AS product_name
        FROM product_locations pl
        LEFT JOIN locations l ON l.id = pl.location_id
        LEFT JOIN products p ON p.id = pl.product_id
        WHERE l.id IS NULL
        ORDER BY pl.id
        `,
      )
      .all() as Array<{
      pl_id: number;
      product_id: number;
      location_id: number;
      quantity: number;
      batch_no: string | null;
      reference: string | null;
      barcode: string | null;
      product_name: string | null;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "ORPHAN_PRODUCT_LOCATION_LOCATION",
          String(row.pl_id),
          `库存关系引用了不存在的货位 ID ${row.location_id}`,
          {
            productId: row.product_id,
            locationId: row.location_id,
            quantity: row.quantity,
            batchNo: row.batch_no,
            ...(row.reference != null ? { reference: row.reference } : {}),
            barcode: row.barcode,
            ...(row.product_name != null
              ? { productName: row.product_name }
              : {}),
            navigationTarget: { type: "none" },
          },
        )
      ) {
        return;
      }
    }
  },
};

const duplicateReference: AuditRule = {
  id: "DUPLICATE_PRODUCT_REFERENCE",
  title: AUDIT_RULE_TITLES.DUPLICATE_PRODUCT_REFERENCE,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.DUPLICATE_PRODUCT_REFERENCE,
  run(ctx) {
    const groups = ctx.db
      .prepare(
        `
        SELECT reference, GROUP_CONCAT(id) AS ids, COUNT(*) AS cnt
        FROM products
        GROUP BY reference
        HAVING COUNT(*) > 1
        ORDER BY reference COLLATE NOCASE
        `,
      )
      .all() as Array<{ reference: string; ids: string; cnt: number }>;

    for (const g of groups) {
      const idList = g.ids.split(",");
      for (const id of idList) {
        const product = ctx.db
          .prepare(
            `SELECT id AS product_id, reference, barcode, name AS product_name
             FROM products WHERE id = ?`,
          )
          .get(Number(id)) as
          | {
              product_id: number;
              reference: string;
              barcode: string | null;
              product_name: string;
            }
          | undefined;
        if (!product) continue;
        if (
          !issue(
            ctx,
            "DUPLICATE_PRODUCT_REFERENCE",
            `${g.reference}-${id}`,
            `重复 Reference「${g.reference}」，冲突产品 ID：${g.ids}`,
            {
              productId: product.product_id,
              reference: product.reference,
              barcode: product.barcode,
              productName: product.product_name,
              navigationTarget: productNav(product),
              details: { conflictingIds: g.ids, count: g.cnt },
            },
          )
        ) {
          return;
        }
      }
    }
  },
};

const duplicateBarcode: AuditRule = {
  id: "DUPLICATE_PRODUCT_BARCODE",
  title: AUDIT_RULE_TITLES.DUPLICATE_PRODUCT_BARCODE,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.DUPLICATE_PRODUCT_BARCODE,
  run(ctx) {
    // Matches DB unique index: case-sensitive equality on non-NULL barcode.
    const groups = ctx.db
      .prepare(
        `
        SELECT barcode, GROUP_CONCAT(id) AS ids, COUNT(*) AS cnt
        FROM products
        WHERE barcode IS NOT NULL
        GROUP BY barcode
        HAVING COUNT(*) > 1
        ORDER BY barcode
        `,
      )
      .all() as Array<{ barcode: string; ids: string; cnt: number }>;

    for (const g of groups) {
      for (const id of g.ids.split(",")) {
        const product = ctx.db
          .prepare(
            `SELECT id AS product_id, reference, barcode, name AS product_name
             FROM products WHERE id = ?`,
          )
          .get(Number(id)) as
          | {
              product_id: number;
              reference: string;
              barcode: string | null;
              product_name: string;
            }
          | undefined;
        if (!product) continue;
        if (
          !issue(
            ctx,
            "DUPLICATE_PRODUCT_BARCODE",
            `${g.barcode}-${id}`,
            `重复 Barcode「${g.barcode}」（大小写敏感），冲突产品 ID：${g.ids}`,
            {
              productId: product.product_id,
              reference: product.reference,
              barcode: product.barcode,
              productName: product.product_name,
              navigationTarget: productNav(product),
              details: { conflictingIds: g.ids, count: g.cnt },
            },
          )
        ) {
          return;
        }
      }
    }
  },
};

const duplicateCoords: AuditRule = {
  id: "DUPLICATE_LOCATION_COORDINATES",
  title: AUDIT_RULE_TITLES.DUPLICATE_LOCATION_COORDINATES,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.DUPLICATE_LOCATION_COORDINATES,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " WHERE warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const groups = ctx.db
      .prepare(
        `
        SELECT
          warehouse_id,
          aisle,
          zone,
          level,
          position,
          GROUP_CONCAT(id) AS ids,
          COUNT(*) AS cnt
        FROM locations
        ${whSql}
        GROUP BY warehouse_id, aisle, zone, level, position
        HAVING COUNT(*) > 1
        `,
      )
      .all(...params) as Array<{
      warehouse_id: number;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      ids: string;
      cnt: number;
    }>;

    for (const g of groups) {
      for (const id of g.ids.split(",")) {
        const loc = ctx.db
          .prepare(
            `
            SELECT
              l.id AS location_id,
              l.location_code,
              l.aisle,
              l.zone,
              l.level,
              l.position,
              l.warehouse_id,
              w.code AS warehouse_code,
              w.name AS warehouse_name
            FROM locations l
            INNER JOIN warehouses w ON w.id = l.warehouse_id
            WHERE l.id = ?
            `,
          )
          .get(Number(id)) as
          | {
              location_id: number;
              location_code: string;
              aisle: string;
              zone: number;
              level: number;
              position: number;
              warehouse_id: number;
              warehouse_code: string;
              warehouse_name: string;
            }
          | undefined;
        if (!loc) continue;
        if (
          !issue(
            ctx,
            "DUPLICATE_LOCATION_COORDINATES",
            `${g.warehouse_id}-${g.aisle}-${g.zone}-${g.level}-${g.position}-${id}`,
            `重复坐标 ${g.aisle}/${g.zone}/${g.level}/${g.position}，冲突货位 ID：${g.ids}`,
            {
              warehouseId: loc.warehouse_id,
              warehouseCode: loc.warehouse_code,
              warehouseName: loc.warehouse_name,
              locationId: loc.location_id,
              locationCode: loc.location_code,
              aisle: loc.aisle,
              zone: loc.zone,
              level: loc.level,
              position: loc.position,
              navigationTarget: locationNav(loc),
              details: { conflictingIds: g.ids, count: g.cnt },
            },
          )
        ) {
          return;
        }
      }
    }
  },
};

const duplicateLocationCode: AuditRule = {
  id: "DUPLICATE_LOCATION_CODE",
  title: AUDIT_RULE_TITLES.DUPLICATE_LOCATION_CODE,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.DUPLICATE_LOCATION_CODE,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " WHERE warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const groups = ctx.db
      .prepare(
        `
        SELECT warehouse_id, location_code, GROUP_CONCAT(id) AS ids, COUNT(*) AS cnt
        FROM locations
        ${whSql}
        GROUP BY warehouse_id, location_code
        HAVING COUNT(*) > 1
        `,
      )
      .all(...params) as Array<{
      warehouse_id: number;
      location_code: string;
      ids: string;
      cnt: number;
    }>;

    for (const g of groups) {
      for (const id of g.ids.split(",")) {
        const loc = ctx.db
          .prepare(
            `
            SELECT
              l.id AS location_id,
              l.location_code,
              l.aisle,
              l.zone,
              l.level,
              l.position,
              l.warehouse_id,
              w.code AS warehouse_code,
              w.name AS warehouse_name
            FROM locations l
            INNER JOIN warehouses w ON w.id = l.warehouse_id
            WHERE l.id = ?
            `,
          )
          .get(Number(id)) as
          | {
              location_id: number;
              location_code: string;
              aisle: string;
              zone: number;
              level: number;
              position: number;
              warehouse_id: number;
              warehouse_code: string;
              warehouse_name: string;
            }
          | undefined;
        if (!loc) continue;
        if (
          !issue(
            ctx,
            "DUPLICATE_LOCATION_CODE",
            `${g.warehouse_id}-${g.location_code}-${id}`,
            `重复 location_code「${g.location_code}」，冲突货位 ID：${g.ids}`,
            {
              warehouseId: loc.warehouse_id,
              warehouseCode: loc.warehouse_code,
              warehouseName: loc.warehouse_name,
              locationId: loc.location_id,
              locationCode: loc.location_code,
              aisle: loc.aisle,
              zone: loc.zone,
              level: loc.level,
              position: loc.position,
              navigationTarget: locationNav(loc),
              details: { conflictingIds: g.ids, count: g.cnt },
            },
          )
        ) {
          return;
        }
      }
    }
  },
};

const locationCodeMismatch: AuditRule = {
  id: "LOCATION_CODE_MISMATCH",
  title: AUDIT_RULE_TITLES.LOCATION_CODE_MISMATCH,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.LOCATION_CODE_MISMATCH,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " WHERE l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM locations l
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        ${whSql}
        ORDER BY w.code, l.location_code
        `,
      )
      .all(...params) as Array<{
      location_id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
    }>;

    for (const row of rows) {
      let expected: string;
      try {
        expected = buildLocationCode(
          row.aisle,
          row.zone,
          row.level,
          row.position,
        );
      } catch {
        // Invalid coords are covered by INVALID_LOCATION_COORDINATES.
        continue;
      }
      if (expected === row.location_code) continue;
      if (
        !issue(
          ctx,
          "LOCATION_CODE_MISMATCH",
          String(row.location_id),
          `location_code「${row.location_code}」与坐标计算结果「${expected}」不一致`,
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            locationId: row.location_id,
            locationCode: row.location_code,
            aisle: row.aisle,
            zone: row.zone,
            level: row.level,
            position: row.position,
            navigationTarget: locationNav(row),
            details: { expected },
          },
        )
      ) {
        return;
      }
    }
  },
};

const invalidCoordinates: AuditRule = {
  id: "INVALID_LOCATION_COORDINATES",
  title: AUDIT_RULE_TITLES.INVALID_LOCATION_COORDINATES,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.INVALID_LOCATION_COORDINATES,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " WHERE l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM locations l
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        ${whSql}
        `,
      )
      .all(...params) as Array<{
      location_id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
    }>;

    for (const row of rows) {
      const problems: string[] = [];
      try {
        normalizeAisle(row.aisle);
      } catch (e) {
        problems.push(
          e instanceof ValidationError ? e.message : "aisle 非法",
        );
      }
      for (const [name, value] of [
        ["zone", row.zone],
        ["level", row.level],
        ["position", row.position],
      ] as const) {
        try {
          validatePositiveInt(name, value);
        } catch (e) {
          problems.push(
            e instanceof ValidationError ? e.message : `${name} 非法`,
          );
        }
      }
      if (problems.length === 0) continue;
      if (
        !issue(
          ctx,
          "INVALID_LOCATION_COORDINATES",
          String(row.location_id),
          problems.join("；"),
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            locationId: row.location_id,
            locationCode: row.location_code,
            aisle: row.aisle,
            zone: row.zone,
            level: row.level,
            position: row.position,
            navigationTarget: locationNav(row),
          },
        )
      ) {
        return;
      }
    }
  },
};

const invalidStatus: AuditRule = {
  id: "INVALID_LOCATION_STATUS",
  title: AUDIT_RULE_TITLES.INVALID_LOCATION_STATUS,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.INVALID_LOCATION_STATUS,
  run(ctx) {
    const allowed = [...ALLOWED_LOCATION_STATUSES];
    const placeholders = allowed.map(() => "?").join(", ");
    const params: Array<string | number> = [...allowed];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.status,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM locations l
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE l.status NOT IN (${placeholders})
        ${whSql}
        `,
      )
      .all(...params) as Array<{
      location_id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      status: string;
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "INVALID_LOCATION_STATUS",
          String(row.location_id),
          `非法货位状态「${row.status}」，允许值：${allowed.join(", ")}`,
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            locationId: row.location_id,
            locationCode: row.location_code,
            aisle: row.aisle,
            zone: row.zone,
            level: row.level,
            position: row.position,
            navigationTarget: locationNav(row),
            details: { status: row.status },
          },
        )
      ) {
        return;
      }
    }
  },
};

const inactiveWithStock: AuditRule = {
  id: "INACTIVE_LOCATION_WITH_STOCK",
  title: AUDIT_RULE_TITLES.INACTIVE_LOCATION_WITH_STOCK,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.INACTIVE_LOCATION_WITH_STOCK,
  run(ctx) {
    const blocked = [...STOCK_BLOCKING_LOCATION_STATUSES];
    const placeholders = blocked.map(() => "?").join(", ");
    const params: Array<string | number> = [...blocked];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT
          l.id AS location_id,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.status,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name,
          COALESCE(SUM(pl.quantity), 0) AS total_qty
        FROM locations l
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        INNER JOIN product_locations pl ON pl.location_id = l.id
        WHERE l.status IN (${placeholders})
        ${whSql}
        GROUP BY
          l.id, l.location_code, l.aisle, l.zone, l.level, l.position,
          l.status, l.warehouse_id, w.code, w.name
        HAVING COALESCE(SUM(pl.quantity), 0) > 0
        ORDER BY w.code, l.location_code
        `,
      )
      .all(...params) as Array<{
      location_id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      status: string;
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
      total_qty: number;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "INACTIVE_LOCATION_WITH_STOCK",
          String(row.location_id),
          `货位状态「${row.status}」但仍有库存 ${row.total_qty}`,
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            locationId: row.location_id,
            locationCode: row.location_code,
            aisle: row.aisle,
            zone: row.zone,
            level: row.level,
            position: row.position,
            quantity: Number(row.total_qty),
            navigationTarget: locationNav(row),
            details: { status: row.status },
          },
        )
      ) {
        return;
      }
    }
  },
};

const nonNormalizedBatch: AuditRule = {
  id: "NON_NORMALIZED_BATCH_NO",
  title: AUDIT_RULE_TITLES.NON_NORMALIZED_BATCH_NO,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.NON_NORMALIZED_BATCH_NO,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    // Catch empty string and whitespace-padded values (NULL is fine).
    const rows = ctx.db
      .prepare(
        `
        SELECT
          pl.id AS pl_id,
          pl.batch_no,
          pl.quantity,
          p.id AS product_id,
          p.reference,
          p.barcode,
          p.name AS product_name,
          l.id AS location_id,
          l.location_code,
          l.aisle,
          l.zone,
          l.level,
          l.position,
          l.warehouse_id,
          w.code AS warehouse_code,
          w.name AS warehouse_name
        FROM product_locations pl
        INNER JOIN products p ON p.id = pl.product_id
        INNER JOIN locations l ON l.id = pl.location_id
        INNER JOIN warehouses w ON w.id = l.warehouse_id
        WHERE pl.batch_no IS NOT NULL
          AND (
            pl.batch_no = ''
            OR pl.batch_no != TRIM(pl.batch_no)
            OR TRIM(pl.batch_no) = ''
          )
        ${whSql}
        `,
      )
      .all(...params) as Array<{
      pl_id: number;
      batch_no: string;
      quantity: number;
      product_id: number;
      reference: string;
      barcode: string | null;
      product_name: string;
      location_id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
    }>;

    for (const row of rows) {
      const normalized = normalizeBatchNo(row.batch_no);
      if (
        !issue(
          ctx,
          "NON_NORMALIZED_BATCH_NO",
          String(row.pl_id),
          `批次号未规范化：存储值存在空格或空字符串（规范化后：${normalized === null ? "NULL" : normalized}）`,
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            productId: row.product_id,
            reference: row.reference,
            barcode: row.barcode,
            productName: row.product_name,
            locationId: row.location_id,
            locationCode: row.location_code,
            aisle: row.aisle,
            zone: row.zone,
            level: row.level,
            position: row.position,
            quantity: row.quantity,
            batchNo: row.batch_no,
            navigationTarget: locationNav(row),
          },
        )
      ) {
        return;
      }
    }
  },
};

const nonNormalizedReference: AuditRule = {
  id: "NON_NORMALIZED_REFERENCE",
  title: AUDIT_RULE_TITLES.NON_NORMALIZED_REFERENCE,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.NON_NORMALIZED_REFERENCE,
  run(ctx) {
    const rows = ctx.db
      .prepare(
        `
        SELECT id AS product_id, reference, barcode, name AS product_name
        FROM products
        WHERE reference = ''
           OR reference != TRIM(reference)
           OR TRIM(reference) = ''
        ORDER BY id
        `,
      )
      .all() as Array<{
      product_id: number;
      reference: string;
      barcode: string | null;
      product_name: string;
    }>;

    for (const row of rows) {
      let hint = "Reference 存在前后空格或空白";
      try {
        normalizeProductReference(row.reference);
      } catch (e) {
        hint = e instanceof ValidationError ? e.message : hint;
      }
      if (
        !issue(
          ctx,
          "NON_NORMALIZED_REFERENCE",
          String(row.product_id),
          hint,
          {
            productId: row.product_id,
            reference: row.reference,
            barcode: row.barcode,
            productName: row.product_name,
            navigationTarget: {
              type: "product",
              productId: row.product_id,
              reference: row.reference.trim() || row.reference,
            },
          },
        )
      ) {
        return;
      }
    }
  },
};

const nonNormalizedBarcode: AuditRule = {
  id: "NON_NORMALIZED_BARCODE",
  title: AUDIT_RULE_TITLES.NON_NORMALIZED_BARCODE,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.NON_NORMALIZED_BARCODE,
  run(ctx) {
    // NULL is legal; empty / whitespace-only / padded strings are not.
    const rows = ctx.db
      .prepare(
        `
        SELECT id AS product_id, reference, barcode, name AS product_name
        FROM products
        WHERE barcode IS NOT NULL
          AND (
            barcode = ''
            OR barcode != TRIM(barcode)
            OR TRIM(barcode) = ''
          )
        ORDER BY id
        `,
      )
      .all() as Array<{
      product_id: number;
      reference: string;
      barcode: string;
      product_name: string;
    }>;

    for (const row of rows) {
      const normalized = normalizeBarcode(row.barcode);
      if (
        !issue(
          ctx,
          "NON_NORMALIZED_BARCODE",
          String(row.product_id),
          `Barcode 未规范化（应规范化为：${normalized === null ? "NULL" : normalized}）`,
          {
            productId: row.product_id,
            reference: row.reference,
            barcode: row.barcode,
            productName: row.product_name,
            navigationTarget: productNav(row),
          },
        )
      ) {
        return;
      }
    }
  },
};

const duplicateProductLocationBatch: AuditRule = {
  id: "DUPLICATE_PRODUCT_LOCATION_BATCH",
  title: AUDIT_RULE_TITLES.DUPLICATE_PRODUCT_LOCATION_BATCH,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.DUPLICATE_PRODUCT_LOCATION_BATCH,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND l.warehouse_id = ?";
      params.push(ctx.warehouseId);
    }
    // Same uniqueness key as Stage 2: (product_id, location_id, ifnull(batch_no,'')).
    // Also treat trim-equivalent batches as duplicates when raw values differ.
    const rows = ctx.db
      .prepare(
        `
        SELECT
          pl.product_id,
          pl.location_id,
          ifnull(pl.batch_no, '') AS batch_key,
          GROUP_CONCAT(pl.id) AS ids,
          COUNT(*) AS cnt
        FROM product_locations pl
        INNER JOIN locations l ON l.id = pl.location_id
        WHERE 1 = 1
        ${whSql}
        GROUP BY pl.product_id, pl.location_id, ifnull(pl.batch_no, '')
        HAVING COUNT(*) > 1
        `,
      )
      .all(...params) as Array<{
      product_id: number;
      location_id: number;
      batch_key: string;
      ids: string;
      cnt: number;
    }>;

    for (const g of rows) {
      for (const id of g.ids.split(",")) {
        const row = ctx.db
          .prepare(
            `
            SELECT
              pl.id AS pl_id,
              pl.quantity,
              pl.batch_no,
              p.id AS product_id,
              p.reference,
              p.barcode,
              p.name AS product_name,
              l.id AS location_id,
              l.location_code,
              l.aisle,
              l.zone,
              l.level,
              l.position,
              l.warehouse_id,
              w.code AS warehouse_code,
              w.name AS warehouse_name
            FROM product_locations pl
            INNER JOIN products p ON p.id = pl.product_id
            INNER JOIN locations l ON l.id = pl.location_id
            INNER JOIN warehouses w ON w.id = l.warehouse_id
            WHERE pl.id = ?
            `,
          )
          .get(Number(id)) as
          | {
              pl_id: number;
              quantity: number;
              batch_no: string | null;
              product_id: number;
              reference: string;
              barcode: string | null;
              product_name: string;
              location_id: number;
              location_code: string;
              aisle: string;
              zone: number;
              level: number;
              position: number;
              warehouse_id: number;
              warehouse_code: string;
              warehouse_name: string;
            }
          | undefined;
        if (!row) continue;
        if (
          !issue(
            ctx,
            "DUPLICATE_PRODUCT_LOCATION_BATCH",
            String(row.pl_id),
            `重复产品货位批次组合，冲突行 ID：${g.ids}`,
            {
              warehouseId: row.warehouse_id,
              warehouseCode: row.warehouse_code,
              warehouseName: row.warehouse_name,
              productId: row.product_id,
              reference: row.reference,
              barcode: row.barcode,
              productName: row.product_name,
              locationId: row.location_id,
              locationCode: row.location_code,
              aisle: row.aisle,
              zone: row.zone,
              level: row.level,
              position: row.position,
              quantity: row.quantity,
              batchNo: row.batch_no,
              navigationTarget: locationNav(row),
              details: { conflictingIds: g.ids, count: g.cnt },
            },
          )
        ) {
          return;
        }
      }
    }
  },
};

const warehouseWithoutLocations: AuditRule = {
  id: "WAREHOUSE_WITHOUT_LOCATIONS",
  title: AUDIT_RULE_TITLES.WAREHOUSE_WITHOUT_LOCATIONS,
  defaultSeverity: AUDIT_RULE_DEFAULT_SEVERITY.WAREHOUSE_WITHOUT_LOCATIONS,
  run(ctx) {
    const params: number[] = [];
    let whSql = "";
    if (ctx.warehouseId !== null) {
      whSql = " AND w.id = ?";
      params.push(ctx.warehouseId);
    }
    const rows = ctx.db
      .prepare(
        `
        SELECT w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name
        FROM warehouses w
        LEFT JOIN locations l ON l.warehouse_id = w.id
        WHERE l.id IS NULL
        ${whSql}
        ORDER BY w.code COLLATE NOCASE
        `,
      )
      .all(...params) as Array<{
      warehouse_id: number;
      warehouse_code: string;
      warehouse_name: string;
    }>;

    for (const row of rows) {
      if (
        !issue(
          ctx,
          "WAREHOUSE_WITHOUT_LOCATIONS",
          String(row.warehouse_id),
          `仓库「${row.warehouse_code}」没有任何货位`,
          {
            warehouseId: row.warehouse_id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            navigationTarget: { type: "none" },
          },
        )
      ) {
        return;
      }
    }
  },
};

export const AUDIT_RULES: AuditRule[] = [
  productWithoutLocation,
  zeroQuantity,
  negativeQuantity,
  orphanProduct,
  orphanLocation,
  duplicateReference,
  duplicateBarcode,
  duplicateCoords,
  duplicateLocationCode,
  locationCodeMismatch,
  invalidCoordinates,
  invalidStatus,
  inactiveWithStock,
  nonNormalizedBatch,
  nonNormalizedReference,
  nonNormalizedBarcode,
  duplicateProductLocationBatch,
  warehouseWithoutLocations,
];

export const AUDIT_RULE_BY_ID: ReadonlyMap<AuditRuleId, AuditRule> = new Map(
  AUDIT_RULES.map((rule) => [rule.id, rule]),
);
