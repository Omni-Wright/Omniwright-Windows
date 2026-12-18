import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { fileURLToPath, URL } from "node:url";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { relative, resolve, sep } from "node:path";
const publicRoot = fileURLToPath(new URL("./public", import.meta.url));
const product = process.env.CI_PRODUCT;
const editorCheck = process.env.OMNIWRIGHT_CI_CHROMIUM === "1";
const fixture = "scripts/design-studio-fixture.tsx";
const editorRoots: Record<string, string> = {
  "design-engine": "uiux",
  "graphics-engines": "image",
  "video-engine": "video",
};
const engines = Object.keys(
  JSON.parse(
    readFileSync(
      new URL(
        "./../Omniwright-Image/engines/graphics-engines/engines.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
export default defineConfig(({ command }) => ({
  plugins: [
    solid(),
    // All four sequential browser checks load the same fixture on different ports.
    editorCheck && {
      name: "shared-editor-check-cache",
      apply: "serve",
      config: () => ({
        cacheDir: "node_modules/.vite-editor-ci",
        server: { forwardConsole: false },
      }),
    },
    {
      name: "supported-public-engines",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const path = new URL(request.url ?? "/", "http://localhost").pathname;
          const engine = path.match(/^\/graphics-engines\/([^/]+)/)?.[1];
          if (engine && !engines.includes(engine)) {
            response.statusCode = 404;
            response.end();
            return;
          }
          next();
        });
      },
      writeBundle(output) {
        const pdfRoot = fileURLToPath(
          new URL("./node_modules/pdfjs-dist/", import.meta.url),
        );
        for (const part of ["standard_fonts", "cmaps", "LICENSE"]) {
          cpSync(resolve(pdfRoot, part), resolve(output.dir!, "pdf", part), {
            recursive: true,
          });
        }
        // Old generated editors must not return through Vite's public-directory copy.
        cpSync(publicRoot, resolve(output.dir!), {
          recursive: true,
          filter(source) {
            const parts = relative(publicRoot, source).split(sep);
            if (
              product &&
              product !== "all" &&
              editorRoots[parts[0]] &&
              editorRoots[parts[0]] !== product
            )
              return false;
            if (
              parts[0] === "graphics-engines" &&
              parts[2] === "editor_bg.wasm"
            )
              return false;
            return (
              parts[0] !== "graphics-engines" ||
              parts.length === 1 ||
              engines.includes(parts[1])
            );
          },
        });
        if (product && product !== "image") return;
        for (const engine of engines) {
          const dir = resolve(output.dir!, "graphics-engines", engine);
          const manifest = resolve(dir, "manifest.json");
          const wasm = readFileSync(
            resolve(publicRoot, "graphics-engines", engine, "editor_bg.wasm"),
          );
          // Transfer compressed bytes through WebView2 instead of copying the entire editor over IPC.
          writeFileSync(resolve(dir, "editor_bg.wasm.gz"), gzipSync(wasm));
          writeFileSync(
            manifest,
            JSON.stringify({
              ...JSON.parse(readFileSync(manifest, "utf8")),
              wasmSha256: createHash("sha256").update(wasm).digest("hex"),
              gzipOriginalSize: wasm.byteLength,
            }),
          );
        }
      },
    },
  ],
  build: { copyPublicDir: false, manifest: true },
  optimizeDeps: { entries: [editorCheck ? fixture : "index.html"] },
  resolve: {
    dedupe: ["solid-js"],
    alias: [
      {
        find: /^solid\-js\/web$/,
        replacement: fileURLToPath(
          new URL(
            command === "build"
              ? "./node_modules/solid-js/web/dist/web.js"
              : "./node_modules/solid-js/web/dist/dev.js",
            import.meta.url,
          ),
        ),
      },
      {
        find: /^solid\-js\/store$/,
        replacement: fileURLToPath(
          new URL(
            command === "build"
              ? "./node_modules/solid-js/store/dist/store.js"
              : "./node_modules/solid-js/store/dist/dev.js",
            import.meta.url,
          ),
        ),
      },
      {
        find: /^solid\-js$/,
        replacement: fileURLToPath(
          new URL(
            command === "build"
              ? "./node_modules/solid-js/dist/solid.js"
              : "./node_modules/solid-js/dist/dev.js",
            import.meta.url,
          ),
        ),
      },
      {
        find: "@omniwright/core",
        replacement: fileURLToPath(new URL("./", import.meta.url)),
      },
      {
        find: "@omniwright/code",
        replacement: fileURLToPath(
          new URL("../Omniwright-Code/", import.meta.url),
        ),
      },
      {
        find: "@omniwright/uiux",
        replacement: fileURLToPath(
          new URL("../Omniwright-UIUX/", import.meta.url),
        ),
      },
      {
        find: "@omniwright/image",
        replacement: fileURLToPath(
          new URL("../Omniwright-Image/", import.meta.url),
        ),
      },
      {
        find: "@omniwright/video",
        replacement: fileURLToPath(
          new URL("../Omniwright-Video/", import.meta.url),
        ),
      },
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
    ],
  },
  server: {
    fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    warmup: editorCheck ? { clientFiles: [fixture] } : undefined,
    watch: editorCheck
      ? null
      : {
          ignored: [
            "**/src-tauri/**",
            "**/.tools/**",
            "**/graphify-out/**",
            "**/vendor/**",
            "**/artifacts/**",
            "**/dist/**",
          ],
        },
  },
  clearScreen: false,
}));
