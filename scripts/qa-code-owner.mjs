import assert from "node:assert/strict";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

// Stores inert local configurations. No MCP program or scheduled model run is started.
export function checkCodeOwners({ invoke, stage, requests, marker }) {
  const samples = new Map();
  const privateValues = [];
  function args(sample) {
    return { conversationId: sample.conversationId };
  }

  async function seed(owner, project, expectedFolder) {
    stage("seed Code stores for " + owner);
    const { conversationId, root } = project;
    assert.equal(root.replace(/^\\\\\?\\/, ""), expectedFolder);
    const path = "context-" + marker() + ".txt";
    const source = marker();
    const file = join(root, path);
    writeFileSync(file, source, { flag: "wx" });
    try {
      const pinned = await invoke("code_agent_share", { conversationId, path });
      assert.equal(pinned.shared[path].content, source);
    } finally {
      unlinkSync(file);
    }
    privateValues.push(path, source);
    const server = await invoke("code_mcp_save", {
      conversationId,
      server: {
        id: "", name: "qa-" + marker(), projectId: null, transport: "local",
        command: "omniwright-fixture-never-started", args: [marker()],
        env: {}, url: "", headers: {}, enabled: false, revision: 0,
      },
    });
    const midday = new Date(Date.now() + 12 * 60 * 60 * 1000)
      .toISOString().slice(11, 16);
    const schedule = await invoke("code_schedule_save", {
      conversationId,
      schedule: {
        id: "", conversationId, name: marker(), prompt: marker(),
        selection: { provider: "auto" }, frequency: "daily", expression: midday,
        timezone: "UTC", enabled: true, nextAt: null, revision: 0,
        history: [], updatedAt: "",
      },
    });
    assert.equal(schedule.enabled, true);
    assert(schedule.nextAt);
    // Start far enough ahead of the dispatch cutoff to leave a deterministic fixture.
    assert(Date.parse(schedule.nextAt) - Date.now() > 60_000);
    const terminalTag = marker();
    assert.match(terminalTag, /^[a-f0-9]{32}$/);
    stage("start isolated Code terminal for " + owner);
    const terminal = await invoke("code_terminal_open", {
      conversationId, rows: 20, cols: 80,
      command: { program: "cmd.exe", args: ["/d", "/q", "/k", "echo", terminalTag] },
    });
    stage("read isolated Code terminal marker for " + owner);
    const deadline = Date.now() + 12000;
    let output = "";
    while (Date.now() < deadline && !output.includes(terminalTag)) {
      const read = await invoke("code_terminal_read", {
        conversationId, terminalId: terminal.id, cursor: 0,
      });
      const stream = Buffer.from(read.data, "base64").toString("utf8");
      if (stream.includes("\x1b[6n") && !output.includes("\x1b[6n")) {
        await invoke("code_terminal_write", {
          conversationId, terminalId: terminal.id, input: "\x1b[1;1R",
        });
      }
      output = stream;
      stage("terminal " + owner + " bytes=" + read.cursor + " exited=" + read.exited
        + " cursorQuery=" + stream.includes("\x1b[6n"));
      if (!output.includes(terminalTag)) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert(output.includes(terminalTag));
    privateValues.push(server.name, ...server.args, schedule.name, schedule.prompt, terminalTag);
    assert((await invoke("code_terminal_list", { conversationId }))
      .some((row) => row.id === terminal.id && !row.exited));
    samples.set(owner, { conversationId, root, server, schedule, terminal, path, source });
  }

  async function denied(owner, source) {
    stage(owner + " Code foreign access");
    const sample = samples.get(source);
    const input = args(sample);
    const before = requests();
    for (const [command, extra] of [
      ["code_workspace_restore", {}],
      ["code_agent_state", {}],
      ["code_agent_share", { path: sample.path }],
      ["code_mcp_servers", {}],
      ["code_mcp_save", { server: sample.server }],
      ["code_schedules", {}],
      ["code_schedule_save", { schedule: sample.schedule }],
      ["code_schedule_run_now", { scheduleId: sample.schedule.id }],
      ["code_terminal_list", {}],
      ["code_terminal_read", { terminalId: sample.terminal.id, cursor: 0 }],
    ]) {
      stage(owner + " Code foreign access " + command);
      await assert.rejects(invoke(command, { ...input, ...extra }),
        owner === "G" ? /LOGIN_REQUIRED|Sign in to Omniwright/i : /NOT_FOUND|not found/i);
    }
    if (owner === "G") {
      await assert.rejects(invoke("code_projects"), /LOGIN_REQUIRED|Sign in/i);
    } else {
      assert(!(await invoke("code_projects")).some((project) => project.root === sample.root));
    }
    assert.equal(requests(), before);
  }

  async function recover(owner) {
    stage("restore Code recents for " + owner);
    const sample = samples.get(owner);
    const input = args(sample);
    assert((await invoke("code_projects")).some((project) => project.root === sample.root));
    stage("check Code folder selection reset for " + owner);
    await assert.rejects(invoke("code_workspace_files", {
      ...input, expectedRoot: sample.root,
    }), /WORKSPACE|Open a project folder|selected project changed/i);
    const reopened = await invoke("code_workspace_restore", input);
    assert.equal(reopened.root, sample.root);
    stage("restore pinned Code file for " + owner);
    const state = await invoke("code_agent_state", input);
    assert.equal(state.shared[sample.path].content, sample.source);
    assert.equal(state.shared[samples.get(owner === "A" ? "B" : "A").path], undefined);
    stage("restore Code MCP for " + owner);
    assert.deepEqual(await invoke("code_mcp_servers", input), [sample.server]);
    stage("restore Code schedule for " + owner);
    const [schedule] = await invoke("code_schedules", input);
    assert.equal(schedule.id, sample.schedule.id);
    assert.equal(schedule.prompt, sample.schedule.prompt);
    assert.equal(schedule.enabled, false);
    assert.equal(schedule.nextAt, null);
    assert.deepEqual(schedule.history, []);
    stage("check terminal stayed stopped for " + owner);
    assert.deepEqual(await invoke("code_terminal_list", input), []);
  }

  return { seed, denied, recover, privateValues };
}
