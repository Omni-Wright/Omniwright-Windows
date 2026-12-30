import { afterEach, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Extensions, connectExtensions } from "../src/ui/extensions";
import { execute } from "../sdk/runtime.mjs";
import * as runtime from "../sdk/runtime.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as api from "../src/ui/api";
import { generateKeyPairSync, sign, createHash, webcrypto } from "node:crypto";
const key = "omniwright.extensions.v1:fixture";
const sample = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../sdk/example/example.echo-0.1.0.owplugin"),
    "utf8",
  ),
);
afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem(key);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function workerFixture() {
  const pack = structuredClone(sample);
  pack.manifest.permissions = ["storage.local"];
  pack.manifest.commands[0].action = {
    schemaVersion: 1,
    input: "text",
    output: "text",
    effect: "write",
    permissions: ["storage.local"],
  };
  const installed = { pack, state: "initial", enabled: true };
  localStorage.setItem(key, JSON.stringify([installed]));
  class StubWorker {
    onmessage?: (event: { data: unknown }) => void;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
    deliver() {
      this.onmessage?.({
        data: { result: { text: "late result", state: "changed" } },
      });
    }
  }
  const workers: StubWorker[] = [];
  vi.stubGlobal("Worker", StubWorker);
  const [owner, setOwner] = createSignal("fixture");
  render(() => <Extensions owner={owner()} />);
  const run = () =>
    fireEvent.click(screen.getByText(pack.manifest.commands[0].title));
  return { installed, workers, run, setOwner };
}
it("stops on owner change and discards late state and output", () => {
  const { run, workers, setOwner, installed } = workerFixture();
  run();
  expect(workers[0].postMessage).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Command input")).toBeDisabled();
  setOwner("other");
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  workers[0].deliver();
  expect(screen.queryByText("late result")).toBeNull();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([installed]);
});
it("blocks revoked actions and ignores results after an external grant change", () => {
  const { run, workers, installed } = workerFixture();
  fireEvent.click(screen.getByLabelText("Allow private storage"));
  run();
  expect(workers).toHaveLength(0);
  expect(screen.getByText(/Required access was revoked/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Allow private storage"));
  run();
  const changed = [{ ...installed, revoked: ["storage.local"] }];
  localStorage.setItem(key, JSON.stringify(changed));
  workers[0].deliver();
  expect(screen.getByText(/Extension access changed/)).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(changed);
});
it("a timed-out command cannot replay its state over a retry", () => {
  vi.useFakeTimers();
  const { run, workers } = workerFixture();
  run();
  vi.advanceTimersByTime(5001);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  run();
  workers[0].deliver();
  expect(JSON.parse(localStorage.getItem(key)!)[0].state).toBe("initial");
  workers[1].deliver();
  expect(JSON.parse(localStorage.getItem(key)!)[0].state).toBe("changed");
});
it("drops a rollback still verifying when the same account signs in again", async () => {
  let finish!: (module: WebAssembly.Module) => void;
  const verification = new Promise<WebAssembly.Module>((resolve) => {
    finish = resolve;
  });
  const inspect = vi.spyOn(runtime, "inspect").mockReturnValueOnce(verification);
  const revision = structuredClone(sample);
  revision.manifest.version = "0.1.1";
  const snapshot = JSON.stringify([{
    pack: revision, enabled: true, state: "current",
    previous: { pack: sample, state: "previous" },
  }]);
  localStorage.setItem(key, snapshot);
  const [owner, setOwner] = createSignal("fixture");
  render(() => <Extensions owner={owner()} />);
  fireEvent.click(screen.getByText("Approve rollback to 0.1.0"));
  setOwner("other");
  setOwner("fixture");
  expect(inspect).toHaveBeenCalledOnce();
  finish({} as WebAssembly.Module);
  await verification;
  await Promise.resolve();
  expect(localStorage.getItem(key)).toBe(snapshot);
});
it("requires approval for upgrade, preserves disabled state and restores prior data only on rollback", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const installed = { pack: sample, enabled: false, state: "private" };
  localStorage.setItem(key, JSON.stringify([installed]));
  const other = render(() => <Extensions owner="other" />);
  expect(screen.queryByText(sample.manifest.name)).toBeNull();
  other.unmount();
  render(() => <Extensions owner="fixture" />);
  const pick = (version: string) => {
    const body = JSON.stringify({
      ...sample,
      manifest: { ...sample.manifest, version, permissions: ["storage.local"] },
    });
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [{ size: body.length, text: async () => body }] },
    });
  };
  pick("0.1.0");
  await screen.findByText(/Choose a newer version/);
  pick("0.1.10");
  const update = await screen.findByText("Approve update");
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([installed]);
  fireEvent.click(update);
  const [next] = JSON.parse(localStorage.getItem(key)!);
  expect(next.enabled).toBe(false);
  expect(next.state).toBe("");
  fireEvent.click(screen.getByLabelText("Allow private storage"));
  expect(JSON.parse(localStorage.getItem(key)!)[0].revoked).toEqual([
    "storage.local",
  ]);
  expect(next.previous.state).toBe("private");
  fireEvent.click(screen.getByText("Approve rollback to 0.1.0"));
  await screen.findByText("Saved version 0.1.0.");
  expect(JSON.parse(localStorage.getItem(key)!)[0]).toMatchObject(installed);
  fireEvent.click(screen.getByText("Remove and erase extension data"));
  expect(localStorage.getItem(key)).toBe("[]");
});

