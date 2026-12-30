import type { call as invoke } from "./api";
import { designStore, editorWrite } from "./design-recovery";
import type { DesignProject } from "@omniwright/uiux/src/ui/design-document.ts";
import type { StudioBridge } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";

type Call = typeof invoke;
export type VideoAsset = {
  id: string;
  source: "images";
  project: string;
  revision: number;
  sourceDigest: string;
  type: "image/png";
  digest: string;
  width: number;
  height: number;
  bytes: number;
  use: "video.import";
  codeImport?: true;
  original?: true;
  restoreId?: string | null;
};
const maxBytes = 16 * 1024 * 1024;
const prefix = "video-grant:";
const key = (project: string, original?: true) => prefix + (original ? "original:" : "") + project;
const blobKey = (project: string, original?: true) => "video-png:" + (original ? "original:" : "") + project;
const stale = () =>
  Error(
    "This image changed or is no longer shared. Share the saved PNG from Images again.",
  );
async function member(call: Call, owner: string) {
  if (
    !owner ||
    owner === "guest" ||
    (await call("auth_status"))?.storageKey !== owner
  )
    throw Error("Reopen this project in the account that shared the image.");
}
async function restoreId(call: Call) {
  const info = await call("data_info");
  if (!info.member || (info.restoreId !== null && !info.restoreId)) throw stale();
  return info.restoreId;
}
async function digest(buffer: ArrayBuffer) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}
function sourceDigest(project: DesignProject) {
  const studio = project.document.studio;
  if (project.kind !== "images" || studio?.engine !== "images" || !studio.data)
    throw stale();
  return digest(new TextEncoder().encode(studio.data).buffer);
}

export async function verifyPng(bytes: Uint8Array<ArrayBuffer>) {
  if (
    !bytes.length ||
    bytes.length > maxBytes ||
    bytes.length < 33 ||
    ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every(
      (v, i) => bytes[i] === v,
    )
  )
    throw Error("Share a PNG up to 16 MB.");
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = header.getUint32(16),
    height = header.getUint32(20);
  if (
    !width ||
    !height ||
    width > 8192 ||
    height > 8192 ||
    width * height > 16777216
  )
    throw Error("Reduce the image to 16 megapixels and 8192 pixels per side.");
  const file = new Blob([bytes], { type: "image/png" });
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth !== width || image.naturalHeight !== height)
      throw stale();
  } finally {
    URL.revokeObjectURL(url);
  }
  return {
    width,
    height,
    bytes: bytes.length,
    digest: await digest(await file.arrayBuffer()),
    file,
  };
}

function read<T>(store: IDBObjectStore, name: string) {
  return new Promise<T | undefined>((resolve, reject) => {
    const op = store.get(name);
    op.onsuccess = () => resolve(op.result);
    op.onerror = () => reject(op.error);
  });
}
async function commit(
  db: IDBDatabase,
  action: (store: IDBObjectStore) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const tx = editorWrite(db, "strict");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? stale());
    try {
      action(tx.objectStore("projects"));
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}
function valid(a: VideoAsset) {
  return (
    !!a &&
    a.source === "images" &&
    a.type === "image/png" &&
    a.use === "video.import" &&
    (a.codeImport === undefined || a.codeImport === true) &&
    (a.original === undefined || (a.original === true && !a.codeImport)) &&
    /^[a-f0-9-]{36}$/.test(a.id) &&
    typeof a.project === "string" &&
    a.project.length > 0 &&
    Number.isSafeInteger(a.revision) &&
    a.revision >= 0 &&
    [a.digest, a.sourceDigest].every((value) => /^[a-f0-9]{64}$/.test(value)) &&
    [a.width, a.height].every(
      (size) => Number.isInteger(size) && size > 0 && size <= 8192,
    ) &&
    a.width * a.height <= 16777216 &&
    Number.isInteger(a.bytes) &&
    a.bytes >= 33 &&
    a.bytes <= maxBytes
  );
}
function matches(a: VideoAsset | undefined, b: VideoAsset) {
  return (
    !!a &&
    valid(a) &&
    a.id === b.id &&
    a.codeImport === b.codeImport &&
    a.original === b.original &&
    a.restoreId === b.restoreId &&
    a.source === b.source &&
    a.source === "images" &&
    a.project === b.project &&
    a.revision === b.revision &&
    a.sourceDigest === b.sourceDigest &&
    a.type === b.type &&
    a.type === "image/png" &&
    a.use === b.use &&
    a.use === "video.import" &&
    a.digest === b.digest &&
    a.width === b.width &&
    a.height === b.height &&
    a.bytes === b.bytes
  );
}
async function checkSource(call: Call, ref: VideoAsset) {
  const project = await call("get_design_project", { id: ref.project });
  if (
    project.id !== ref.project ||
    project.revision !== ref.revision ||
    (await sourceDigest(project)) !== ref.sourceDigest
  )
    throw stale();
  return project.name;
}

