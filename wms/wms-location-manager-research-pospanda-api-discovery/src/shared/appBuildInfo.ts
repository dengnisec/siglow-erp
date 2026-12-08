/** Shape returned by wms:app:get-build-info — used by the Settings → About panel. */
export interface AppBuildInfo {
  appVersion: string;
  productName: string;
  gitCommit: string;
  builtAt: string;
  electronVersion: string | null;
  chromeVersion: string | null;
  nodeVersion: string | null;
  schemaMigrations: string[];
}
