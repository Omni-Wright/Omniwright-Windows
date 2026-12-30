import { createSignal, For, onCleanup, Show } from "solid-js";
import { errorMessage, ownerCall } from "./api";
import { videoChoices, videoPng } from "./shared-png";

export function CodeImagePicker(props: {
  owner: string;
  conversationId: string;
  root: string;
}) {
  const call = ownerCall();
  const [choices, setChoices] = createSignal<Awaited<ReturnType<typeof videoChoices>>>([]);
  const [selected, setSelected] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function choose() {
    setBusy(true);
    setNotice("");
    setSelected("");
    setChoices([]);
    try {
      const available = (await videoChoices(call, props.owner)).filter(({ ref }) => ref.codeImport);
      if (disposed) return;
      setChoices(available);
      if (!available.length) setNotice("Share a saved PNG from Images first.");
    } catch (error) {
      if (!disposed) setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    const ref = choices().find((item) => item.ref.id === selected())?.ref;
    if (!ref?.codeImport || busy()) return;
    setBusy(true);
    setNotice("");
    try {
      const file = await videoPng(call, props.owner, ref);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.readAsDataURL(file);
      });
      if (disposed) return;
      const name = await call("code_workspace_import_png", {
        conversationId: props.conversationId,
        expectedRoot: props.root,
        image: {
          project: ref.project,
          revision: ref.revision,
          sourceDigest: ref.sourceDigest,
          digest: ref.digest,
          data,
        },
      });
      if (disposed) return;
      setNotice(name ? "Copied " + name : "Copy cancelled.");
      if (name) setChoices([]);
    } catch (error) {
      if (!disposed) setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button class="code-session-row" disabled={busy()} onClick={() => void choose()}>
        Choose PNG from Images
      </button>
      <Show when={choices().length}>
        <select aria-label="Shared PNG for Code" disabled={busy()} value={selected()}
          onChange={(event) => setSelected(event.currentTarget.value)}>
          <option value="">Choose a saved image</option>
          <For each={choices()}>
            {({ name, ref }) => <option value={ref.id}>{name} (revision {ref.revision})</option>}
          </For>
        </select>
        <button class="code-session-row" disabled={busy() || !selected()} onClick={() => void copy()}>
          Review PNG copy
        </button>
      </Show>
      <p role="status" style={{ "overflow-wrap": "anywhere" }}>{notice()}</p>
    </>
  );
}