export async function sharePng(
  call: Call,
  owner: string,
  project: DesignProject,
  studio: StudioBridge,
  original?: File,
) {
  await member(call, owner);
  if (studio.engine !== "images") throw stale();
  const before = await studio.status();
  if (before.dirty || before.pending)
    throw Error("Save the image before sharing it.");
  let bytes: Uint8Array<ArrayBuffer>;
  if (original) {
    if (original.type !== "image/png" || !original.size || original.size > maxBytes)
      throw Error("Choose an original PNG up to 16 MB.");
    bytes = new Uint8Array(await original.arrayBuffer());
  } else {
    const result = await studio.api.request<{ mime: string; data: string }>(
      "studio.export", { format: "png" },
    );
    if (result.mime !== "image/png" || !result.data || result.data.length > Math.ceil(maxBytes / 3) * 4)
      throw Error("Export a PNG up to 16 MB.");
    bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
  }
  const { file, ...details } = await verifyPng(bytes);
  const ref: VideoAsset = {
    id: crypto.randomUUID(),
    restoreId: await restoreId(call),
    source: "images",
    project: project.id,
    revision: project.revision,
    sourceDigest: await sourceDigest(project),
    type: "image/png",
    use: "video.import",
    ...(original ? { original: true as const } : { codeImport: true as const }),
    ...details,
  };
  await checkSource(call, ref);
  const db = await designStore(owner);
  const after = await studio.status();
  if (
    after.dirty ||
    after.pending ||
    before.id !== after.id ||
    before.revision !== after.revision
  )
    throw stale();
  await member(call, owner);
  if (ref.restoreId !== await restoreId(call)) throw stale();
  const grantKey = key(project.id, ref.original);
  const fileKey = blobKey(project.id, ref.original);
  const existing = await read<VideoAsset>(
    db.transaction("projects").objectStore("projects"), grantKey,
  );
  if (existing) {
    const target = original ? "original PNG shared with Video" : "PNG shared with Video and Code";
    if (!window.confirm("Replace the " + target + " for this project? Existing copies will stay intact."))
      return;
    await checkSource(call, ref);
    await member(call, owner);
    if (ref.restoreId !== await restoreId(call)) throw stale();
  }
  await commit(db, (store) => {
    if (!existing) {
      store.add(ref, grantKey);
      store.add(file, fileKey);
      return;
    }
    // Only the exact grant shown for replacement can be overwritten.
    const current = store.get(grantKey);
    current.onsuccess = () => {
      if (!matches(current.result, existing)) {
        store.transaction.abort();
        return;
      }
      store.put(ref, grantKey);
      store.put(file, fileKey);
    };
  });
  await videoPng(call, owner, ref);
  return ref;
}

export async function revokePng(call: Call, owner: string, project: string) {
  const db = await designStore(owner);
  await member(call, owner);
  await commit(db, (store) => {
    store.delete(key(project));
    store.delete(blobKey(project));
    store.delete(key(project, true));
    store.delete(blobKey(project, true));
  });
}

export async function taskArtwork(
  call: Call,
  owner: string,
  project: string,
  revision: number,
) {
  const ref = (await videoChoices(call, owner)).find(
    (choice) =>
      !choice.ref.original && choice.ref.project === project && choice.ref.revision === revision,
  )?.ref;
  if (!ref)
    throw Error("Share a PNG from this saved revision in Images, then retry.");
  const file = await videoPng(call, owner, ref);
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 192 / Math.max(ref.width, ref.height));
  canvas.width = Math.max(1, Math.round(ref.width * scale));
  canvas.height = Math.max(1, Math.round(ref.height * scale));
  try {
    const context = canvas.getContext("2d");
    if (!context)
      throw Error("Could not create the thumbnail. Retry the export check.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  const thumbnail = canvas.toDataURL("image/png").split(",")[1];
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
  const { width, height, bytes, sourceDigest, digest } = ref;
  return {
    data,
    artwork: {
      project,
      revision,
      width,
      height,
      bytes,
      digest,
      sourceDigest,
      thumbnail,
    },
  };
}

export async function videoChoices(call: Call, owner: string) {
  await member(call, owner);
  const db = await designStore(owner);
  const projects = await call("list_design_projects");
  const names = new Map(
    projects.filter((p) => p.kind === "images").map((p) => [p.id, p]),
  );
  const refs = await new Promise<VideoAsset[]>((resolve, reject) => {
    const request = db
      .transaction("projects")
      .objectStore("projects")
      .getAll(IDBKeyRange.bound(prefix, prefix + "\uffff"));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await member(call, owner);
  const current = await restoreId(call);
  return refs
    .filter((ref) => valid(ref) && (ref.restoreId ?? null) === current && names.get(ref.project)?.revision === ref.revision)
    .map((ref) => ({ ref, name: names.get(ref.project)!.name }));
}

// The model never receives a filesystem path or a callable reference.
// Consume only the exact grant selected in this account's video brief.
export async function videoPng(call: Call, owner: string, ref: VideoAsset) {
  await member(call, owner);
  if (!valid(ref) || (ref.restoreId ?? null) !== await restoreId(call)) throw stale();
  const db = await designStore(owner);
  const store = db.transaction("projects").objectStore("projects");
  const [saved, file] = await Promise.all([
    read<VideoAsset>(store, key(ref.project, ref.original)),
    read<Blob>(store, blobKey(ref.project, ref.original)),
  ]);
  if (
    !matches(saved, ref) ||
    !file ||
    file.type !== ref.type ||
    file.size !== ref.bytes ||
    file.size > maxBytes
  )
    throw stale();
  const { file: verified, ...details } = await verifyPng(
    new Uint8Array(await file.arrayBuffer()),
  );
  if (!matches({ ...ref, ...details }, ref)) throw stale();
  await checkSource(call, ref);
  await member(call, owner);
  const latest = await read<VideoAsset>(
    db.transaction("projects").objectStore("projects"),
    key(ref.project, ref.original),
  );
  if (!matches(latest, ref) || (ref.restoreId ?? null) !== await restoreId(call)) throw stale();
  await member(call, owner);
  return new File([verified], "image-" + ref.digest.slice(0, 16) + ".png", {
    type: "image/png",
  });
}
