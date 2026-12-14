// Controlled history pages; the real Chat and virtual message list render in the browser.
import { render } from "solid-js/web";
import { createSignal } from "solid-js";
import { Chat } from "../src/ui/chat";
import "../src/styles.css";
import "../src/workspace.css";

const fixture = window as any;
fixture.isTauri = true;
fixture.historyReads = [];
const messages = Array.from({ length: 250 }, (_, index) => ({
  id: `history-${index + 1}`,
  conversationId: "history",
  sequence: index + 1,
  role: index % 2 ? "assistant" : "user",
  content:
    `Recorded message ${index + 1}\n\n` +
    "Variable height content for the scrolling check. ".repeat(1 + (index % 8)),
  status: "complete",
  createdAt: new Date().toISOString(),
  blocks: [],
}));
fixture.__TAURI_INTERNALS__ = {
  invoke: async (command: string, args: any) => {
    if (command === "active_chats") return [];
    if (command === "context_status") return {};
    if (command !== "get_conversation")
      throw Error(`Unexpected fixture command: ${command}`);
    if (args.before) {
      fixture.historyReads.push(args.before);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const end = args.before ? args.before - 1 : messages.length;
    const start = Math.max(0, end - args.limit);
    return {
      id: "history",
      title: "History fixture",
      totalMessages: messages.length,
      messages: structuredClone(messages.slice(start, end)),
      hasMore: start > 0,
    };
  },
};
function History() {
  const [selected, select] = createSignal<string | null>("history");
  return (
    <div class="app-shell unified-workspace" style={{ height: "100vh" }}>
      <div
        class="design-brief-panel"
        style={{ width: "360px", height: "100%", display: "flex" }}
      >
        <Chat
          selected={selected()}
          select={select}
          workspace="design"
          mode="auto"
          setMode={() => {}}
          providers={[]}
          refreshChats={async () => {}}
          refreshProviders={async () => {}}
        />
      </div>
    </div>
  );
}
render(History, document.getElementById("root")!);
