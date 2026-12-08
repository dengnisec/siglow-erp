/**
 * Native application menu (Windows/Linux title-bar menus).
 * Labels follow Main runtime language (synced from Renderer via IPC).
 */
import { Menu, dialog, app, type MenuItemConstructorOptions } from "electron";
import { nativeT } from "./nativeUiText.js";

export function setupApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: nativeT("appMenu.file"),
      submenu: [{ role: "quit", label: nativeT("appMenu.exit") }],
    },
    {
      label: nativeT("appMenu.edit"),
      submenu: [
        { role: "undo", label: nativeT("appMenu.undo") },
        { role: "redo", label: nativeT("appMenu.redo") },
        { type: "separator" },
        { role: "cut", label: nativeT("appMenu.cut") },
        { role: "copy", label: nativeT("appMenu.copy") },
        { role: "paste", label: nativeT("appMenu.paste") },
        { role: "selectAll", label: nativeT("appMenu.selectAll") },
      ],
    },
    {
      label: nativeT("appMenu.view"),
      submenu: [
        { role: "reload", label: nativeT("appMenu.reload") },
        { role: "forceReload", label: nativeT("appMenu.forceReload") },
        { role: "toggleDevTools", label: nativeT("appMenu.devTools") },
        { type: "separator" },
        { role: "resetZoom", label: nativeT("appMenu.actualSize") },
        { role: "zoomIn", label: nativeT("appMenu.zoomIn") },
        { role: "zoomOut", label: nativeT("appMenu.zoomOut") },
        { type: "separator" },
        { role: "togglefullscreen", label: nativeT("appMenu.toggleFullscreen") },
      ],
    },
    {
      label: nativeT("appMenu.window"),
      submenu: [
        { role: "minimize", label: nativeT("appMenu.minimize") },
        { role: "close", label: nativeT("appMenu.close") },
      ],
    },
    {
      label: nativeT("appMenu.help"),
      submenu: [
        {
          label: nativeT("appMenu.about"),
          click: async () => {
            await dialog.showMessageBox({
              type: "info",
              title: nativeT("appMenu.aboutTitle"),
              message: "SIGLOW WMS",
              detail: nativeT("appMenu.aboutVersion", {
                version: app.getVersion(),
              }),
            });
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
