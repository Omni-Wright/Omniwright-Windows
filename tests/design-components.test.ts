import { it, expect } from "vitest";
import {
  componentFile,
  libraryChange,
  parseComponentFile,
} from "../src/ui/design-library";

const master = { id: 5, type: "COMPONENT", name: "Button", x: 35, width: 90 };
const shared = { source: "one/5", version: 3, master };
it("isolates portable versions from local masters and limits imported layer data", async () => {
  const file = await componentFile(shared);
  const imported = parseComponentFile(
    JSON.stringify({
      ...file,
      master: {
        ...master,
        pluginData: { secret: "discard" },
        command: "file.open",
      },
    }),
  );
  expect(imported.master).not.toHaveProperty("command");
  expect(imported.master).not.toHaveProperty("pluginData");
  expect(imported.source).toMatch(/^file:[0-9a-f]{64}$/);
  expect((await componentFile(imported)).source).toBe(file.source);
  expect((await componentFile({ ...shared, version: 4 })).source).toBe(
    file.source,
  );
  expect(libraryChange(imported, [master], "one").current).toBeUndefined();
  for (const bad of [
    { source: shared.source },
    { version: -5 },
    { master: { ...master, width: 1e15 } },
    { master: { ...master, children: Array(97).fill({ type: "TEXT" }) } },
  ])
    expect(() =>
      parseComponentFile(JSON.stringify({ ...file, ...bad })),
    ).toThrow();
});
it("updates an imported master in place and restores defaults without moving it", () => {
  const local = {
    ...master,
    id: 10,
    x: 110,
    visible: false,
    cornerRadius: 5,
    pluginData: { "omniwright.librarySource": shared.source, other: "keep" },
  };
  const { commands } = libraryChange(shared, [local], "two");
  expect(commands).toHaveLength(1);
  expect(commands[0].params).toMatchObject({
    id: 10,
    props: { visible: true, cornerRadius: 0, pluginData: { other: "keep" } },
  });
  expect(commands[0].params.props).not.toHaveProperty("x");
  expect(() => libraryChange(shared, [local, local], "two")).toThrow(
    /Multiple/,
  );
  expect(() =>
    libraryChange(shared, [{ ...local, locked: true }], "two"),
  ).toThrow(/Unlock/);
  expect(() =>
    libraryChange(shared, [{ ...local, children: [master] }], "two"),
  ).toThrow(/structure/);
});

it("does not treat matching numeric ids from different projects as shared identity", () => {
  const { commands } = libraryChange(shared, [master], "two");
  expect(commands.map((c) => c.command)).toEqual([
    "node.create",
    "component.create",
  ]);
  const bad = { ...master, type: "INSTANCE" };
  expect(() => libraryChange({ ...shared, master: bad }, [], "two")).toThrow();
});
