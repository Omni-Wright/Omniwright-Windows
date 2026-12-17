import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Extensions } from "../src/ui/extensions";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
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
