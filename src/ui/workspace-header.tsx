import type { JSX } from "solid-js";

export function WorkspaceHeader(props: {
  identity: JSX.Element;
  layout?: JSX.Element;
  actions?: JSX.Element;
}) {
  return (
    <header class="workspace-header">
      <div class="workspace-identity">{props.identity}</div>
      <div class="workspace-layout">{props.layout}</div>
      <div class="workspace-actions">{props.actions}</div>
    </header>
  );
}
