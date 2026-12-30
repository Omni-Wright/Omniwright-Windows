import { designStore, editorWrite } from "./design-recovery";
import type { DesignCommand } from "@omniwright/uiux/src/ui/design-commands.ts";

export type LibraryNode = {
  id: number;
  name?: string;
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  children?: LibraryNode[];
  pluginData?: Record<string, string>;
  locked?: boolean;
};

const sourceTag = "omniwright.librarySource";
const versionTag = "omniwright.libraryVersion";
const prefix = "component:";
export type Edition = { source: string; version: number; master: LibraryNode };

export async function libraryEditions(owner = "guest") {
  const db = await designStore(owner);
  return new Promise<Edition[]>((resolve, reject) => {
    const query = db
      .transaction("projects")
      .objectStore("projects")
      .getAll(IDBKeyRange.bound(prefix, prefix + "\uffff"));
    query.onsuccess = () =>
      resolve(
        (query.result as Edition[]).sort((a, b) => b.version - a.version),
      );
    query.onerror = () => reject(query.error);
  });
}

export async function publishComponent(
  project: string,
  master: LibraryNode,
  owner = "guest",
) {
  if (master.type !== "COMPONENT" || master.pluginData?.[sourceTag])
    throw Error("Publish from the original main component.");
  return storeEdition(
    componentEdition(project + "/" + master.id, Date.now(), master),
    owner,
  );
}

export async function componentFile(edition: Edition) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(edition.source),
  );
  const source = edition.source.startsWith("file:")
    ? edition.source
    : "file:" +
      Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
  return { format: "omniwright-component-1", ...edition, source };
}

export function parseComponentFile(text: string): Edition {
  if (text.length > 512000) throw Error("This component file is too large.");
  const value = JSON.parse(text);
  if (
    value?.format !== "omniwright-component-1" ||
    typeof value.source !== "string" ||
    !/^file:[0-9a-f]{64}$/.test(value.source) ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1 ||
    value.version > 8.64e15 ||
    value.master?.type !== "COMPONENT"
  )
    throw Error("Choose an exported Omniwright component.");
  return componentEdition(value.source, value.version, value.master);
}

function componentEdition(
  source: string,
  version: number,
  master: LibraryNode,
) {
  // Store only supported presentation properties, never document IDs, annotations or interactions.
  let id = 0;
  function copy(node: LibraryNode, depth: number): LibraryNode {
    if (
      !node ||
      (node.children !== undefined && !Array.isArray(node.children)) ||
      (depth && node.type === "COMPONENT")
    )
      throw Error(
        "Invalid component layers. Detach nested components before publishing.",
      );
    if (depth > 12 || ++id > 96)
      throw Error(
        "Choose a component with at most 96 layers and 12 nesting levels.",
      );
    return {
      id,
      type: node.type,
      ...presentation(node),
      children: node.children?.map((child) => copy(child, depth + 1)),
    };
  }
  const edition = { source, version, master: copy(master, 0) };
  if (JSON.stringify(edition).length > 128000)
    throw Error("This component is too large to publish.");
  return edition;
}

export async function storeEdition(edition: Edition, owner = "guest") {
  const { source, version } = edition;
  const db = await designStore(owner);
  await new Promise<void>((resolve, reject) => {
    const tx = editorWrite(db, "strict");
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(
        tx.error?.name === "ConstraintError"
          ? Error("This component version is already in the library.")
          : tx.error,
      );
    tx.objectStore("projects").add(edition, prefix + source + "/" + version);
  });
  return edition;
}

export async function removeEdition(edition: Edition, owner = "guest") {
  const db = await designStore(owner);
  await new Promise<void>((resolve, reject) => {
    const tx = editorWrite(db);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore("projects").delete(
      prefix + edition.source + "/" + edition.version,
    );
  });
}

