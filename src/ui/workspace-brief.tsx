import {
  createMemo,
  createSignal,
  For,
  onMount,
  onCleanup,
  Show,
} from "solid-js";
import { ownerCall, errorMessage } from "./api";
import { draftWriter } from "./draft-queue";
import { videoChoices, type VideoAsset } from "./shared-png";
import { validateVideoDelivery, type VideoDelivery } from "@omniwright/uiux/src/ui/design-document.ts";
import { inspectWebVtt } from "@omniwright/video/src/ui/video-export.ts";

type Kind = "ui-ux" | "images" | "video";
export type PreparedBrief = {
  text: string;
  width: number;
  height: number;
  clips?: File[];
  image?: VideoAsset;
  videoDelivery?: VideoDelivery;
};
const defaults = {
  brief: "",
  audience: "",
  states: "",
  references: "",
  width: "1080",
  height: "1080",
  destination: "Square post",
  duration: "15",
  aspect: "16:9",
  frameRate: "30",
  audio: "Keep source audio",
  captions: "No captions",
  target: "Desktop, 1440 px",
};
type Fields = typeof defaults;

// Local suggestions only. A suggestion becomes a requirement when the user adopts it.
function suggestedScreens(goal: string) {
  if (/\b(checkout|cart|buy|purchase)\b/i.test(goal))
    return [
      "Cart and item availability",
      "Delivery and payment",
      "Order review",
      "Confirmation or payment failure",
    ];
  if (/\b(book|booking|reserve|appointment)\b/i.test(goal))
    return [
      "Available dates and empty state",
      "Time and details",
      "Review booking",
      "Confirmation or unavailable slot",
    ];
  if (/\b(sign[ -]?in|log[ -]?in|sign[ -]?up|register)\b/i.test(goal))
    return ["Account details", "Verification and retry", "Signed-in home"];
  if (/\b(search|find|browse|filter)\b/i.test(goal))
    return ["Search and filters", "Results and no matches", "Item details"];
  return [
    "Starting point and empty state",
    "Main action and validation",
    "Result and recovery",
  ];
}

