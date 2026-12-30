import { render, cleanup, screen, fireEvent } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { Account } from "../src/ui/account";

vi.mock("../src/ui/api", () => ({ call: vi.fn(), errorMessage: String }));
afterEach(cleanup);

it("focuses the sign-in heading, keeps expiry navigation inside the dialog and restores the origin", () => {
  const origin = document.createElement("button");
  document.body.append(origin);
  origin.focus();
  try {
    const view = render(() => (
      <div role="dialog" aria-modal="true">
        <Account
          user={null}
          onLogin={vi.fn()}
          onLogout={vi.fn()}
          onChat={vi.fn()}
        />
      </div>
    ));
    const heading = screen.getByRole("heading", {
      name: "Sign in to Omniwright",
    });
    expect(heading).toHaveFocus();
    const first = screen.getByRole("button", { name: "Continue with Google" });
    const last = screen.getByRole("button", { name: "Continue as guest" });
    fireEvent.keyDown(heading, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    view.unmount();
    expect(origin).toHaveFocus();
  } finally {
    origin.remove();
  }
});
