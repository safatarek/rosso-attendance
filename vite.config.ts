import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/web",
  build: { outDir: "../../dist", emptyOutDir: true, target: "es2022" },
  server: { port: 5173, strictPort: true, proxy: { "/api": "http://localhost:8787" } },
  plugins: [react()],
});
