import type { DesignElement } from "@omniwright/uiux/src/ui/design-document.ts";
export function newDesignNode(
  type: DesignElement["type"],
  x = 24,
  y = 24,
): DesignElement {
  return {
    id: crypto.randomUUID(),
    name: type === "path" ? "Drawing" : type[0].toUpperCase() + type.slice(1),
    type,
    x,
    y,
    width: type === "text" ? 240 : 160,
    height: type === "text" ? 48 : type === "line" ? 1 : 100,
    fill:
      type === "text"
        ? "#20242b"
        : type === "path" || type === "line" || type === "image"
          ? "transparent"
          : "#cddbf6",
    ...(type === "text"
      ? {
          text: "Your text",
          fontSize: 24,
          fontWeight: 500,
          align: "left" as const,
        }
      : type === "line" || type === "path"
        ? { stroke: "#20242b", strokeWidth: 2 }
        : { radius: 12 }),
  };
}
