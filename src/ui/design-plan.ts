import type { DesignCommand } from "@omniwright/uiux/src/ui/design-commands.ts";

type Fact = { value: string; source: { quote?: string; decisionId?: string } };
export type StudioDesignPlan = {
  kind: "product";
  platform: Fact;
  workflow: Fact;
  scope: Fact;
  depth: Fact & { value: "overview" | "detailed" };
  visualDirection: Fact;
  viewport: { width: number; height: number; reason: string };
  screens: { name: string; purpose: string }[];
  states: { name: string; screen: string; trigger: string; behavior: string }[];
  flows: { name: string; steps: string[] }[];
  designSystem: {
    colors: Record<
      | "primary"
      | "onPrimary"
      | "background"
      | "surface"
      | "text"
      | "muted"
      | "border"
      | "success"
      | "warning"
      | "error",
      string
    > &
      Partial<
        Record<"secondary" | "onSecondary" | "tertiary" | "onTertiary", string>
      >;
    fontFamily: string;
    typeScale: number[];
    spacing: number[];
    radii: number[];
  };
};
const text = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 2000;
export function validateStudioPlan(value: unknown): StudioDesignPlan {
  const plan = validateStoredPlan(value);
  const { colors, typeScale } = plan.designSystem;
  function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const x = parseInt(hex.slice(i, i + 2), 16) / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  if (typeScale.some((value) => value < 1))
    throw Error("Use positive type sizes.");
  for (const [a, b] of [
    ["text", "background"],
    ["text", "surface"],
    ["primary", "onPrimary"],
  ] as const) {
    const x = luminance(colors[a]),
      y = luminance(colors[b]);
    if ((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) < 4.5)
      throw Error(
        `Increase contrast between ${a} and ${b} to 4.5:1 for readable text.`,
      );
  }
  return plan;
}
export function validateStoredPlan(value: unknown): StudioDesignPlan {
  const p = value as StudioDesignPlan;
  const fail = () => {
    throw Error(
      "Return a design plan with agreed depth, visual direction, design system, screens, states and named flow steps.",
    );
  };
  if (
    !p ||
    p.kind !== "product" ||
    !["overview", "detailed"].includes(p.depth?.value) ||
    !["mobile", "web", "desktop", "responsive"].includes(p.platform?.value) ||
    ![p.platform, p.workflow, p.scope, p.depth, p.visualDirection].every(
      (f) =>
        text(f?.value) &&
        f.source &&
        (text(f.source.quote) || text(f.source.decisionId)),
    ) ||
    !p.viewport ||
    ![p.viewport.width, p.viewport.height].every(
      (n) => Number.isInteger(n) && n >= 120 && n <= 8192,
    ) ||
    !text(p.viewport.reason) ||
    !Array.isArray(p.screens) ||
    !p.screens.length ||
    p.screens.length > 20 ||
    !p.screens.every(
      (s) => text(s?.name) && s.name.length <= 200 && text(s.purpose),
    ) ||
    !Array.isArray(p.states) ||
    p.states.length > 80 ||
    !Array.isArray(p.flows) ||
    p.flows.length > 40
  )
    fail();
  const screens = new Set(p.screens.map((s) => s.name));
  const names = [...screens, ...p.states.map((s) => s?.name)];
  if (
    screens.size !== p.screens.length ||
    new Set(names).size !== names.length ||
    !p.states.every(
      (s) =>
        text(s?.name) &&
        s.name.length <= 200 &&
        screens.has(s.screen) &&
        text(s.trigger) &&
        text(s.behavior),
    ) ||
    !p.flows.every(
      (f) =>
        text(f?.name) &&
        Array.isArray(f.steps) &&
        f.steps.length >= 2 &&
        f.steps.length <= 30 &&
        f.steps.every((n) => names.includes(n)),
    ) ||
    (p.depth.value === "detailed" && (!p.states.length || !p.flows.length))
  )
    fail();
  const system = p.designSystem;
  if (
    !system ||
    !text(system.fontFamily) ||
    system.fontFamily.length > 100 ||
    Object.keys(system.colors ?? {}).length < 10 ||
    Object.keys(system.colors ?? {}).some(
      (key) =>
        ![
          "primary",
          "onPrimary",
          "background",
          "surface",
          "text",
          "muted",
          "border",
          "success",
          "warning",
          "error",
          "secondary",
          "onSecondary",
          "tertiary",
          "onTertiary",
        ].includes(key),
    ) ||
    !Object.values(system.colors ?? {}).every(
      (value) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value),
    ) ||
    ![
      "primary",
      "onPrimary",
      "background",
      "surface",
      "text",
      "muted",
      "border",
      "success",
      "warning",
      "error",
    ].every((k) =>
      /^#[\da-f]{6}$/i.test(
        system.colors?.[k as keyof typeof system.colors] ?? "",
      ),
    ) ||
    ![system.typeScale, system.spacing, system.radii].every(
      (scale) =>
        Array.isArray(scale) &&
        scale.length > 0 &&
        scale.length <= 16 &&
        scale.every((n) => Number.isFinite(n) && n >= 0 && n <= 256),
    )
  )
    fail();
  return structuredClone(p);
}

