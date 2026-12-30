import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import purify from "dompurify";
import { NodeView } from "../src/ui/blocks";
import type { Node } from "../src/bindings";
const mocks = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("mermaid", () => ({
  default: { initialize: vi.fn(), render: mocks.render },
}));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = { call: vi.fn() };
    return { ...api, ownerCall: () => api.call };
  })(),
);
const diagram: Node = {
  kind: "codeBlock",
  text: "graph TD; A-->B",
  language: "mermaid",
  children: [],
  href: null,
  level: 0,
  start: null,
  checked: null,
  lines: [],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("renders SVG while removing active and remote diagram content", async () => {
  mocks.render.mockResolvedValue({
    svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><foreignObject><p>unsafe</p></foreignObject><image href="https://example.invalid/track"/><a href="javascript:alert(1)"><text>Label</text></a><rect id="shape" width="30" style="fill:url(https://example.invalid/style)" onload="alert(1)"/></svg>',
  });
  const view = render(() => <NodeView node={diagram} />);
  fireEvent.click(screen.getByRole("button", { name: "Render diagram" }));
  await waitFor(() =>
    expect(view.container.querySelector(".diagram svg")).not.toBeNull(),
  );
  const surface = view.container.querySelector(".diagram")!;
  expect(
    surface.querySelectorAll(
      "script,foreignObject,image,a,[onload],[href],[style]",
    ),
  ).toHaveLength(0);
  expect(surface.querySelector("rect")).not.toBeNull();
  expect(surface.textContent).toContain("Label");
});
it("reports a rejected sanitizer result and retains the diagram source", async () => {
  mocks.render.mockResolvedValue({ svg: "<svg/>" });
  vi.spyOn(purify, "sanitize").mockImplementationOnce(() => null as never);
  const view = render(() => <NodeView node={diagram} />);
  fireEvent.click(screen.getByRole("button", { name: "Render diagram" }));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent(
      "This diagram could not be rendered.",
    ),
  );
  expect(view.container.querySelector("pre")).toHaveTextContent(diagram.text);
  expect(view.container.querySelector(".diagram")).not.toBeVisible();
});
