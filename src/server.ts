import "dotenv/config";
import { serve } from "@hono/node-server";
import { createRuntimeApp } from "./runtime.js";

const { app, config } = createRuntimeApp();

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.info(
    JSON.stringify({
      level: "info",
      message: "waink_api_listening",
      port: info.port,
      corsOriginCount: config.corsOrigins.length,
    }),
  );
});