// Materialize shared tokens in the same atomic batch as the first screen.
export function studioFoundation(
  plan: StudioDesignPlan,
  previous?: StudioDesignPlan,
): DesignCommand[] {
  const collection = "Product design system";
  const values = {
    ...Object.fromEntries(
      Object.entries(plan.designSystem.colors).map(([key, value]) => [
        `Color/${key}`,
        value,
      ]),
    ),
    ...Object.fromEntries(
      plan.designSystem.typeScale.map((value, i) => [`Type/${i + 1}`, value]),
    ),
    ...Object.fromEntries(
      plan.designSystem.spacing.map((value, i) => [`Space/${i + 1}`, value]),
    ),
    ...Object.fromEntries(
      plan.designSystem.radii.map((value, i) => [`Radius/${i + 1}`, value]),
    ),
    "Type/Family": plan.designSystem.fontFamily,
  };
  const existing = new Set(
    previous
      ? [
          ...Object.keys(previous.designSystem.colors).map(
            (key) => `Color/${key}`,
          ),
          ...previous.designSystem.typeScale.map((_, i) => `Type/${i + 1}`),
          ...previous.designSystem.spacing.map((_, i) => `Space/${i + 1}`),
          ...previous.designSystem.radii.map((_, i) => `Radius/${i + 1}`),
          "Type/Family",
        ]
      : [],
  );
  return [
    ...(!previous
      ? [
          {
            command: "variable.createCollection",
            params: { name: collection },
            as: "_host_design_system",
          },
        ]
      : []),
    ...Object.entries(values).map(([name, value]) =>
      existing.has(name)
        ? {
            command: "variable.set",
            params: { variable: name, value },
          }
        : {
            command: "variable.create",
            params: {
              collection: previous
                ? collection
                : { $ref: "_host_design_system" },
              name,
              type: name.startsWith("Color/")
                ? "color"
                : typeof value === "number"
                  ? "number"
                  : "string",
              value,
            },
          },
    ),
  ];
}

