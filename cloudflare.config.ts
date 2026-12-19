import { defineConfig, bindings } from "cf/config";

export default defineConfig({
  worker: {
    name: "calib-mcp-server",
    compatibilityDate: "2026-12-19",
    entrypoint: "./src/index.ts",
    // Configure real registered subdomain right before production deploy:
    // domains: ["mcp.calibmcp.com"],
    env: {
      // Created via: .\node_modules\.bin\cf.cmd kv namespaces create --title "calib-mcp-leads"
      LEADS_KV: bindings.kv({ id: "84255e9fbd314cdc86f124299b79b122" })
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true
      }
    }
  }
});
