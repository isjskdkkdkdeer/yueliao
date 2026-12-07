import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/actions": "http://localhost:3001",
    },
  },
  build: {
    outDir: "dist",
    manifest: true,
  },
});
