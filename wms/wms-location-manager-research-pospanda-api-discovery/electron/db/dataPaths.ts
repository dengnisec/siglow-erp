import fs from "node:fs";
import path from "node:path";
import { resolveDatabasePath } from "./lifecycle.js";

/** Directory for WMS user data (database parent in production). */
export function resolveWmsDataRoot(): string {
  if (process.env.WMS_DATA_DIR) {
    const dir = path.resolve(process.env.WMS_DATA_DIR);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const dbPath = resolveDatabasePath();
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Internal copy storage for warehouse map background images. */
export function resolveMapBackgroundsDir(): string {
  const dir = path.join(resolveWmsDataRoot(), "warehouse-map-backgrounds");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
