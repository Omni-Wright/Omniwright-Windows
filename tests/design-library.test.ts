import { expect, it } from "vitest";
import {
  validateDesign,
  type DesignDocument,
} from "@omniwright/uiux/src/ui/design-document.ts";
import { newDesignNode } from "./design-fixtures";
import {
  readDesignCommands,
  designResponseTracker,
} from "@omniwright/uiux/src/ui/design-commands.ts";
const initial = (): DesignDocument => ({
  version: 1,
  screens: [],
  elements: [
    {
      ...newDesignNode("text", 10, 20),
      id: "title",
      text: "Original",
      fill: "#123456",
    },
  ],
});
it("resolves type-checked variable bindings", () => {
  let doc = initial();
  doc.variables = [
    { id: "color", name: "Brand color", type: "color", value: "#abcdef" },
  ];
  doc.elements![0].bindings = { fill: "color" };
  doc = validateDesign(doc);
  expect(doc.elements![0].fill).toBe("#abcdef");
  doc.variables!.push({
    id: "visibility",
    name: "Hide",
    type: "boolean",
    value: true,
  });
  doc.elements![0].bindings!.hidden = "visibility";
  expect(validateDesign(doc).elements![0].hidden).toBe(true);
  expect(() =>
    validateDesign({
      ...doc,
      variables: [
        { id: "color", name: "Wrong type", type: "number", value: 20 },
      ],
    }),
  ).toThrow(/type/);
  expect(() =>
    validateDesign({
      ...doc,
      variables: [
        {
          id: "color",
          name: "Bad color",
          type: "color",
          value: "url(https://example.com)",
        },
      ],
    }),
  ).toThrow();
});
it("reads bounded agent command batches and preserves legacy response compatibility", () => {
  expect(
    readDesignCommands(
      'Done.\n```json\n{"commands":[{"command":"node.create","params":{"type":"text"}}]}\n```',
    ),
  ).toHaveLength(1);
  expect(readDesignCommands(JSON.stringify(initial()))).toBeNull();
  expect(() => readDesignCommands('{"commands":[]}')).toThrow();
});
it("applies new agent completions once and never replays loaded history or a failed old batch", () => {
  const next = designResponseTracker(),
    old = {
      id: "old",
      role: "assistant",
      status: "complete",
      content: "old commands",
    };
  expect(next([old], false)).toBeNull();
  expect(next([old], true)).toBeNull();
  const message = { ...old, id: "new", status: "running" };
  expect(next([old, message], true)).toBeNull();
  const complete = { ...message, status: "complete" };
  expect(next([old, complete], false)?.id).toBe("new");
  expect(next([old, complete], false)).toBeNull();
  expect(next([old, complete], true)).toBeNull();
});
