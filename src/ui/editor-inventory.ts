import type { call as invoke } from "./api";
import { designStore } from "./design-recovery";

const block = 4 * 1024 * 1024;
const prefix = "before-import:";
const encoder = new TextEncoder();

async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function mediaBlocks(file: Blob) {
  const blocks = [];
  for (let offset = 0; offset < file.size; offset += block)
    blocks.push(await digest(await file.slice(offset, offset + block).arrayBuffer()));
  return blocks;
}

export async function assetRecord(key: string, value: unknown) {
  const ref = await digest(encoder.encode(key).buffer);
  if (value instanceof Blob) {
    return { ref, bytes: value.size, blocks: await mediaBlocks(value) };
  }
  const bytes = encoder.encode(JSON.stringify(value));
  return { ref, bytes: bytes.length, sha256: await digest(bytes.buffer) };
}

// Snapshot the current owner's local editor state separately from the incoming
// SQLite backup. Neither private names nor media bytes enter the journal.
export async function recordEditorInventory(call: typeof invoke, ticket: string, fingerprint: string) {
  const user = await call("auth_status");
  if (!user?.storageKey || !user.generation) throw Error("Reopen Data & backups.");
  const db = await designStore(user.storageKey);
  const assets = await new Promise<[string, unknown][]>((resolve, reject) => {
    const rows: [string, unknown][] = [];
    const tx = db.transaction("projects");
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(rows);
    const cursor = tx.objectStore("projects").openCursor();
    cursor.onsuccess = () => {
      const item = cursor.result;
      if (!item) return;
      const key = String(item.key);
      if (!key.startsWith(prefix)) rows.push([key, item.value]);
      item.continue();
    };
  });
  for (const key of Object.keys(localStorage))
    if (key.startsWith(user.storageKey + ":prompt-router.design-recovery:"))
      assets.push([key, localStorage.getItem(key)]);
  const records = [];
  for (const [key, value] of assets) {
    if (key.startsWith("video:")) {
      if (!(value instanceof Map)) throw Error("Unreadable Video media list.");
      for (const [path, clip] of value) {
        if (!(clip instanceof Blob) || !clip.size) throw Error("Unreadable Video media.");
        records.push({ kind: "media", ...await assetRecord(JSON.stringify([key,path]), clip) });
      }
    } else {
      const kind = key.split(":")[0];
      records.push({
        kind: ["thumbnail","component","video-png","video-source","video-grant","revision"].includes(kind) ? kind : "editor",
        ...await assetRecord(key, value),
      });
    }
  }
  const current = await call("auth_status");
  if (current?.storageKey !== user.storageKey || current.generation !== user.generation)
    throw Error("Account changed before backup. Review the destination again.");
  const counts: Record<string, number> = {};
  for (const record of records) counts[record.kind] = (counts[record.kind] ?? 0) + 1;
  const journal = {
    version: 2, fingerprint, blockBytes: block, at: Date.now(), records, counts,
    inventorySha256: await digest(encoder.encode(JSON.stringify(records)).buffer),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("projects", "readwrite", { durability: "strict" });
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve();
    tx.objectStore("projects").put(journal, prefix + ticket);
  });
  return journal;
}
