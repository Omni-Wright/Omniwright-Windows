import { createServer } from "vite";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

mkdirSync("artifacts", { recursive: true });
const server = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
});
let prompt, commands, verifyCommands;
try {
  const module = await server.ssrLoadModule("/src/ui/design-studio-bridge.ts");
  prompt = module.studioPrompt;
  verifyCommands = module.studioAgentCommands;
  commands = module.studioCommands(
    JSON.parse(readFileSync("artifacts/design-discovery-catalog.json", "utf8")),
  );
} finally {
  await server.close();
}
const context = JSON.stringify({
  project: { name: "Controlled evaluation", description: "" },
  document: {
    revision: 0,
    currentPage: 1,
    pages: [{ id: 1, name: "Page 1", type: "page", children: [] }],
  },
  styles: [],
  variables: [],
  commands,
});
const cases = [
  {
    name: "Vague food tracker",
    content: "create a food tracker",
    discovery: true,
  },
  {
    name: "Specified mobile flow",
    content:
      "Create a mobile app for personal nutrition: users log meals, search for food and review daily calories and macros. Design a complete four-screen flow: Daily log, Add food, History, Insights. Use 390 by 844 portrait frames with touch navigation. No coach or social features. For this first pass, use simple wireframes: at most 20 commands total across all screens, with no decorative nested layers. Use your judgment for visual styling; no further product decisions are needed.",
    discovery: false,
  },
  {
    name: "Simple graphic",
    content:
      "Draw one blue circle, 120 by 120, at x 40 y 40. This is just a graphic, not an app screen.",
    discovery: false,
  },
  {
    name: "Design advice",
    content:
      "Explain when a mobile food tracker benefits from bottom navigation. Advice only; do not create artwork.",
    discovery: false,
  },
].map((item) => ({
  ...item,
  context: prompt(item.content, "web", context).slice(item.content.length),
}));
writeFileSync(
  "artifacts/design-discovery-requests.json",
  JSON.stringify(cases),
);
const data =
  process.argv[2] ?? resolve(process.env.APPDATA, "com.promptrouter.desktop");
const child = spawn(
  process.execPath,
  [
    "scripts/native.mjs",
    "cargo",
    "run",
    "-p",
    "router-core",
    "--bin",
    "evaluate-design",
    "--locked",
    "--",
    resolve(data),
    resolve("artifacts/design-discovery-requests.json"),
    resolve("artifacts/design-discovery-live.json"),
  ],
  {
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      CARGO_TARGET_DIR: resolve("src-tauri/target"),
      CARGO_BUILD_JOBS: "2",
    },
  },
);
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
  try {
    const report = JSON.parse(
      readFileSync("artifacts/design-discovery-live.json", "utf8"),
    );
    for (const result of report.results) {
      const last = result.turns.at(-1);
      if (last.status !== "complete" || result.name === "Design advice")
        continue;
      const proposals = last.proposals?.filter(
        (message) =>
          message.role === "assistant" &&
          message.status === "complete" &&
          message.content.includes('"commands"'),
      ) ?? [{ content: last.response }];
      const parsed = proposals.flatMap((message) =>
        verifyCommands(message.content, commands),
      );
      result.commandCount = parsed.length;
      result.commandSchemaVerified = true;
      if (!parsed.length) result.passed = false;
    }
    writeFileSync(
      "artifacts/design-discovery-live.json",
      JSON.stringify(report, null, 2),
    );
    if (!report.results.every((result) => result.passed)) process.exitCode = 1;
  } catch (error) {
    console.error("Live response validation failed:", error.message);
    process.exitCode = 1;
  }
});
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
