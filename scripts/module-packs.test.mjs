import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseFiles, safePath, externalStyles } from "./module-packs.mjs";
test("trusted editor pages keep styles external under the native CSP nonce policy", () => {
  const css = "html,body{height:100%;margin:0}canvas{width:100%}";
  const input = `<html><head><style>${css}</style></head><body><script type="module" src="./boot.js"></script></body></html>`;
  const result = externalStyles(input);
  assert.equal(result.styles.length, 1);
  assert.equal(result.styles[0].css, css);
  assert.match(
    result.html,
    /<link rel="stylesheet" href="\.\/omniwright-style-[a-f0-9]{16}\.css">/,
  );
  assert(!result.html.includes("<style>"));
  assert(result.html.includes('src="./boot.js"'));
  assert.deepEqual(externalStyles(result.html).styles, []);
  assert.throws(
    () => externalStyles('<style media="screen">body{}</style>'),
    /attributes/,
  );
  assert.throws(
    () => externalStyles("<script>unsafeInline()</script>"),
    /external/,
  );
});
test("packs only lazy Code assets and separates editor engines from shared harness assets", () => {
  const manifest = {
    "index.html": {
      isEntry: true,
      file: "assets/host.js",
      imports: ["shared"],
    },
    shared: { file: "assets/shared.js" },
    "../Omniwright-Code/src/ui/task-workspace.tsx": {
      file: "assets/code.js",
      imports: ["shared"],
      css: ["assets/code.css"],
    },
  };
  const files = [
    "assets/host.js",
    "assets/shared.js",
    "assets/code.js",
    "assets/code.css",
    "design-engine/studio.wasm",
    "graphics-engines/images/editor.wasm",
    "video-engine/editor.wasm",
  ];
  assert.deepEqual(chooseFiles(manifest, files).code, [
    "assets/code.css",
    "assets/code.js",
  ]);
  manifest["index.html"].imports.push(
    "../Omniwright-Code/src/ui/task-workspace.tsx",
  );
  assert.throws(() => chooseFiles(manifest, files), /lazy/);
  for (const path of [
    "../out",
    "/absolute",
    "a/../b",
    "a\\b",
    "a//b",
    "C:/file",
    "%2e%2e/a",
  ])
    assert.equal(safePath(path), false);
});
