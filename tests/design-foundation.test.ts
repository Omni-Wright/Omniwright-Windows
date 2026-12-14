import { expect, it } from "vitest";
import {
  studioFoundationBoard,
  studioFoundationName,
} from "../src/ui/design-foundation";
import { studioFoundation } from "../src/ui/design-plan";
import { designPlanFixture as plan } from "./design-plan-fixture";

const empty = { pages: [{ children: [] }] };
function scene() {
  const commands = studioFoundationBoard(plan, empty);
  return {
    pages: [
      {
        children: [
          {
            id: "board",
            name: studioFoundationName,
            type: "FRAME",
            pluginData: { "promptRouter.designFoundation": "1" },
            children: commands
              .filter((c) => c.command === "node.create")
              .map((c, i) => ({
                id: `child-${i}`,
                name: String(c.params.name),
                locked: false,
              })),
          },
        ],
      },
    ],
  };
}

it("creates an editable foundation from the confirmed tokens within one native batch", () => {
  const commands = studioFoundationBoard(plan, empty);
  expect(commands[0]).toMatchObject({
    command: "frame.create",
    params: { name: studioFoundationName, x: -1280, width: 1120 },
  });
  expect(commands.filter((c) => c.command === "component.create")).toHaveLength(
    3,
  );
  expect(
    commands
      .filter((c) => c.command === "node.create")
      .every((c) => c.params.parent),
  ).toBe(true);
  const swatches = commands.filter(
    (c) =>
      String(c.params.name).startsWith("Design system / Swatch ") &&
      !String(c.params.name).startsWith("Design system / Swatch label"),
  );
  expect(swatches).toHaveLength(10);
  for (const [role, value] of Object.entries(plan.designSystem.colors)) {
    expect(
      swatches.find((c) => c.params.name === `Design system / Swatch ${role}`)
        ?.params.props,
    ).toMatchObject({
      fill: { $var: `${studioFoundationName}/Color/${role}` },
    });
    expect(
      commands.some((c) => JSON.stringify(c).includes(value.toUpperCase())),
    ).toBe(true);
  }
  expect(
    commands.find((c) => c.params.name === "Design system / Type Heading")
      ?.params.props,
  ).toMatchObject({ fontFamily: "Inter", fontSize: 24 });
  const largest = structuredClone(plan);
  largest.designSystem.colors = {
    ...largest.designSystem.colors,
    secondary: "#772244",
    onSecondary: "#FFFFFF",
    tertiary: "#557733",
    onTertiary: "#FFFFFF",
  };
  for (const scale of ["typeScale", "spacing", "radii"] as const)
    largest.designSystem[scale] = Array.from({ length: 16 }, (_, i) => i * 16);
  const largestBoard = studioFoundationBoard(largest, empty);
  expect(
    largestBoard.length + studioFoundation(largest).length,
  ).toBeLessThanOrEqual(200);
  expect(
    largestBoard.filter(
      (c) =>
        String(c.params.name).startsWith("Design system / Swatch ") &&
        !String(c.params.name).startsWith("Design system / Swatch label"),
    ),
  ).toHaveLength(14);
  expect(
    largestBoard.every((c) => !/delete|import|image|network/.test(c.command)),
  ).toBe(true);
});

it("reuses its marked board and changes only unlocked generated children on explicit revisions", () => {
  const document = scene();
  expect(studioFoundationBoard(plan, document)).toEqual([]);
  expect(studioFoundationBoard(plan, document, plan)).toEqual([]);
  const child = document.pages[0].children[0].children.find(
    (n) => n.name === "Design system / Primary button label",
  )!;
  child.locked = true;
  const revised = structuredClone(plan);
  revised.designSystem.colors.primary = "#884422";
  const updates = studioFoundationBoard(revised, document, plan);
  expect(updates.every((c) => c.command === "node.set")).toBe(true);
  expect(updates.some((c) => c.params.id === child.id)).toBe(false);
  expect(
    updates.find((c) => c.params.id === "board")?.params.props,
  ).not.toHaveProperty("x");
  expect(
    updates.some((c) => JSON.stringify(c.params.props).includes("#884422")),
  ).toBe(true);
  document.pages[0].children[0].pluginData["promptRouter.designFoundation"] =
    "";
  expect(studioFoundationBoard(revised, document, plan)[0].command).toBe(
    "frame.create",
  );
});
