import { expect, it } from "vitest";
import {
  studioDelivery,
  studioFoundation,
  validateStudioPlan,
  type PlanDocument,
} from "../src/ui/design-plan";
import { validateDesign } from "@omniwright/uiux/src/ui/design-document.ts";
import { designPlanFixture as plan } from "./design-plan-fixture";

it("requires depth, visual direction, real shared tokens and relevant state flows for detailed UX", () => {
  expect(validateStudioPlan(plan)).toEqual(plan);
  for (const key of [
    "depth",
    "visualDirection",
    "designSystem",
    "states",
    "flows",
  ] as const) {
    const invalid: any = structuredClone(plan);
    delete invalid[key];
    expect(() => validateStudioPlan(invalid)).toThrow();
  }
  expect(() => validateStudioPlan({ ...plan, states: [] })).toThrow();
  expect(() =>
    validateStudioPlan({
      ...plan,
      flows: [{ name: "Broken", steps: ["Plan Home", "Unplanned"] }],
    }),
  ).toThrow();
  expect(
    validateStudioPlan({
      ...plan,
      depth: { ...plan.depth, value: "overview" },
      states: [],
      flows: [],
    }).states,
  ).toEqual([]);
});
it("keeps the design plan across archive validation and creates one coherent native token collection", () => {
  expect(
    validateDesign({
      version: 1,
      screens: [],
      studio: { data: btoa("PK\x03\x04project") },
      designPlan: plan,
    }).designPlan,
  ).toEqual(plan);
  const commands = studioFoundation(plan);
  expect(commands[0].command).toBe("variable.createCollection");
  expect(
    commands.filter((c) => c.command === "variable.createCollection"),
  ).toHaveLength(1);
  expect(
    commands.find((c) => c.params.name === "Color/primary")?.params.value,
  ).toBe(plan.designSystem.colors.primary);
  expect(
    commands.find((c) => c.params.name === "Type/Family")?.params.value,
  ).toBe("Inter");
});
it("accepts coordinated optional accents while rejecting unknown or malformed palette entries", () => {
  const accented = structuredClone(plan);
  accented.designSystem.colors = {
    ...accented.designSystem.colors,
    secondary: "#B65C4A",
    onSecondary: "#FFFFFF",
    tertiary: "#739B65",
    onTertiary: "#172317",
  };
  expect(validateStudioPlan(accented)).toEqual(accented);
  expect(
    studioFoundation(accented).some((c) => c.params.name === "Color/secondary"),
  ).toBe(true);
  expect(() =>
    validateStudioPlan({
      ...accented,
      designSystem: {
        ...accented.designSystem,
        colors: { ...accented.designSystem.colors, unrelated: "#FFFFFF" },
      },
    }),
  ).toThrow();
  expect(() =>
    validateStudioPlan({
      ...accented,
      designSystem: {
        ...accented.designSystem,
        colors: { ...accented.designSystem.colors, secondary: "blue" },
      },
    }),
  ).toThrow();
});
it("rejects unreadable new plans and empty or ambiguous detailed screens", () => {
  const bad = structuredClone(plan);
  bad.designSystem.typeScale = [0];
  expect(() => validateStudioPlan(bad)).toThrow();
  bad.designSystem.typeScale = [16];
  bad.designSystem.colors.text = bad.designSystem.colors.background;
  expect(() => validateStudioPlan(bad)).toThrow();
  bad.designSystem.colors.text = "#eaeaea";
  expect(() => validateStudioPlan(bad)).toThrow(/contrast/);
  const frames = [...plan.screens, ...plan.states].map(({ name }, i) => ({
    id: i + 1,
    name,
    children: [],
    interactions: [{ action: i === 2 ? { type: "back" } : { dest: i + 2 } }],
  }));
  expect(
    studioDelivery(plan, { pages: [{ id: 0, children: frames }] }).complete,
  ).toBe(false);
  const duplicate = { id: 12, name: "Plan Home", children: [{ id: 16 }] };
  expect(
    studioDelivery(plan, {
      pages: [{ id: 0, children: [duplicate, { ...duplicate, id: 13 }] }],
    }).pending,
  ).toContain("Plan Home");
});
it("reuses unaffected frame links and checks durable shared components", () => {
  const children = [
    {
      id: 1,
      name: "Plan Home",
      pluginData: { "promptRouter.plannedComponents": '["10"]' },
      children: [
        { id: 4, interactions: [{ action: { type: "navigate", dest: 2 } }] },
      ],
    },
    {
      id: 2,
      name: "Plan Add",
      children: [
        { id: 5, interactions: [{ action: { type: "openOverlay", dest: 3 } }] },
      ],
    },
    {
      id: 3,
      name: "Plan Add / Meal selector",
      children: [
        { id: 6, interactions: [{ action: { type: "closeOverlay" } }] },
      ],
    },
    {
      id: 9,
      name: "Board",
      pluginData: { "promptRouter.designFoundation": "1" },
      children: [{ id: 10, type: "COMPONENT", name: "Primary button" }],
    },
  ];
  const document: PlanDocument = { pages: [{ id: 0, children }] };
  const cache = new Map<string, { source: string; targets: Set<string> }>();
  const check = () => studioDelivery(plan, document, undefined, cache);
  expect(check().complete).toBe(true);
  const home = cache.get("1");
  const add = cache.get("2");
  document.pages[0].children![1].children![0].interactions = [];
  expect(check().complete).toBe(false);
  expect(cache.get("1")).toBe(home);
  expect(cache.get("2")).not.toBe(add);
  children[3].children[0].id = 11;
  expect(check().pending).toEqual(["Plan Home"]);
  children[3].children[0].id = 10;
  expect(check().pending).toEqual([]);
  children[2].id = 2;
  expect(check().pending).toEqual(["Plan Add", "Plan Add / Meal selector"]);
});
it("does not complete a detailed design after only main screens or unconnected state artwork", () => {
  const document: PlanDocument = {
    pages: [
      {
        id: 1,
        children: [
          { id: 2, name: "Plan Home", children: [{ id: 12 }] },
          { id: 3, name: "Plan Add", children: [{ id: 13 }] },
        ],
      },
    ],
  };
  const issues = new Map<string, string | number | undefined>();
  expect(
    studioDelivery(plan, document, (label, id) => issues.set(label, id)),
  ).toMatchObject({
    complete: false,
    pending: ["Plan Add / Meal selector"],
  });
  expect(issues.get("Plan Add / Meal selector")).toBe(3);
  expect(issues.get("Plan Home → Plan Add")).toBe(2);
  document.pages[0].children!.push({
    id: 4,
    name: "Plan Add / Meal selector",
    children: [{ id: 14 }],
  });
  expect(studioDelivery(plan, document)).toMatchObject({
    complete: false,
    pending: [],
  });
  document.pages[0].children![0].children![0].interactions = [
    { actions: [{ type: "scrollTo", dest: 3 }] },
    {
      actions: [{ type: "setVariable", variable: "note", value: { dest: 3 } }],
    },
  ];
  expect(studioDelivery(plan, document).missingLinks).toContain(
    "Plan Home \u2192 Plan Add",
  );
  document.pages[0].children![0].children![0].interactions = [
    { actions: [{ type: "navigate", dest: 3 }] },
  ];
  document.pages[0].children![1].children![0].interactions = [
    { actions: [{ type: "openOverlay", dest: 4 }] },
  ];
  document.pages[0].children![2].children![0].interactions = [
    { actions: [{ type: "closeOverlay" }] },
  ];
  expect(studioDelivery(plan, document)).toEqual({
    complete: true,
    pending: [],
    missingLinks: [],
  });
  document.pages[0].children![0].type = "TEXT";
  expect(studioDelivery(plan, document).pending).toContain("Plan Home");
  document.pages[0].children![0].type = "FRAME";
  document.pages[0].children![0].interactions = [];
  document.pages[0].children![0].children = [
    {
      id: 5,
      visible: false,
      interactions: [{ actions: [{ type: "navigate", dest: 3 }] }],
    },
  ];
  expect(studioDelivery(plan, document).complete).toBe(false);
  document.pages[0].children![0].children![0].visible = true;
  expect(studioDelivery(plan, document).complete).toBe(true);
  Object.assign(document.pages[0].children![0], {
    name: "Custom title",
    pluginData: { "promptRouter.plannedFrame": "Plan Home" },
  });
  expect(studioDelivery(plan, document).complete).toBe(true);
  document.pages[0].children![0].children![0].interactions = [];
  issues.clear();
  studioDelivery(plan, document, (label, id) => issues.set(label, id));
  expect(issues.get("Plan Home → Plan Add")).toBe(2);
  document.pages[0].children!.push({
    id: 8,
    name: "Plan Home",
    children: [{ id: 9 }],
  });
  issues.clear();
  studioDelivery(plan, document, (label, id) => issues.set(label, id));
  expect(issues.has("Plan Home")).toBe(true);
  expect(issues.get("Plan Home")).toBeUndefined();
});
