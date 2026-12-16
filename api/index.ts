import { handle } from "@hono/node-server/vercel";
import { inject } from "@vercel/analytics";
import { createRuntimeApp } from "../src/runtime.js";

// Initialize Vercel Web Analytics
inject();

const { app } = createRuntimeApp();

export default handle(app);
