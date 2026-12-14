import type { DesignCommand } from "@omniwright/uiux/src/ui/design-commands.ts";
import type { StudioDesignPlan } from "./design-plan";

export const studioFoundationName = "Product design system";
type Layer = {
  id: string | number;
  name?: string;
  type?: string;
  locked?: boolean;
  pluginData?: Record<string, unknown>;
  children?: Layer[];
};
type Document = { pages: { children?: Layer[] }[] };

// Call after studioFoundation; paint bindings keep this board tied to the shared collection.
export function studioFoundationBoard(
  plan: StudioDesignPlan,
  document: Document,
  previous?: StudioDesignPlan,
): DesignCommand[] {
  const board = document.pages
    .flatMap((page) => page.children ?? [])
    .find(
      (node) =>
        node.pluginData?.["promptRouter.designFoundation"] === "1" &&
        node.type?.toUpperCase() === "FRAME",
    );
  if (
    board?.locked ||
    (board &&
      (!previous ||
        (JSON.stringify(plan.designSystem) ===
          JSON.stringify(previous.designSystem) &&
          plan.visualDirection.value === previous.visualDirection.value)))
  )
    return [];

  const system = plan.designSystem;
  const color = (role: keyof typeof system.colors) => ({
    $var: `${studioFoundationName}/Color/${role}`,
  });
  const sizes = (scale: number[]) => {
    const sorted = [...scale].sort((a, b) => a - b);
    return [sorted[0], sorted[Math.floor(sorted.length / 2)], sorted.at(-1)!];
  };
  const type = sizes(system.typeScale),
    space = sizes(system.spacing),
    radius = sizes(system.radii);
  const commands: DesignCommand[] = [];
  const parent = board?.id ?? { $ref: "_host_foundation_board" };
  if (!board)
    commands.push({
      command: "frame.create",
      as: "_host_foundation_board",
      params: {
        name: studioFoundationName,
        x: -1280,
        y: 0,
        width: 1120,
        height: 830,
        select: false,
        props: {
          fill: color("background"),
          cornerRadius: radius[2],
          pluginData: { "promptRouter.designFoundation": "1" },
        },
      },
    });
  else
    commands.push({
      command: "node.set",
      params: {
        id: board.id,
        props: {
          width: 1120,
          height: 830,
          fill: color("background"),
          cornerRadius: radius[2],
        },
      },
    });

  const controls = [
    ["Primary button", "Primary button label", 776, 256],
    ["Secondary button", "Secondary button label", 942, 256],
    ["Input", "Input placeholder", 776, 350],
  ] as const;
  function layer(
    key: string,
    kind: "rectangle" | "text",
    x: number,
    y: number,
    width: number,
    height: number,
    props: Record<string, unknown>,
  ) {
    const name = `Design system / ${key}`;
    const control = controls.findIndex(([box]) => box === key);
    const labelOf = controls.findIndex(([, label]) => label === key);
    const master =
      labelOf < 0
        ? undefined
        : board?.children?.find(
            (node) =>
              node.name === "Design system / " + controls[labelOf][0] &&
              node.type?.toUpperCase() === "COMPONENT",
          );
    if (master?.locked) return;
    const nested = labelOf >= 0 && (!board || !!master);
    if (nested) {
      x -= controls[labelOf][2];
      y -= controls[labelOf][3];
    }
    const existing = (master ?? board)?.children?.find(
      (node) => node.name === name,
    );
    if (existing?.locked) return;
    commands.push(
      existing
        ? {
            command: "node.set",
            params: {
              id: existing.id,
              props: { x, y, width, height, visible: true, ...props },
            },
          }
        : {
            command: "node.create",
            ...(!board && control >= 0
              ? { as: "_host_control_" + control }
              : {}),
            params: {
              parent: nested
                ? (master?.id ?? { $ref: "_host_control_" + labelOf })
                : parent,
              type: !board && control >= 0 ? "frame" : kind,
              name,
              x,
              y,
              width,
              height,
              select: false,
              props: { visible: true, ...props },
            },
          },
    );
  }
  function label(
    key: string,
    characters: string,
    x: number,
    y: number,
    width: number,
    size = 12,
    fill: unknown = color("text"),
    weight = 500,
    height = size * 1.5,
    align = "left",
  ) {
    layer(key, "text", x, y, width, height, {
      characters,
      fontFamily: system.fontFamily,
      fontSize: size,
      fontVariations: { wght: weight },
      fill,
      textAutoResize: "truncate",
      textAlign: align,
      lineHeight: "140%",
    });
  }
  function card(key: string, x: number, width: number) {
    layer(key, "rectangle", x, 160, width, 484, {
      fill: color("surface"),
      stroke: color("border"),
      strokeWeight: 1,
      cornerRadius: radius[2],
    });
  }
  label("Eyebrow", "DESIGN FOUNDATION", 32, 28, 600, 12, color("primary"), 700);
  label(
    "Title",
    "One system. Every screen.",
    32,
    53,
    1056,
    34,
    color("text"),
    650,
    48,
  );
  label(
    "Direction",
    plan.visualDirection.value,
    32,
    108,
    1056,
    14,
    color("muted"),
    400,
    40,
  );
  card("Palette card", 32, 320);
  card("Typography card", 376, 352);
  card("Components card", 752, 336);
  label(
    "Palette heading",
    "01 / Color palette",
    48,
    180,
    288,
    15,
    color("text"),
    650,
  );
  const roles: (keyof typeof system.colors)[] = [
    "primary",
    "onPrimary",
    ...(["secondary", "onSecondary", "tertiary", "onTertiary"] as const).filter(
      (role) => system.colors[role],
    ),
    "background",
    "surface",
    "text",
    "muted",
    "border",
    "success",
    "warning",
    "error",
  ];
  if (board && previous)
    for (const role of [
      "secondary",
      "onSecondary",
      "tertiary",
      "onTertiary",
    ] as const)
      if (!system.colors[role] && previous.designSystem.colors[role])
        for (const name of [
          `Design system / Swatch ${role}`,
          `Design system / Swatch label ${role}`,
        ]) {
          const old = board.children?.find((node) => node.name === name);
          if (old && !old.locked)
            commands.push({
              command: "node.set",
              params: { id: old.id, props: { visible: false } },
            });
        }
  const swatchHeight = roles.length > 10 ? 26 : 34;
  const swatchStep = roles.length > 10 ? 58 : 80;
  for (const [i, role] of roles.entries()) {
    const x = 48 + (i % 2) * 152,
      y = 222 + Math.floor(i / 2) * swatchStep;
    layer(`Swatch ${role}`, "rectangle", x, y, 136, swatchHeight, {
      fill: color(role),
      stroke: color("border"),
      strokeWeight: 1,
      cornerRadius: radius[0],
    });
    label(
      `Swatch label ${role}`,
      `${role}  ${system.colors[role]!.toUpperCase()}`,
      x,
      y + swatchHeight + 5,
      136,
      11,
      color("muted"),
      500,
      24,
    );
  }

  label(
    "Typography heading",
    "02 / Typography",
    396,
    180,
    312,
    15,
    color("text"),
    650,
  );
  const samples = [
    {
      key: "Heading",
      size: type[2],
      y: 230,
      text: "Design with intent.",
      height: 104,
    },
    {
      key: "Body",
      size: type[1],
      y: 372,
      text: "Clear words. A steady rhythm.\nA consistent experience, everywhere.",
      height: 76,
    },
    {
      key: "Label",
      size: type[0],
      y: 496,
      text: "SMALL DETAILS, SHARED RULES",
      height: 44,
    },
  ];
  for (const sample of samples) {
    label(
      `${sample.key} caption`,
      `${sample.key} / ${system.fontFamily} / ${sample.size}px`,
      396,
      sample.y - 12,
      312,
      11,
      color("muted"),
    );
    label(
      `Type ${sample.key}`,
      sample.text,
      396,
      sample.y + 16,
      312,
      Math.max(8, Math.min(sample.size, sample.key === "Heading" ? 48 : 24)),
      color("text"),
      sample.key === "Heading" ? 650 : 450,
      sample.height,
    );
  }
  label(
    "Type scale",
    `Type scale / ${system.typeScale.join(" · ")} px\nLarge type is scaled to fit this preview.`,
    396,
    574,
    312,
    11,
    color("muted"),
    400,
    52,
  );

  label(
    "Components heading",
    "03 / Component language",
    776,
    180,
    288,
    15,
    color("text"),
    650,
  );
  label(
    "Controls caption",
    "Actions and inputs use the same shared tokens",
    776,
    214,
    288,
    11,
    color("muted"),
  );
  layer("Primary button", "rectangle", 776, 256, 150, 44, {
    fill: color("primary"),
    cornerRadius: radius[1],
  });
  label(
    "Primary button label",
    "Primary action",
    784,
    268,
    134,
    13,
    color("onPrimary"),
    650,
    20,
    "center",
  );
  layer("Secondary button", "rectangle", 942, 256, 122, 44, {
    fill: color("surface"),
    stroke: color("primary"),
    strokeWeight: 1,
    cornerRadius: radius[1],
  });
  label(
    "Secondary button label",
    "Secondary",
    950,
    268,
    106,
    13,
    color("primary"),
    650,
    20,
    "center",
  );
  label("Input caption", "Input / default", 776, 326, 288, 11, color("muted"));
  layer("Input", "rectangle", 776, 350, 288, 48, {
    fill: color("background"),
    stroke: color("border"),
    strokeWeight: 1,
    cornerRadius: radius[1],
  });
  label(
    "Input placeholder",
    "Search or enter a value…",
    792,
    364,
    256,
    13,
    color("muted"),
    400,
    22,
  );
  label(
    "Status caption",
    "Feedback / visible, specific, consistent",
    776,
    430,
    288,
    11,
    color("muted"),
  );
  for (const [i, [role, copy]] of (
    [
      ["success", "✓  Changes saved"],
      ["warning", "!  Check before continuing"],
      ["error", "×  Something needs attention"],
    ] as const
  ).entries()) {
    layer(`${role} indicator`, "rectangle", 776, 465 + i * 44, 4, 27, {
      fill: color(role),
      cornerRadius: 2,
    });
    label(
      `${role} feedback`,
      copy,
      792,
      467 + i * 44,
      312,
      13,
      color(role),
      550,
      24,
    );
  }

  layer("Rhythm card", "rectangle", 32, 668, 1056, 130, {
    fill: color("surface"),
    stroke: color("border"),
    strokeWeight: 1,
    cornerRadius: radius[2],
  });
  label(
    "Spacing heading",
    `Spacing / ${system.spacing.join(" · ")} px`,
    48,
    686,
    536,
    12,
    color("muted"),
    600,
    30,
  );
  label(
    "Radii heading",
    `Corner radii / ${system.radii.join(" · ")} px`,
    644,
    686,
    460,
    12,
    color("muted"),
    600,
    30,
  );
  for (const [i, name] of ["Small", "Base", "Large"].entries()) {
    const x = 48 + i * 172;
    layer(
      `Spacing ${name}`,
      "rectangle",
      x,
      732,
      Math.max(4, Math.min(space[i] * 4, 144)),
      12,
      { fill: color("primary"), cornerRadius: 2 },
    );
    label(
      `Spacing label ${name}`,
      `${name} / ${space[i]}px`,
      x,
      754,
      160,
      11,
      color("muted"),
    );
    layer(`Radius ${name}`, "rectangle", 644 + i * 152, 728, 42, 42, {
      fill: color("background"),
      stroke: color("primary"),
      strokeWeight: 1,
      cornerRadius: radius[i],
    });
    label(
      `Radius label ${name}`,
      `${name}\n${radius[i]}px`,
      696 + i * 152,
      730,
      90,
      11,
      color("muted"),
      500,
      36,
    );
  }
  if (!board)
    controls.forEach((_, i) =>
      commands.push({
        command: "component.create",
        params: { ids: [{ $ref: "_host_control_" + i }] },
      }),
    );
  return commands;
}