type Layer = {
  locked?: boolean;
  pluginData?: Record<string, unknown>;
  id: string | number;
  type?: string;
  name?: string;
  visible?: boolean;
  interactions?: unknown;
  children?: Layer[];
};
export type PlanDocument = { pages: Layer[] };
export function studioDelivery(
  plan: StudioDesignPlan,
  document: PlanDocument,
  onIssue?: (label: string, frameId?: string | number) => void,
  cache?: Map<string, { source: string; targets: Set<string> }>,
) {
  const roots = document.pages
    .flatMap((page) => page.children ?? [])
    .filter(
      (node) =>
        node.visible !== false &&
        (!node.type ||
          ["FRAME", "COMPONENT"].includes(node.type.toUpperCase())),
    );
  const planned = (node: Layer) => {
    const original = node.pluginData?.["promptRouter.plannedFrame"];
    return typeof original === "string" ? original : node.name;
  };
  const byName = new Map(roots.map((node) => [planned(node), node]));
  const ids = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const root of roots) {
    const id = String(root.id);
    if (ids.has(id)) duplicateIds.add(id);
    ids.add(id);
  }
  const masters = new Set(
    roots
      .filter(
        (root) => root.pluginData?.["promptRouter.designFoundation"] === "1",
      )
      .flatMap((root) => root.children ?? [])
      .filter((child) => child.type?.toUpperCase() === "COMPONENT")
      .map((child) => String(child.id)),
  );
  function componentsCurrent(root: Layer) {
    const encoded = root.pluginData?.["promptRouter.plannedComponents"];
    if (encoded === undefined) return true;
    if (typeof encoded !== "string" || encoded.length > 8192) return false;
    try {
      const values = JSON.parse(encoded);
      return (
        Array.isArray(values) &&
        values.length > 0 &&
        values.every((id) => typeof id === "string" && masters.has(id))
      );
    } catch {
      return false;
    }
  }
  const ambiguous = new Set(
    roots.filter((node) => byName.get(planned(node)) !== node).map(planned),
  );
  for (const [name, root] of byName) {
    if (
      ambiguous.has(name) ||
      duplicateIds.has(String(root.id)) ||
      !componentsCurrent(root) ||
      (plan.depth.value === "detailed" &&
        !root.children?.some((child) => child.visible !== false))
    )
      byName.delete(name);
  }
  const pending = [...plan.screens, ...plan.states]
    .filter((item) => !byName.has(item.name))
    .map((item) => item.name);
  for (const name of pending) {
    const parent = plan.states.find((state) => state.name === name)?.screen;
    const matches = roots.filter((node) => planned(node) === name);
    const target =
      matches.length === 1
        ? matches[0]
        : parent
          ? byName.get(parent)
          : undefined;
    onIssue?.(name, target?.id);
  }
  function destinations(value: unknown, result: Set<string>) {
    if (!Array.isArray(value)) return;
    for (const interaction of value) {
      if (!interaction || interaction.enabled === false) continue;
      const actions = Array.isArray(interaction.actions)
        ? interaction.actions
        : [interaction.action];
      for (const action of actions) {
        if (!action) continue;
        const type = action.type ?? action.kind;
        if (
          ["navigate", "openOverlay", "swapOverlay"].includes(type) &&
          (typeof action.dest === "string" || typeof action.dest === "number")
        )
          result.add(String(action.dest));
        else if (["back", "closeOverlay", "close_overlay"].includes(type))
          result.add("$back");
        // A conditional requires playback with the correct variables.
      }
    }
  }
  const edges = new Map<string, Set<string>>();
  for (const name of new Set(plan.flows.flatMap((flow) => flow.steps))) {
    const root = byName.get(name);
    if (!root) continue;
    const key = String(root.id);
    const source = cache ? JSON.stringify([plan.depth.value, root]) : "";
    const previous = cache?.get(key);
    if (previous?.source === source) {
      edges.set(key, previous.targets);
      continue;
    }
    const targets = new Set<string>();
    function walk(node: Layer) {
      if (node.visible === false) return;
      if (node !== root || plan.depth.value !== "detailed")
        destinations(node.interactions, targets);
      node.children?.forEach(walk);
    }
    walk(root);
    edges.set(key, targets);
    cache?.set(key, { source, targets });
  }
  if (cache)
    for (const id of cache.keys()) if (!edges.has(id)) cache.delete(id);
  const missingLinks: string[] = [];
  for (const flow of plan.flows)
    for (let i = 1; i < flow.steps.length; i++) {
      const from = byName.get(flow.steps[i - 1]),
        to = byName.get(flow.steps[i]);
      if (!from || !to) continue;
      const targets = edges.get(String(from.id));
      if (
        !targets?.has(String(to.id)) &&
        !(
          targets?.has("$back") &&
          edges.get(String(to.id))?.has(String(from.id))
        )
      ) {
        const link = `${flow.steps[i - 1]} → ${flow.steps[i]}`;
        missingLinks.push(link);
        onIssue?.(link, from.id);
      }
    }
  return {
    pending,
    missingLinks,
    complete: !pending.length && !missingLinks.length,
  };
}
