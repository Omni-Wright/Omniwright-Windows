import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listing,
  chooseFiles,
  safePath,
  externalStyles,
} from "./module-packs.mjs";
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
test("Code requires a stable portable entry and CSS isolated from the host", () => {
  const code = ["assets/code-v1/workspace.css", "assets/code-v1/workspace.js"];
  const files = [
    ...code,
    "assets/host.js",
    "design-engine/studio.wasm",
    "graphics-engines/images/editor.wasm",
    "video-engine/editor.wasm",
  ];
  assert.deepEqual(chooseFiles(files).code, code);
  assert.throws(() => chooseFiles(files.slice(1)), /Missing Code/);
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

test("plugin logos allow only path data and a solid color", () => {
  const entry = {
    name: "Code",
    description: "Edit a project",
    logo: { color: "#336699", path: "M3 5L9 3" },
  };
  assert.deepEqual(listing(entry), entry);
  for (const logo of [
    { ...entry.logo, path: 'M1 2"><script>' },
    { ...entry.logo, color: "url(example)" },
  ])
    assert.throws(() => listing({ ...entry, logo }), /Invalid plugin listing/);
  assert.throws(
    () => listing({ ...entry, name: "" }),
    /Invalid plugin listing/,
  );
});
