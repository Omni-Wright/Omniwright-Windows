// WebKitGTK exposes WebDriver instead of the WebView2 DevTools protocol.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { expect } from "@playwright/test";

export async function openWebKit(application, profile, errors) {
  const driver = spawn("tauri-driver", [], {
    env: {
      ...process.env,
      OMNIWRIGHT_PROFILE: profile,
      LIBGL_ALWAYS_SOFTWARE: "1",
    },
    stdio: "inherit",
  });
  let session;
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
    if (result.failure) throw Error(result.failure);
    return result.value;
  }
  function locator(selector, name, parent) {
    const filter = {
      selector,
      name: name instanceof RegExp ? name.source : name,
      regex: name instanceof RegExp,
      parent,
    };
    const select = (action) =>
      evaluate(
        ({ filter, action }) => {
          function find({ selector, name, regex, parent }) {
            const base = parent ? find(parent)[0] : document;
            if (!base) return [];
            return Array.from(base.querySelectorAll(selector)).filter((el) => {
              if (!name) return true;
              const label = (
                el.getAttribute("aria-label") ||
                el.innerText ||
                el.title ||
                ""
              ).trim();
              return (
                el.getClientRects().length &&
                (regex ? new RegExp(name).test(label) : label === name)
              );
            });
          }
          const nodes = find(filter);
          if (action === "click" && nodes.length === 1) {
            // Project cards can be visible while the refreshed list is locked.
            if (nodes[0].matches(":disabled")) return 0;
            nodes[0].click();
          }
          if (action === "text") return nodes[0].innerText;
          return nodes.length;
        },
        { filter, action },
      );
    const poll = (action) =>
      expect
        .poll(() => select(action), {
          timeout: 30000,
          message: JSON.stringify(filter),
        })
        .toBe(1);
    return {
      waitFor: () => poll("count"),
      count: () => select("count"),
      innerText: () => select("text"),
      click: () => poll("click"),
      getByRole: (role, options) => getByRole(role, options, filter),
    };
  }
  function getByRole(role, { name }, parent) {
    const selector = {
      button: "button",
      link: "a",
      heading: "h1,h2,h3,h4,h5,h6",
      navigation: "nav",
    }[role];
    return locator(selector + ',[role="' + role + '"]', name, parent);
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
    const created = await request("/session", {
      capabilities: { alwaysMatch: { "tauri:options": { application } } },
    });
    session = "/session/" + created.sessionId;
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
          errors.push(...(await evaluate(() => window.__nativeErrors)));
        } finally {
          await close();
        }
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
