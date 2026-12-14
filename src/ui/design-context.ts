import type { PlanDocument } from "./design-plan";

export const studioCanonical = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );

// Continuations need layer identities and links, not repeated path points, plugin payloads or image bytes.
export function studioCompactDocument<T extends PlanDocument>(document: T): T {
  function node(value: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const key of [
      "id",
      "type",
      "name",
      "visible",
      "locked",
      "x",
      "y",
      "width",
      "height",
      "fontSize",
      "fontFamily",
      "fill",
      "interactions",
    ])
      if (value[key] !== undefined) result[key] = value[key];
    if (typeof value.text === "string") result.text = value.text.slice(0, 320);
    if (
      value.pluginData &&
      typeof value.pluginData === "object" &&
      (value.pluginData as Record<string, unknown>)[
        "promptRouter.designFoundation"
      ] === "1"
    )
      result.pluginData = { "promptRouter.designFoundation": "1" };
    if (Array.isArray(value.children) && !result.pluginData)
      result.children = value.children.map(node);
    const planned = (value.pluginData as Record<string, unknown> | undefined)?.[
      "promptRouter.plannedFrame"
    ];
    if (typeof planned === "string")
      result.pluginData = { "promptRouter.plannedFrame": planned };
    return result;
  }
  return {
    ...document,
    pages: document.pages.map((page) =>
      node(page as unknown as Record<string, unknown>),
    ),
  } as T;
}
