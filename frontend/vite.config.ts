import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Limit dependency scanning to the app entry, which also keeps dev startup inside this workspace.
  optimizeDeps: { entries: ["src/main.tsx"] },
  server: {
    proxy: {
      "/auth": "http://localhost:3000",
      "/me": "http://localhost:3000",
      "/medicines": "http://localhost:3000",
      "/caregiver": "http://localhost:3000",
      "/caregiver-invites": "http://localhost:3000",
      "/caregiver-links": "http://localhost:3000",
      "/telegram": "http://localhost:3000",
      "/doses": "http://localhost:3000",
    },
  },
});
