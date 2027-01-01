import {
  cleanup,
  render,
  fireEvent,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { App } from "../src/ui/app";
import { call } from "../src/ui/api";
import { draftWriter } from "../src/ui/draft-queue";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("../src/ui/api", () =>
  (() => {
    const api = {
      call: vi.fn(),
      errorMessage: String,
      installProviders: vi.fn(),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
vi.mock("../src/ui/chat", () => ({
  Chat: (props: import("../src/ui/chat").ChatProps) => (
    <>
      <p>Guest chat</p>
      <button onClick={() => props.onGuestDraft?.("Guest text only")}>
        Seed guest draft
      </button>
      <span>{props.guestCopy}</span>
    </>
  ),
}));
vi.mock("../src/ui/design", () => ({ Design: () => <p>Editor mounted</p> }));
vi.mock("../src/ui/panels", () => ({ default: () => <p>Settings mounted</p> }));
const user = {
  email: "test@example.org",
  id: "new-account",
  expiresAt: 4102444800,
};
beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  vi.mocked(call)
    .mockReset()
    .mockImplementation(async (name, args: any) => {
      if (name === "auth_browser_url")
        return `https://configured-auth.example/auth/v1/connect?method=${args.method}` as any;
      if (name === "auth_status") return null as any;
      if (name === "auth_login" || name === "auth_code") return user as any;
      if (name === "auth_logout") return true as any;
      if (name === "get_settings")
        return {
          providers: [],
          onboardingComplete: true,
          defaultMode: "auto",
        } as any;
      return [] as any;
    });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});
it.each([
  "/code",
  "/uiux",
  "/images",
  "/video",
  "/plugins",
  "/extensions",
  "/settings/extensions",
  "/settings/providers/api",
  "/settings/providers/api/new",
  "/settings/orchestrators",
  "/settings/data",
  "/data",
  "/settings/plugins",
  "/tasks?task=previous-owner",
  "/design",
])("requires a login before mounting %s", async (path) => {
  history.replaceState(null, "", "#" + path);
  render(App);
  expect(
    await screen.findByRole("heading", { name: "Sign in to Omniwright" }),
  ).toBeVisible();
  expect(screen.queryByText("Editor mounted")).toBeNull();
  expect(screen.queryByText("Settings mounted")).toBeNull();
  expect(screen.queryByText("Local extensions")).toBeNull();
  expect(location.hash).toBe("#/settings/account");
  expect(screen.getByRole("link", { name: "Account" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.queryByRole("link", { name: "Tasks" })).toBeNull();
  expect(call).not.toHaveBeenCalledWith("desktop_modules");
  expect(call).not.toHaveBeenCalledWith("code_session_index");
  fireEvent.click(screen.getByRole("button", { name: "Continue as guest" }));
  expect(location.hash).toBe("#/");
  expect(screen.getByText("Guest chat")).toBeVisible();
});
it("opens Account from Plugins and clears the destination when the guest leaves", async () => {
  location.hash = "#/";
  render(App);
  await screen.findByText("Guest chat");
  expect(screen.queryByRole("link", { name: "Tasks" })).toBeNull();
  expect(
    screen.queryByRole("link", { name: "Sign in to Omniwright" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Plugins" }));
  expect(location.hash).toBe("#/settings/account");
  expect(screen.getByText("Continue to Plugins")).toBeVisible();
  expect(call).not.toHaveBeenCalledWith("desktop_modules");
  fireEvent.click(screen.getByRole("link", { name: "Providers" }));
  fireEvent.click(screen.getByRole("link", { name: "Account" }));
  expect(screen.queryByText("Continue to Plugins")).toBeNull();
  fireEvent.submit(screen.getByLabelText("Password").closest("form")!);
  await waitFor(() => expect(location.hash).toBe("#/"));
});
it("returns to the selected Settings page after sign-in", async () => {
  location.hash = "#/settings";
  render(App);
  await screen.findByText("Settings mounted");
  fireEvent.click(screen.getByRole("link", { name: "Orchestrators" }));
  expect(location.hash).toBe("#/settings/account");
  expect(screen.queryByText("Settings mounted")).toBeNull();
  fireEvent.input(screen.getByLabelText("Email"), {
    target: { value: user.email },
  });
  const password = screen.getByLabelText("Password");
  fireEvent.input(password, { target: { value: "example long password" } });
  fireEvent.submit(password.closest("form")!);
  await screen.findByText("Settings mounted");
  expect(location.hash).toBe("#/settings/orchestrators");
});
it("keeps Code shortcuts behind the guest sign-in gate on a restored link", async () => {
  location.hash = "#/code";
  render(App);
  const gate = await screen.findByRole("heading", {
    name: "Sign in to Omniwright",
  });
  const palette = vi.fn();
  window.addEventListener("code-command-palette", palette);
  try {
    fireEvent.keyDown(window, { ctrlKey: true, key: "k" });
    expect(palette).not.toHaveBeenCalled();
    expect(gate).toBeVisible();
    expect(location.hash).toBe("#/settings/account");
    expect(call).not.toHaveBeenCalledWith("code_session_index");
  } finally {
    window.removeEventListener("code-command-palette", palette);
  }
});
it("offers a chat-only outline from a protected workspace without starting login or the editor", async () => {
  location.hash = "#/code";
  render(App);
  fireEvent.click(
    await screen.findByRole("button", { name: "Plan in chat only" }),
  );
  expect(location.hash).toBe("#/");
  expect(screen.getByText("Guest chat")).toBeVisible();
  expect(
    vi
      .mocked(call)
      .mock.calls.some(([name]) =>
        ["code_session_index", "auth_login", "start_chat"].includes(name),
      ),
  ).toBe(false);
});
it.each(["accepted", "declined", "changed owner"])(
  "binds an optional draft offer to the verified sign-in (%s)",
  async (decision) => {
    const original = vi.mocked(call).getMockImplementation()!;
    const verified = { ...user, generation: "member-A" };
    let loggedIn = false;
    vi.mocked(call).mockImplementation(async (name, args: any) => {
      if (name === "data_info") return { ownerGeneration: "guest-1" } as any;
      if (name === "auth_login") {
        loggedIn = true;
        return verified as any;
      }
      if (name === "auth_status" && loggedIn)
        return (
          decision === "changed owner"
            ? { ...verified, generation: "member-B" }
            : verified
        ) as any;
      return (original as any)(name, args);
    });
    location.hash = "#/settings/account";
    render(App);
    const password = await screen.findByLabelText("Password");
    fireEvent.click(screen.getByText("Seed guest draft"));
    const consent = await screen.findByRole("checkbox", {
      name: /Offer to copy/,
    });
    expect(consent).not.toBeChecked();
    if (decision !== "declined") fireEvent.click(consent);
    fireEvent.input(screen.getByLabelText("Email"), {
      target: { value: user.email },
    });
    fireEvent.input(password, { target: { value: "example long password" } });
    fireEvent.submit(password.closest("form")!);
    await waitFor(() => expect(loggedIn).toBe(true));
    if (decision === "accepted")
      expect(await screen.findByText("Guest text only")).toBeVisible();
    else expect(screen.queryByText("Guest text only")).toBeNull();
    expect(JSON.stringify(vi.mocked(call).mock.calls)).not.toContain(
      "Guest text only",
    );
  },
);
it("finishes saving the guest draft before starting member authentication", async () => {
  let finish!: () => void;
  const writer = draftWriter(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
    vi.fn(),
  );
  writer.write("new/home", "Private guest draft");
  try {
    location.hash = "#/images";
    render(App);
    const password = await screen.findByLabelText("Password");
    fireEvent.input(screen.getByLabelText("Email"), {
      target: { value: user.email },
    });
    fireEvent.input(password, { target: { value: "example long password" } });
    fireEvent.submit(password.closest("form")!);
    await Promise.resolve();
    expect(
      vi.mocked(call).mock.calls.some(([name]) => name === "auth_login"),
    ).toBe(false);
    finish();
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("auth_login", {
        email: user.email,
        password: "example long password",
        signup: false,
      }),
    );
  } finally {
    writer.dispose();
  }
});
it("signs up at the chosen workspace, checks confirmation and locks it again on logout", async () => {
  location.hash = "#/images";
  render(App);
  fireEvent.click(
    await screen.findByRole("button", { name: "Create an account" }),
  );
  const enter = (label: string, value: string) =>
    fireEvent.input(screen.getByLabelText(label), { target: { value } });
  enter("Email", user.email);
  enter("Password", "example long password");
  enter("Confirm password", "wrong confirmation");
  const submit = screen.getByRole("button", { name: "Create account" });
  fireEvent.submit(submit.closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
  enter("Confirm password", "example long password");
  fireEvent.submit(submit.closest("form")!);
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("auth_login", {
      email: user.email,
      password: "example long password",
      signup: true,
    }),
  );
  expect(location.hash).toBe("#/images");
  expect(screen.getAllByText("Editor mounted").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(screen.getByRole("link", { name: "Account" }));
  expect(screen.getByText(user.email)).toBeVisible();
  fireEvent.click(
    await screen.findByRole("button", { name: "Sign out of Omniwright" }),
  );
  await waitFor(() => expect(location.hash).toBe("#/"));
  expect(screen.queryByText("Editor mounted")).toBeNull();
  expect(call).toHaveBeenCalledWith("auth_logout");
});

it("keeps email codes separate from passwords and restores the locked page", async () => {
  location.hash = "#/video";
  render(App);
  fireEvent.click(await screen.findByRole("button", { name: "Email code" }));
  fireEvent.input(screen.getByLabelText("Email"), {
    target: { value: user.email },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "Send code" }).closest("form")!,
  );
  const field = await screen.findByLabelText("Email code");
  expect(call).toHaveBeenCalledWith("auth_email", {
    email: user.email,
    reset: false,
  });
  fireEvent.input(field, { target: { value: "12345678" } });
  fireEvent.submit(field.closest("form")!);
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("auth_code", {
      email: user.email,
      code: "12345678",
    }),
  );
  expect(location.hash).toBe("#/video");
  expect((await screen.findAllByText("Editor mounted")).length).toBeGreaterThan(
    0,
  );
});
it("keeps a pending signup locked and accepts a fresh login after verification", async () => {
  location.hash = "#/images";
  render(App);
  fireEvent.click(
    await screen.findByRole("button", { name: "Create an account" }),
  );
  const password = "a disposable test password";
  for (const [label, value] of [
    ["Email", user.email],
    ["Password", password],
    ["Confirm password", password],
  ]) {
    fireEvent.input(screen.getByLabelText(label), { target: { value } });
  }
  const pending = Object.assign(new Error("Verification sent"), {
    code: "EMAIL_VERIFICATION_REQUIRED",
  });
  vi.mocked(call).mockRejectedValueOnce(pending);
  fireEvent.submit(screen.getByLabelText("Password").closest("form")!);
  expect(await screen.findByText(/Verification sent/)).toBeVisible();
  expect(screen.queryByText("Editor mounted")).toBeNull();
  expect(screen.queryByLabelText("Confirm password")).toBeNull();
  fireEvent.input(screen.getByLabelText("Password"), {
    target: { value: password },
  });
  fireEvent.submit(screen.getByLabelText("Password").closest("form")!);
  expect((await screen.findAllByText("Editor mounted")).length).toBeGreaterThan(
    0,
  );
});

it.each(["automatic", "cancel", "manual", "unavailable"])(
  "scopes browser completion to the mounted request (%s)", async (mode) => {
    let complete!: (code: string) => void;
    const result = new Promise<string>((resolve) => { complete = resolve; });
    const fallback = vi.mocked(call).getMockImplementation()!;
    const attempt = "fixture-attempt";
    const url = "https://configured-auth.example/auth/v1/connect?method=google#desktop=fixture";
    vi.mocked(call).mockImplementation(async (name, args) => {
      if (name === "auth_browser_begin") return { attempt, url } as never;
      if (name === "auth_browser_wait") return result as never;
      if (name === "open_external" && mode === "unavailable") throw Error("Browser unavailable");
      return fallback(name, args);
    });
    location.hash = "#/images";
    render(App);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("open_external", { url }));
    if (mode === "unavailable") {
      expect(call).toHaveBeenCalledWith("auth_browser_cancel", { attempt });
      expect(call).not.toHaveBeenCalledWith("auth_browser_wait", { attempt });
      return;
    }
    const field = await screen.findByLabelText("Desktop sign-in code");
    const code = "b".repeat(43);
    if (mode === "cancel") {
      fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
      expect(call).toHaveBeenCalledWith("auth_browser_cancel", { attempt });
      complete(code);
      await result;
      expect(call).not.toHaveBeenCalledWith("auth_code", expect.anything());
      return;
    }
    if (mode === "manual") {
      fireEvent.input(field, { target: { value: code } });
      fireEvent.submit(field.closest("form")!);
    } else complete(code);
    expect((await screen.findAllByText("Editor mounted")).length).toBeGreaterThan(0);
    complete(code);
    await result;
    expect(location.hash).toBe("#/images");
    expect(vi.mocked(call).mock.calls.filter(([name]) => name === "auth_code"))
      .toEqual([["auth_code", { email: null, code, attempt }]]);
  },
);
it.each([["Continue with Google", "google"]])(
  "opens %s outside the WebView and exchanges only a one-time code",
  async (name, method) => {
    location.hash = "#/images";
    render(App);
    const action = await screen.findByRole("button", { name });
    expect(
      screen.queryByRole("button", { name: "Email me a sign-in link" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Microsoft|GitHub/ }),
    ).toBeNull();
    fireEvent.click(action);
    const field = await screen.findByLabelText("Desktop sign-in code");
    expect(call).toHaveBeenCalledWith("open_external", {
      url: "https://configured-auth.example/auth/v1/connect?method=" + method,
    });
    const code = "a".repeat(43);
    fireEvent.input(field, { target: { value: code } });
    fireEvent.submit(field.closest("form")!);
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("auth_code", { email: null, code }),
    );
  },
);

it("keeps an unavailable signup retryable without claiming a verification email", async () => {
  location.hash = "#/images";
  render(App);
  fireEvent.click(
    await screen.findByRole("button", { name: "Create an account" }),
  );
  for (const [label, value] of [
    ["Email", user.email],
    ["Password", "long test password"],
    ["Confirm password", "long test password"],
  ])
    fireEvent.input(screen.getByLabelText(label), { target: { value } });
  vi.mocked(call).mockRejectedValueOnce(
    Object.assign(new Error("Service indisponible"), {
      code: "AUTH_SERVICE_UNAVAILABLE",
    }),
  );
  fireEvent.submit(screen.getByLabelText("Password").closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Service indisponible",
  );
  expect(screen.getByLabelText("Confirm password")).toHaveValue("");
  expect(screen.getByLabelText("Password")).toHaveValue("");
  expect(screen.getByLabelText("Email")).toHaveValue(user.email);
  expect(screen.queryByText("Editor mounted")).toBeNull();
  expect(location.hash).toBe("#/settings/account");
});

it.each(["numeric", "browser"])(
  "clears a rejected %s proof based on its code, independent of language",
  async (method) => {
    location.hash = "#/images";
    render(App);
    if (method === "browser") {
      fireEvent.click(
        await screen.findByRole("button", { name: "Continue with Google" }),
      );
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Email code" }),
      );
      fireEvent.input(screen.getByLabelText("Email"), {
        target: { value: user.email },
      });
      fireEvent.submit(
        screen.getByRole("button", { name: "Send code" }).closest("form")!,
      );
    }
    const input = await screen.findByLabelText(
      method === "browser" ? "Desktop sign-in code" : "Email code",
    );
    fireEvent.input(input, {
      target: { value: method === "browser" ? "a".repeat(43) : "00000001" },
    });
    vi.mocked(call).mockRejectedValueOnce(
      Object.assign(new Error("Code non valide"), {
        code: "AUTH_CODE_INVALID_OR_EXPIRED",
      }),
    );
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Code non valide",
    );
    expect(input).toHaveValue("");
    expect(screen.queryByText("Editor mounted")).toBeNull();
    expect(location.hash).toBe("#/settings/account");
  },
);

it("resends an email code only after the one-minute cooldown", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  location.hash = "#/images";
  render(App);
  fireEvent.click(await screen.findByRole("button", { name: "Email code" }));
  fireEvent.input(screen.getByLabelText("Email"), {
    target: { value: user.email },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "Send code" }).closest("form")!,
  );
  const input = await screen.findByLabelText("Email code");
  fireEvent.input(input, { target: { value: "00000001" } });
  const resend = screen.getByRole("button", {
    name: "Send another code in 60s",
  });
  expect(resend).toBeDisabled();
  fireEvent.click(resend);
  expect(
    vi.mocked(call).mock.calls.filter(([name]) => name === "auth_email"),
  ).toHaveLength(1);
  vi.advanceTimersByTime(60000);
  fireEvent.click(screen.getByRole("button", { name: "Send another code" }));
  await waitFor(() =>
    expect(
      vi.mocked(call).mock.calls.filter(([name]) => name === "auth_email"),
    ).toHaveLength(2),
  );
  await waitFor(() => expect(input).toHaveValue(""));
  expect(
    screen.getByRole("button", { name: "Send another code in 60s" }),
  ).toBeDisabled();
  expect(screen.queryByText("Editor mounted")).toBeNull();
});