function presentation(node: LibraryNode) {
  if (
    !["COMPONENT", "FRAME", "RECTANGLE", "ELLIPSE", "TEXT"].includes(
      node.type ?? "",
    )
  )
    throw Error(
      "Use frames, solid shapes and text. Detach nested instances before publishing.",
    );
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries<unknown>(node)) {
    if (
      [
        "x",
        "y",
        "width",
        "height",
        "cornerRadius",
        "opacity",
        "rotation",
        "strokeWeight",
        "fontSize",
      ].includes(key) &&
      typeof value === "number" &&
      Number.isFinite(value)
    ) {
      if (Math.abs(value) > 1_000_000)
        throw Error("This component has an unsupported layer measurement.");
      props[key] = value;
    }
    if (
      [
        "name",
        "characters",
        "fontFamily",
        "fontStyle",
        "lineHeight",
        "letterSpacing",
        "textAlign",
        "textAutoResize",
      ].includes(key) &&
      typeof value === "string"
    )
      props[key] = value;
    if (["visible", "clip"].includes(key) && typeof value === "boolean")
      props[key] = value;
    if (key === "fills" || key === "strokes") {
      if (
        !Array.isArray(value) ||
        value.length > 1 ||
        value.some(
          (p) =>
            !p ||
            p.type !== "solid" ||
            typeof p.color !== "string" ||
            !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(p.color),
        )
      )
        throw Error("Only solid fills and strokes can be published.");
      props[key] = value.map((p) => ({ type: "solid", color: p.color }));
    }
  }
  return props;
}

export function libraryChange(
  edition: Edition,
  roots: LibraryNode[],
  project: string,
) {
  const { source, version, master } = edition;
  if (
    master.type !== "COMPONENT" ||
    !Number.isSafeInteger(version) ||
    typeof source !== "string" ||
    !source
  )
    throw Error("Invalid component edition.");
  const matches: LibraryNode[] = [];
  function find(node: LibraryNode) {
    if (
      node.type === "COMPONENT" &&
      (node.pluginData?.[sourceTag] === source ||
        project + "/" + node.id === source)
    )
      matches.push(node);
    node.children?.forEach(find);
  }
  roots.forEach(find);
  if (matches.length > 1)
    throw Error(
      "Multiple local masters refer to this component. Keep one before updating.",
    );
  const current = matches[0];
  const commands: DesignCommand[] = [];
  const changes: string[] = [];
  function visit(node: LibraryNode, local?: LibraryNode, parent?: string) {
    const props = presentation(node);
    if (local?.locked)
      throw Error("Unlock the component and its layers before applying.");
    if (
      local &&
      (local.type !== node.type ||
        (local.children?.length ?? 0) !== (node.children?.length ?? 0) ||
        (parent && local.name !== node.name))
    )
      throw Error(
        "Layer structure changed. Restore matching layers or publish a new component.",
      );
    if (!parent) {
      delete props.x;
      delete props.y;
      if (project + "/" + local?.id !== source)
        props.pluginData = {
          ...local?.pluginData,
          [sourceTag]: source,
          [versionTag]: String(version),
        };
    }
    const alias = "library_" + commands.length;
    if (local) {
      const before = presentation(local);
      // The inspector omits properties restored to their default values.
      for (const [key, value] of Object.entries({
        visible: true,
        opacity: 1,
        cornerRadius: 0,
        rotation: 0,
        fills: [],
        strokes: [],
      }))
        if (key in before && !(key in props)) props[key] = value;
      for (const [key, value] of Object.entries(props)) {
        if (key === "pluginData") continue;
        if (JSON.stringify(before[key]) === JSON.stringify(value))
          delete props[key];
        else
          changes.push(
            (node.name || node.type) +
              " · " +
              key +
              " " +
              JSON.stringify(before[key] ?? "default") +
              " → " +
              JSON.stringify(value),
          );
      }
      if (Object.keys(props).length)
        commands.push({ command: "node.set", params: { id: local.id, props } });
    } else {
      const position = parent
        ? { parent: { $ref: parent } }
        : {
            x: roots.reduce(
              (x, r) => Math.max(x, (r.x ?? 0) + (r.width ?? 0) + 64),
              0,
            ),
            y: 0,
          };
      commands.push({
        command: "node.create",
        as: alias,
        params: {
          type: parent ? node.type!.toLowerCase() : "frame",
          ...position,
          props,
        },
      });
    }
    node.children?.forEach((child, i) =>
      visit(child, local?.children?.[i], alias),
    );
  }
  visit(master, current);
  if (!current)
    commands.push({
      command: "component.create",
      params: { ids: [{ $ref: "library_0" }] },
    });
  return {
    commands,
    changes,
    current,
    previous: current?.pluginData?.[versionTag],
  };
}