const kitRoot = process.env.OMNIWRIGHT_QA_EXTENSION_ROOT;
const fixtures = kitRoot ? ["Java", "Python", "Rust", "TypeScript"] : ["Echo"];

it.each(fixtures)(
  "dispatches only approved read actions through the %s worker",
  async (lang) => {
    const pack = kitRoot
      ? JSON.parse(
          readFileSync(
            join(
              kitRoot,
              lang,
              "build",
              "example." + lang.toLowerCase() + "-0.1.0.owplugin",
            ),
            "utf8",
          ),
        )
      : structuredClone(sample);
    if (!kitRoot) {
      pack.manifest.commands[0].action = {
        schemaVersion: 1,
        input: "text",
        output: "text",
        permissions: [],
        effect: "read",
      };
    }
    const { source, receipt, policy } = signedFixture(pack);
    const row = {
      pack,
      proof: { source, receipt },
      state: "private",
      enabled: true,
    };
    const save = (change: object) =>
      localStorage.setItem(key, JSON.stringify([{ ...row, ...change }]));
    save({});
    const replies: { result?: unknown; error?: string }[] = [];
    let channel: { onmessage: (data: unknown) => Promise<void> };
    vi.stubGlobal("__TAURI_INTERNALS__", { transformCallback: () => 1 });
    vi.spyOn(api, "ownerCall").mockReturnValue((async (
      command: string,
      args: any,
    ) => {
      if (command === "agent_extension_connect") channel = args.channel;
      if (command === "agent_extension_reply") replies.push(args);
      if (command === "publisher_policy") return policy;
    }) as typeof api.call);
    const dispatched: string[] = [];
    class WorkerFixture {
      onmessage?: (event: { data: unknown }) => void;
      terminate = vi.fn();
      async postMessage(data: {
        command: string;
        text: string;
        state: string;
        approved: [];
      }) {
        dispatched.push(data.command);
        const result = await execute(
          pack,
          data.command,
          data.text,
          undefined,
          data.state,
          data.approved,
        ).catch((error) => ({ error: String(error) }));
        this.onmessage?.({ data: "error" in result ? result : { result } });
      }
    }
    vi.stubGlobal("Worker", WorkerFixture);
    const view = render(() => {
      connectExtensions("fixture");
      return null;
    });
    async function send(request: unknown = null) {
      await channel.onmessage({ ticket: "fixture", request });
      return replies.pop()!;
    }
    const descriptors = (await send()).result as {
      id: string;
      pluginVersion: string;
      inputSchema: { properties: { revision: { const: string } } };
    }[];
    expect(descriptors.map((d) => d.id.split(".").at(-1))).toEqual(
      kitRoot ? ["greet", "recall"] : ["echo"],
    );
    if (kitRoot) {
      const greeting = descriptors[0];
      expect(
        (
          await send({
            actionId: greeting.id,
            pluginVersion: greeting.pluginVersion,
            input: {
              text: "World",
              revision: greeting.inputSchema.properties.revision.const,
            },
          })
        ).result,
      ).toEqual({ text: "Hello, World!" });
    }
    const descriptor = descriptors.at(-1)!;
    const request = {
      actionId: descriptor.id,
      pluginVersion: descriptor.pluginVersion,
      input: {
        text: "World",
        revision: descriptor.inputSchema.properties.revision.const,
      },
    };
    expect((await send(request)).result).toEqual({
      text: kitRoot ? "private" : "World",
    });
    if (kitRoot) {
      save({ revoked: ["storage.local"] });
      expect((await send(request)).error).toBe("denied");
    }
    save({ enabled: false });
    expect((await send()).result).toEqual([]);
    if (kitRoot) {
      save({ state: "changed" });
      expect((await send(request)).error).toBe("denied");
    }
    save({ proof: undefined });
    expect((await send()).result).toEqual([]);
    localStorage.removeItem(key);
    expect((await send()).result).toEqual([]);
    expect((await send(request)).error).toBe("denied");
    const upgrade = structuredClone(pack);
    upgrade.manifest.version = "0.1.1";
    const replacement = signedFixture(upgrade);
    policy.keys.push(...replacement.policy.keys);
    save({
      pack: upgrade,
      proof: { source: replacement.source, receipt: replacement.receipt },
    });
    const upgraded = (await send()).result as typeof descriptors;
    expect(upgraded[0].pluginVersion).toEqual("0.1.1");
    expect((await send(request)).error).toBe("denied");
    save({});
    policy.withdrawn.push(receipt.sha256);
    expect((await send(request)).error).toBe("denied");
    expect(dispatched).toHaveLength(kitRoot ? 2 : 1);
    policy.withdrawn.length = 0;
    const stops: ReturnType<typeof vi.fn>[] = [];
    class SilentWorker {
      terminate = vi.fn();
      constructor() {
        stops.push(this.terminate);
      }
      postMessage() {}
    }
    vi.stubGlobal("Worker", SilentWorker);
    const timeouts: (() => void)[] = [];
    const start = globalThis.setTimeout;
    const timer = vi.spyOn(globalThis, "setTimeout");
    timer.mockImplementation(((fn: () => void, ms: number) => {
      if (ms === 5000) {
        timeouts.push(fn);
        return 1;
      }
      return start(fn, ms);
    }) as typeof setTimeout);
    for (let attempt = 0; attempt < 2; attempt++) {
      const pending = send(request);
      await vi.waitFor(() => expect(timeouts.length).toBe(1), {timeout: 1500});
      timeouts.shift()!();
      expect((await pending).error).toBe("timeout");
      expect(stops[attempt]).toHaveBeenCalledOnce();
    }
    const interrupted = send(request);
    await vi.waitFor(() => expect(stops).toHaveLength(3));
    view.unmount();
    await interrupted;
    expect(stops[2]).toHaveBeenCalledOnce();
    timer.mockRestore();
    await channel!.onmessage({ ticket: "late", request });
    expect(replies).toHaveLength(0);
  },
);

