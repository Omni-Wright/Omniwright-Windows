import assert from "node:assert/strict";
import { test } from "node:test";
import { deduplicateBindgenMetadata } from "./wasm-bindgen-metadata.mjs";

const header = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const section = (kind, bytes) => Buffer.from([kind, bytes.length, ...bytes]);
const record = (text) => {
  const bytes = Buffer.from(text),
    size = Buffer.alloc(4);
  size.writeUInt32LE(bytes.length);
  return Buffer.concat([size, bytes, size, bytes]);
};
const metadata = (...records) => {
  const name = Buffer.from("__wasm_bindgen_unstable");
  return section(
    0,
    Buffer.concat([Buffer.from([name.length]), name, ...records]),
  );
};
test("removes only identical bindgen records across sections and preserves executable bytes", () => {
  const a = record("a"),
    b = record("b"),
    code = section(10, Buffer.from([0]));
  const result = deduplicateBindgenMetadata(
    Buffer.concat([header, metadata(a, a), code, metadata(a, b)]),
  );
  assert.deepEqual(
    result,
    Buffer.concat([header, metadata(a), code, metadata(b)]),
  );
  assert.deepEqual(deduplicateBindgenMetadata(result), result);
});
test("rejects invalid modules and truncated metadata", () => {
  assert.throws(() => deduplicateBindgenMetadata(Buffer.alloc(8)));
  assert.throws(() =>
    deduplicateBindgenMetadata(
      Buffer.concat([header, metadata(record("a")).subarray(0, -1)]),
    ),
  );
});
