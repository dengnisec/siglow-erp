import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthProvider } from "./auth/AuthContext.js";
import { I18nProvider } from "./i18n/index.js";
import { installNativeDialogFocusFix } from "./ui/restoreWindowInteraction.js";
import "./index.css";

installNativeDialogFocusFix();

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element #root not found");
}

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <AuthProvider>
        <App />
      </AuthProvider>
    </I18nProvider>
  </StrictMode>,
);
