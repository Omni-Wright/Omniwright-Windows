import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

const toolingRoot = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
let root = toolingRoot;
if (args[0] === "--repo") {
  if (!args[1]) {
    console.error("Usage: graphify.mjs --repo <directory> <command>");
    process.exit(1);
  }
  root = resolve(args[1]);
  args.splice(0, 2);
}
const command =
  root === toolingRoot
    ? "node scripts/graphify.mjs"
    : "node ../Omniwright/scripts/graphify.mjs --repo .";
const toolingPrefix = root === toolingRoot ? "" : "../Omniwright/";
const venv = join(toolingRoot, ".tools", "graphify");
const bin = join(venv, process.platform === "win32" ? "Scripts" : "bin");
const python = join(
  bin,
  process.platform === "win32" ? "python.exe" : "python",
);
const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
const pathKey =
  Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
env[pathKey] = bin + delimiter + (env[pathKey] ?? "");

function run(executable, args, childEnv = env) {
  const result = spawnSync(executable, args, {
    cwd: root,
    env: childEnv,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (args[0] === "setup") {
  // A leftover launcher can survive deletion of pyvenv.cfg or site-packages.
  const healthy =
    existsSync(join(venv, "pyvenv.cfg")) &&
    spawnSync(
      python,
      ["-c", "import sys; assert sys.prefix != sys.base_prefix; import pip"],
      { cwd: root, env, stdio: "ignore", windowsHide: true },
    ).status === 0;
  if (!healthy) {
    run(
      process.env.GRAPHIFY_SETUP_PYTHON ??
        (process.platform === "win32" ? "python" : "python3"),
      ["-m", "venv", venv],
      { ...env, [pathKey]: process.env[pathKey] ?? "" },
    );
  }
  run(python, [
    "-m",
    "pip",
    "install",
    "--quiet",
    "--disable-pip-version-check",
    "-r",
    join(toolingRoot, "tools/graphify/requirements.txt"),
  ]);
  run(python, ["-m", "pip", "check"]);
  run(python, [
    "-c",
    "import graphify, tree_sitter_sql, tree_sitter_hcl; import importlib.metadata as m; print('Graphify ' + m.version('graphifyy') + ' environment verified.')",
  ]);
  if (args.includes("--repair")) process.exit(0);
  run(python, [
    "-m",
    "graphify",
    "install",
    "--platform",
    "codex",
    "--project",
  ]);
  if (process.platform === "win32") {
    // Upstream stages references in a private temp directory; restore repository ACL inheritance.
    run("icacls", [
      join(root, ".codex/skills/graphify/references"),
      "/reset",
      "/T",
      "/Q",
    ]);
  }

  // Upstream assumes a global graphify command. Keep committed guidance and
  // hooks usable with this repository's isolated environment on every machine.
  const agentsPath = join(root, "AGENTS.md");
  const agents = readFileSync(agentsPath, "utf8")
    .replace(/`graphify ([^`]+)`/g, "`" + command + " $1`")
    .replace(
      /## graphify\r?\n\r?\n/,
      "## graphify\n\nThis checkout uses the shared isolated Graphify environment in Omniwright. " +
        "See `" +
        toolingPrefix +
        "docs/graphify.md`. " +
        "Use `" +
        command +
        "` for CLI commands; on Windows use " +
        "`" +
        toolingPrefix +
        ".tools/graphify/Scripts/python.exe` for Python snippets in the skill. " +
        "Build the initial local graph with `npm run graphify:build`.\n\n",
    );
  writeFileSync(agentsPath, agents);
  const hooksPath = join(root, ".codex/hooks.json");
  if (existsSync(hooksPath)) {
    const hooks = JSON.parse(readFileSync(hooksPath, "utf8"));
    for (const entry of hooks.hooks?.PreToolUse ?? []) {
      for (const hook of entry.hooks ?? []) {
        if (hook.command === "graphify hook-check")
          hook.command = command + " hook-check";
      }
    }
    writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + "\n");
  }
  const prettier = join(toolingRoot, "node_modules/prettier/bin/prettier.cjs");
  if (existsSync(prettier)) {
    run(process.execPath, [
      prettier,
      "--write",
      agentsPath,
      ...(existsSync(hooksPath) ? [hooksPath] : []),
    ]);
  }
  console.log(
    "Graphify is ready. Run npm run graphify:build to create the local code graph.",
  );
} else {
  if (!existsSync(python) || !existsSync(join(venv, "pyvenv.cfg"))) {
    console.error(
      "Graphify is missing or damaged. Run npm run graphify:setup -- --repair.",
    );
    process.exit(1);
  }
  if (args[0] === "build") {
    run(python, [
      "-m",
      "graphify",
      "extract",
      ".",
      "--code-only",
      "--cargo",
      "--no-cluster",
      "--max-workers",
      "4",
      ...args.slice(1),
    ]);
    run(python, ["-m", "graphify", "cluster-only", ".", "--no-label"]);
  } else {
    run(python, ["-m", "graphify", ...args]);
  }
}
