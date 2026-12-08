import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Relative base so packaged Electron can load assets via file://
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
});
