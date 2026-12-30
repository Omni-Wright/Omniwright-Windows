import {
  batch,
  createEffect,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  lazy,
  Suspense,
  ErrorBoundary,
} from "solid-js";
import {
  ArrowLeft,
  Film,
  PanelsTopLeft,
  Image as ImageIcon,
  FolderOpen,
  ArrowUpDown,
  Plus,
  PanelLeft,
  Trash2,
  X,
} from "lucide-solid";
import type { ChatProps } from "./chat";
import { ownerCall, call, errorMessage } from "./api";

import { inSidebar, moduleForKind } from "./modules";
const DesignStudio = lazy(() =>
  import("@omniwright/uiux/src/ui/design-studio.tsx").then((module) => ({
    default: module.DesignStudio,
  })),
);
const copyVideoMedia = async (source: string, target: string, owner?: string) =>
  (await import("@omniwright/video/src/ui/video-editor.tsx")).copyVideoMedia(
    source,
    target,
    owner,
  );
import { DesignReview } from "./design-review";
import type { StudioBridge } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";
import { loadGraphicsCore } from "@omniwright/image/src/ui/graphics-runtime.ts";
import "../editor-pages.css";
import {
  clearRecovery,
  projectThumbnail,
  saveThumbnail,
} from "./design-recovery";
import { WorkspaceHeader } from "./workspace-header";
import { WorkspaceBrief, type PreparedBrief } from "./workspace-brief";
import { sharePng, revokePng, videoPng } from "./shared-png";

import {
  designProjectTypes,
  validateStudioFile,
  validateDesign,
  type DesignDocument,
  type DesignProject,
  type DesignProjectInfo,
  type DesignProjectType,
} from "@omniwright/uiux/src/ui/design-document.ts";

const canvasSizes = [
  { name: "Square", width: 1080, height: 1080 },
  { name: "Portrait", width: 1080, height: 1350 },
  { name: "Landscape", width: 1920, height: 1080 },
];
const customSize = { name: "Custom", width: 1024, height: 768 };
const pageTitles = {
  "ui-ux": "UI/UX projects",
  images: "Image gallery",
  video: "Video timelines",
};
const newTitles = {
  "ui-ux": "Create project",
  images: "New canvas",
  video: "New timeline",
};

