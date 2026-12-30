import { createSignal, For, onCleanup, Show } from "solid-js";
import { ownerCall, call, errorMessage } from "./api";
import type { ImageAttachment } from "../bindings";
import "./message-images.css";
export function MessageImages(props: {
  conversation: string;
  message: string;
}) {
  const call = ownerCall();
  const [images, setImages] = createSignal<ImageAttachment[]>([]),
    [error, setError] = createSignal("");
  let active = true,
    version = 0;
  onCleanup(() => {
    active = false;
    ++version;
  });
  async function load(event: Event) {
    const own = ++version;
    const target = event.currentTarget as HTMLDetailsElement;
    if (!target.open) {
      setImages([]);
      return;
    }
    try {
      const result = await call("message_images", {
        conversationId: props.conversation,
        messageId: props.message,
      });
      if (active && version === own && target.open) setImages(result);
    } catch (error) {
      if (active && version === own) setError(errorMessage(error));
    }
  }
  return (
    <details class="message-images" onToggle={(event) => void load(event)}>
      <summary>View attached images</summary>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
      <For each={images()}>
        {(image) => (
          <figure>
            <img
              loading="lazy"
              src={`data:${image.mime};base64,${image.data}`}
              alt={image.name}
            />
            <figcaption>{image.name}</figcaption>
          </figure>
        )}
      </For>
    </details>
  );
}
