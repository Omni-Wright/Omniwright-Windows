import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  Show,
  splitProps,
  type JSX,
} from "solid-js";
import {
  FileText,
  FileSliders,
  FileSpreadsheet,
  Globe,
  BookOpen,
  SlidersHorizontal,
} from "lucide-solid";
import { Skills } from "./skills";
import "./skill-input.css";

const options = [
  { id: "documents", name: "Documents", icon: FileText, keywords: "word docx" },
  { id: "pdf", name: "PDF", icon: BookOpen, keywords: "" },
  {
    id: "presentations",
    name: "Presentations",
    icon: FileSliders,
    keywords: "slides powerpoint pptx",
  },
  {
    id: "spreadsheets",
    name: "Spreadsheets",
    icon: FileSpreadsheet,
    keywords: "excel xlsx csv",
  },
  { id: "web-search", name: "Web search", icon: Globe, keywords: "search web" },
  {
    id: "",
    name: "Manage defaults",
    icon: SlidersHorizontal,
    keywords: "settings",
  },
];

type Props = JSX.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  value: string;
  onValue: (text: string) => void;
  onKey?: (event: KeyboardEvent) => void;
  owner?: string | null;
};

// Question cards scroll independently. Keep the list outside their clipping area.
function popupPosition(
  rect: DOMRect | undefined,
  below: boolean,
): JSX.CSSProperties {
  if (!rect) return {};
  return {
    position: "fixed",
    left: rect.left + "px",
    width: Math.min(365, rect.width) + "px",
    top: below ? rect.bottom + 6 + "px" : "auto",
    bottom: below ? "auto" : innerHeight - rect.top + 6 + "px",
  };
}

export function SkillInput(props: Props) {
  const [local, rest] = splitProps(props, [
    "value",
    "onValue",
    "onKey",
    "owner",
  ]);
  const id = createUniqueId();
  const [menu, setMenu] = createSignal<{
    input: HTMLTextAreaElement;
    text: string;
    start: number;
    end: number;
    items: typeof options;
    below: boolean;
    height: number;
    anchor?: DOMRect;
  }>();
  const [active, setActive] = createSignal(0);
  const [manage, setManage] = createSignal(false);
  let dialog!: HTMLDialogElement;
  const close = () => setMenu(undefined);
  createEffect(() => {
    local.owner;
    close();
  });
  createEffect(() => {
    if (
      menu() &&
      (local.value !== menu()?.text || rest.hidden || rest.disabled)
    )
      close();
  });

  function update(input: HTMLTextAreaElement) {
    const { value: text, selectionStart: end, selectionEnd } = input;
    const match = /(?:^|\s)@([a-z0-9-]*)$/i.exec(text.slice(0, end));
    if (!match || end !== selectionEnd || /[\w@-]/.test(text[end] ?? ""))
      return close();
    const query = match[1].toLowerCase();
    const items = options.filter(({ id, keywords }) =>
      [id, ...keywords.split(" ")].some((word) => word.startsWith(query)),
    );
    if (!items.length) return close();
    const form = input.closest(".composer");
    const rect = (form ?? input).getBoundingClientRect();
    const below = rect.top < 280 && innerHeight - rect.bottom > rect.top;
    const height = (below ? innerHeight - rect.bottom : rect.top) - 14;
    setActive(0);
    setMenu({
      input,
      text,
      start: end - query.length - 1,
      end,
      items,
      below,
      height,
      anchor: form ? undefined : rect,
    });
  }

  function choose(index: number) {
    const current = menu();
    if (!current) return;
    const { input, text, start, end, items } = current;
    close();
    if (
      input.value !== text ||
      input.selectionStart !== end ||
      input.selectionEnd !== end
    )
      return;
    const item = items[index];
    const after = text.slice(end);
    const insert = item.id
      ? "@" + item.id + (/^\s/.test(after) ? "" : " ")
      : "";
    const value = text.slice(0, start) + insert + after;
    if (input.maxLength >= 0 && value.length > input.maxLength) return;
    local.onValue(value);
    input.focus();
    const caret =
      start + insert.length + (item.id && after.startsWith(" ") ? 1 : 0);
    input.setSelectionRange(caret, caret);
    if (!item.id) {
      setManage(true);
      dialog.showModal();
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    const current = menu();
    if (
      current &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      const { key } = event;
      if (
        key === "Escape" ||
        key === "Enter" ||
        key === "Tab" ||
        key === "ArrowUp" ||
        key === "ArrowDown"
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (key === "Escape") return close();
        if (key === "Enter" || key === "Tab") return choose(active());
        const n = current.items.length;
        setActive((active() + (key === "ArrowDown" ? 1 : n - 1)) % n);
        document
          .getElementById(id + "-" + active())
          ?.scrollIntoView?.({ block: "nearest" });
        return;
      }
    }
    if (
      ["ArrowLeft", "ArrowRight", "Home", "End", "Tab", "Enter"].includes(
        event.key,
      )
    )
      close();
    local.onKey?.(event);
  }

  return (
    <>
      <textarea
        {...rest}
        value={local.value}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-description="Type @ to choose a skill or web search"
        aria-controls={menu() ? id : undefined}
        aria-activedescendant={menu() ? id + "-" + active() : undefined}
        onInput={(event) => {
          local.onValue(event.currentTarget.value);
          if (!event.isComposing) update(event.currentTarget);
        }}
        onKeyDown={keydown}
        onBlur={close}
        onClick={(event) => update(event.currentTarget)}
      />
      <Show when={menu()}>
        {(current) => (
          <div
            class="skill-picker"
            id={id}
            role="listbox"
            aria-label="Skills and tools"
            classList={{ "opens-below": current().below }}
            style={{
              "max-height": current().height + "px",
              ...popupPosition(current().anchor, current().below),
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <For each={current().items}>
              {(item, i) => (
                <button
                  type="button"
                  role="option"
                  id={id + "-" + i()}
                  aria-selected={active() === i()}
                  aria-label={item.name}
                  tabIndex={-1}
                  onMouseMove={() => setActive(i())}
                  onClick={() => choose(i())}
                >
                  <item.icon size={16} />
                  <span>
                    {item.name}
                    <Show when={item.id === "web-search"}>
                      <small>Provider charges may apply</small>
                    </Show>
                  </span>
                  <Show when={item.id}>
                    <code>@{item.id}</code>
                  </Show>
                </button>
              )}
            </For>
          </div>
        )}
      </Show>
      <dialog
        class="skill-defaults"
        aria-label="Skill defaults"
        ref={dialog}
        onClose={() => setManage(false)}
      >
        <Show when={manage()}>
          <button
            type="button"
            class="button button-outline"
            onClick={() => dialog.close()}
          >
            Done
          </button>
          <Skills />
        </Show>
      </dialog>
    </>
  );
}