function TimelineArt() {
  return (
    <div class="timeline-art" aria-hidden="true">
      <div class="film-ruler" />
      <div class="film-track">
        <i />
        <i />
        <i />
      </div>
      <div class="film-track">
        <i />
        <i />
      </div>
      <div class="film-wave">
        <For each={Array.from({ length: 85 }, (_, i) => i)}>
          {(i) => (
            <i
              style={{
                height:
                  15 + 70 * Math.abs(Math.sin(i * 7) * Math.cos(i / 5)) + "%",
              }}
            />
          )}
        </For>
      </div>
    </div>
  );
}
function InterfaceArt() {
  return (
    <div class="interface-art" aria-hidden="true">
      <div class="wire-window">
        <i />
        <i />
        <i />
        <i />
      </div>
      <div class="wire-phone">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
function ProjectThumbnail(props: {
  id: string;
  image: boolean;
  storageKey?: string;
}) {
  const [image] = createResource(
    () => props.id,
    (id) => projectThumbnail(id, props.storageKey).catch(() => undefined),
  );
  return (
    <Show
      when={image()}
      fallback={
        <span class="design-thumbnail thumbnail-empty" aria-hidden="true">
          {props.image ? <ImageIcon size={28} /> : <PanelsTopLeft size={28} />}
        </span>
      }
    >
      <img class="design-thumbnail" loading="lazy" alt="" src={image()} />
    </Show>
  );
}
export function Design(
  props: Omit<ChatProps, "selected" | "select"> & {
    kind: DesignProjectType;
    active: boolean;
    createRequest: number;
    onDirty?: (dirty: boolean) => void;
    onReleaseCheck?: (check: () => Promise<boolean>) => void;
    onSelected?: (id: string | null) => void;
  },
) {
  const call = ownerCall();
  const [projects, setProjects] = createSignal<DesignProjectInfo[]>([]);
  const ownerStorageKey = props.storageKey || "guest";
  const [project, setProject] = createSignal<DesignProject | null>(null);
  createEffect(() => props.onSelected?.(project()?.id ?? null));
  const [document, setDocument] = createSignal<DesignDocument>({
    version: 1,
    screens: [],
  });
  const [loading, setLoading] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  const [removing, setRemoving] = createSignal<DesignProjectInfo>();
  const [deleting, setDeleting] = createSignal(false);
  const [deleteError, setDeleteError] = createSignal("");
  const [name, setName] = createSignal("");
  const [search, setSearch] = createSignal("");
  const [manage, setManage] = createSignal<{
    item: DesignProjectInfo;
    duplicate: boolean;
  }>();
  const [initialImage, setInitialImage] = createSignal<{
    id: string;
    settings: Record<string, unknown>;
    backup?: string;
  }>();
  async function manageProject(event: SubmitEvent) {
    event.preventDefault();
    const action = manage();
    if (!action || locked()) return;
    const title = String(
      new FormData(event.currentTarget as HTMLFormElement).get("title") ?? "",
    ).trim();
    if (!title) return;
    setLoading(true);
    try {
      const target = await call("manage_design_project", {
        id: action.item.id,
        name: title,
        duplicate: action.duplicate,
      });
      if (action.duplicate && action.item.kind === "video") {
        try {
          await copyVideoMedia(action.item.id, target, ownerStorageKey);
        } catch (error) {
          await call("delete_conversation", { id: target });
          throw error;
        }
      }
      setManage(undefined);
      setSearch("");
      await list();
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }
  const [description, setDescription] = createSignal("");
  const kind = () => props.kind;
  const [size, setSize] = createSignal(customSize);
  const [restore, setRestore] = createSignal(false);
  const [byName, setByName] = createSignal(false);
  const filtered = () => {
    const term = search().trim().toLowerCase();
    const items = projects().filter((item) =>
      [item.name, item.description].join(" ").toLowerCase().includes(term),
    );
    return byName()
      ? items.sort((a, b) => a.name.localeCompare(b.name))
      : items;
  };
  let createButton: HTMLButtonElement | undefined;
  function closeCreate() {
    if (loading()) return;
    setCreating(false);
    createButton?.focus();
  }
  function startProject(canvas = customSize, backup = false) {
    if (locked() || creating() || manage() || removing()) return;
    setSize(canvas);
    setRestore(backup);
    setCreating(true);
  }
  const [busy, setBusy] = createSignal(false);
  const [pending, setPending] = createSignal(0);
  const [failed, setFailed] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [draftActive, setDraftActive] = createSignal(false);

  const [showAgent, setShowAgent] = createSignal(true);

  const [studioLoaded, setStudioLoaded] = createSignal(false);
  const [studioVersion, setStudioVersion] = createSignal(0);
  const [discardSession, setDiscardSession] = createSignal<number>();
  let flushStudio: (() => Promise<void>) | undefined;
  const [activeStudio, setActiveStudio] = createSignal<StudioBridge>();
  createEffect(() => {
    if (creating() && kind() === "images" && inSidebar("image"))
      void loadGraphicsCore("images").catch(() => {});
  });

  let listVersion = 0;
  let openVersion = 0;
  let serverRevision = 0;

  const locked = () => busy() || loading() || deleting();
  let preparedProject: DesignProject | undefined;
  let originalPicker!: HTMLInputElement;
  async function shareImage(revoke = false, original?: File) {
    const studio = activeStudio();
    const id = project()?.id;
    if (!id || !studio || locked()) return;
    setLoading(true);
    try {
      if (revoke) {
        await revokePng(call, ownerStorageKey, id);
        setNotice("Sharing stopped. Existing copies in Video and Code are unchanged.");
        return;
      }
      await flushStudio?.();
      const current = project();
      if (current?.id !== id || studio !== activeStudio() || failed())
        throw Error("Reopen the saved image and try again.");
      const ref = await sharePng(call, ownerStorageKey, current, studio, original);
      if (!ref) {
        setNotice("The existing share was kept.");
        return;
      }
      if (original) {
        setNotice("Shared the original PNG for Video at revision " + ref.revision + ".");
        return;
      }
      setNotice(
        `Shared a ${ref.width} × ${ref.height} PNG from revision ${ref.revision}. Select it in a new Video plan or a Code project.`,
      );
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }
  async function prepareBrief(brief: PreparedBrief) {
    if (locked()) return;
    if (!inSidebar(moduleForKind(kind())))
      throw Error("Install this editor in Plugins.");
    if (
      kind() === "images" &&
      ![brief.width, brief.height].every(
        (n) => Number.isInteger(n) && n > 0 && n <= 8192,
      )
    )
      throw Error("Choose canvas dimensions between 1 and 8192 pixels.");
    setLoading(true);
    try {
      const asset = kind() === "video" ? brief.image : undefined;
      if (asset) await videoPng(call, ownerStorageKey, asset);
      let value =
        preparedProject ??
        (await call("create_design_project", {
          kind: kind(),
          name: brief.text.split("\n")[0].slice(0, 70),
          description: "Prepared brief. Review in the editor before sending.",
        }));
      preparedProject = value;
      if (kind() === "video" && brief.videoDelivery &&
          JSON.stringify(value.document.videoDelivery) !== JSON.stringify(brief.videoDelivery)) {
        value = await call("save_design_project", {
          id: value.id,
          revision: value.revision,
          document: { ...value.document, videoDelivery: brief.videoDelivery },
        });
        preparedProject = value;
      }
      await call("chat_draft_save", {
        key: `conversation/${value.id}`,
        text: brief.text,
      });
      await call("chat_draft_save", { key: `new/design/${kind()}`, text: "" });
      if (kind() === "images")
        setInitialImage({
          id: value.id,
          settings: {
            width: brief.width,
            height: brief.height,
            units: "Pixels",
            backgroundContents: "Transparent",
            colorMode: "RGB",
          },
        });
      if (kind() === "video" && (brief.clips?.length || asset))
        setInitialImage({
          id: value.id,
          settings: {
            approvedVideoClips: brief.clips?.length ? brief.clips : undefined,
            approvedImage: asset,
          },
        });
      preparedProject = undefined;
      setShowAgent(true);
      useProject(value);
    } finally {
      setLoading(false);
    }
  }
  createEffect(() =>
    props.onDirty?.(draftActive() || pending() > 0 || failed() || locked()),
  );
  props.onReleaseCheck?.(async () => {
    if (locked() || pending() || failed()) return false;
    if (project()) {
      if (!flushStudio) return false;
      await flushStudio();
    }
    return !locked() && !pending() && !failed() && !draftActive();
  });
  async function list() {
    const version = ++listVersion;
    setLoading(true);
    try {
      const result = await call("list_design_projects");
      if (version === listVersion) {
        const matching = result.filter(
          (item) => moduleForKind(item.kind) === moduleForKind(kind()),
        );
        setProjects(matching);
        if (
          props.active &&
          !studioLoaded() &&
          !project() &&
          inSidebar(moduleForKind(kind()))
        ) {
          if (kind() === "images" && matching.length)
            void loadGraphicsCore("images").catch(() => {});
          else if (kind() === "ui-ux") setStudioLoaded(true);
        }
      }
    } catch (error) {
      if (version === listVersion) setNotice(errorMessage(error));
    } finally {
      if (version === listVersion) setLoading(false);
    }
  }
  createEffect(
    on(
      () => props.active,
      (active) => {
        if (active && !project()) void list();
      },
    ),
  );
  createEffect(
    on(
      () => props.createRequest,
      () => {
        if (props.active && !locked() && !removing()) startProject();
      },
      { defer: true },
    ),
  );
  const preventUnsavedClose = (event: BeforeUnloadEvent) => {
    if (pending() || failed() || draftActive()) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  let disposed = false;
  window.addEventListener("beforeunload", preventUnsavedClose);
  onCleanup(() => {
    disposed = true;
    ++listVersion;
    ++openVersion;
    window.removeEventListener("beforeunload", preventUnsavedClose);
    props.onDirty?.(false);
    props.onReleaseCheck?.(async () => true);
  });

  function useProject(value: DesignProject) {
    // The video frame holds the current project's media and undo history.
    if (project()?.kind === "video") setStudioLoaded(false);
    batch(() => {
      const scene = validateDesign(value.document);
      setStudioVersion((version) => version + 1);
      serverRevision = value.revision;
      setDocument(scene);

      setProject({ ...value, document: scene });
      setStudioLoaded(true);

      setFailed(false);
      setDraftActive(false);
      setNotice("");
    });
  }
  async function open(id: string, discard = false) {
    if (locked()) return;
    const version = ++openVersion;
    setLoading(true);
    setNotice("");
    try {
      const value = await call("get_design_project", { id });
      if (moduleForKind(value.kind) !== moduleForKind(kind())) {
        setNotice("This project belongs to a different editor.");
        return;
      }
      if (!inSidebar(moduleForKind(value.kind))) {
        setNotice("Install this editor in Plugins, then restart Omniwright.");
        return;
      }
      if (version === openVersion) {
        if (discard) setDiscardSession(studioVersion() + 1);
        useProject(value);
      }
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      if (version === openVersion) setLoading(false);
    }
  }
  async function create(event: SubmitEvent) {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    if (!name().trim() || locked()) return;
    if (!inSidebar(moduleForKind(kind()))) {
      setNotice("Install this editor in Plugins.");
      return;
    }
    setLoading(true);
    try {
      await flushStudio?.();
    } catch (error) {
      setNotice(errorMessage(error));
      setLoading(false);
      return;
    }

    if (failed()) {
      setLoading(false);
      return;
    }
    setNotice("");
    try {
      let backup: string | undefined;
      const file = form.get("backup");
      if (kind() === "images" && file instanceof File && file.name) {
        if (!file.size || file.size > 48_000_000)
          throw Error("Choose a valid Images backup up to 48 MB.");
        backup = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(Error("Could not read this backup."));
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.readAsDataURL(file);
        });
        if (validateStudioFile({ data: backup }).engine !== "images")
          throw Error("Choose an Omniwright Images backup.");
        const core = await loadGraphicsCore("images");
        await core.workspace_request("studio.validateBackup", { data: backup });
      }
      const value = await call("create_design_project", {
        name: name().trim(),
        description: description().trim(),
        kind: kind(),
      });
      setInitialImage(
        kind() === "images"
          ? {
              id: value.id,
              backup,
              settings: {
                width: Number(form.get("width") || 1024),
                height: Number(form.get("height") || 768),
                units: "Pixels",
                backgroundContents: form.get("background"),
                colorMode: form.get("colorMode"),
              },
            }
          : undefined,
      );
      useProject(value);
      setCreating(false);
      setName("");
      setDescription("");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }
  async function back() {
    if (busy() || loading()) return;
    setLoading(true);
    try {
      await flushStudio?.();
    } catch (error) {
      setNotice(errorMessage(error));
      setLoading(false);
      return;
    }

    if (failed()) {
      setLoading(false);
      return;
    }
    const studio = activeStudio(),
      item = project();
    if (studio && item)
      await saveThumbnail(
        item.id,
        studio,
        ownerStorageKey,
        () =>
          !disposed && activeStudio() === studio && project()?.id === item.id,
      ).catch(() => {
        /* A gallery preview is optional. */
      });
    if (disposed) return;
    if (draftActive() || pending() || failed()) {
      setNotice("The artwork changed. Save before leaving.");
      setLoading(false);
      return;
    }
    if (item?.kind === "video") setStudioLoaded(false);
    setInitialImage(undefined);
    setProject(null);
    setNotice("");
    void list();
  }
  async function removeProject() {
    const item = removing();
    if (!item || deleting()) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await call("delete_conversation", { id: item.id });
      ++listVersion;
      setLoading(false);
      setProjects((items) => items.filter((project) => project.id !== item.id));
      try {
        await clearRecovery(item.id, Infinity, ownerStorageKey);
      } catch (error) {
        setNotice(
          "Project removed. Local recovery cleanup failed. " +
            errorMessage(error),
        );
      }
      setRemoving(undefined);
    } catch (error) {
      setDeleteError(errorMessage(error));
    } finally {
      setDeleting(false);
    }
  }
  return (
    <section
      class="design-workspace"
      data-editor={kind()}
      aria-label={designProjectTypes[kind()] + " workspace"}
    >
      <Show
        when={project()}
        fallback={
          <div class="design-projects">
            <div class="editor-library">
              <header class="editor-start">
                <div>
                  <h1>{pageTitles[kind()]}</h1>
                  <p>
                    {kind() === "ui-ux"
                      ? "Design screens, components and interactive prototypes."
                      : kind() === "images"
                        ? "Choose a canvas size or restore an editable image."
                        : "Edit clips and mix audio on a 1080p timeline at 30 fps."}
                  </p>
                  <button
                    class="button button-primary"
                    disabled={locked()}
                    ref={createButton}
                    onClick={() => startProject()}
                  >
                    <Plus size={16} /> {newTitles[kind()]}
                  </button>
                  <Show when={kind() === "images"}>
                    <button
                      class="button button-ghost"
                      disabled={locked()}
                      onClick={() => startProject(customSize, true)}
                    >
                      <FolderOpen size={16} /> Restore backup
                    </button>
                  </Show>
                </div>
                <Show when={kind() === "ui-ux"}>
                  <InterfaceArt />
                </Show>
                <Show when={kind() === "video"}>
                  <TimelineArt />
                </Show>
              </header>
              <Show when={kind() === "images"}>
                <div class="canvas-formats">
                  <For each={canvasSizes}>
                    {(preset) => (
                      <button
                        disabled={locked()}
                        onClick={() => startProject(preset)}
                      >
                        <span aria-hidden="true">
                          <i
                            style={{
                              "aspect-ratio":
                                preset.width + "/" + preset.height,
                            }}
                          />
                        </span>
                        <strong>{preset.name}</strong>
                        <small>
                          {preset.width} × {preset.height} px
                        </small>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <div class="library-content">
                <WorkspaceBrief
                  kind={kind()}
                  storageKey={props.storageKey}
                  disabled={locked()}
                  persistent={!!props.storageKey}
                  prepare={prepareBrief}
                />
                <div class="library-controls">
                  <h2>
                    {kind() === "ui-ux"
                      ? "Your projects"
                      : kind() === "images"
                        ? "Your images"
                        : "Saved timelines"}
                  </h2>
                  <Show when={projects().length}>
                    <input
                      type="search"
                      class="design-search"
                      aria-label={"Search " + pageTitles[kind()]}
                      placeholder="Search"
                      value={search()}
                      onInput={(e) => setSearch(e.currentTarget.value)}
                    />
                    <button
                      class="button button-ghost"
                      aria-label="Sort by name"
                      title={byName() ? "Show recent first" : "Sort by name"}
                      aria-pressed={byName()}
                      onClick={() => setByName(!byName())}
                    >
                      <ArrowUpDown size={15} />
                      {byName() ? "Name" : "Recent"}
                    </button>
                  </Show>
                </div>
                <Show when={loading()}>
                  <p role="status">Loading projects...</p>
                </Show>
                <Show when={!loading() && !projects().length}>
                  <div class="library-empty">
                    {kind() === "ui-ux" ? (
                      <PanelsTopLeft />
                    ) : kind() === "images" ? (
                      <ImageIcon />
                    ) : (
                      <Film />
                    )}
                    <p>
                      {kind() === "ui-ux"
                        ? "Your first interface will appear here."
                        : kind() === "images"
                          ? "Your saved canvases will appear here."
                          : "Create a timeline, then import clips from the File menu."}
                    </p>
                  </div>
                </Show>
                <div class="design-project-grid">
                  <For
                    each={filtered()}
                    fallback={
                      search().trim() ? <p>No matching projects</p> : undefined
                    }
                  >
                    {(item) => (
                      <article class="design-project-card">
                        <button
                          class="design-project-open"
                          aria-label={`Open ${item.name}`}
                          disabled={locked()}
                          onClick={() => void open(item.id)}
                        >
                          <Show
                            when={kind() !== "video"}
                            fallback={
                              <span class="film-icon">
                                <Film size={22} />
                              </span>
                            }
                          >
                            <ProjectThumbnail
                              storageKey={ownerStorageKey}
                              id={item.id}
                              image={kind() === "images"}
                            />
                          </Show>
                          <span class="library-title">{item.name}</span>
                          <Show when={item.description}>
                            <span class="library-description">
                              {item.description}
                            </span>
                          </Show>
                          <small>
                            Updated{" "}
                            {new Date(item.updatedAt).toLocaleDateString()}
                          </small>
                        </button>
                        <div class="design-card-actions">
                          <button
                            class="button button-ghost"
                            disabled={locked()}
                            onClick={() =>
                              setManage({ item, duplicate: false })
                            }
                          >
                            Rename
                          </button>
                          <button
                            class="button button-ghost"
                            disabled={locked()}
                            onClick={() => setManage({ item, duplicate: true })}
                          >
                            Duplicate
                          </button>
                        </div>
                        <button
                          class="button button-ghost icon-button design-project-delete"
                          aria-label={`Delete project ${item.name}`}
                          title="Delete project"
                          disabled={locked()}
                          onClick={() => {
                            setDeleteError("");
                            setRemoving(item);
                          }}
                        >
                          <Trash2 size={16} />
                        </button>
                      </article>
                    )}
                  </For>
                </div>
              </div>
            </div>
          </div>
        }
      >
        <div class="design-header">
          <WorkspaceHeader
            identity={
              <>
                <button
                  class="button button-ghost icon-button"
                  aria-label={"Back to " + pageTitles[kind()]}
                  disabled={locked()}
                  onClick={() => void back()}
                >
                  <ArrowLeft size={18} />
                </button>
                <h1>{project()?.name}</h1>
                <span class="design-kind">{designProjectTypes[kind()]}</span>
              </>
            }
            actions={
              <>
                <Show when={project()?.kind === "images" && props.storageKey}>
                  <button
                    class="button button-ghost"
                    disabled={locked() || failed() || !activeStudio()}
                    onClick={() => void shareImage()}
                  >
                    Share PNG with Video and Code
                  </button>
                  <button
                    class="button button-ghost"
                    disabled={locked() || failed() || !activeStudio()}
                    onClick={() => originalPicker.click()}
                  >
                    Share original PNG with Video
                  </button>
                  <input
                    type="file"
                    ref={originalPicker}
                    hidden
                    accept="image/png"
                    aria-label="Choose or replace original PNG for Video"
                    onChange={(event) => {
                      const original = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (original) void shareImage(false, original);
                    }}
                  />
                  <button
                    class="button button-ghost"
                    disabled={locked() || !activeStudio()}
                    onClick={() => void shareImage(true)}
                  >
                    Stop sharing
                  </button>
                </Show>
                <Show when={project()?.kind !== "video"}>
                  <DesignReview
                    storageKey={ownerStorageKey}
                    projectId={project()!.id}
                    current={activeStudio}
                    disabled={locked() || failed() || !activeStudio()}
                  />
                </Show>
                <Show
                  when={
                    document().studio &&
                    (document().screens.length ||
                      document().elements?.length ||
                      document().pages?.length ||
                      document().components?.length)
                  }
                >
                  <button
                    class="button button-ghost"
                    title="Download the original project retained before conversion"
                    onClick={() => {
                      const { studio, ...original } = document();
                      const url = URL.createObjectURL(
                        new Blob([JSON.stringify(original, null, 2)], {
                          type: "application/json",
                        }),
                      );
                      const link = window.document.createElement("a");
                      link.href = url;
                      link.download = `${project()?.name || "Design"}-original.json`;
                      link.click();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                  >
                    Original backup
                  </button>
                </Show>
                <button
                  class="button button-ghost"
                  aria-label="Toggle design agent"
                  aria-pressed={showAgent()}
                  onClick={() => setShowAgent(!showAgent())}
                >
                  <PanelLeft size={16} />
                  Task
                </button>
                <span class="design-save-state" role="status">
                  {busy()
                    ? "Agent working..."
                    : pending()
                      ? "Saving..."
                      : failed()
                        ? "Save failed"
                        : draftActive()
                          ? "Editing..."
                          : "Saved"}
                </span>
                <Show when={failed()}>
                  <button
                    class="button button-outline"
                    onClick={() =>
                      void flushStudio?.().catch((error) =>
                        setNotice(errorMessage(error)),
                      )
                    }
                  >
                    Retry save
                  </button>
                  <button
                    class="button button-ghost"
                    disabled={locked() || pending() > 0}
                    onClick={() => void open(project()!.id, true)}
                  >
                    Discard edits and reload
                  </button>
                </Show>
              </>
            }
          />
        </div>
      </Show>
      <Show when={studioLoaded()}>
        <div
          class="design-runtime-shell"
          classList={{ "is-warming": !project() }}
          aria-hidden={!project()}
          inert={!project()}
        >
          <ErrorBoundary
            fallback={
              <div role="alert">
                The editor could not load. Restart Omniwright or reinstall it in{" "}
                <a href="#/plugins">Plugins</a>. Saved projects remain on this
                device.
              </div>
            }
          >
            <Suspense fallback={<div role="status">Loading editor…</div>}>
              <DesignStudio
                project={project()}
                session={studioVersion()}
                initialImage={initialImage()}
                discardSession={discardSession()}
                onSaveError={() => setFailed(true)}
                chat={props}
                showAgent={showAgent()}
                save={async (next) => {
                  const id = project()!.id;
                  setPending((value) => value + 1);
                  try {
                    const result = await call("save_design_project", {
                      id,
                      revision: serverRevision,
                      document: next,
                    });
                    serverRevision = result.revision;
                    if (initialImage()?.id === id) setInitialImage(undefined);
                    setProject(result);
                    setDocument(result.document);
                    setFailed(false);
                  } catch (error) {
                    setFailed(true);
                    throw error;
                  } finally {
                    setPending((value) => value - 1);
                  }
                }}
                onBusy={setBusy}
                onDirty={setDraftActive}
                onNotice={setNotice}
                onReady={(flush, current) => {
                  flushStudio = flush;
                  setActiveStudio(current);
                }}
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      </Show>
      <Show when={notice()}>
        <div class="design-notice" role="alert">
          {notice()}
          <button
            aria-label="Dismiss design notice"
            onClick={() => setNotice("")}
          >
            <X size={16} />
          </button>
        </div>
      </Show>
      <Show when={manage()} keyed>
        {(action) => (
          <div class="modal-backdrop">
            <form
              class="design-create-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="Manage project"
              onSubmit={manageProject}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !loading()) setManage(undefined);
              }}
            >
              <h2>
                {action.duplicate ? "Duplicate project" : "Rename project"}
              </h2>
              <label>
                Project name
                <input
                  name="title"
                  autofocus
                  required
                  maxLength={100}
                  value={
                    action.duplicate
                      ? action.item.name.slice(0, 95) + " copy"
                      : action.item.name
                  }
                />
              </label>
              <Show when={action.duplicate}>
                <p>
                  Copies saved artwork into a separate project with a new
                  conversation.
                </p>
              </Show>
              <div class="button-row">
                <button
                  type="button"
                  class="button button-ghost"
                  disabled={loading()}
                  onClick={() => setManage(undefined)}
                >
                  Cancel
                </button>
                <button class="button button-primary" disabled={loading()}>
                  {action.duplicate ? "Duplicate" : "Rename"}
                </button>
              </div>
            </form>
          </div>
        )}
      </Show>
      <Show when={creating()}>
        <div class="modal-backdrop">
          <form
            class="design-create-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={restore() ? "Restore image backup" : newTitles[kind()]}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              closeCreate();
            }}
            onSubmit={(event) => void create(event)}
          >
            <h2>
              {restore()
                ? "Restore image backup"
                : kind() === "ui-ux"
                  ? "New UI/UX project"
                  : newTitles[kind()]}
            </h2>
            <label>
              Name
              <input
                ref={(input) => queueMicrotask(() => input.focus())}
                aria-label="Project name"
                required
                maxLength={100}
                value={name()}
                onInput={(event) => setName(event.currentTarget.value)}
              />
            </label>
            <label>
              {kind() === "ui-ux"
                ? "Project brief"
                : kind() === "video"
                  ? "Production notes"
                  : "Description"}
              <textarea
                aria-label="Project description"
                maxLength={4000}
                rows={3}
                value={description()}
                onInput={(event) => setDescription(event.currentTarget.value)}
              />
            </label>
            <Show when={kind() === "video"}>
              <p>
                Start with a 1080p timeline at 30 fps. Use File → Import to add
                clips. Imported media stays on this device.
              </p>
            </Show>
            <Show when={kind() === "images"}>
              <div class="image-setup">
                <Show when={!restore()}>
                  <div>
                    <label>
                      Width (px)
                      <input
                        name="width"
                        type="number"
                        min="1"
                        max="16384"
                        value={size().width}
                      />
                    </label>
                    <label>
                      Height (px)
                      <input
                        name="height"
                        type="number"
                        min="1"
                        max="16384"
                        value={size().height}
                      />
                    </label>
                    <label>
                      Background
                      <select name="background">
                        <option value="transparent">Transparent</option>
                        <option value="white">White</option>
                      </select>
                    </label>
                    <label>
                      Color mode
                      <select name="colorMode">
                        <option value="rgb">RGB</option>
                        <option value="cmyk">CMYK</option>
                      </select>
                    </label>
                  </div>
                  <p>Paint layers support up to 32 million pixels.</p>
                </Show>
                <Show when={restore()}>
                  <label>
                    Restore editable backup
                    <input
                      name="backup"
                      required
                      type="file"
                      accept=".owimage"
                    />
                  </label>
                </Show>
              </div>
            </Show>
            <div class="button-row">
              <button
                class="button button-ghost"
                type="button"
                disabled={loading()}
                onClick={closeCreate}
              >
                Cancel
              </button>
              <button
                class="button button-primary"
                type="submit"
                disabled={loading() || !name().trim()}
              >
                {loading()
                  ? "Creating..."
                  : restore()
                    ? "Restore backup"
                    : "Create project"}
              </button>
            </div>
          </form>
        </div>
      </Show>
      <Show when={removing()} keyed>
        {(item) => (
          <dialog
            class="confirm-dialog design-delete-dialog"
            ref={(dialog) =>
              queueMicrotask(() => {
                if (dialog.isConnected && !dialog.open) dialog.showModal();
              })
            }
            aria-labelledby="delete-design-title"
            aria-describedby="delete-design-description"
            onCancel={(event) => {
              if (deleting()) event.preventDefault();
              else setRemoving(undefined);
            }}
            onClose={() => setRemoving(undefined)}
          >
            <h2 id="delete-design-title">Delete “{item.name}”?</h2>
            <p id="delete-design-description">
              This permanently removes the saved project, its agent
              conversation, and project-scoped memories. This cannot be undone.
            </p>
            <Show when={deleteError()}>
              <p role="alert">{deleteError()}</p>
            </Show>
            <div class="button-row">
              <button
                class="button button-outline"
                autofocus
                disabled={deleting()}
                onClick={() => setRemoving(undefined)}
              >
                Keep project
              </button>
              <button
                class="button button-danger"
                disabled={deleting()}
                onClick={() => void removeProject()}
              >
                {deleting() ? "Deleting..." : "Delete project"}
              </button>
            </div>
          </dialog>
        )}
      </Show>
    </section>
  );
}
