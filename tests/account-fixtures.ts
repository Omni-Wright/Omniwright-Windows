import type { ProviderAccount } from "../src/bindings";
export function accountFixture(
  provider = "openai",
  id = "default",
  label = "Account 1",
  signedIn = true,
): ProviderAccount {
  return {
    id,
    provider,
    label,
    selected: id === "default",
    signedIn,
    email: null,
    emailSource: null,
    checkedAt: null,
    status: {
      id: provider,
      name: provider,
      state: signedIn ? "unverified" : "authentication_required",
      detail: "Controlled account fixture",
      enabled: true,
      installed: true,
      eligible: signedIn,
      lastSuccessfulAt: null,
      capabilities: ["text", "native-agent"],
      models: [],
      quota: "Not reported",
    },
    connection: {
      provider,
      binaryPath: null,
      reportedEmail: null,
      model: signedIn ? "first" : null,
      models: signedIn
        ? [
            {
              id: "first",
              name: "First model",
              reasoningEfforts: ["low", "high"],
              recommendedEffort: "low",
            },
            {
              id: "shared",
              name: "Second model",
              reasoningEfforts: [],
              recommendedEffort: null,
            },
            {
              id: "default",
              name: "Provider default",
              reasoningEfforts: [],
              recommendedEffort: null,
            },
          ]
        : [],
      autoRouting: false,
      checkedAt: null,
    },
    usage: {
      windows: [],
      credits: null,
      checkedAt: null,
      note: "Provider quota not reported.",
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
    },
  };
}

export function antigravityFixture(id = "default"): ProviderAccount {
  const account = accountFixture("google", id);
  account.connection.model = "gemini-4-argon-medium";
  account.connection.models = [
    ...["medium", "high", "low"].map((effort) => ({
      id: `gemini-4-argon-${effort}`,
      name: `Gemini 4 Argon (${effort.charAt(0).toUpperCase() + effort.slice(1)})`,
      reasoningEfforts: effort === "medium" ? ["low", "medium", "high"] : [],
      recommendedEffort: null,
    })),
    ...["high", "xhigh", "medium", "low"].map((effort) => ({
      id: `gemini-4-hydrogen-${effort}`,
      name: `Gemini 4 Hydrogen (${effort === "xhigh" ? "XHigh" : effort.charAt(0).toUpperCase() + effort.slice(1)})`,
      reasoningEfforts: [],
      recommendedEffort: null,
    })),
    {
      id: "gemini-pro-orchestrator-g1-pro",
      name: "Orchestrator (Argon)",
      reasoningEfforts: [],
      recommendedEffort: null,
    },
    {
      id: "gpt-oss-120b-medium",
      name: "GPT-OSS 120B (Medium)",
      reasoningEfforts: [],
      recommendedEffort: null,
    },
  ];
  return account;
}
