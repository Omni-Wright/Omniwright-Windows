import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js";
import {
  createVirtualizer,
  defaultRangeExtractor,
} from "@tanstack/solid-virtual";
import type { Message } from "../bindings";
export function VirtualMessages(props: {
  messages: Message[];
  scroll: HTMLElement | undefined;
  render: (message: Message) => JSX.Element;
  onReady?: (scrollToLatest: (() => void) | undefined) => void;
}) {
  const [pinned, setPinned] = createSignal<number[]>([]);
  let container: HTMLDivElement | undefined;
  const itemKey = createMemo(() => {
    const keys = props.messages.map((message) => message.id);
    return (index: number) => keys[index] ?? index;
  });
  const virtual = createVirtualizer<HTMLElement, HTMLDivElement>({
    get count() {
      return props.messages.length;
    },
    getScrollElement: () => props.scroll ?? null,
    estimateSize: () => 210,
    overscan: 4,
    anchorTo: "end",
    get getItemKey() {
      return itemKey();
    },
    rangeExtractor: (range) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          ...pinned().filter((i) => i < props.messages.length),
        ]),
      ].sort((a, b) => a - b),
  });
  onMount(() => {
    props.onReady?.(() => virtual.scrollToEnd({ behavior: "smooth" }));
    const selection = () => {
      const selected = document.getSelection();
      if (
        selected &&
        !selected.isCollapsed &&
        container?.contains(selected.anchorNode)
      ) {
        setPinned((rows) => [
          ...new Set([
            ...rows,
            ...virtual.getVirtualItems().map((item) => item.index),
          ]),
        ]);
      } else if (pinned().length) setPinned([]);
    };
    document.addEventListener("selectionchange", selection);
    onCleanup(() => {
      document.removeEventListener("selectionchange", selection);
      props.onReady?.(undefined);
    });
  });
  return (
    <div
      ref={container}
      class="message-list virtual-messages"
      role="log"
      aria-live="off"
    >
      <div
        style={{
          height: `${virtual.getTotalSize()}px`,
        }}
      >
        <For each={virtual.getVirtualItems().map((item) => item.key)}>
          {(key) => {
            const item = createMemo(() =>
              virtual.getVirtualItems().find((item) => item.key === key),
            );
            let element: HTMLDivElement | undefined;
            // Solid assigns reactive data-index after refs run. Measure after
            // that render commit, then let ResizeObserver track streaming/math.
            createEffect(() => {
              item()?.index;
              queueMicrotask(() => {
                if (element?.isConnected) virtual.measureElement(element);
              });
            });
            onCleanup(() => queueMicrotask(() => virtual.measureElement(null)));
            return (
              <Show when={item()}>
                {(current) => (
                  <div
                    class="virtual-message"
                    data-message-id={props.messages[current().index]?.id}
                    data-index={current().index}
                    ref={element}
                    style={{
                      transform: `translateY(${current().start}px)`,
                    }}
                  >
                    {props.render(props.messages[current().index])}
                  </div>
                )}
              </Show>
            );
          }}
        </For>
      </div>
    </div>
  );
}
