import assert from "node:assert/strict";

// Non-LTO builds repeat identical bindgen records across Rust codegen units.
// Preserve every distinct record and all executable sections byte for byte.
export function deduplicateBindgenMetadata(wasm) {
  assert(
    wasm.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])),
  );
  const output = [wasm.subarray(0, 8)],
    seen = new Set();
  let cursor = 8;
  const readLeb = (limit) => {
    let value = 0,
      shift = 0,
      byte;
    do {
      assert(cursor < limit && shift < 35, "Invalid WASM section length");
      byte = wasm[cursor++];
      value += (byte & 127) * 2 ** shift;
      shift += 7;
    } while (byte & 128);
    return value;
  };
  while (cursor < wasm.length) {
    const start = cursor,
      kind = wasm[cursor++];
    const length = readLeb(wasm.length),
      payload = cursor,
      end = cursor + length;
    assert(end <= wasm.length, "Truncated WASM section");
    if (kind === 0) {
      const nameLength = readLeb(end),
        nameStart = cursor;
      cursor += nameLength;
      assert(cursor <= end, "Truncated WASM section name");
      if (
        wasm.toString("utf8", nameStart, cursor) === "__wasm_bindgen_unstable"
      ) {
        const records = [wasm.subarray(payload, cursor)];
        while (cursor < end) {
          const recordStart = cursor;
          for (let part = 0; part < 2; part++) {
            assert(cursor + 4 <= end, "Truncated bindgen record");
            const size = wasm.readUInt32LE(cursor);
            cursor += 4 + size;
            assert(cursor <= end, "Truncated bindgen payload");
          }
          const record = wasm.subarray(recordStart, cursor),
            key = record.toString("base64");
          if (!seen.has(key)) {
            seen.add(key);
            records.push(record);
          }
        }
        const data = Buffer.concat(records),
          size = [];
        let remaining = data.length;
        do {
          const byte = remaining & 127;
          remaining = Math.floor(remaining / 128);
          size.push(byte | (remaining ? 128 : 0));
        } while (remaining);
        output.push(Buffer.from([0, ...size]), data);
        continue;
      }
    }
    output.push(wasm.subarray(start, end));
    cursor = end;
  }
  return Buffer.concat(output);
}
