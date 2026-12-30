import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import { Layers } from "lucide-solid";
import { errorMessage } from "./api";
import { validateStudioPlan, type StudioDesignPlan } from "./design-plan";
import type { StudioBridge } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";
import {
  componentFile,
  libraryChange,
  libraryEditions,
  parseComponentFile,
  publishComponent,
  removeEdition,
  storeEdition,
  type Edition,
  type LibraryNode,
} from "./design-library";

type Layer = LibraryNode & {
  kind?: string;
  visible?: boolean;
  locked?: boolean;
  children?: Layer[];
};
type Sheet = {
  pages?: Layer[];
  currentPage?: number;
  content?: { layers: Layer[]; photo?: { layers: Layer[] } };
};
type Palette = StudioDesignPlan["designSystem"]["colors"];

export function DesignReview(props: {
  storageKey?: string;
  projectId: string;
  current: () => StudioBridge | undefined;
  disabled: boolean;
}) {
  let dialog!: HTMLDialogElement;
  let search!: HTMLInputElement;
  createEffect(() => {
    const current = props.current();
    if (!current) return;
    const frame =
      current.engine === "ui-ux"
        ? dialog
            .closest(".design-workspace")
            ?.querySelector<HTMLIFrameElement>(
              'iframe[title="Design Studio editor"]',
            )?.contentDocument
        : null;
    function shortcut(event: KeyboardEvent) {
      if (
        event.code !== "KeyL" ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.repeat ||
        props.disabled ||
        dialog.open ||
        document.querySelector("dialog[open]") ||
        !dialog.closest(".design-workspace")?.getClientRects().length
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      open();
    }
    document.addEventListener("keydown", shortcut, true);
    frame?.addEventListener("keydown", shortcut, true);
    onCleanup(() => {
      document.removeEventListener("keydown", shortcut, true);
      frame?.removeEventListener("keydown", shortcut, true);
    });
  });
  const [sheet, setSheet] = createSignal<Sheet>();
  const [selected, setSelected] = createSignal<number>();
  const [message, setMessage] = createSignal("");
  const [pending, setPending] = createSignal(false);
  const [palette, setPalette] = createSignal<Palette>();
  const [plan, setPlan] = createSignal<StudioDesignPlan>();
  const [filter, setFilter] = createSignal("");
  const [editions, setEditions] = createSignal<Edition[]>([]);
  const [review, setReview] = createSignal<{
    edition: Edition;
    change: ReturnType<typeof libraryChange>;
    revision: number;
  }>();
  const chosen = () => rows().find((r) => r.item.id === selected())?.item;
  let session: StudioBridge | undefined;
  let revision = 0;
  const photo = () => sheet()?.content?.photo;
  const structure = () =>
    JSON.stringify(
      rows().map((r) => [
        r.depth,
        r.item.id,
        r.item.name,
        r.item.locked,
        r.item.visible,
      ]),
    );
  const ui = () => !!sheet()?.pages;
  const rows = createMemo(() => {
    const doc = sheet(),
      page =
        doc?.pages?.find((p) => p.id === doc.currentPage) ?? doc?.pages?.[0];
    const result: {
      item: Layer;
      depth: number;
      index: number;
      siblings: Layer[];
    }[] = [];
    function walk(items: Layer[], depth: number) {
      items.forEach((item, index) => {
        result.push({ item, index, depth, siblings: items });
        if (item.children) walk(item.children, depth + 1);
      });
    }
    walk(page?.children ?? photo()?.layers ?? doc?.content?.layers ?? [], 0);
    return result;
  });
  async function inspect(current: StudioBridge) {
    const doc = await current.api.request<Sheet>("document.inspect", {
      document: current.document,
      depth: 64,
      allPages: true,
    });
    if (current !== props.current())
      throw Error("Project changed. Reopen the layer list.");
    revision = (await current.status()).revision;
    setReview(undefined);
    setSheet(doc);
    setPlan(current.designPlan);
    if (!rows().some((r) => r.item.id === selected()))
      setSelected(rows()[0]?.item.id);
  }
  async function run(action: (current: StudioBridge) => Promise<void>) {
    if (pending()) return;
    const focus = document.activeElement as HTMLElement | null;
    setPending(true);
    setMessage("");
    try {
      if (!session || session !== props.current() || props.disabled)
        throw Error("Wait for the editor to finish and reopen the layer list.");
      await action(session);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setPending(false);
      if (dialog.open && !dialog.contains(document.activeElement))
        (focus?.isConnected && dialog.contains(focus)
          ? focus
          : dialog.querySelector<HTMLElement>('[aria-label="Canvas layers"]')
        )?.focus();
    }
  }
  function open() {
    session = props.current();
    setFilter("");
    setSheet(undefined);
    setSelected(undefined);
    setPlan(undefined);
    setPalette(undefined);
    dialog.showModal();
    void run(async (current) => {
      await inspect(current);
      if (ui()) setEditions(await libraryEditions(props.storageKey));
    }).then(() => {
      if (dialog.open) search?.focus();
    });
  }
  function edit(command: string, params: Record<string, unknown>) {
    void run(async (current) => {
      if ((await current.status()).revision !== revision) {
        // The editor also advances its revision on view changes and save acknowledgements.
        const layers = structure();
        await inspect(current);
        if (layers !== structure())
          throw Error(
            "The canvas changed. Review the refreshed layers and try again.",
          );
      }
      if (command === "frame.create") {
        params.x = rows().reduce(
          (x, { item, depth }) =>
            depth ? x : Math.max(x, (item.x ?? 0) + (item.width ?? 0) + 64),
          0,
        );
      }
      const result = await current.api.execute<{ id?: number } | null>(
        command,
        params,
      );
      if (result?.id !== undefined) setSelected(result.id);
      if (command === "frame.create")
        await current.api.execute("view.zoomFit", {});
      await inspect(current);
      setMessage(
        [chosen()?.name, "Layer list updated."].filter(Boolean).join(". "),
      );
    });
  }
  function update(values: Record<string, unknown>) {
    const id = selected();
    if (id === undefined) return;
    if (ui()) edit("node.set", { id, props: values });
    else if (photo()) edit("photo.layer.setProps", { layer: id, ...values });
    else edit("layer.setProps", { id, ...values });
  }
  function download(name: string, value: unknown) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
    );
    link.download = name + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  return (
    <>
      <button
        class="button button-ghost icon-button"
        title="Layers and handoff (Alt+Shift+L)"
        aria-keyshortcuts="Alt+Shift+L"
        aria-haspopup="dialog"
        aria-label="Layers and handoff"
        disabled={props.disabled}
        onClick={open}
      >
        <Layers size={16} />
      </button>
      <dialog
        ref={dialog}
        aria-label="Layers and handoff"
        class="design-review"
        onCancel={(e) => {
          if (pending()) e.preventDefault();
        }}
        onClose={() => {
          setEditions([]);
          setReview(undefined);
          setSheet(undefined);
          setPalette(undefined);
          setPlan(undefined);
          session = undefined;
        }}
      >
        <h2>Layers and handoff</h2>
        <p role="status" aria-atomic="true">
          {pending() ? "Working…" : message()}
        </p>
        <fieldset disabled={pending() || props.disabled}>
          <Show when={sheet()}>
            <label>
              Find layer
              <input
                ref={search}
                type="search"
                value={filter()}
                onInput={(e) => setFilter(e.currentTarget.value)}
              />
            </label>
            <select
              size={7}
              aria-label="Canvas layers"
              value={selected()}
              onChange={(e) => {
                setSelected(Number(e.currentTarget.value));
                setMessage(
                  [
                    chosen()?.name,
                    chosen()?.type ?? chosen()?.kind,
                    chosen()?.locked ? "Locked" : "",
                    chosen()?.visible === false ? "Hidden" : "",
                  ]
                    .filter(Boolean)
                    .join(". "),
                );
              }}
            >
              <For
                each={rows().filter(
                  (r) =>
                    r.item.name
                      ?.toLowerCase()
                      .includes(filter().toLowerCase()) || !filter(),
                )}
              >
                {({ item, depth }) => (
                  <option value={item.id} selected={selected() === item.id}>
                    {"— ".repeat(depth)}
                    {item.name || item.kind || item.type}{" "}
                    {item.locked ? "(locked)" : ""}{" "}
                    {item.visible === false ? "(hidden)" : ""}
                  </option>
                )}
              </For>
            </select>
            <Show
              when={rows().find(
                (r) =>
                  r.item.id === selected() &&
                  (!filter() ||
                    r.item.name
                      ?.toLowerCase()
                      .includes(filter().toLowerCase())),
              )}
              keyed
            >
              {({ item, index, siblings }) => (
                <>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const name = String(
                        new FormData(e.currentTarget).get("name") ?? "",
                      ).trim();
                      if (name) update({ name });
                    }}
                  >
                    <input
                      name="name"
                      aria-label="Layer name"
                      required
                      maxLength={200}
                      value={item.name ?? ""}
                    />
                    <button class="button button-outline">Rename layer</button>
                  </form>
                  <button
                    class="button button-ghost"
                    onClick={() => update({ visible: item.visible === false })}
                  >
                    {item.visible === false ? "Show layer" : "Hide layer"}
                  </button>
                  <button
                    class="button button-ghost"
                    onClick={() => update({ locked: !item.locked })}
                  >
                    {item.locked ? "Unlock layer" : "Lock layer"}
                  </button>
                  <For each={[-1, 1]}>
                    {(direction) => (
                      <button
                        class="button button-ghost"
                        disabled={!siblings[index + direction]}
                        onClick={() => {
                          const target = siblings[index + direction].id;
                          if (ui())
                            edit("node.reorder", {
                              id: item.id,
                              index: index + direction,
                            });
                          else if (photo())
                            edit("photo.layer.moveTo", {
                              layer: item.id,
                              target,
                              position: direction < 0 ? "above" : "below",
                            });
                          else
                            edit("layer.move", {
                              id: item.id,
                              target,
                              place: direction < 0 ? "above" : "below",
                            });
                        }}
                      >
                        {direction < 0 ? "Move earlier" : "Move later"}
                      </button>
                    )}
                  </For>
                </>
              )}
            </Show>
            <div>
              <button
                class="button button-outline"
                onClick={() =>
                  edit(
                    ui()
                      ? "frame.create"
                      : photo()
                        ? "photo.layer.new.layer"
                        : "layer.new",
                    ui()
                      ? {
                          name: "New frame",
                          width: 320,
                          height: 240,
                          y: 0,
                        }
                      : { name: "New layer" },
                  )
                }
              >
                {ui() ? "New frame" : "New layer"}
              </button>
              <button
                class="button button-ghost"
                onClick={() => edit("edit.undo", {})}
              >
                Undo
              </button>
              <button
                class="button button-ghost"
                onClick={() => edit("edit.redo", {})}
              >
                Redo
              </button>
            </div>
            <Show when={ui()}>
              <details class="design-library">
                <summary>Component library</summary>
                <p>
                  Publish for this device or export a version to share by file.
                  Copies include text and hidden layers. Only basic shapes,
                  frames, solid paints and text transfer. Review layout and
                  effects after importing.
                </p>
                <button
                  class="button button-outline"
                  disabled={chosen()?.type !== "COMPONENT"}
                  onClick={() =>
                    void run(async (studio) => {
                      const node = chosen();
                      if ((await studio.status()).revision !== revision)
                        await inspect(studio);
                      if (
                        !node ||
                        JSON.stringify(node) !== JSON.stringify(chosen())
                      )
                        throw Error(
                          "The selected layer changed. Review the latest version before publishing.",
                        );
                      await publishComponent(
                        props.projectId,
                        node,
                        props.storageKey,
                      );
                      setEditions(await libraryEditions(props.storageKey));
                      setMessage(
                        "Published " + node.name + " to the local library.",
                      );
                    })
                  }
                >
                  Publish selected component
                </button>
                <label>
                  Import component file
                  <input
                    type="file"
                    accept=".json"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (!file) return;
                      void run(async () => {
                        if (file.size > 512000)
                          throw Error("This component file is too large.");
                        const edition = parseComponentFile(await file.text());
                        await storeEdition(edition, props.storageKey);
                        setReview(undefined);
                        setEditions(await libraryEditions(props.storageKey));
                        setMessage(
                          "Imported into the library. Review before applying.",
                        );
                      });
                    }}
                  />
                </label>
                <For
                  each={editions()}
                  fallback={<p>No published components yet.</p>}
                >
                  {(edition) => (
                    <div class="design-library-row">
                      <strong>{edition.master.name}</strong> ·{" "}
                      {new Date(edition.version).toLocaleString()}
                      {edition.source.startsWith("file:") ? " · Imported" : ""}
                      <button
                        class="button button-ghost"
                        onClick={() =>
                          void run(async () =>
                            download(
                              "omniwright-component",
                              await componentFile(edition),
                            ),
                          )
                        }
                      >
                        Export version
                      </button>
                      <button
                        class="button button-outline"
                        onClick={() =>
                          void run(async (studio) => {
                            await inspect(studio);
                            const change = libraryChange(
                              edition,
                              rows()
                                .filter((r) => r.depth === 0)
                                .map((r) => r.item),
                              props.projectId,
                            );
                            setReview({ edition, change, revision });
                            setMessage(
                              "Review " +
                                edition.master.name +
                                " before applying.",
                            );
                          })
                        }
                      >
                        Review
                      </button>
                      <Show when={review()?.edition === edition}>
                        <Show when={review()} keyed>
                          {(proposal) => (
                            <>
                              <p>
                                {proposal.change.current
                                  ? "Update the local master and its instances."
                                  : "Add this master to the current page."}{" "}
                                {proposal.change.previous
                                  ? "Current version " +
                                    new Date(
                                      Number(proposal.change.previous),
                                    ).toLocaleString()
                                  : ""}
                              </p>
                              <Show when={!proposal.change.current}>
                                <details>
                                  <summary>Inspect layers and text</summary>
                                  <pre class="component-preview">
                                    {JSON.stringify(edition.master, null, 2)}
                                  </pre>
                                </details>
                              </Show>
                              <For each={proposal.change.changes}>
                                {(change) => <p>{change}</p>}
                              </For>
                              <button
                                class="button button-primary"
                                disabled={
                                  !!proposal.change.current &&
                                  !proposal.change.changes.length
                                }
                                onClick={() =>
                                  void run(async (studio) => {
                                    await studio.api.request("engine.execute", {
                                      document: studio.document,
                                      studioRevision: proposal.revision,
                                      command: "command.batch",
                                      params: {
                                        label: "Apply shared component",
                                        commands: proposal.change.commands,
                                      },
                                    });
                                    setReview(undefined);
                                    await studio.flush(false);
                                    await inspect(studio);
                                    setMessage(
                                      "Component saved. Undo to revert.",
                                    );
                                  })
                                }
                              >
                                Apply component
                              </button>
                              <button
                                class="button button-ghost"
                                onClick={() => {
                                  setReview(undefined);
                                  setMessage("Component unchanged.");
                                }}
                              >
                                Decline update
                              </button>
                              <button
                                class="button button-ghost"
                                onClick={() =>
                                  void run(async () => {
                                    await removeEdition(
                                      edition,
                                      props.storageKey,
                                    );
                                    setReview(undefined);
                                    setEditions(
                                      await libraryEditions(props.storageKey),
                                    );
                                    setMessage(
                                      "Version removed. Existing copies were kept.",
                                    );
                                  })
                                }
                              >
                                Remove this published version
                              </button>
                            </>
                          )}
                        </Show>
                      </Show>
                    </div>
                  )}
                </For>
              </details>
            </Show>
            <details>
              <summary>Developer handoff</summary>
              <p>
                Includes the inspected document tree, hidden layers, text and
                design properties. Review the file before sharing.
              </p>
              <button
                class="button button-outline"
                onClick={() =>
                  download("design-handoff", {
                    document: sheet(),
                    designSystem: plan()?.designSystem,
                  })
                }
              >
                Download layer JSON
              </button>
            </details>
            <Show when={plan()} keyed>
              {(current) => (
                <details>
                  <summary>Shared palette</summary>
                  <p>
                    Export the planned colors for another project or review a
                    palette here. Applying updates matching color variables and
                    swatch labels. Save the current palette first for rollback.
                  </p>
                  <button
                    class="button button-outline"
                    onClick={() =>
                      download("design-palette", current.designSystem.colors)
                    }
                  >
                    Download palette
                  </button>
                  <label>
                    Review palette
                    <input
                      type="file"
                      accept=".json"
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0];
                        e.currentTarget.value = "";
                        setPalette(undefined);
                        if (file)
                          void run(async () => {
                            if (file.size > 4096)
                              throw Error(
                                "Choose a palette JSON file up to 4 KB.",
                              );
                            const colors = JSON.parse(await file.text());
                            const valid = validateStudioPlan({
                              ...current,
                              designSystem: { ...current.designSystem, colors },
                            });
                            if (
                              Object.keys(colors).sort().join() !==
                              Object.keys(current.designSystem.colors)
                                .sort()
                                .join()
                            )
                              throw Error(
                                "Palette roles must match this project.",
                              );
                            setPalette(valid.designSystem.colors);
                          });
                      }}
                    />
                  </label>
                  <Show when={palette()} keyed>
                    {(next) => (
                      <>
                        <For each={Object.keys(next) as (keyof Palette)[]}>
                          {(role) => (
                            <p>
                              {role} · {current.designSystem.colors[role]} →{" "}
                              {next[role]}
                            </p>
                          )}
                        </For>
                        <button
                          class="button button-primary"
                          onClick={() =>
                            void run(async (studio) => {
                              await studio.applyPalette(next, revision);
                              await inspect(studio);
                              setPalette(undefined);
                              setMessage("Palette saved.");
                            })
                          }
                        >
                          Apply palette
                        </button>
                        <button
                          class="button button-ghost"
                          onClick={() => setPalette(undefined)}
                        >
                          Decline
                        </button>
                      </>
                    )}
                  </Show>
                </details>
              )}
            </Show>
          </Show>
        </fieldset>
        <button
          class="button button-primary"
          disabled={pending()}
          onClick={() => dialog.close()}
        >
          Close
        </button>
      </dialog>
    </>
  );
}
