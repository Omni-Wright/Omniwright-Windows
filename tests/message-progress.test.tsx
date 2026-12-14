import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { Message } from "../src/bindings";
import { MessageView } from "../src/ui/message";

vi.mock("../src/ui/blocks.tsx", () => ({
  providerName: () => "Provider",
  Blocks: () => <p>Draft response body</p>,
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps progress visible beside streamed content and reports quiet periods honestly", () => {
  vi.useFakeTimers();
  const [characters, setCharacters] = createSignal(128);
  const message: Message = {
    id: "running",
    conversationId: "conversation",
    role: "assistant",
    content: "Draft",
    status: "running",
    providerId: "google",
    modelId: null,
    category: null,
    routingReason: null,
    errorCode: null,
    providerConversationId: null,
    sequence: 1,
    createdAt: new Date().toISOString(),
    blocks: [
      {
        id: 1,
        node: {
          kind: "paragraph",
          text: "Draft",
          href: null,
          level: 0,
          language: "",
          start: null,
          checked: null,
          children: [],
          lines: [],
        },
      },
    ],
  };
  render(() => (
    <MessageView
      message={message}
      busy
      latest
      retry={() => {}}
      confirm={() => {}}
      imported={async () => {}}
      progress="Generating the next screen"
      generatedCharacters={characters()}
    />
  ));
  expect(screen.getByText("Draft response body")).toBeVisible();
  expect(screen.getByText(/Generating the next screen/)).toHaveTextContent(
    "128 characters received",
  );
  vi.advanceTimersByTime(16000);
  expect(screen.getByText(/No new output for 16s/)).toBeVisible();
  setCharacters(256);
  expect(screen.getByText(/256 characters received/)).toBeVisible();
  expect(screen.queryByText(/No new output for/)).toBeNull();
});
