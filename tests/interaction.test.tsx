import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { QuestionCard } from "../src/ui/interaction";
import type { InteractionRequest } from "../src/bindings";

beforeEach(cleanup);
const request: InteractionRequest = {
  id: "decision-1",
  conversationId: "task-1",
  messageId: "assistant-1",
  status: "pending",
  reply: null,
  createdAt: "2026-11-20T00:00:00Z",
  tool: {
    name: "request_user_input",
    question: "Which repository should receive the change?",
    why: "The destination changes where the files will be written.",
    options: [
      { label: "Website", description: "Update the public site." },
      { label: "Desktop", description: "Update the desktop app." },
    ],
  },
};

it("does not turn a suggested/default choice or elapsed time into an answer", () => {
  const reply = vi.fn(async () => {});
  render(() => <QuestionCard request={request} busy={false} reply={reply} />);
  expect(
    screen
      .getAllByRole("radio")
      .every((radio) => !(radio as HTMLInputElement).checked),
  ).toBe(true);
  expect(
    screen.getByRole("button", { name: "Answer & continue" }),
  ).toBeDisabled();
  fireEvent.submit(screen.getByRole("form", { name: "Pending question" }));
  expect(reply).not.toHaveBeenCalled();
});

it("submits an explicit selected answer associated with this request", async () => {
  const reply = vi.fn(async () => {});
  render(() => <QuestionCard request={request} busy={false} reply={reply} />);
  fireEvent.click(screen.getByRole("radio", { name: /Desktop/ }));
  fireEvent.click(screen.getByRole("button", { name: "Answer & continue" }));
  expect(reply).toHaveBeenCalledWith({
    requestId: "decision-1",
    kind: "answer",
    content: "Desktop",
  });
});

it.each([
  ["Explain choices", "explain"],
  ["Decide for me", "delegate"],
  ["Cancel task", "cancel"],
] as const)(
  "keeps %s distinct from an answer or action approval",
  async (label, kind) => {
    const reply = vi.fn(async () => {});
    render(() => <QuestionCard request={request} busy={false} reply={reply} />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(reply).toHaveBeenCalledWith({
      requestId: "decision-1",
      kind,
      content: null,
    });
  },
);

it("accepts a free-text follow-up without selecting an answer and can revise the objective", async () => {
  const reply = vi.fn(async () => {});
  render(() => <QuestionCard request={request} busy={false} reply={reply} />);
  fireEvent.click(screen.getByRole("radio", { name: /Website/ }));
  fireEvent.input(screen.getByRole("textbox"), {
    target: { value: "What does public site mean?" },
  });
  expect(
    screen
      .getAllByRole("radio")
      .some((radio) => (radio as HTMLInputElement).checked),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Explain choices" }));
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "explain",
      content: "What does public site mean?",
    }),
  );
  fireEvent.input(screen.getByRole("textbox"), {
    target: { value: "Only explain the existing architecture" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Change request" }));
  expect(reply).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "revise",
      content: "Only explain the existing architecture",
    }),
  );
});
