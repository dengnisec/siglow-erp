/**
 * Electron on Windows often swallows mouse input after a native confirm/prompt
 * or after unmounting a `position:fixed` overlay, until the window is blurred
 * and focused again (e.g. minimize then restore).
 */
export function restoreWindowInteraction(): void {
  try {
    window.focus();
  } catch {
    /* ignore */
  }
  requestAnimationFrame(() => {
    try {
      window.focus();
      document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    } catch {
      /* ignore */
    }
  });
}

export function installNativeDialogFocusFix(): void {
  const w = window as Window & { __wmsNativeDialogFocusFix?: boolean };
  if (w.__wmsNativeDialogFocusFix) return;
  w.__wmsNativeDialogFocusFix = true;

  const confirm = window.confirm.bind(window);
  window.confirm = (message?: string) => {
    const ok = confirm(message ?? "");
    restoreWindowInteraction();
    return ok;
  };

  const prompt = window.prompt.bind(window);
  window.prompt = (message?: string, defaultValue?: string) => {
    const value = prompt(message ?? "", defaultValue);
    restoreWindowInteraction();
    return value;
  };
}
