import { defineConfig, loadEnv } from "vite";
import { coachMiddleware } from "./server/coach.js";

// The dev server also answers POST /api/coach (the AI vocal coach on the results screen),
// reading the HUIT key from .env on the server side so it never reaches the browser.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const coach = {
    name: "karaoke-coach",
    configureServer(server) {
      server.middlewares.use(coachMiddleware(env));
    },
    configurePreviewServer(server) {
      server.middlewares.use(coachMiddleware(env));
    },
  };
  return { plugins: [coach] };
});
