import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Extensions } from "../src/ui/extensions";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as api from "../src/ui/api";
import { generateKeyPairSync, sign, createHash, webcrypto } from "node:crypto";
const key = "omniwright.extensions.v1";
const sample = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../sdk/example/example.echo-0.1.0.owplugin"),
    "utf8",
  ),
);
afterEach(() => {
  localStorage.removeItem(key);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("requires approval for upgrade, preserves disabled state and restores prior data only on rollback", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const installed = { pack: sample, enabled: false, state: "private" };
  localStorage.setItem(key, JSON.stringify([installed]));
  render(() => <Extensions />);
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

it("checks publisher receipts, blocks unsigned replacements and checks revocation before running", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const source = JSON.stringify(sample);
  const keyId = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  const receipt = {
    schema: 1,
    id: sample.manifest.id,
    version: sample.manifest.version,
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
  const view = render(() => <Extensions />);
  pick(
    file("sample.owplugin", source),
    file("sample.owplugin.release.json", JSON.stringify(receipt)),
  );
  await screen.findByText(/Verified publisher example/);
  fireEvent.click(screen.getByText("Approve and install"));
  view.unmount();
  render(() => <Extensions />);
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
