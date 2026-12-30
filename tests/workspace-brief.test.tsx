import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceBrief, type PreparedBrief } from "../src/ui/workspace-brief";
import { call } from "../src/ui/api";
vi.mock("../src/ui/api", () => {
  const call = vi.fn(async () => "");
  return { call, ownerCall: () => call, errorMessage: String };
});
afterEach(() => {
  cleanup();
  vi.mocked(call)
    .mockReset()
    .mockResolvedValue("" as any);
});

it.each([
  [
    "ui-ux",
    "What should people be able to do?",
    "Prepare flow brief",
    "Target: Desktop, 1440 px",
  ],
  [
    "images",
    "What should the image communicate?",
    "Prepare image brief",
    "Canvas: 1080 × 1080 px",
  ],
  [
    "video",
    "What story should this video tell?",
    "Prepare video plan",
    "Missing clips. Ask me to import approved clips",
  ],
] as const)(
  "keeps the %s entry and its draft separate, without sending",
  async (kind, label, button, expected) => {
    const prepare = vi.fn(async (_brief: PreparedBrief) => {});
    render(() => (
      <WorkspaceBrief
        kind={kind}
        disabled={false}
        persistent
        prepare={prepare}
      />
    ));
    fireEvent.input(screen.getByLabelText(label), {
      target: { value: `${kind} private marker` },
    });
    expect(call).toHaveBeenCalledWith("chat_draft_read", {
      key: `new/design/${kind}`,
    });
    fireEvent.submit(
      screen.getByRole("button", { name: button }).closest("form")!,
    );
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    expect(prepare.mock.calls[0][0].text).toContain(expected);
    expect(prepare.mock.calls[0][0].text).toContain(`${kind} private marker`);
    expect(
      vi
        .mocked(call)
        .mock.calls.every(
          ([name]) => name === "chat_draft_read" || name === "chat_draft_save",
        ),
    ).toBe(true);
  },
);

it("requires an explicit replacement for the lost opening clip and retains the plan", async () => {
  const prepare = vi.fn(async (_brief: PreparedBrief) => {});
  const open = () => render(() => (
    <WorkspaceBrief kind="video" disabled={false} persistent prepare={prepare} />
  ));
  open();
  const goal = screen.getByLabelText("What story should this video tell?");
  fireEvent.input(goal, { target: { value: "A 15-second introduction" } });
  fireEvent.change(screen.getByLabelText("Approved video clips"), {
    target: { files: [new File(["original"], "opening.mp4", { type: "video/mp4" })] },
  });
  const saved = await waitFor(() => {
    const draft = vi.mocked(call).mock.calls.find(([cmd, args]) =>
      cmd === "chat_draft_save" && JSON.parse((args as { text: string }).text).hadClips,
    );
    expect(draft).toBeDefined();
    return (draft![1] as { text: string }).text;
  });
  expect(saved).not.toContain("opening.mp4");
  cleanup();
  vi.mocked(call).mockResolvedValue(saved as any);
  open();
  await screen.findByText(/Opening clip is missing/);
  const submit = screen.getByRole("button", { name: "Prepare video plan" });
  expect(submit).toBeDisabled();
  expect(prepare).not.toHaveBeenCalled();
  const replacement = new File(["replacement"], "replacement.mp4", { type: "video/mp4" });
  fireEvent.change(screen.getByLabelText("Approved video clips"), { target: { files: [replacement] } });
  fireEvent.click(submit);
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  expect(prepare.mock.calls[0][0].clips).toEqual([replacement]);
  expect(prepare.mock.calls[0][0].text).toContain("A 15-second introduction");
});

it("keeps video files local and respects withdrawn clip and caption choices", async () => {
  const prepare = vi.fn(async (_brief: PreparedBrief) => {});
  render(() => (
    <WorkspaceBrief kind="video" disabled={false} persistent prepare={prepare} />
  ));
  const goal = screen.getByLabelText("What story should this video tell?");
  fireEvent.input(goal, { target: { value: "An adventure" } });
  fireEvent.input(screen.getByLabelText("Planning notes (optional)"), {
    target: { value: "Reference only" },
  });
  expect(screen.getByText(/Clips are missing/)).toBeVisible();
  const captions = screen.getByLabelText("Captions");
  fireEvent.change(captions, { target: { value: "Use my approved transcript" } });
  expect(screen.getByText(/Approve a transcript/)).toBeVisible();
  fireEvent.input(screen.getByLabelText("Approved transcript for the draft"), {
    target: { value: "Private transcript" },
  });
  const file = new File(["media"], "private-name.mp4", { type: "video/mp4" });
  fireEvent.change(screen.getByLabelText("Approved video clips"), {
    target: { files: [file] },
  });
  fireEvent.submit(goal.closest("form")!);
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  const first = prepare.mock.calls[0][0];
  expect(first.clips?.[0]).toBe(file);
  expect(first.videoDelivery).toEqual({
    durationSeconds: 15, aspectRatio: "16:9", frameRate: 30,
    audio: "source", captions: "approved-transcript",
  });
  expect(first.text).toContain("Private transcript");
  expect(first.text).not.toContain(file.name);
  expect(JSON.stringify(vi.mocked(call).mock.calls)).not.toContain(file.name);
  fireEvent.click(screen.getByText("Clear clip selection"));
  fireEvent.change(captions, { target: { value: "No captions" } });
  fireEvent.submit(goal.closest("form")!);
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
  const second = prepare.mock.calls[1][0];
  expect(second.clips).toHaveLength(0);
  expect(second.text).toContain("Missing clips");
  expect(second.text).not.toContain("Private transcript");
});