function signedFixture(pack: typeof sample) {
  vi.stubGlobal("crypto", webcrypto);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const source = JSON.stringify(pack);
  const keyId = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  const receipt = {
    schema: 1,
    id: pack.manifest.id,
    version: pack.manifest.version,
    keyId,
    bytes: Buffer.byteLength(source),
    sha256: createHash("sha256").update(source).digest("hex"),
    signature: sign(
      null,
      Buffer.from("Omniwright SDK 1 package\0" + source),
      privateKey,
    ).toString("base64"),
  };
  const policy = {
    schema: 1,
    keys: [
      {
        publisher: "example",
        keyId,
        publicKey: publicKey.export({ type: "spki", format: "pem" }),
      },
    ],
    revoked: [] as string[],
    withdrawn: [] as string[],
  };
  return { source, receipt, policy };
}

it("checks publisher receipts, blocks unsigned replacements and checks revocation before running", async () => {
  const { source, receipt, policy } = signedFixture(sample);
  const request = vi.spyOn(api, "call").mockResolvedValue(policy);
  const file = (name: string, text: string) => ({
    name,
    size: text.length,
    text: async () => text,
  });
  const pick = (...files: unknown[]) =>
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files },
    });
  const view = render(() => <Extensions owner="fixture" />);
  pick(
    file("sample.owplugin", source),
    file("sample.owplugin.release.json", JSON.stringify(receipt)),
  );
  await screen.findByText(/Verified publisher example/);
  fireEvent.click(screen.getByText("Approve and install"));
  view.unmount();
  render(() => <Extensions owner="fixture" />);
  pick(
    file(
      "sample.owplugin",
      JSON.stringify({
        ...sample,
        manifest: { ...sample.manifest, version: "0.1.1" },
      }),
    ),
  );
  await screen.findByText(/requires a verified update/);
  policy.withdrawn.push(receipt.sha256);
  fireEvent.click(screen.getByText(sample.manifest.commands[0].title));
  await screen.findByText(/Revoked publisher/);
  expect(request.mock.calls.map((args) => args[0])).toEqual([
    "publisher_policy",
    "publisher_policy",
  ]);
});
