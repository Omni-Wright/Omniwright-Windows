import * as solid from "solid-js";
import * as web from "solid-js/web";
import * as api from "./api";
import * as chat from "./chat";
import * as lan from "./lan";
import * as blocks from "./blocks";

export async function loadCode() {
  const host = Object.assign(globalThis, {
    OmniwrightCodeV1: Object.freeze({ solid, web, api, chat, lan, blocks }),
  }) as typeof globalThis & {
    OmniwrightCodePlugin?: typeof import("@omniwright/code/src/ui/task-workspace.tsx");
  };
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/assets/code-v1/workspace.css";
  const styled = new Promise<void>((resolve, reject) => {
    css.onload = () => resolve();
    css.onerror = () => reject(new Error("Code stylesheet unavailable"));
  });
  document.head.append(css);
  const entry = "/assets/code-v1/workspace.js";
  await Promise.all([styled, import(/* @vite-ignore */ entry)]);
  if (!host.OmniwrightCodePlugin?.TaskWorkspace)
    throw new Error("Incompatible Code plugin");
  return host.OmniwrightCodePlugin;
}