it("previews a flow locally, keeps suggestions optional and honors edited steps", async () => {
  const prepare = vi.fn(async (_brief: PreparedBrief) => {});
  render(() => (
    <WorkspaceBrief
      kind="ui-ux"
      disabled={false}
      persistent
      prepare={prepare}
    />
  ));
  const goal = screen.getByLabelText("What should people be able to do?");
  fireEvent.input(goal, { target: { value: "Book a visit" } });
  expect(screen.getByText("Review booking")).toBeVisible();
  const steps = screen.getByLabelText("Screens and states");
  expect(steps).toHaveValue("");
  expect(prepare).not.toHaveBeenCalled();
  const form = goal.closest("form")!;
  fireEvent.submit(form);
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  expect(prepare.mock.calls[0][0].text).not.toContain("Review booking");
  fireEvent.click(screen.getByRole("button", { name: "Use these screens" }));
  expect((steps as HTMLTextAreaElement).value).toContain("Review booking");
  fireEvent.input(steps, { target: { value: "Pick date\nConfirm visit" } });
  fireEvent.input(goal, { target: { value: "Find a date" } });
  expect(screen.getAllByRole("listitem").map((el) => el.textContent)).toEqual([
    "Pick date",
    "Confirm visit",
  ]);
  fireEvent.submit(form);
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
  expect(prepare.mock.calls[1][0].text).toContain("Pick date\nConfirm visit");
  expect(prepare.mock.calls[1][0].text).not.toContain("Review booking");
});
it("suggests image dimensions while keeping manual size editable", async () => {
  const prepare = vi.fn(async () => {});
  render(() => (
    <WorkspaceBrief
      kind="images"
      disabled={false}
      persistent
      prepare={prepare}
    />
  ));
  fireEvent.input(screen.getByLabelText("What should the image communicate?"), {
    target: { value: "Cover" },
  });
  fireEvent.change(screen.getByLabelText("Destination"), {
    target: { value: "Landscape cover" },
  });
  expect(screen.getByLabelText("Width (px)")).toHaveValue(1920);
  expect(screen.getByLabelText("Height (px)")).toHaveValue(1080);
  fireEvent.input(screen.getByLabelText("Width (px)"), {
    target: { value: "1600" },
  });
  fireEvent.submit(
    screen
      .getByRole("button", { name: "Prepare image brief" })
      .closest("form")!,
  );
  await waitFor(() =>
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ width: 1600, height: 1080 }),
    ),
  );
});

it("does not replace new typing with delayed recovery, and keeps a failed brief retryable", async () => {
  let finish!: (value: string) => void;
  vi.mocked(call).mockImplementation(async (name) =>
    name === "chat_draft_read"
      ? (new Promise<string>((resolve) => {
          finish = resolve;
        }) as any)
      : (undefined as any),
  );
  const prepare = vi.fn(async () => {
    throw Error("Save unavailable");
  });
  render(() => (
    <WorkspaceBrief
      kind="video"
      disabled={false}
      persistent
      prepare={prepare}
    />
  ));
  const input = screen.getByLabelText("What story should this video tell?");
  fireEvent.input(input, { target: { value: "Current video marker" } });
  finish(JSON.stringify({ schema: 1, kind: "video", fields: {} }));
  await Promise.resolve();
  expect(input).toHaveValue("Current video marker");
  fireEvent.submit(
    screen.getByRole("button", { name: "Prepare video plan" }).closest("form")!,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Save unavailable",
  );
  expect(input).toHaveValue("Current video marker");
  expect(
    screen.getByRole("button", { name: "Prepare video plan" }),
  ).toBeEnabled();
});
