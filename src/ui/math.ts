import katex from "katex";
import "katex/dist/katex.min.css";
export function renderMath(
  element: HTMLElement,
  text: string,
  display: boolean,
) {
  if (text.length > 16000) {
    element.textContent = text;
    return;
  }
  katex.render(text, element, {
    displayMode: display,
    throwOnError: false,
    trust: false,
    strict: "error",
    maxExpand: 500,
  });
}
