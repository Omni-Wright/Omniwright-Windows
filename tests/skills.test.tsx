import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { Skills } from "../src/ui/skills";
import type { SkillSettings } from "../src/ui/api";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      ...mocks,
      errorMessage: (error: unknown) =>
        error instanceof Error ? error.message : String(error),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
let saved: SkillSettings;
beforeEach(() => {
  saved = {
    enabled: ["documents", "pdf", "presentations", "spreadsheets"],
    nativeWebSearch: false,
    codexSearchMode: "cached",
  };
  mocks.call.mockReset();
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "skill_settings") return structuredClone(saved);
    if (command === "builtin_skills")
      return ["documents", "pdf", "presentations", "spreadsheets"].map(
        (id) => ({
          id,
          name: id,
          description: `${id} guidance`,
          instructions: `Instructions for ${id}`,
        }),
      );
    if (command === "save_skill_settings") {
      saved = structuredClone(args.settings);
      return structuredClone(saved);
    }
    throw Error(`Unexpected command: ${command}`);
  });
});
it("manages built-in skills and native search without sending inference", async () => {
  render(() => <Skills />);
  const pdf = await screen.findByRole("checkbox", { name: "pdf" });
  expect(pdf).toBeChecked();
  fireEvent.click(pdf);
  await waitFor(() => expect(saved.enabled).not.toContain("pdf"));
  await waitFor(() => expect(pdf).toBeEnabled());
  const search = screen.getByRole("checkbox", {
    name: "Allow native web search by default",
  });
  expect(search).not.toBeChecked();
  expect(screen.getByLabelText("Codex web search")).toBeEnabled();
  fireEvent.click(search);
  await waitFor(() =>
    expect(screen.getByLabelText("Codex web search")).toBeEnabled(),
  );
  fireEvent.change(screen.getByLabelText("Codex web search"), {
    target: { value: "live" },
  });
  await waitFor(() => expect(saved.codexSearchMode).toBe("live"));
  expect(
    mocks.call.mock.calls.every(([command]) =>
      ["builtin_skills", "skill_settings", "save_skill_settings"].includes(
        command,
      ),
    ),
  ).toBe(true);
});
it("keeps the saved skill selection when persistence fails", async () => {
  render(() => <Skills />);
  const pdf = await screen.findByRole("checkbox", { name: "pdf" });
  mocks.call.mockRejectedValueOnce(Error("Database unavailable"));
  fireEvent.click(pdf);
  await screen.findByRole("alert");
  expect(saved.enabled).toContain("pdf");
  expect(pdf).toBeChecked();
});
