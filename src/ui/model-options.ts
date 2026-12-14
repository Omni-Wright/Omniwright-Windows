import type { AgentModel } from "../bindings";

export type ModelOption = {
  model: AgentModel;
  variants?: { effort: string; model: AgentModel }[];
};

const effortOrder = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

// Antigravity encodes thinking levels in model IDs. Keep those real IDs for
// requests; grouping is only a presentation concern, never a synthetic model.
export function modelOptions(
  provider: string,
  models: AgentModel[],
): ModelOption[] {
  const options: ModelOption[] = [];
  const groups = new Map<string, ModelOption>();
  for (const model of models) {
    if (
      model.id === "default" ||
      (provider === "openai" &&
        ["codex-auto-review", "gpt-reserve"].includes(model.id))
    )
      continue;
    const suffix =
      provider === "google"
        ? model.name.match(
            /^(.*?)\s+\((none|minimal|low|medium|high|xhigh|max|ultra)\)$/i,
          )
        : null;
    const effort = suffix?.[2].toLowerCase();
    if (!suffix || !effort || !model.id.toLowerCase().endsWith(`-${effort}`)) {
      options.push({ model });
      continue;
    }
    const key = `${model.id.slice(0, -(effort.length + 1))}:${suffix[1]}`;
    let option = groups.get(key);
    if (!option) {
      option = {
        model: {
          ...model,
          name: suffix[1],
          reasoningEfforts: [],
          recommendedEffort: null,
        },
        variants: [],
      };
      groups.set(key, option);
      options.push(option);
    }
    option.variants!.push({ effort, model });
  }
  for (const option of groups.values()) {
    option.variants!.sort(
      (a, b) => effortOrder.indexOf(a.effort) - effortOrder.indexOf(b.effort),
    );
    option.model.reasoningEfforts = option.variants!.map(
      (variant) => variant.effort,
    );
  }
  return options;
}
