// WebKitGTK exposes WebDriver instead of the WebView2 DevTools protocol.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect } from "@playwright/test";

export async function openWebKit(application, profile, errors) {
  await expect
    .poll(
      async () => {
        try {
          await fetch("http://127.0.0.1:4444/status", {
            signal: AbortSignal.timeout(1000),
          });
          return false;
        } catch {
          return true;
        }
      },
      {
        timeout: 15000,
        message: "Previous native WebKit driver must release its endpoint",
      },
    )
    .toBe(true);
  const driver = spawn("tauri-driver", [], {
    env: {
      ...process.env,
      OMNIWRIGHT_PROFILE: profile,
      LIBGL_ALWAYS_SOFTWARE: "1",
    },
    stdio: "inherit",
  });
  let session,
    phase = "driver status";
  async function request(path, body, method = "POST") {
    const response = await fetch("http://127.0.0.1:4444" + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60000),
    });
    const { value } = await response.json();
    if (!response.ok) throw Error(value.message);
    return value;
  }
  async function close() {
    try {
      if (session) await request(session, null, "DELETE");
    } finally {
      if (driver.exitCode === null) {
        const done = new Promise((resolve) => driver.once("exit", resolve));
        driver.kill();
        await done;
      }
    }
  }
  async function evaluate(fn, arg) {
    const result = await request(session + "/execute/async", {
      script:
        "const done=arguments[1];Promise.resolve().then(()=>(" +
        fn.toString() +
        ")(arguments[0])).then(value=>done({value}),e=>done({failure:String(e)}))",
      args: [arg ?? null],
    });
    if (!result) throw Error("WEBKIT_EMPTY_RESULT");
    if (result.failure) throw Error(result.failure);
    return result.value;
  }
  function locator(selector, name, parent, includeLabels = false) {
    const filter = {
      selector,
      name: name instanceof RegExp ? name.source : name,
      regex: name instanceof RegExp,
      parent,
      includeLabels,
    };
    const select = (action, value) =>
      evaluate(
        ({ filter, action, value }) => {
          function find({ selector, name, regex, parent, includeLabels }) {
            const base = parent ? find(parent)[0] : document;
            if (!base) return [];
            return Array.from(base.querySelectorAll(selector)).filter((el) => {
              if (!el.getClientRects().length) return false;
              if (!name) return true;
              const label = (
                el.getAttribute("aria-label") ||
                (includeLabels
                  ? Array.from(el.labels || [])
                      .map((label) => {
                        const copy = label.cloneNode(true);
                        copy
                          .querySelectorAll("input,textarea,select,button")
                          .forEach((control) => control.remove());
                        return copy.textContent;
                      })
                      .join(" ")
                  : el.innerText) ||
                el.title ||
                ""
              )
                .trim()
                .replace(/\s+/g, " ");
              return (
                el.getClientRects().length &&
                (regex ? new RegExp(name).test(label) : label === name)
              );
            });
          }
          const nodes = find(filter);
          if (action === "fill" && nodes.length === 1) {
            const input = nodes[0];
            if (input.matches(":disabled") || input.readOnly) return 0;
            input.focus();
            const prototype =
              input.tagName === "TEXTAREA"
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, "value").set.call(
              input,
              value,
            );
            input.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                inputType: "insertReplacementText",
                data: value,
              }),
            );
            return input.value === value ? 1 : 0;
          }
          if (action === "element") return nodes.length === 1 ? nodes[0] : null;
          if (action === "click" && nodes.length === 1) {
            // Project cards can be visible while the refreshed list is locked.
            if (nodes[0].matches(":disabled")) return 0;
            nodes[0].click();
          }
          if (action === "text") return nodes[0].innerText;
          if (action === "value") return nodes[0].value;
          return nodes.length;
        },
        { filter, action, value },
      );
    const poll = (action, value) =>
      expect
        .poll(() => select(action, value), {
          timeout: 30000,
          message: JSON.stringify(filter),
        })
        .toBe(1);
    return {
      waitFor: () => poll("count"),
      count: () => select("count"),
      innerText: () => select("text"),
      inputValue: () => select("value"),
      click: () => poll("click"),
      async fill(value) {
        // Fill is one input operation, matching Playwright instead of a rapid key sequence.
        await poll("fill", String(value));
      },
      getByRole: (role, options) => getByRole(role, options, filter),
    };
  }
  function getByRole(role, { name }, parent) {
    const selector = {
      button: "button",
      link: "a",
      heading: "h1,h2,h3,h4,h5,h6",
      navigation: "nav",
      textbox:
        'textarea,input:not([type]),input[type="text"],input[type="email"]',
      dialog: "dialog",
    }[role];
    return locator(
      (selector ? selector + "," : "") + '[role="' + role + '"]',
      name,
      parent,
    );
  }
  try {
    await expect
      .poll(
        async () => {
          try {
            return !!(await request("/status", null, "GET")).ready;
          } catch {
            return false;
          }
        },
        { timeout: 15000 },
      )
      .toBe(true);
    phase = "create WebKit session";
    const created = await request("/session", {
      capabilities: { alwaysMatch: { "tauri:options": { application } } },
    });
    session = "/session/" + created.sessionId;
    phase = "initialize WebKit page";
    await evaluate(() => {
      window.__nativeErrors = [];
      window.addEventListener("error", (e) =>
        window.__nativeErrors.push(e.message),
      );
      window.addEventListener("unhandledrejection", (e) =>
        window.__nativeErrors.push(String(e.reason)),
      );
    });
    return {
      evaluate,
      locator,
      getByRole,
      getByLabel: (name) =>
        locator("input,textarea,select", name, undefined, true),
      async screenshot({ path }) {
        writeFileSync(
          path,
          Buffer.from(
            await request(session + "/screenshot", null, "GET"),
            "base64",
          ),
        );
      },
      async close() {
        try {
          errors.push(...(await evaluate(() => window.__nativeErrors || [])));
        } finally {
          await close();
        }
      },
    };
  } catch (e) {
    e.qaPhase = phase;
    await close().catch(() => {});
    throw e;
  }
}