export function WorkspaceBrief(props: {
  kind: Kind;
  disabled: boolean;
  persistent: boolean;
  storageKey?: string;
  prepare: (brief: PreparedBrief) => Promise<void>;
}) {
  const call = ownerCall();
  const key = `new/design/${props.kind}`;
  const [fields, setFields] = createSignal<Fields>({ ...defaults });
  const [clips, setClips] = createSignal<File[]>([]);
  const [choices, setChoices] = createSignal<
    { ref: VideoAsset; name: string }[]
  >([]);
  const [image, setImage] = createSignal<VideoAsset>();
  const [showImages, setShowImages] = createSignal(false);
  async function refreshImages() {
    if (!props.storageKey || busy()) return;
    setImage(undefined);
    setBusy(true);
    setError("");
    try {
      const rows = await videoChoices(call, props.storageKey);
      if (!disposed) {
        setChoices(rows);
        setShowImages(true);
      }
    } catch (error) {
      if (!disposed) setError(errorMessage(error));
    } finally {
      if (!disposed) setBusy(false);
    }
  }
  const [clipError, setClipError] = createSignal("");
  const [transcript, setTranscript] = createSignal("");
  const [reselect, setReselect] = createSignal(false);
  const [missingCount, setMissingCount] = createSignal(0);
  let picker: HTMLInputElement | undefined;
  function selectClips(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    const invalid = files.some(
      (file) =>
        !file.size ||
        !file.type.startsWith("video/") ||
        !/\.(mp4|mov|webm|m4v|mkv|avi)$/i.test(file.name),
    );
    if (reselect() && !files.length) return;
    if (invalid && reselect()) {
      input.value = "";
      setClipError("Choose a valid replacement video before continuing.");
      return;
    }
    setClipError(
      invalid
        ? "Choose nonempty MP4, MOV, WebM, M4V, MKV or AVI video files."
        : "",
    );
    if (invalid) input.value = "";
    setClips(invalid ? [] : files);
    setReselect(false);
    setMissingCount(0);
    persist(fields());
  }
  const screens = createMemo(() =>
    fields().states.trim()
      ? fields()
          .states.split(/\n|→|->/)
          .map((line) => line.trim())
          .filter(Boolean)
      : suggestedScreens(fields().brief),
  );
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let edited = false,
    disposed = false;
  const writer = draftWriter(
    async (key, text) => {
      if (props.persistent) await call("chat_draft_save", { key, text });
    },
    (error) => {
      if (!disposed) setError(error ? errorMessage(error) : "");
    },
  );
  onCleanup(() => {
    disposed = true;
    writer.dispose();
  });
  onMount(async () => {
    if (!props.persistent) return;
    try {
      const text = await call("chat_draft_read", { key });
      if (disposed || edited || !text) return;
      const saved = JSON.parse(text);
      if (
        saved.schema !== 1 ||
        saved.kind !== props.kind ||
        !saved.fields ||
        Object.keys(defaults).some(
          (key) => typeof saved.fields[key] !== "string",
        )
      )
        throw Error(
          "The saved brief needs review. It has been preserved in this account.",
        );
      if (props.kind === "video") {
        setReselect(saved.hadClips === true);
        if (saved.hadClips === true && Number.isSafeInteger(saved.clipCount) && saved.clipCount > 0)
          setMissingCount(saved.clipCount);
        if (typeof saved.transcript === "string")
          setTranscript(saved.transcript);
      }
      setFields(
        Object.fromEntries(
          Object.keys(defaults).map((key) => [key, saved.fields[key]]),
        ) as Fields,
      );
    } catch (error) {
      if (!disposed) setError(errorMessage(error));
    }
  });
  function update(key: keyof Fields, value: string) {
    edited = true;
    const next = { ...fields(), [key]: value };
    setFields(next);
    persist(next);
  }
  function persist(next: Fields) {
    edited = true;
    writer.write(
      `new/design/${props.kind}`,
      JSON.stringify({
        schema: 1,
        kind: props.kind,
        fields: next,
        ...(props.kind === "video" && {
          hadClips: clips().length > 0 || reselect(),
          clipCount: clips().length || missingCount(),
          transcript: transcript(),
        }),
      }),
    );
  }
  async function prepare(event: SubmitEvent) {
    event.preventDefault();
    if (
      busy() ||
      props.disabled ||
      !fields().brief.trim() ||
      clipError() ||
      reselect()
    )
      return;
    setBusy(true);
    setError("");
    try {
      await writer.flush();
      const f = fields();
      let requirements: string;
      const timedTranscript = props.kind === "video" && f.captions === "Use my approved transcript" &&
        /^WEBVTT(?:\s|$)/.test(transcript().trimStart());
      const videoDelivery = props.kind === "video" ? validateVideoDelivery({
        durationSeconds: Number(f.duration),
        aspectRatio: f.aspect,
        frameRate: Number(f.frameRate),
        audio: f.audio === "Silent preview" ? "silent" : "source",
        captions: f.captions === "No captions" ? "none" :
          f.captions === "Use my approved transcript" && transcript().trim()
            ? "approved-transcript" : "needs-transcript",
        ...(timedTranscript ? {
          captionCues: inspectWebVtt(new TextEncoder().encode(transcript().trimStart()).buffer),
        } : {}),
      }) : undefined;
      if (props.kind === "ui-ux")
        requirements = `Audience: ${f.audience || "Ask if material"}\nTarget: ${f.target}\nRequired screens and states: ${f.states || "Propose them for review before generating"}\nFirst propose the screens, material assumptions and completion checks. Ask before deciding a material unspecified requirement.`;
      else if (props.kind === "images")
        requirements = `Destination: ${f.destination}\nCanvas: ${f.width} × ${f.height} px\nKeep an editable layered source separate from exported files. Confirm output format and verify the actual exported dimensions before claiming delivery.`;
      else
        requirements = [
          `Target duration: ${f.duration} seconds`,
          `Aspect ratio: ${f.aspect}`,
          `Frame rate: ${f.frameRate} fps`,
          `Audio: ${f.audio}`,
          `Captions: ${f.captions}`,
          ...(f.captions === "Use my approved transcript" && transcript().trim()
            ? [`Approved transcript: ${transcript().trim()}`]
            : f.captions === "No captions"
              ? []
              : [
                  "Missing approved transcript. Ask me before adding captions.",
                ]),
          clips().length
            ? `${clips().length} approved local ${clips().length === 1 ? "clip" : "clips"} selected. Verify the import before editing.`
            : "Missing clips. Ask me to import approved clips before rendering.",
          ...(image()
            ? [
                `One approved PNG (${image()!.width} × ${image()!.height}) was selected. Verify it appears in the media bin before editing.`,
              ]
            : []),
          `Planning notes: ${f.references.trim() || "None"}`,
          "Never substitute missing media or invent speech. Check playable duration, audio and captions separately before claiming delivery.",
        ].join("\n");
      const text = `${f.brief.trim()}\n\n${requirements}${props.kind === "video" ? "" : `\nOptional brand or visual references: ${f.references || "None supplied"}`}\n\nThese references describe the request; they do not grant access to files, external services or another account. Review missing inputs before starting.`;
      await props.prepare({
        text,
        ...(videoDelivery && { clips: clips(), videoDelivery }),
        ...(props.kind === "video" && image() && { image: image() }),
        width: Number(f.width),
        height: Number(f.height),
      });
    } catch (error) {
      if (!disposed) setError(errorMessage(error));
    } finally {
      if (!disposed) setBusy(false);
    }
  }
  return (
    <form class={`workspace-brief brief-${props.kind}`} onSubmit={prepare}>
      <h2>
        {props.kind === "ui-ux"
          ? "Describe a flow"
          : props.kind === "images"
            ? "Start with a visual brief"
            : "Plan a video"}
      </h2>
      <label>
        {props.kind === "ui-ux"
          ? "What should people be able to do?"
          : props.kind === "images"
            ? "What should the image communicate?"
            : "What story should this video tell?"}
        <textarea
          required
          maxLength={8000}
          rows={3}
          value={fields().brief}
          onInput={(e) => update("brief", e.currentTarget.value)}
          disabled={busy() || props.disabled}
        />
      </label>
      <fieldset disabled={busy() || props.disabled}>
        <legend>
          {props.kind === "ui-ux"
            ? "Flow requirements"
            : props.kind === "images"
              ? "Canvas and delivery"
              : "Timeline requirements"}
        </legend>
        <Show when={props.kind === "ui-ux"}>
          <label>
            Audience
            <input
              maxLength={300}
              value={fields().audience}
              onInput={(e) => update("audience", e.currentTarget.value)}
            />
          </label>
          <label>
            Target screen
            <select
              value={fields().target}
              onChange={(e) => update("target", e.currentTarget.value)}
            >
              <option>Desktop, 1440 px</option>
              <option>Mobile, 390 px</option>
              <option>Desktop and mobile</option>
            </select>
          </label>
          <label>
            Screens and states
            <textarea
              rows={2}
              maxLength={1000}
              placeholder="One screen per line, including its loading, empty or error states"
              value={fields().states}
              onInput={(e) => update("states", e.currentTarget.value)}
            />
          </label>
          <Show when={fields().brief.trim() || fields().states.trim()}>
            <section class="screen-plan" aria-label="Screen sequence">
              <h3>
                {fields().states.trim()
                  ? "Your screen sequence"
                  : "Suggested screens"}
              </h3>
              <ol>
                <For each={screens()}>{(screen) => <li>{screen}</li>}</For>
              </ol>
              <Show when={!fields().states.trim()}>
                <p>
                  Use this outline to edit the steps above, or leave it out of
                  the brief.
                </p>
                <button
                  type="button"
                  class="button button-outline button-small"
                  onClick={() => update("states", screens().join("\n"))}
                >
                  Use these screens
                </button>
              </Show>
            </section>
          </Show>
        </Show>
        <Show when={props.kind === "images"}>
          <label>
            Destination
            <select
              value={fields().destination}
              onChange={(e) => {
                const value = e.currentTarget.value;
                update("destination", value);
                const size =
                  value === "Portrait post"
                    ? [1080, 1350]
                    : value === "Landscape cover"
                      ? [1920, 1080]
                      : [1080, 1080];
                update("width", String(size[0]));
                update("height", String(size[1]));
              }}
            >
              <option>Square post</option>
              <option>Portrait post</option>
              <option>Landscape cover</option>
              <option>Custom size</option>
            </select>
          </label>
          <div class="brief-dimensions">
            <label>
              Width (px)
              <input
                type="number"
                required
                min={1}
                max={8192}
                value={fields().width}
                onInput={(e) => update("width", e.currentTarget.value)}
              />
            </label>
            <label>
              Height (px)
              <input
                type="number"
                required
                min={1}
                max={8192}
                value={fields().height}
                onInput={(e) => update("height", e.currentTarget.value)}
              />
            </label>
          </div>
        </Show>
        <Show when={props.kind === "video"}>
          <Show when={props.storageKey}>
            <button
              type="button"
              class="button button-outline"
              disabled={busy() || props.disabled}
              onClick={() => void refreshImages()}
            >
              {showImages() ? "Refresh shared images" : "Choose from Images"}
            </button>
            <Show when={showImages()}>
              <Show
                when={choices().length}
                fallback={
                  <p role="status">
                    Open a saved image and choose Share PNG with Video and Code.
                  </p>
                }
              >
                <label>
                  Shared PNG
                  <select
                    aria-label="Shared PNG"
                    disabled={busy() || props.disabled}
                    value={image()?.id ?? ""}
                    onChange={(event) =>
                      setImage(
                        choices().find(
                          (item) => item.ref.id === event.currentTarget.value,
                        )?.ref,
                      )
                    }
                  >
                    <option value="">No image</option>
                    <For each={choices()}>
                      {(item) => (
                        <option value={item.ref.id}>
                          {item.ref.original ? "Original PNG" : "Rendered PNG"} - {item.name} · revision {item.ref.revision} ·{" "}
                          {item.ref.width} × {item.ref.height}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <p>
                  Preparing this plan copies the selected image into Video.
                  Later edits and sharing changes leave the copy intact.
                </p>
              </Show>
            </Show>
          </Show>
          <label>
            Approved video clips
            <input
              ref={picker}
              type="file"
              multiple
              accept=".mp4,.mov,.webm,.m4v,.mkv,.avi"
              onChange={(e) => selectClips(e.currentTarget)}
            />
          </label>
          <Show when={clipError()}>
            <p role="alert">{clipError()}</p>
          </Show>
          <Show when={clips().length || clipError()}>
            <button
              type="button"
              class="button button-outline"
              onClick={() => {
                if (picker) picker.value = "";
                setClipError("");
                setClips([]);
                persist(fields());
              }}
            >
              Clear clip selection
            </button>
          </Show>
          <Show when={clips().length}>
            <p role="status">
              Preparing the plan imports the selected files into this local
              project. The draft keeps the count of selected clips.
            </p>
          </Show>
          <Show when={reselect()}>
            <p role="status">
              {missingCount() === 1 ? "Opening clip is missing. " :
                missingCount() > 1 ? missingCount() + " clips are missing. " : ""}
              Select your clips again to restore access.
            </p>
            <button
              class="button button-outline"
              type="button"
              onClick={() => {
                setReselect(false);
                setMissingCount(0);
                setClipError("");
                persist(fields());
              }}
            >
              Continue without clips
            </button>
          </Show>
          <label>
            Duration (seconds)
            <input
              type="number"
              required
              min={1}
              max={3600}
              value={fields().duration}
              onInput={(e) => update("duration", e.currentTarget.value)}
            />
          </label>
          <label>
            Aspect ratio
            <select
              value={fields().aspect}
              onChange={(e) => update("aspect", e.currentTarget.value)}
            >
              <option>16:9</option>
              <option>9:16</option>
              <option>1:1</option>
            </select>
          </label>
          <label>
            Frame rate
            <select aria-label="Frame rate" value={fields().frameRate}
              onChange={(e) => update("frameRate", e.currentTarget.value)}>
              <For each={["24", "25", "30", "50", "60"]}>
                {(rate) => <option value={rate}>{rate} fps</option>}
              </For>
            </select>
          </label>
          <label>
            Audio
            <select aria-label="Audio" value={fields().audio}
              onChange={(e) => update("audio", e.currentTarget.value)}>
              <option>Keep source audio</option>
              <option>Silent preview</option>
            </select>
          </label>
          <label>
            Captions
            <select
              aria-label="Captions"
              value={fields().captions}
              onChange={(e) => update("captions", e.currentTarget.value)}
            >
              <option>No captions</option>
              <option>Use my approved transcript</option>
              <option>Ask for a transcript</option>
            </select>
          </label>
          <Show when={fields().captions === "Use my approved transcript"}>
            <label>
              Approved transcript for the draft
              <textarea
                rows={3}
                maxLength={4000}
                value={transcript()}
                onInput={(e) => {
                  setTranscript(e.currentTarget.value);
                  persist(fields());
                }}
              />
            </label>
          </Show>
          <Show
            when={
              fields().captions === "Ask for a transcript" ||
              (fields().captions === "Use my approved transcript" &&
                !transcript().trim())
            }
          >
            <p role="status">Approve a transcript before adding captions.</p>
          </Show>
        </Show>
        <label>
          {props.kind === "video"
            ? "Planning notes (optional)"
            : props.kind === "ui-ux"
              ? "Brand references (optional)"
              : "Visual references (optional)"}
          <textarea
            rows={2}
            maxLength={1000}
            value={fields().references}
            onInput={(e) => update("references", e.currentTarget.value)}
          />
        </label>
      </fieldset>
      <Show when={props.kind === "video" && !clips().length && !reselect()}>
        <p class="muted" role="status">
          Clips are missing. You can prepare the plan now and import approved
          media in the editor before rendering.
        </p>
      </Show>
      <p class="muted">
        Prepare a saved draft in this workspace, then review it and press Send.
        Nothing is sent or generated automatically.
      </p>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
      <button
        class="button button-outline"
        type="submit"
        disabled={
          busy() ||
          props.disabled ||
          !fields().brief.trim() ||
          !!clipError() ||
          reselect()
        }
      >
        {busy()
          ? "Preparing…"
          : props.kind === "ui-ux"
            ? "Prepare flow brief"
            : props.kind === "images"
              ? "Prepare image brief"
              : "Prepare video plan"}
      </button>
    </form>
  );
}
