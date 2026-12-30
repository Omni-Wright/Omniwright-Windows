import { expect, it, vi } from "vitest";
import { OwnerTransport } from "../src/ui/owner-transport";
const storageKey = "623c76b1-8c1d-41e5-992e-366730b9cd2a";
function fixture() {
  let generation = "guest-1";
  const native = vi.fn(
    async (command: string, args?: Record<string, unknown>): Promise<any> => {
      if (command === "data_info")
        return {
          ownerGeneration: generation,
          member: !generation.startsWith("guest"),
        };
      if (command === "auth_status")
        return generation.startsWith("guest") ? null : { generation, storageKey };
      if (args?._ownerGeneration !== generation)
        throw { code: "OWNER_CHANGED" };
      if (command === "auth_login") {
        generation = String(args.next);
        return { generation, storageKey };
      }
      if (command === "auth_logout") {
        generation = "guest-2";
        return args.resultVersion === 2 ? { revoked: true, generation } : true;
      }
      return { value: command };
    },
  );
  return {
    transport: new OwnerTransport(native),
    native,
    switchTo: (value: string) => {
      generation = value;
    },
  };
}
it.each(["auth_status", "auth_login", "auth_code"])(
  "fails closed on an incomplete member storage identity from %s",
  async (operation) => {
    for (const storageKey of [undefined, "", "guest", "member-id", "guest-qa"]) {
      const { transport, native } = fixture();
      await transport.invoke("data_info");
      const previous = transport.scope();
      native.mockResolvedValueOnce({ id: "member-id", generation: "member-1", storageKey });
      await expect(transport.invoke(operation)).rejects.toMatchObject({ code: "OWNER_CHANGED" });
      await expect(previous("get_settings")).rejects.toMatchObject({ code: "OWNER_CHANGED" });
      expect(native.mock.calls.some(([command]) => command === "get_settings")).toBe(false);
    }
  },
);
it("shares bootstrap and attaches the captured generation to native commands", async () => {
  const { transport, native } = fixture();
  await Promise.all([
    transport.invoke("list_conversations"),
    transport.invoke("get_settings"),
  ]);
  expect(
    native.mock.calls.filter(([command]) => command === "data_info"),
  ).toHaveLength(1);
  expect(native).toHaveBeenCalledWith("get_settings", {
    _ownerGeneration: "guest-1",
  });
});
it("keeps startup calls alive when the current member status arrives before the initial metadata", async () => {
  const { transport, native, switchTo } = fixture();
  switchTo("A-1");
  const fallback = native.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  native.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const startup = transport.invoke("desktop_modules");
  const checked = expect(startup).resolves.toEqual({ value: "desktop_modules" });
  const status = transport.invoke("auth_status");
  await vi.waitFor(() => expect(native).toHaveBeenCalledWith("auth_status", {}));
  finish(await fallback("data_info"));
  await expect(status).resolves.toEqual({ generation: "A-1", storageKey });
  await checked;
  expect(native).toHaveBeenCalledWith("desktop_modules", { _ownerGeneration: "A-1" });
});
it("rejects a delayed component call after sign-in without dispatching it", async () => {
  const { transport, native } = fixture();
  const view = transport.scope();
  await transport.invoke("auth_login", { next: "A-1" });
  await expect(view("save_settings")).rejects.toMatchObject({
    code: "OWNER_CHANGED",
  });
  expect(native.mock.calls.some(([name]) => name === "save_settings")).toBe(
    false,
  );
  expect(await transport.invoke("get_settings")).toEqual({
    value: "get_settings",
  });
});
it("rejects a stale scope after logout and logging in as the same user again", async () => {
  const { transport } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  const view = transport.scope();
  await transport.invoke("auth_logout");
  await transport.invoke("auth_login", { next: "A-2" });
  await expect(view("create_conversation")).rejects.toMatchObject({
    code: "OWNER_CHANGED",
  });
});
it("discards a response that arrives after another window changes the account", async () => {
  const { transport, native, switchTo } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  let finish!: (v: any) => void;
  native.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const work = transport.invoke("get_settings");
  await Promise.resolve();
  switchTo("B-1");
  await transport.invoke("auth_status");
  const rejected = expect(work).rejects.toMatchObject({
    code: "OWNER_CHANGED",
  });
  finish({ private: "A" });
  await rejected;
});
it("uses the native gate if the renderer has not observed the account change yet", async () => {
  const { transport, switchTo } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  const old = transport.scope();
  switchTo("B-1");
  await expect(old("save_settings")).rejects.toMatchObject({
    code: "OWNER_CHANGED",
  });
});

it("accepts concurrent guest status and logout when both confirm the same generation", async () => {
  const { transport, native, switchTo } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  switchTo("guest-2");
  const fallback = native.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  native.mockImplementationOnce(fallback).mockImplementationOnce(() =>
    new Promise((resolve) => { finish = resolve; }),
  );
  const status = transport.invoke("auth_status");
  await vi.waitFor(() => expect(finish).toBeDefined());
  await transport.invoke("data_info");
  finish({ ownerGeneration: "guest-2", member: false });
  await expect(status).resolves.toBeNull();
  await expect(transport.invoke("list_conversations")).resolves.toEqual({ value: "list_conversations" });
});
it("accepts a committed sign-out after the guest refresh without invalidating the new view", async () => {
  const { transport, native, switchTo } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  let finish!: (value: unknown) => void;
  native.mockImplementationOnce(() => {
    switchTo("guest-2");
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const logout = transport.invoke("auth_logout");
  await Promise.resolve();
  await transport.invoke("auth_status");
  const guestView = transport.scope();
  finish({ revoked: false, generation: "guest-2" });
  expect(await logout).toBe(false);
  expect(await guestView("get_settings")).toEqual({ value: "get_settings" });
  expect(
    native.mock.calls.filter(([command]) => command === "auth_logout"),
  ).toHaveLength(1);
});

it("rejects an old sign-out acknowledgement after a later member signs in", async () => {
  const { transport, native, switchTo } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  let finish!: (value: unknown) => void;
  native.mockImplementationOnce(() => {
    switchTo("guest-2");
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const logout = transport.invoke("auth_logout");
  await Promise.resolve();
  await transport.invoke("auth_status");
  await transport.invoke("auth_login", { next: "B-1" });
  const memberView = transport.scope();
  const rejected = expect(logout).rejects.toMatchObject({
    code: "OWNER_CHANGED",
  });
  finish({ revoked: true, generation: "guest-2" });
  await rejected;
  expect(await memberView("get_settings")).toEqual({ value: "get_settings" });
});

it("adopts the committed guest after observing an intermediate locked generation", async () => {
  const { transport, native, switchTo } = fixture();
  await transport.invoke("auth_login", { next: "A-1" });
  let finish!: (value: unknown) => void;
  native.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const logout = transport.invoke("auth_logout");
  await Promise.resolve();
  switchTo("guest-locking");
  await transport.invoke("auth_status");
  switchTo("guest-2");
  finish({ revoked: true, generation: "guest-2" });
  expect(await logout).toBe(true);
  expect(await transport.invoke("get_settings")).toEqual({
    value: "get_settings",
  });
});
