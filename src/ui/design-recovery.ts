import { validateStudioFile } from "@omniwright/uiux/src/ui/design-document.ts";
import type { StudioBridge } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";

const prefix = "prompt-router.design-recovery:";
const databases = new Map<string, Promise<IDBDatabase>>();

let paused = false;

function requireWritable() {
  if (paused) throw Error("A restore is in progress. Retry the edit after it finishes.");
}

// Existing transactions drain before the inventory cursor opens. Keep late
// saves out of this desktop from that snapshot through native activation.
export function pauseEditorWrites() {
  requireWritable();
  paused = true;
  return () => { paused = false; };
}

export function editorWrite(db: IDBDatabase, durability: IDBTransactionDurability = "default") {
  requireWritable();
  return db.transaction("projects", "readwrite", { durability });
}

export function designStore(owner = "guest") {
  const name = "omniwright-design-recovery:" + owner;
  let database = databases.get(name);
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("projects");
    open.onsuccess = () => {
      const db = open.result;
      db.onclose = db.onversionchange = () => {
        databases.delete(name);
        db.close();
      };
      resolve(db);
    };
    open.onerror = () => reject(open.error);
  }).catch((error) => {
    databases.delete(name);
    throw error;
  });
  databases.set(name, database);
  return database;
}

function scope(key: string) {
  return key.slice(0, key.lastIndexOf(":") + 1);
}

// Keep the revision beside the snapshot to avoid reading up to 64 MB on every write.
function withRecoveryRevision(
  records: IDBObjectStore,
  start: string,
  apply: (revision: number) => void,
) {
  const current = records.get("revision:" + start);
  current.onsuccess = () => {
    if (current.result !== undefined) return apply(current.result);
    const legacy = records.get(start);
    legacy.onsuccess = () =>
      apply(legacy.result ? Number(legacy.result.key.slice(start.length)) : -1);
  };
}

export async function writeRecovery(
  key: string,
  data: string,
  owner = "guest",
  current = () => true,
) {
  if (!current()) return;
  if (!globalThis.indexedDB) {
    requireWritable();
    localStorage.setItem(owner + ":" + key, JSON.stringify([data]));
    return;
  }
  const db = await designStore(owner);
  await new Promise<void>((resolve, reject) => {
    const tx = editorWrite(db, "strict");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const records = tx.objectStore("projects");
    const start = scope(key);
    // A delayed snapshot from an earlier save must not replace a newer revision.
    const revision = Number(key.slice(start.length));
    withRecoveryRevision(records, start, (previous) => {
      if (!current() || previous > revision) return;
      records.put({ key, data }, start);
      records.put(revision, "revision:" + start);
    });
  });
}

export async function readRecovery(key: string, owner = "guest") {
  if (!globalThis.indexedDB) return;
  const db = await designStore(owner);
  const record = await new Promise<{ key: string; data: string } | undefined>(
    (resolve, reject) => {
      const req = db
        .transaction("projects")
        .objectStore("projects")
        .get(scope(key));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    },
  );
  if (record?.key === key) return validateStudioFile({ data: record.data });
}

export async function clearRecovery(
  id: string,
  through = Infinity,
  owner = "guest",
) {
  const start = prefix + id + ":";
  const matches = (key: string) =>
    key.startsWith(start) && Number(key.slice(start.length)) <= through;
  requireWritable();
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key?.startsWith(owner + ":") && matches(key.slice(owner.length + 1)))
      localStorage.removeItem(key);
  }
  if (!globalThis.indexedDB) return;
  const db = await designStore(owner);
  await new Promise<void>((resolve, reject) => {
    const tx = editorWrite(db);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const records = tx.objectStore("projects");
    if (through === Infinity) {
      records.delete("thumbnail:" + id);
      records.delete("video:" + id);
      records.delete("video-index:" + id);
      records.delete("video-source:" + id);
      records.delete("video-grant:" + id);
      records.delete("video-png:" + id);
      records.delete("video-grant:original:" + id);
      records.delete("video-png:original:" + id);
    }
    withRecoveryRevision(records, start, (current) => {
      if (current > through) return;
      records.delete(start);
      records.delete("revision:" + start);
    });
  });
}

export async function projectThumbnail(id: string, owner = "guest") {
  if (!globalThis.indexedDB) return;
  const db = await designStore(owner);
  return new Promise<string | undefined>((resolve, reject) => {
    const request = db
      .transaction("projects")
      .objectStore("projects")
      .get("thumbnail:" + id);
    request.onsuccess = () =>
      resolve(
        typeof request.result === "string" &&
          request.result.startsWith("data:image/png;base64,")
          ? request.result
          : undefined,
      );
    request.onerror = () => reject(request.error);
  });
}

export async function saveThumbnail(
  id: string,
  studio: StudioBridge,
  owner = "guest",
  current: () => boolean,
) {
  if (!globalThis.indexedDB || studio.engine === "video" || !current()) return;
  const db = await designStore(owner);
  if (!current()) return;
  let thumbnail: string | undefined;
  if (studio.engine === "images") {
    const frame = await studio.api.request<{
      width: number;
      height: number;
      pixels: string;
    }>("studio.frame", { maxSide: 240 });
    const canvas = document.createElement("canvas");
    canvas.width = frame.width;
    canvas.height = frame.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(
      new ImageData(
        Uint8ClampedArray.from(atob(frame.pixels), (c) => c.charCodeAt(0)),
        frame.width,
        frame.height,
      ),
      0,
      0,
    );
    thumbnail = canvas.toDataURL();
  } else {
    const doc = await studio.api.request<{
      pages: {
        children?: {
          id: number;
          width?: number;
          height?: number;
          visible?: boolean;
          pluginData?: Record<string, unknown>;
        }[];
      }[];
    }>("document.inspect", { document: studio.document, depth: 1 });
    const layer = doc.pages
      .flatMap((p) => p.children ?? [])
      .find(
        (n) =>
          n.visible !== false &&
          !n.pluginData?.["promptRouter.designFoundation"] &&
          n.width &&
          n.height,
      );
    if (layer) {
      const scale = Math.min(1, 240 / Math.max(layer.width!, layer.height!));
      const image = await studio.api.request<{ data: string }>("ui.render", {
        document: studio.document,
        ids: [layer.id],
        scale,
      });
      if (image.data?.startsWith("iVBOR"))
        thumbnail = "data:image/png;base64," + image.data;
    }
  }
  if (!current()) return;
  const records = editorWrite(db).objectStore("projects");
  if (thumbnail && thumbnail.length <= 400000)
    records.put(thumbnail, "thumbnail:" + id);
  else records.delete("thumbnail:" + id);
}
