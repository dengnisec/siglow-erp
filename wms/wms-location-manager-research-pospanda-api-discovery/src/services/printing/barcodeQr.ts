import { createRequire } from "node:module";
import { ValidationError } from "../../db/validation.js";

const require = createRequire(import.meta.url);
const JsBarcode = require("jsbarcode") as (
  el: unknown,
  data: string,
  opts?: Record<string, unknown>,
) => void;
const QRCode = require("qrcode") as {
  toString: (
    text: string,
    opts?: Record<string, unknown>,
  ) => Promise<string>;
};

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Minimal SVG DOM host for JsBarcode — avoids shipping jsdom in Electron.
 * Supports only the APIs used by jsbarcode's SVG renderer.
 */
class MiniSvgNode {
  readonly nodeName: string;
  readonly attributes = new Map<string, string>();
  readonly children: MiniSvgNode[] = [];
  textContent = "";
  parent: MiniSvgNode | null = null;

  constructor(nodeName: string) {
    this.nodeName = nodeName;
  }

  get firstChild(): MiniSvgNode | null {
    return this.children[0] ?? null;
  }

  setAttribute(name: string, value: string | number): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  appendChild(child: MiniSvgNode): MiniSvgNode {
    if (child.parent) {
      child.parent.removeChild(child);
    }
    child.parent = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MiniSvgNode): MiniSvgNode {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parent = null;
    }
    return child;
  }

  get outerHTML(): string {
    if (this.nodeName === "#text") {
      return escapeXml(this.textContent);
    }
    const attrs = [...this.attributes.entries()]
      .map(([k, v]) => `${k}="${escapeXml(v)}"`)
      .join(" ");
    const open = attrs ? `<${this.nodeName} ${attrs}>` : `<${this.nodeName}>`;
    if (this.children.length === 0 && !this.textContent) {
      return attrs ? `<${this.nodeName} ${attrs}/>` : `<${this.nodeName}/>`;
    }
    const body =
      this.children.map((c) => c.outerHTML).join("") +
      escapeXml(this.textContent);
    return `${open}${body}</${this.nodeName}>`;
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function createBarcodeSvgHost(): {
  svg: MiniSvgNode;
  document: {
    createElementNS: (ns: string, tag: string) => MiniSvgNode;
    createTextNode: (text: string) => MiniSvgNode;
  };
} {
  const svg = new MiniSvgNode("svg");
  svg.setAttribute("id", "barcode");
  const document = {
    createElementNS(_ns: string, tag: string): MiniSvgNode {
      return new MiniSvgNode(tag);
    },
    createTextNode(text: string): MiniSvgNode {
      const node = new MiniSvgNode("#text");
      node.textContent = text;
      return node;
    },
  };
  return { svg, document };
}

/**
 * Offline Code128 SVG via JsBarcode + minimal SVG host (no jsdom).
 */
export function generateCode128Svg(
  value: string,
  options?: { height?: number; displayValue?: boolean },
): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError("Code128 value must be a non-empty string");
  }
  try {
    const { svg, document } = createBarcodeSvgHost();
    JsBarcode(svg, value, {
      format: "CODE128",
      width: 1.4,
      height: options?.height ?? 36,
      // Label templates already print barcode text separately; HRI wastes height.
      displayValue: options?.displayValue ?? false,
      fontSize: 11,
      margin: 0,
      xmlDocument: document,
    });
    // Ensure xmlns for standalone SVG snippets.
    if (!svg.attributes.has("xmlns")) {
      svg.setAttribute("xmlns", SVG_NS);
    }
    return svg.outerHTML;
  } catch (error) {
    throw new ValidationError(
      `Code128 生成失败：${error instanceof Error ? error.message : value}`,
    );
  }
}

/** EAN-13 with valid check digit (digits only). */
export function isValidEan13(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const d = Number(value[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(value[12]);
}

/**
 * Prefer EAN-13 when checksum is valid; otherwise Code128.
 * Empty input throws — callers must supply barcode or reference fallback.
 */
export function generateProductBarcodeSvg(
  value: string,
  options?: { height?: number; displayValue?: boolean },
): { svg: string; format: "EAN13" | "CODE128" } {
  const trimmed = value.trim();
  if (trimmed === "") {
    throw new ValidationError("BARCODE_EMPTY");
  }
  if (isValidEan13(trimmed)) {
    try {
      const { svg, document } = createBarcodeSvgHost();
      JsBarcode(svg, trimmed, {
        format: "EAN13",
        width: 1.4,
        height: options?.height ?? 36,
        displayValue: options?.displayValue ?? false,
        fontSize: 11,
        margin: 0,
        xmlDocument: document,
      });
      if (!svg.attributes.has("xmlns")) {
        svg.setAttribute("xmlns", SVG_NS);
      }
      return { svg: svg.outerHTML, format: "EAN13" };
    } catch (error) {
      throw new ValidationError(
        `EAN-13 生成失败：${error instanceof Error ? error.message : trimmed}`,
      );
    }
  }
  return {
    svg: generateCode128Svg(trimmed, options),
    format: "CODE128",
  };
}

/** Stable QR payload for product-location labels (locate only). */
export function buildProductLocationQrPayload(
  reference: string,
  locationCode: string,
  batchNo: string | null,
): string {
  const batch = batchNo ?? "";
  return `WMS|PRODUCT=${reference}|LOCATION=${locationCode}|BATCH=${batch}`;
}

export async function generateProductLocationQrSvg(
  reference: string,
  locationCode: string,
  batchNo: string | null,
): Promise<string> {
  const payload = buildProductLocationQrPayload(
    reference,
    locationCode,
    batchNo,
  );
  try {
    return await QRCode.toString(payload, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 2,
      width: 128,
    });
  } catch (error) {
    throw new ValidationError(
      `QR 生成失败：${error instanceof Error ? error.message : payload}`,
    );
  }
}

/** Offline QR SVG. Content is location_code only (location labels). */
export async function generateLocationQrSvg(
  locationCode: string,
): Promise<string> {
  if (typeof locationCode !== "string" || locationCode.trim() === "") {
    throw new ValidationError("QR location_code must be a non-empty string");
  }
  try {
    return await QRCode.toString(locationCode, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 2,
      width: 128,
    });
  } catch (error) {
    throw new ValidationError(
      `QR 生成失败：${error instanceof Error ? error.message : locationCode}`,
    );
  }
}
