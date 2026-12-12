import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

export default defineConfig({
  base: "/probe/",
  plugins: [react()],
  build: {
    outDir: "dist/probe",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/probe/api": "http://127.0.0.1:8787",
      "/quota/quota-widget.json": "http://127.0.0.1:8787",
    },
  },
});
