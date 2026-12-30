// Windows dev build. Runs signed out in a disposable profile. No AI requests.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const profile = "doc-qa-" + randomUUID().slice(0, 8);
const port = 9394;
const dir = resolve("artifacts/document-qa");
mkdirSync(dir, { recursive: true });
const root = mkdtempSync(join(dir, "run-"));
const file = (name) => join(root, name);
const server = await createServer({
  server: { host: "127.0.0.1", port: 1420, strictPort: true },
});
let app, browser;
try {
  await server.listen();
  app = spawn(resolve("src-tauri/target/debug/omniwright.exe"), [], {
    env: {
      ...process.env,
      OMNIWRIGHT_PROFILE: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + port,
    },
    windowsHide: true,
    stdio: "ignore",
  });
  const url = "http://127.0.0.1:" + port;
  await expect
    .poll(
      async () => {
        try {
          return (await (await fetch(url + "/json")).json()).some((t) =>
            t.url.startsWith("http://127.0.0.1:1420/"),
          );
        } catch {
          return false;
        }
      },
      { timeout: 45000 },
    )
    .toBe(true);
  browser = await chromium.connectOverCDP(url);
  const p = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => p.url().startsWith("http://127.0.0.1:1420/"));
  const invoke = (cmd, args = {}) =>
    p.evaluate(
      async ([c, a]) => {
        const qaInvoke = async (command, args) => {
          const runtime = window.__TAURI_INTERNALS__;
          if (
            command === "data_info" ||
            command === "auth_status" ||
            command.startsWith("plugin:")
          )
            return runtime.invoke(command, args);
          const info = await runtime.invoke("data_info");
          return runtime.invoke(command, {
            ...args,
            _ownerGeneration: info.ownerGeneration,
          });
        };
        return qaInvoke(c, a);
      },
      [cmd, args],
    );
  const { path } = await invoke("data_info");
  assert(path.includes("profiles\\" + profile + "\\"));
  const title = "Attachment QA";
  const owner = await invoke("create_conversation", {
    workspace: "chat",
    title,
  });
  const db = new DatabaseSync(path);
  try {
    const add = db.prepare(
      "INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,?,?, 'complete',?,?)",
    );
    add.run(
      randomUUID(),
      owner.id,
      "user",
      "Workspace request",
      new Date().toISOString(),
      1,
    );
    add.run(
      randomUUID(),
      owner.id,
      "assistant",
      "Report ready for review.",
      new Date().toISOString(),
      2,
    );
  } finally {
    db.close();
  }
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.reload();
  await p
    .locator('.conversation-link[title="Attachment QA"]')
    .click({ timeout: 16000 });
  await expect(p.getByText("Report ready for review.")).toBeVisible();
  await p.getByRole("button", { name: "Save response", exact: true }).click();
  await expect(p.getByText("Word · plain text", { exact: true })).toBeVisible();
  await p
    .getByText("Word · plain text", { exact: true })
    .click({ trial: true, timeout: 5000 });
  await p.keyboard.press("Escape");
  await p.setViewportSize({ width: 1300, height: 920 });
  const input = p.locator(".chat-panel:visible input[type=file]").first();
  const make = String.raw`from zipfile import ZipFile
with ZipFile('brief.docx','w') as z:
    z.writestr('word/document.xml','<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Project Alder</w:t></w:r></w:p></w:body></w:document>')
with ZipFile('sales.xlsx','w') as z:
    z.writestr('xl/workbook.xml','<workbook xmlns:r="r"><sheets><sheet name="Revenue" r:id="s1"/></sheets></workbook>')
    z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="s1" Target="worksheets/sheet1.xml"/></Relationships>')
    z.writestr('xl/worksheets/sheet1.xml','<worksheet><sheetData><row><c r="A1"><v>42</v></c></row></sheetData></worksheet>')
`;
  execFileSync("python", ["-c", make], { cwd: root, windowsHide: true });
  const stream = "BT /F1 16 Tf 25 75 Td (Alder PDF) Tj ET";
  const parts = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = parts.map((s, i) => {
    const pos = pdf.length;
    pdf += i + 1 + " 0 obj\n" + s + "\nendobj\n";
    return String(pos).padStart(10, "0") + " 00000 n \n";
  });
  const ref = pdf.length;
  pdf +=
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets.join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
    ref +
    "\n%%EOF\n";
  writeFileSync(file("notes.pdf"), pdf);
  writeFileSync(file("table.csv"), 'Product,Total\n"Desk, blue",42\n');
  writeFileSync(file("plan.md"), "Alder outline");
  writeFileSync(
    file("photo.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a18kAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await input.setInputFiles(
    [
      "brief.docx",
      "sales.xlsx",
      "notes.pdf",
      "table.csv",
      "plan.md",
      "photo.png",
    ].map(file),
  );
  const sources = p.locator(".document-inputs details");
  try {
    await expect(sources).toHaveCount(5, { timeout: 30000 });
    for (const match of [
      "Project Alder",
      "A1 = 42",
      "Alder PDF",
      "Desk, blue",
      "Alder outline",
    ])
      await expect(p.locator(".document-inputs")).toContainText(match);
    await expect(p.getByAltText("photo.png")).toBeVisible();
    await sources.nth(2).locator("summary").click();
    await expect(sources.nth(2).locator("pre")).toBeVisible();
    await p.screenshot({ path: join(dir, "preview.png") });
    await p.getByLabel("Remove document plan.md").click();
    await expect(sources).toHaveCount(4);
    writeFileSync(file("bad.xlsx"), "invalid");
    await input.setInputFiles(file("bad.xlsx"));
    await expect(p.getByText(/bad.xlsx.*damaged/)).toBeVisible();
    await expect(sources).toHaveCount(4);
    assert.deepEqual(errors, []);
    console.log(
      "PASS native signed-out existing chat, response export options, PDF, DOCX, XLSX, quoted CSV, text, mixed image, preview, removal and corrupt file recovery",
    );
  } catch (e) {
    console.log(
      "QA errors",
      errors,
      await p
        .locator("body")
        .innerText()
        .then((s) => s.slice(-850)),
    );
    throw e;
  }
} finally {
  await browser?.close().catch(() => {});
  app?.kill();
  await server.close();
}
