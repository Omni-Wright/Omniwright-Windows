import { expect, it } from "vitest";
import {
  layoutDesignNodes,
  descendants,
} from "@omniwright/uiux/src/ui/design-layout.ts";
import { type DesignElement } from "@omniwright/uiux/src/ui/design-document.ts";
const rect = (
  id: string,
  x = 0,
  y = 0,
  width = 100,
  height = 100,
): DesignElement => ({
  id,
  name: id,
  type: "rectangle",
  x,
  y,
  width,
  height,
  fill: "#000000",
});
const layout = {
  direction: "horizontal",
  gap: 10,
  padding: 10,
  align: "start",
} as const;
it("resolves nested Hug and Fill layout without flattening the hierarchy", () => {
  const nodes: DesignElement[] = [
    { ...rect("outer", 20, 30, 400, 200), type: "frame", layout },
    {
      ...rect("inner", 0, 0, 100, 50),
      type: "frame",
      parentId: "outer",
      layout: { ...layout, direction: "vertical" },
      sizingH: "fill",
      sizingV: "hug",
    },
    { ...rect("one", 0, 0, 40, 20), parentId: "inner", sizingH: "fill" },
    { ...rect("two", 0, 0, 60, 30), parentId: "inner" },
    { ...rect("side", 0, 0, 50, 50), parentId: "outer" },
  ];
  const next = layoutDesignNodes(nodes);
  expect(next[1]).toMatchObject({ x: 30, y: 40, width: 320, height: 80 });
  expect(next[2]).toMatchObject({ x: 40, y: 50, width: 300, height: 20 });
  expect(next[3]).toMatchObject({ x: 40, y: 80 });
  expect(next[4]).toMatchObject({ x: 360, y: 40 });
  expect(layoutDesignNodes(next)).toEqual(next);
  expect(nodes[1].x).toBe(0);
  expect(descendants(next, ["inner"])).toEqual(["inner", "one", "two"]);
  expect(() =>
    layoutDesignNodes([
      { ...rect("a"), type: "frame", parentId: "b" },
      { ...rect("b"), type: "frame", parentId: "a" },
    ]),
  ).toThrow(/cycle/);
});
