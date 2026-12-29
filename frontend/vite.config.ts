import { defineConfig } from "vite";

const backend = process.env.PINETWIN_API || "http://127.0.0.1:8000";

export default defineConfig({
  server: { host: true, proxy: { "/api": backend, "/storage": backend } },
});
