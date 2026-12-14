import { expect, it } from "vitest";
import {
  CANVAS_ID,
  validateDesign,
  type DesignDocument,
} from "@omniwright/uiux/src/ui/design-document.ts";
import { newDesignNode } from "./design-fixtures";
const scene = (): DesignDocument => ({
  version: 1,
  elements: [{ ...newDesignNode("text", 50, 80), id: "loose" }],
  screens: [
    {
      id: "frame",
      name: "Phone",
      x: 200,
      y: 300,
      width: 390,
      height: 844,
      fill: "#ffffff",
      elements: [
        { ...newDesignNode("rectangle", 20, 30), id: "a" },
        { ...newDesignNode("rectangle", 80, 90), id: "b" },
      ],
    },
  ],
});
it("starts with no frames and supports loose objects and deleting every frame", () => {
  expect(validateDesign({ version: 1, screens: [], elements: [] })).toEqual({
    version: 1,
    screens: [],
    elements: [],
  });
  const doc = scene(),
    blank = validateDesign({ ...doc, screens: [] });
  expect(blank.elements![0].id).toBe("loose");
});
it("pins legacy frame positions so resizing one does not move its neighbor", () => {
  const doc = scene();
  delete doc.screens[0].x;
  delete doc.screens[0].y;
  doc.screens.push({ ...doc.screens[0], id: "second", elements: [] });
  const checked = validateDesign(doc),
    before = { x: checked.screens[1].x, y: checked.screens[1].y };
  checked.screens[0].width = 700;
  const next = validateDesign(checked);
  expect({ x: next.screens[1].x, y: next.screens[1].y }).toEqual(before);
});
it("reflows frame stacks after spacing, size, order and visibility changes", () => {
  const doc = scene();
  doc.screens[0].layout = {
    direction: "vertical",
    padding: 24,
    gap: 12,
    align: "center",
  };
  let checked = validateDesign(doc);
  expect(checked.screens[0].elements.map((n) => [n.x, n.y])).toEqual([
    [115, 24],
    [115, 136],
  ]);
  checked.screens[0].elements[0].height = 200;
  checked = validateDesign(checked);
  expect(checked.screens[0].elements[1].y).toBe(236);
  checked.screens[0].elements[0].hidden = true;
  expect(validateDesign(checked).screens[0].elements[1].y).toBe(24);
});
it("round-trips effects and rejects malformed paint, layout and reserved IDs", () => {
  const doc = scene();
  Object.assign(doc.elements![0], {
    gradient: { color: "#999999", angle: 90 },
    shadow: { color: "#00000040", blur: 8, x: 0, y: 4 },
    strokeDash: "dashed",
    flipX: true,
  });
  expect(validateDesign(doc).elements![0]).toMatchObject({
    gradient: { color: "#999999", angle: 90 },
    shadow: { color: "#00000040", blur: 8, x: 0, y: 4 },
    strokeDash: "dashed",
    flipX: true,
  });
  doc.elements![0].gradient!.color = "url(https://example.invalid)";
  expect(() => validateDesign(doc)).toThrow();
  delete doc.elements![0].gradient;
  doc.screens[0].id = CANVAS_ID;
  expect(() => validateDesign(doc)).toThrow();
});
