import { handle } from "@hono/node-server/vercel";
import { createRuntimeApp } from "../src/runtime.js";

const { app } = createRuntimeApp();

export default handle(app);