it.each(["OTP_DELIVERY_UNAVAILABLE", "OTP_NO_LONGER_CURRENT"])(
  "retains destination and address when a request returns %s",
  async (code) => {
    location.hash = "#/images";
    render(App);
    fireEvent.click(await screen.findByRole("button", { name: "Email code" }));
    fireEvent.input(screen.getByLabelText("Email"), {
      target: { value: user.email },
    });
    vi.mocked(call).mockRejectedValueOnce(
      Object.assign(new Error("Request another code"), { code }),
    );
    fireEvent.submit(
      screen.getByRole("button", { name: "Send code" }).closest("form")!,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Request another code",
    );
    if (code === "OTP_DELIVERY_UNAVAILABLE")
      expect(screen.getByLabelText("Email")).toHaveValue(user.email);
    else expect(screen.getByLabelText("Email code")).toHaveValue("");
    expect(location.hash).toBe("#/settings/account");
    expect(screen.queryByText("Editor mounted")).toBeNull();
  },
);
it("removes expired email codes and preserves the pending route", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  location.hash = "#/video";
  render(App);
  fireEvent.click(await screen.findByRole("button", { name: "Email code" }));
  fireEvent.input(screen.getByLabelText("Email"), {
    target: { value: user.email },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "Send code" }).closest("form")!,
  );
  const field = await screen.findByLabelText("Email code");
  fireEvent.input(field, { target: { value: "00000001" } });
  vi.advanceTimersByTime(300000);
  expect(field).toHaveValue("");
  expect(screen.getByRole("alert")).toHaveTextContent("expired");
  expect(
    screen.getByRole("button", { name: "Send another code" }),
  ).toBeEnabled();
  expect(location.hash).toBe("#/settings/account");
  expect(screen.queryByText("Editor mounted")).toBeNull();
});
it("honors a typed rate limit while keeping guest chat available", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  location.hash = "#/images";
  render(App);
  await screen.findByLabelText("Password");
  fireEvent.input(screen.getByLabelText("Email"), {
    target: { value: user.email },
  });
  fireEvent.input(screen.getByLabelText("Password"), {
    target: { value: "long test password" },
  });
  vi.mocked(call).mockRejectedValueOnce(
    Object.assign(new Error("Trop de demandes"), { code: "AUTH_RATE_LIMITED" }),
  );
  const form = screen.getByLabelText("Password").closest("form")!;
  fireEvent.submit(form);
  expect(
    await screen.findByRole("button", { name: "Try again in 60s" }),
  ).toBeDisabled();
  fireEvent.submit(form);
  expect(
    vi.mocked(call).mock.calls.filter(([name]) => name === "auth_login"),
  ).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Continue with Google" }),
  ).toBeDisabled();
  vi.advanceTimersByTime(60000);
  expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Continue as guest" }));
  expect(location.hash).toBe("#/");
  expect(screen.getByText("Guest chat")).toBeVisible();
});
