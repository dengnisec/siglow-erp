/**
 * 更新清单地址由主进程决定（electron/updateConfig.cjs / APP_UPDATE_MANIFEST_URL）。
 * 页面不能覆盖下载地址。
 */

/** 安装包分享外链，供 release/version.json 的 downloadUrl 使用 */
export const APP_UPDATE_INSTALLER_SHARE_URL =
  'https://www.jianguoyun.com/p/DejMkhwQnqHPDRjFiKwGIAA'
