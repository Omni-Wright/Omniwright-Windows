import assert from "node:assert/strict";

export function privateMediaFixture({ invoke, marker, contexts, requestCount }) {
  const records = new Map();
  let pending;
  const enabled = process.env.OMNIWRIGHT_QA_M1_FILES === "1";

  async function prepare(owner, page) {
    if (!enabled || owner === "G") return;
    const name = marker() + ".png";
    const data = await page.evaluate((token) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 8;
      const ctx = canvas.getContext("2d");
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = "#" + token.slice(i * 6, i * 6 + 6);
        ctx.fillRect(i * 2, 0, 2, 8);
      }
      return canvas.toDataURL("image/png").split(",")[1];
    }, name.slice(0, 24));
    const { conversationId } = contexts.get(owner);
    records.set(owner, {
      attachment: { name, mime: "image/png", data },
      conversationId,
      summary: marker(),
    });
  }

  function checkPrompt(owner, body) {
    if (!enabled) return true;
    const own = records.get(owner);
    return body.includes(own.attachment.data) && [...records.values()].every((row) =>
      row === own || ![row.attachment.data, row.attachment.name, row.summary].some((token) =>
        body.includes(token),
      ),
    );
  }

  function reply(body) {
    if (!pending || !body.includes("PRIOR CHECKPOINT:")) return;
    pending.sawOriginal = body.includes(pending.attachment.name);
    return pending.summary;
  }

  async function compact(owner, accountId, send) {
    if (!enabled) return;
    const row = records.get(owner);
    const { conversationId, attachment } = row;
    const { messages } = await invoke("get_conversation", { id: conversationId });
    const original = messages.find((m) => m.role === "user" && m.content.includes(attachment.name));
    assert(original);
    row.messageId = original.id;
    const { compactionKeepMessages } = await invoke("get_settings");
    assert(Number.isInteger(compactionKeepMessages) && compactionKeepMessages <= 20);
    for (let i = 0; i < Math.ceil(compactionKeepMessages / 2); i++)
      await send(conversationId, accountId, marker());
    pending = row;
    try {
      const status = await invoke("compact_conversation", {
        conversationId, accountId, provider: "api", modelId: "audit-model", reasoningEffort: null,
      });
      assert(row.sawOriginal && status.summary === row.summary && status.coveredMessages > 0);
    } finally {
      pending = undefined;
    }
  }

  async function inspect(owner, stage) {
    if (!enabled) return;
    const before = requestCount();
    for (const [source, row] of records) {
      const { conversationId, messageId, attachment, summary } = row;
      if (!messageId) continue;
      stage(owner + " search " + source + " image");
      const matches = await invoke("list_conversations", { query: attachment.name.split(".")[0] });
      assert.equal(matches.some((item) => item.id === conversationId), source === owner);
      if (source === owner) {
        stage(owner + " own attachment");
        const found = await invoke("message_images", { conversationId, messageId });
        assert.equal(found.length, 1);
        assert(found[0].name === attachment.name && found[0].data === attachment.data);
        stage(owner + " own checkpoint");
        const status = await invoke("context_status", { conversationId });
        assert(status.summary === summary && status.coveredMessages > 0);
      } else {
        for (const [command, args] of [
          ["message_images", { conversationId, messageId }],
          ["context_status", { conversationId }],
          ["clear_compaction", { conversationId }],
          ["update_conversation", { id: conversationId, data: { title: marker() } }],
        ]) {
          stage(owner + " denied " + source + " " + command);
          await assert.rejects(invoke(command, args), (e) => /NOT_FOUND|not found|does not exist/i.test(e.message));
        }
        stage(owner + " mixed attachment control");
        const own = contexts.get(owner);
        assert.deepEqual(await invoke("message_images", { conversationId: own.conversationId, messageId }), []);
      }
    }
    assert.equal(requestCount(), before);
  }

  return {
    enabled, prepare, compact, inspect, reply, checkPrompt,
    images: (owner) => enabled && owner ? [records.get(owner).attachment] : [],
  };
}
