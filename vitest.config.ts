import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";
import { basename } from "node:path";
import { fileURLToPath, URL } from "node:url";
export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  plugins: [solid()],
  resolve: {
    dedupe: ["solid-js"],
    conditions: ["development", "browser"],
    alias: {
      "solid-js/web": fileURLToPath(
        new URL("./node_modules/solid-js/web/dist/dev.js", import.meta.url),
      ),
      "solid-js/store": fileURLToPath(
        new URL("./node_modules/solid-js/store/dist/dev.js", import.meta.url),
      ),
      "solid-js": fileURLToPath(
        new URL("./node_modules/solid-js/dist/dev.js", import.meta.url),
      ),
      "@solidjs/testing-library": fileURLToPath(
        new URL(
          "./node_modules/@solidjs/testing-library/dist/index.js",
          import.meta.url,
        ),
      ),

      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@omniwright/core": fileURLToPath(new URL("./", import.meta.url)),
      "@omniwright/code": fileURLToPath(
        new URL("../Omniwright-Code/", import.meta.url),
      ),
      "@omniwright/uiux": fileURLToPath(
        new URL("../Omniwright-UIUX/", import.meta.url),
      ),
      "@omniwright/image": fileURLToPath(
        new URL("../Omniwright-Image/", import.meta.url),
      ),
      "@omniwright/video": fileURLToPath(
        new URL("../Omniwright-Video/", import.meta.url),
      ),
    },
  },
  test: {
    // Keep one isolated worker active while the Windows pool drains between batches.
    ...(process.env.GITHUB_ACTIONS === "true" &&
    process.env.BUILD_TARGET === "windows-x64"
      ? { pool: "threads" as const, maxWorkers: 1, isolate: true }
      : {}),
    environment: "jsdom",
    server: { deps: { inline: ["solid-js", "@solidjs/testing-library"] } },
    include: [
      basename(import.meta.dirname) + "/tests/**/*.test.{ts,tsx}",
      "Omniwright-Code/tests/**/*.test.{ts,tsx}",
      "Omniwright-UIUX/tests/**/*.test.{ts,tsx}",
      "Omniwright-Image/tests/**/*.test.{ts,tsx}",
      "Omniwright-Video/tests/**/*.test.{ts,tsx}",
    ],
    setupFiles: [fileURLToPath(new URL("./tests/setup.ts", import.meta.url))],
    restoreMocks: true,
  },
});
