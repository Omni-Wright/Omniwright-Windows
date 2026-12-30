import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { Providers } from "../src/ui/providers";
import type {
  ProviderAccount,
  ProviderOperation,
  RuntimeOffer,
  Settings,
  InstallSnapshot,
} from "../src/bindings";
import { accountFixture } from "./account-fixtures";
const mocks = vi.hoisted(() => ({ call: vi.fn(), installProviders: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      ...mocks,
      errorMessage: (e: unknown) =>
        e instanceof Error ? e.message : String(e),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
let accounts: ProviderAccount[];
let packages: RuntimeOffer[];
let failure: string | null;
let installSnapshot: InstallSnapshot;
let operations: ProviderOperation[];
const settings = (): Settings => ({
  defaultProvider: "openai",
  defaultMode: "auto",
  fallbackEnabled: true,
  confirmFallback: true,
  contextChars: 24000,
  compactionEnabled: true,
  compactionTriggerPercent: 80,
  compactionTargetChars: 4000,
  compactionKeepMessages: 8,
  timeoutSeconds: 180,
  onboardingComplete: false,
  rules: {},
  providers: ["openai", "google", "claude"].map((providerId) => ({
    providerId,
    enabled: true,
  })),
  memoryEnabled: false,
  memoryLimit: 5,
  projectContext: "",
  retryLimit: 1,
  windowWarmMinutes: 2,
});
function setup(
  providerId?: string,
  refresh: (force?: boolean) => Promise<void> = async () => {},
  guest = false,
) {
  const use = vi.fn();
  const Harness = () => {
    const [value, setValue] = createSignal(settings());
    const [revision, setRevision] = createSignal(0);
    const statuses = () => {
      revision();
      return ["openai", "google", "claude"].map((id) => ({
        ...accounts.find((a) => a.provider === id && a.selected)!.status,
        installed: packages.find((p) => p.id === id)!.installed,
        enabled: value().providers.find((p) => p.providerId === id)!.enabled,
      }));
    };
    return (
      <Providers
        guest={guest}
        providerId={providerId}
        providers={statuses()}
        settings={value()}
        onSettings={setValue}
        refreshProviders={async (force) => {
          setRevision((v) => v + 1);
          await refresh(force);
        }}
        onUseProvider={use}
      />
    );
  };
  return { ...render(Harness), use };
}
const provider = (name: string) =>
  within(screen.getByRole("region", { name: `${name} connection` }));
const account = async (name: string) =>
  within(await screen.findByRole("region", { name }));
beforeEach(() => {
  failure = null;
  operations = [];
  installSnapshot = { active: false, items: [] };
  accounts = ["openai", "google", "claude"].map((id) => accountFixture(id));
  packages = ["openai", "google", "claude"].map((id) => ({
    id,
    name: id,
    version: "1.0.0",
    installed: true,
    downloadBytes: 1000,
    sourceUrl: "https://example.test",
  }));
  mocks.call.mockReset();
  mocks.installProviders.mockReset();
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "provider_accounts") return structuredClone(accounts);
    if (command === "provider_operations") return structuredClone(operations);
    if (command === "cancel_execution") {
      operations = operations.filter(
        (operation) => operation.executionId !== args.executionId,
      );
      return true;
    }
    if (command === "provider_packages") return structuredClone(packages);
    if (command === "provider_install_status")
      return structuredClone(installSnapshot);
    if (command === "add_provider_account") {
      const rows = accounts.filter((a) => a.provider === args.provider);
      const id = `account-${rows.length + 1}`;
      accounts.push(
        accountFixture(args.provider, id, `Account ${rows.length + 1}`, false),
      );
      return id;
    }
    const row = accounts.find(
      (a) =>
        a.provider === args?.provider && a.id === (args.accountId ?? "default"),
    );
    if (command === "sign_in_provider") {
      if (failure) throw new Error(failure);
      Object.assign(row!, accountFixture(args.provider, row!.id, row!.label));
      return { ok: true };
    }
    if (command === "sign_out_provider_account") {
      row!.signedIn = false;
      row!.connection.models = [];
      row!.connection.model = null;
      row!.status.eligible = false;
      return;
    }
    if (command === "configure_agent_provider") {
      row!.connection.model = args.model;
      return structuredClone(row!.connection);
    }
    if (command === "rename_provider_account") {
      if (failure) throw new Error(failure);
      if (!args.label.trim()) throw new Error("Enter an account label.");
      row!.label = args.label;
      return;
    }
    if (command === "refresh_provider_account") return structuredClone(row);
    if (command === "select_provider_account") {
      if (failure) throw new Error(failure);
      accounts
        .filter((a) => a.provider === args.provider)
        .forEach((a) => (a.selected = a.id === args.accountId));
      return;
    }
    if (command === "set_provider_enabled") {
      const s = settings();
      s.providers = s.providers.map((p) =>
        p.providerId === args.provider ? { ...p, enabled: args.enabled } : p,
      );
      return s;
    }
    if (command === "set_provider_default")
      return {
        ...settings(),
        defaultMode: args.provider,
        defaultProvider: args.provider,
      };
    if (command === "test_provider") {
      if (failure) throw new Error(failure);
      return { ok: true, response: "fixture" };
    }
    return { ok: true };
  });
  mocks.installProviders.mockImplementation(async (ids, emit) =>
    ids.map((id: string) => {
      emit({
        provider: id,
        phase: "installing",
        downloaded: 0,
        total: null,
        message: "Installing",
      });
      packages = packages.map((p) =>
        p.id === id ? { ...p, installed: true } : p,
      );
      return { provider: id, installed: true, error: null };
    }),
  );
});
describe("minimal account switcher", () => {
  it("loads the account when a restored browser sign-in finishes", async () => {
    accounts[1].signedIn = false;
    operations = [
      {
        executionId: "provider-sign-in:google:default",
        provider: "google",
        accountId: "default",
      },
    ];
    setup("google");
    await screen.findByText("Complete Antigravity sign-in in your browser.");
    accounts[1].signedIn = true;
    accounts[1].email = "connected@example.test";
    operations = [];
    await waitFor(
      () => expect(screen.getByText("connected@example.test")).toBeVisible(),
      { timeout: 2500 },
    );
    expect(screen.queryByRole("button", { name: "Cancel sign-in" })).toBeNull();
  });
  it("restores browser sign-in after reopening settings and lets the user cancel it", async () => {
    accounts[1].signedIn = false;
    operations = [
      {
        executionId: "provider-sign-in:google:default",
        provider: "google",
        accountId: "default",
      },
    ];
    setup("google");
    await screen.findByText("Complete Antigravity sign-in in your browser.");
    const signIn = screen.getByRole("button", { name: "Sign in with Google" });
    expect(signIn).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Refresh status" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    await waitFor(() => expect(signIn).toBeEnabled());
    expect(mocks.call).toHaveBeenCalledWith("cancel_execution", {
      executionId: "provider-sign-in:google:default",
    });
    expect(screen.queryByRole("button", { name: "Cancel sign-in" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("renders cached account identity while runtime refresh remains pending", async () => {
    accounts[1].email = "google@example.test";
    accounts[1].connection.planName = "Google AI Pro";
    const refresh = vi.fn(() => new Promise<void>(() => {}));
    setup("google", refresh);
    const row = await account("Antigravity Account 1");
    expect(row.getByText("google@example.test")).toBeVisible();
    expect(row.getByText(/Google AI Pro/)).toBeVisible();
    expect(screen.getByText("Accounts (1/5)")).toBeVisible();
    expect(screen.queryByText("Accounts (0/5)")).toBeNull();
    fireEvent.input(row.getByRole("textbox"), {
      target: { value: "Personal Google" },
    });
    fireEvent.blur(row.getByRole("textbox"));
    const renamed = await account("Antigravity Personal Google");
    await waitFor(() => expect(renamed.getByRole("textbox")).toBeEnabled());
  });
  it("does not replay a completed installation banner when reopening settings", async () => {
    installSnapshot.items = [
      {
        provider: "google",
        phase: "complete",
        downloaded: 100,
        total: 100,
        message: "Installed previously",
      },
    ];
    setup("google");
    await account("Antigravity Account 1");
    expect(
      screen.queryByText("Installation finished. Sign in to continue."),
    ).toBeNull();
  });
  it("refreshes only the account on the current provider page", async () => {
    const refresh = vi.fn(async () => {});
    accounts.find((a) => a.provider === "google")!.usage.windows = [
      quota("google:gemini-5h", "5 hour", 25),
    ];
    setup("google", refresh);
    await account("Antigravity Account 1");
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await screen.findByText("Connection status and models refreshed.");
    expect(mocks.call).toHaveBeenCalledWith("refresh_provider_account", {
      provider: "google",
      accountId: "default",
      includeUsage: true,
    });
    expect(refresh.mock.calls.some((args: unknown[]) => args[0] === true)).toBe(
      false,
    );
  });
  const quota = (id: string, label: string, used: number) => ({
    id,
    label,
    usedPercent: used,
    remainingPercent: 100 - used,
    resetsAt: 2000000000,
  });
  it("uses the email as an account picker and shows only the selected account", async () => {
    accounts[0].email = "personal@example.test";
    const second = accountFixture("openai", "work", "Work");
    second.email = "work@example.test";
    second.usage.windows = [quota("weekly", "7 day", 99)];
    accounts.push(second);
    setup("openai");
    const first = await account("OpenAI Codex Account 1");
    const picker = first.getByRole("combobox", {
      name: "OpenAI Codex account",
    });
    expect(picker).toHaveValue("default");
    expect(within(picker).getAllByRole("option")).toHaveLength(2);
    expect(
      screen.queryByRole("region", { name: "OpenAI Codex Work" }),
    ).toBeNull();
    fireEvent.change(picker, { target: { value: "work" } });
    const work = await account("OpenAI Codex Work");
    expect(work.getByRole("combobox")).toHaveValue("work");
    expect(work.getByRole("progressbar")).toHaveAttribute("value", "99");
    expect(mocks.call).toHaveBeenCalledWith("select_provider_account", {
      provider: "openai",
      accountId: "work",
    });
    expect(
      screen.queryByRole("region", { name: "OpenAI Codex Account 1" }),
    ).toBeNull();
  });
  it("shows a plain email for one account with its editable label underneath", async () => {
    accounts[0].email = "person@example.test";
    setup("openai");
    const row = await account("OpenAI Codex Account 1");
    expect(row.getByText("person@example.test")).toBeVisible();
    expect(row.queryByRole("combobox")).toBeNull();
    const input = row.getByRole("textbox", {
      name: "OpenAI Codex Account 1 label",
    });
    expect(input).toHaveValue("Account 1");
    expect(input.previousElementSibling).toHaveTextContent(
      "person@example.test",
    );
  });
  it("saves the edited label for only the displayed account on blur", async () => {
    accounts.push(accountFixture("openai", "work", "Work"));
    setup("openai");
    const row = await account("OpenAI Codex Account 1");
    const label = row.getByRole("textbox");
    fireEvent.input(label, { target: { value: "Personal" } });
    fireEvent.blur(label);
    await account("OpenAI Codex Personal");
    expect(mocks.call).toHaveBeenCalledWith("rename_provider_account", {
      provider: "openai",
      accountId: "default",
      label: "Personal",
    });
    expect(accounts.find((a) => a.id === "work")!.label).toBe("Work");
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
  });
  it("cancels label edits with Escape and restores the saved label after errors", async () => {
    setup("openai");
    const row = await account("OpenAI Codex Account 1");
    const label = row.getByRole("textbox");
    fireEvent.input(label, { target: { value: "Discarded" } });
    fireEvent.keyDown(label, { key: "Escape" });
    fireEvent.blur(label);
    expect(label).toHaveValue("Account 1");
    expect(
      mocks.call.mock.calls.some(([c]) => c === "rename_provider_account"),
    ).toBe(false);
    failure = "Could not save label";
    fireEvent.input(label, { target: { value: "New label" } });
    fireEvent.blur(label);
    await screen.findByRole("alert");
    expect(label).toHaveValue("Account 1");
  });
  it("stacks weekly usage below session usage without any expanded details or extra controls", async () => {
    accounts[0].usage = {
      ...accounts[0].usage,
      windows: [
        quota("secondary", "7 day", 99),
        quota("primary", "5 hour", 38),
      ],
      credits: "0",
      requests: 42,
      inputTokens: 500,
      outputTokens: 100,
      note: "Provider-reported usage. Remaining percentage is 100 minus used; absolute token allowance is not reported.",
      checkedAt: "2026-11-14T00:00:00Z",
    };
    setup("openai");
    const row = await account("OpenAI Codex Account 1");
    const bars = row.getAllByRole("progressbar");
    expect(bars.map((bar) => bar.getAttribute("value"))).toEqual(["38", "99"]);
    expect(bars[1]).toBeVisible();
    expect(row.queryByText("Usage details")).toBeNull();
    expect(
      row.queryByText(
        /Reported credit|In this app|Provider-reported usage|Updated /,
      ),
    ).toBeNull();
    expect(row.queryByRole("button", { name: "Open chat" })).toBeNull();
    expect(row.queryByRole("button", { name: /^Refresh$/ })).toBeNull();
    expect(row.queryByText("Manage account")).toBeNull();
    expect(row.queryByRole("button", { name: "Test connection" })).toBeNull();
    expect(row.queryByLabelText(/ model$/)).toBeNull();
  });
  it("signs out the selected account beside Connected and leaves other accounts connected", async () => {
    const work = accountFixture("openai", "work", "Work");
    work.selected = true;
    accounts[0].selected = false;
    accounts.push(work);
    setup("openai");
    const row = await account("OpenAI Codex Work");
    const status = row.getByText("Connected").parentElement!;
    fireEvent.click(within(status).getByRole("button", { name: "Sign out" }));
    await row.findByText("Signed out");
    expect(mocks.call).toHaveBeenCalledWith("sign_out_provider_account", {
      provider: "openai",
      accountId: "work",
    });
    expect(accounts[0].signedIn).toBe(true);
    expect(row.queryByRole("button", { name: "Sign out" })).toBeNull();
    fireEvent.change(row.getByRole("combobox"), {
      target: { value: "default" },
    });
    expect(
      (await account("OpenAI Codex Account 1")).getByText("Connected"),
    ).toBeVisible();
  });
  it("shows no cached quota or models for a signed-out account and permits signing back in", async () => {
    accounts[0].signedIn = false;
    accounts[0].usage.windows = [quota("primary", "5 hour", 40)];
    setup("openai");
    const row = await account("OpenAI Codex Account 1");
    expect(row.queryByRole("progressbar")).toBeNull();
    expect(row.queryByLabelText(/model/)).toBeNull();
    fireEvent.click(row.getByRole("button", { name: "Sign in with ChatGPT" }));
    await row.findByText("Connected");
  });
  it.each(["openai", "google", "claude"])(
    "keeps %s guest settings on the default slot when member rows arrive",
    async (providerId) => {
      const extra = accountFixture(providerId, "account-2", "Private member slot");
      extra.selected = true;
      accounts.unshift(extra);
      setup(providerId, undefined, true);
      const signIn = await screen.findByRole("link", {
        name: "Sign in to add another account",
      });
      expect(signIn.getAttribute("href")).toBe("#/settings/account");
      expect(screen.getByText("Accounts (1/1)")).toBeInTheDocument();
      expect(screen.queryByText(/Private member slot/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Connect another account" })).toBeNull();
      expect(mocks.call).not.toHaveBeenCalledWith("add_provider_account", expect.anything());
    },
  );

  it("adds and selects another account after sign-in", async () => {
    setup("openai");
    await account("OpenAI Codex Account 1");
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect another account" }),
    );
    await account("OpenAI Codex Account 2");
    expect(mocks.call).toHaveBeenCalledWith("sign_in_provider", {
      provider: "openai",
      accountId: "account-2",
    });
    expect(mocks.call).toHaveBeenCalledWith("select_provider_account", {
      provider: "openai",
      accountId: "account-2",
    });
    expect(screen.getByText("Accounts (2/5)")).toBeVisible();
  });
  it("retains access to a signed-out slot after an added account login is cancelled", async () => {
    setup("openai");
    await account("OpenAI Codex Account 1");
    failure = "Sign-in cancelled";
    fireEvent.click(
      screen.getByRole("button", { name: "Connect another account" }),
    );
    await screen.findByRole("alert");
    const row = await account("OpenAI Codex Account 2");
    expect(
      row.getByRole("button", { name: "Sign in with ChatGPT" }),
    ).toBeEnabled();
    expect(row.getByRole("combobox")).toHaveValue("account-2");
  });
  it("disables Connect another account at five slots only for that provider", async () => {
    for (let n = 2; n <= 5; n++)
      accounts.push(accountFixture("openai", `slot${n}`, `Account ${n}`));
    setup();
    await screen.findByText("Accounts (5/5)");
    expect(
      provider("OpenAI Codex").getByRole("button", {
        name: "Connect another account",
      }),
    ).toBeDisabled();
    expect(
      provider("Antigravity").getByRole("button", {
        name: "Connect another account",
      }),
    ).toBeEnabled();
  });
  it("restores the current account if switching accounts fails", async () => {
    accounts.push(accountFixture("openai", "work", "Work"));
    setup("openai");
    const row = await account("OpenAI Codex Account 1");
    failure = "Could not select account";
    fireEvent.change(row.getByRole("combobox"), { target: { value: "work" } });
    await screen.findByRole("alert");
    expect(row.getByRole("combobox")).toHaveValue("default");
  });
  it("does not invent numeric quota when none is reported", async () => {
    setup("google");
    const row = await account("Antigravity Account 1");
    expect(
      row.getByText("Quota not loaded. Refresh status to check again."),
    ).toBeVisible();
    expect(row.queryByRole("progressbar")).toBeNull();
  });
  it("publishes sign-in, models and quota independently as native account updates arrive", async () => {
    let publish!: (rows: ProviderAccount[]) => void;
    const Harness = () => {
      const [rows, setRows] = createSignal(structuredClone(accounts));
      publish = setRows;
      return (
        <Providers
          providerId="google"
          providers={rows().map((a) => a.status)}
          settings={settings()}
          onSettings={() => {}}
          refreshProviders={async () => {}}
          onUseProvider={() => {}}
          accounts={rows()}
        />
      );
    };
    const google = accounts.find((a) => a.provider === "google")!;
    google.status.state = "loading";
    google.connection.models = [];
    google.connection.planName = undefined;
    google.usage.note = "Checking quota...";
    render(Harness);
    let row = await account("Antigravity Account 1");
    expect(row.getByText("Connected", { exact: true })).toBeVisible();
    expect(row.getByText("Loading models...")).toBeVisible();
    expect(row.getByText("Checking quota...")).toBeVisible();
    google.status.state = "unverified";
    google.connection.planName = "Google AI Pro";
    google.connection.models = [
      {
        id: "gemini-pro",
        name: "Gemini Pro",
        reasoningEfforts: [],
        recommendedEffort: null,
      },
    ];
    publish(structuredClone(accounts));
    await row.findByText(/Google AI Pro/);
    expect(row.queryByText("Loading models...")).toBeNull();
    expect(row.getByText("Checking quota...")).toBeVisible();
    google.usage.windows = [
      {
        ...quota("google:gemini-5h", "5 hour", 25),
        groupName: "Gemini Models",
      },
    ];
    publish(structuredClone(accounts));
    await row.findByRole("progressbar");
    expect(row.queryByText("Checking quota...")).toBeNull();
  });
  it("groups Antigravity quota and keeps each five-hour bar above its weekly bar", async () => {
    const google = accounts.find((a) => a.provider === "google")!;
    google.usage.windows = [
      { ...quota("google:weekly", "7 day", 60), groupName: "Gemini Models" },
      { ...quota("google:5h", "5 hour", 25), groupName: "Gemini Models" },
      {
        ...quota("google:3p", "5 hour", 99.6),
        groupName: "Claude and GPT models",
      },
      { ...quota("google:argon", "7 day", 100), groupName: "Gemini 4 Argon" },
    ];
    setup("google");
    const row = await account("Antigravity Account 1");
    expect(row.getByRole("heading", { name: "Gemini Models" })).toBeVisible();
    const bars = row.getAllByRole("progressbar");
    expect(bars.map((bar) => bar.getAttribute("aria-label"))).toEqual([
      "Antigravity Account 1 Gemini Models 5 hour usage",
      "Antigravity Account 1 Gemini Models 7 day usage",
      "Antigravity Account 1 Claude and GPT models 5 hour usage",
      "Antigravity Account 1 Gemini 4 Argon 7 day usage",
    ]);
    expect(row.getByText("99.6% used / 0.4% left")).toBeVisible();
    expect(row.getAllByText(/^Resets /)).toHaveLength(4);
  });
  it.each([
    ["openai", "OpenAI Codex", "ChatGPT"],
    ["google", "Antigravity", "Google"],
    ["claude", "Claude Code", "Claude"],
  ])(
    "keeps %s installation individual and requires sign-in before showing usage",
    async (id, title, login) => {
      packages = packages.map((p) => ({ ...p, installed: false }));
      accounts.forEach((a) => (a.signedIn = false));
      setup(id);
      fireEvent.click(
        await screen.findByRole("button", { name: `Install ${title}` }),
      );
      await screen.findByRole("button", { name: `Sign in with ${login}` });
      expect(mocks.installProviders.mock.calls[0][0]).toEqual([id]);
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(
        mocks.call.mock.calls.some(([c]) => c === "sign_in_provider"),
      ).toBe(false);
    },
  );
});

it("lists compatible releases and installs only the version the user picks", async () => {
  const current = packages.find((p) => p.id === "openai")!;
  const versions = [
    { ...current, version: "1.2.0", installed: false },
    { ...current, version: "1.1.0", installed: false },
    current,
  ];
  const original = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (command, args) => {
    if (command !== "check_provider_updates") return original(command, args);
    packages = [...versions, ...packages.filter((p) => p.id !== "openai")];
    return structuredClone(versions);
  });
  setup("openai");
  const card = provider("OpenAI Codex");
  const select = await card.findByRole("combobox", {
    name: "OpenAI Codex version",
  });
  expect(select).toHaveValue("1.0.0");
  fireEvent.click(card.getByRole("button", { name: "Check for updates" }));
  expect(await card.findByRole("option", { name: "1.1.0" })).toBeVisible();
  await waitFor(() => expect(select).not.toBeDisabled());
  expect(mocks.installProviders).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: "1.1.0" } });
  fireEvent.click(card.getByRole("button", { name: "Use selected version" }));
  expect(mocks.installProviders).toHaveBeenCalledWith(
    ["openai"],
    expect.any(Function),
    { openai: "1.1.0" },
  );
});

it("verifies only selected signed-in providers after an explicit click and continues past one error", async () => {
  accounts.push(accountFixture("openai", "spare", "Spare"));
  accounts[2].signedIn = false;
  const impl = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (cmd, args) => {
    if (cmd === "test_provider" && args.provider === "openai")
      throw Error("Usage limit reached");
    return impl(cmd, args);
  });
  setup();
  const summary = await screen.findByText("Live provider verification");
  expect(
    mocks.call.mock.calls.filter(([cmd]) => cmd === "test_provider"),
  ).toHaveLength(0);
  fireEvent.click(summary);
  const test = screen.getByRole("button", { name: "Test connected providers" });
  await waitFor(() => expect(test).not.toBeDisabled());
  fireEvent.click(test);
  await screen.findByText(/Antigravity .*Verified/);
  expect(screen.getByText(/OpenAI Codex .*Usage limit reached/)).toBeTruthy();
  expect(
    mocks.call.mock.calls
      .filter(([cmd]) => cmd === "test_provider")
      .map(([, args]) => args),
  ).toEqual([
    { provider: "openai", accountId: "default" },
    { provider: "google", accountId: "default" },
  ]);
});
