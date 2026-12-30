import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { MessageView } from "../src/ui/message";
import type { Message } from "../src/bindings";
const mocks = vi.hoisted(() => ({ call: vi.fn(async () => null) }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = { ...mocks, errorMessage: String };
    return { ...api, ownerCall: () => api.call };
  })(),
);
it("exports the actual response through the chosen format and does not claim a cancelled save", async () => {
  const message: Message = {
    id: "answer",
    conversationId: "chat",
    role: "assistant",
    content: "Name,Value\nExample,42",
    status: "complete",
    providerId: "openai",
    modelId: "test",
    category: null,
    routingReason: null,
    errorCode: null,
    providerConversationId: null,
    createdAt: new Date().toISOString(),
    sequence: 2,
    blocks: [],
  };
  render(() => (
    <MessageView
      message={message}
      busy={false}
      latest={true}
      retry={() => {}}
      confirm={() => {}}
      imported={async () => {}}
    />
  ));
  fireEvent.click(screen.getByRole("button", { name: "Save response" }));
  fireEvent.click(screen.getByRole("button", { name: "Excel · table" }));
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith("export_response", {
      format: "xlsx",
      text: message.content,
    }),
  );
  expect(screen.queryByText(/Saved a copy to/)).toBeNull();
});
