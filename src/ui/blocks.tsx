import {
  createEffect,
  createSignal,
  For,
  onCleanup,
  Show,
  Switch,
  Match,
} from "solid-js";
import { Copy, Check } from "lucide-solid";
import type { Block, Node } from "../bindings";
import { ownerCall, call } from "./api";
const names: Record<string, string> = {
  openai: "OpenAI Codex",
  google: "Antigravity",
  claude: "Claude Code",
  acp: "Local ACP agent",
  api: "API models",
  orchestrator: "Orchestrators",
};
export const providerName = (id: string | null | undefined) =>
  names[id || ""] || "Omniwright";
export function Blocks(props: { blocks: Block[] }) {
  return (
    <div class="markdown">
      <For each={props.blocks}>
        {(block) => (
          <div class="render-block" data-block={block.id}>
            <NodeView node={block.node} />
          </div>
        )}
      </For>
    </div>
  );
}
export function NodeView(props: { node: Node }): any {
  return (
    <Switch
      fallback={
        <>
          {props.node.text}
          <For each={props.node.children}>
            {(node) => <NodeView node={node} />}
          </For>
        </>
      }
    >
      <Match when={props.node.kind === "paragraph"}>
        <p>
          <Children node={props.node} />
        </p>
      </Match>
      <Match when={props.node.kind === "heading"}>
        <Heading node={props.node} />
      </Match>
      <Match when={props.node.kind === "strong"}>
        <strong>
          <Children node={props.node} />
        </strong>
      </Match>
      <Match when={props.node.kind === "emphasis"}>
        <em>
          <Children node={props.node} />
        </em>
      </Match>
      <Match when={props.node.kind === "delete"}>
        <del>
          <Children node={props.node} />
        </del>
      </Match>
      <Match when={props.node.kind === "quote"}>
        <blockquote>
          <Children node={props.node} />
        </blockquote>
      </Match>
      <Match when={props.node.kind === "list"}>
        <Show
          when={props.node.start !== null}
          fallback={
            <ul>
              <Children node={props.node} />
            </ul>
          }
        >
          <ol start={props.node.start ?? 1}>
            <Children node={props.node} />
          </ol>
        </Show>
      </Match>
      <Match when={props.node.kind === "item"}>
        <li>
          <Children node={props.node} />
        </li>
      </Match>
      <Match when={props.node.kind === "code"}>
        <code>{props.node.text}</code>
      </Match>
      <Match when={props.node.kind === "codeBlock"}>
        <CodeBlock node={props.node} />
      </Match>
      <Match when={props.node.kind === "link"}>
        <Show
          when={props.node.href}
          fallback={
            <span>
              <Children node={props.node} />
            </span>
          }
        >
          <a href={props.node.href!} target="_blank" rel="noreferrer noopener">
            <Children node={props.node} />
          </a>
        </Show>
      </Match>
      <Match when={props.node.kind === "image"}>
        <span class="muted">
          [Image omitted: <Children node={props.node} />]
        </span>
      </Match>
      <Match when={props.node.kind === "table"}>
        <div class="table-scroll">
          <table>
            <Children node={props.node} />
          </table>
        </div>
      </Match>
      <Match when={props.node.kind === "tableHead"}>
        <thead>
          <tr>
            <For each={props.node.children}>
              {(cell) => (
                <th scope="col">
                  <Children node={cell} />
                </th>
              )}
            </For>
          </tr>
        </thead>
      </Match>
      <Match when={props.node.kind === "row"}>
        <tbody>
          <tr>
            <Children node={props.node} />
          </tr>
        </tbody>
      </Match>
      <Match when={props.node.kind === "cell"}>
        <td>
          <Children node={props.node} />
        </td>
      </Match>
      <Match
        when={props.node.kind === "math" || props.node.kind === "mathDisplay"}
      >
        <MathView
          text={props.node.text}
          display={props.node.kind === "mathDisplay"}
        />
      </Match>
      <Match when={props.node.kind === "break"}>
        <br />
      </Match>
      <Match when={props.node.kind === "rule"}>
        <hr />
      </Match>
      <Match when={props.node.kind === "task"}>
        <input
          type="checkbox"
          checked={props.node.checked ?? false}
          disabled
          aria-label="Task status"
        />
      </Match>
    </Switch>
  );
}
function Children(props: { node: Node }) {
  return (
    <For each={props.node.children}>{(node) => <NodeView node={node} />}</For>
  );
}
function Heading(props: { node: Node }) {
  return (
    <Switch
      fallback={
        <h3>
          <Children node={props.node} />
        </h3>
      }
    >
      <Match when={props.node.level === 1}>
        <h1>
          <Children node={props.node} />
        </h1>
      </Match>
      <Match when={props.node.level === 2}>
        <h2>
          <Children node={props.node} />
        </h2>
      </Match>
    </Switch>
  );
}
function CodeBlock(props: { node: Node }) {
  const call = ownerCall();
  const [copied, setCopied] = createSignal(false),
    [diagram, setDiagram] = createSignal(false),
    [diagramError, setDiagramError] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let surface: HTMLDivElement | undefined;
  onCleanup(() => clearTimeout(timer));
  async function copy() {
    try {
      await call("copy_text", { text: props.node.text });
      setCopied(true);
      timer = setTimeout(() => setCopied(false), 1500);
    } catch {
      setDiagramError("Clipboard access failed.");
    }
  }
  async function renderDiagram() {
    setDiagramError("");
    try {
      const [{ default: mermaid }, { default: purify }] = await Promise.all([
        import("mermaid"),
        import("dompurify"),
      ]);
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        maxTextSize: 20000,
        theme: "neutral",
      });
      const result = await mermaid.render(
        `diagram-${crypto.randomUUID()}`,
        props.node.text,
      );
      const fragment = purify.sanitize(result.svg, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: [
          "foreignObject",
          "script",
          "style",
          "iframe",
          "a",
          "image",
        ],
        FORBID_ATTR: ["href", "xlink:href"],
      });
      if (!fragment) throw new Error("Diagram sanitization failed.");
      fragment.querySelectorAll("[style]").forEach((element) => {
        if (
          /url\s*\(|@import|expression\s*\(/i.test(
            element.getAttribute("style") || "",
          )
        )
          element.removeAttribute("style");
      });
      surface?.replaceChildren(fragment);
      setDiagram(true);
    } catch {
      setDiagramError("This diagram could not be rendered.");
    }
  }
  return (
    <div class="code-block">
      <div class="code-heading">
        <span>{props.node.language || "Code"}</span>
        <div class="button-row">
          <Show when={props.node.language.toLowerCase() === "mermaid"}>
            <button
              class="button button-small button-ghost"
              onClick={() => void renderDiagram()}
            >
              Render diagram
            </button>
          </Show>
          <button
            class="button button-small button-ghost"
            aria-label="Copy code"
            onClick={() => void copy()}
          >
            {copied() ? <Check size={13} /> : <Copy size={13} />}
          </button>
        </div>
      </div>
      <Show when={!diagram()}>
        <pre>
          <code>
            <Show when={props.node.lines.length} fallback={props.node.text}>
              <For each={props.node.lines}>
                {(line) => (
                  <span class="code-line">
                    <For each={line.tokens}>
                      {(token) => (
                        <span
                          style={{
                            color: /^#[0-9a-f]{6}$/i.test(token.color)
                              ? token.color
                              : undefined,
                          }}
                        >
                          {token.text}
                        </span>
                      )}
                    </For>
                  </span>
                )}
              </For>
            </Show>
          </code>
        </pre>
      </Show>
      <div ref={surface} class="diagram" hidden={!diagram()} />
      <Show when={diagramError()}>
        <p role="status" class="muted">
          {diagramError()}
        </p>
      </Show>
    </div>
  );
}
function MathView(props: { text: string; display: boolean }) {
  let element: HTMLSpanElement | undefined;
  let disposed = false;
  createEffect(() => {
    const value = props.text;
    const display = props.display;
    void import("./math")
      .then((module) => {
        if (!disposed && element) module.renderMath(element, value, display);
      })
      .catch(() => {
        if (element) element.textContent = value;
      });
  });
  onCleanup(() => {
    disposed = true;
  });
  return (
    <span ref={element} class={props.display ? "math-display" : "math-inline"}>
      {props.text}
    </span>
  );
}
