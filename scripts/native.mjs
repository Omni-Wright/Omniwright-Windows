import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { checkVersions } from "./version.mjs";
checkVersions();
const root = resolve(import.meta.dirname, "..");
const env = { ...process.env };
// Initialize Microsoft's developer environment when normal Visual Studio
// discovery misses a partially registered installation. This changes only
// this build process, never system PATH, installation state, or security policy.
if (process.platform === "win32" && !env.VCToolsInstallDir) {
  const programFiles = env["ProgramFiles(x86)"];
  const vsRoot = programFiles && join(programFiles, "Microsoft Visual Studio");
  const vswhere = vsRoot && join(vsRoot, "Installer/vswhere.exe");
  if (vswhere && existsSync(vswhere)) {
    const found = spawnSync(
      vswhere,
      ["-all", "-products", "*", "-format", "json"],
      {
        encoding: "utf8",
        windowsHide: true,
      },
    );
    if (found.status === 0) {
      let installations = [];
      try {
        installations = JSON.parse(found.stdout);
      } catch {
        // Let Cargo report missing prerequisites if discovery is malformed.
      }
      for (const installation of installations) {
        if (typeof installation.installationPath !== "string") continue;
        const location = resolve(installation.installationPath);
        if (
          !location.toLowerCase().startsWith(vsRoot.toLowerCase() + "\\") ||
          /["\r\n&|<>^%!]/.test(location)
        )
          continue;
        const vcvars = join(location, "VC/Auxiliary/Build/vcvars64.bat");
        if (!existsSync(vcvars)) continue;
        const pathKey =
          Object.keys(env).find((key) => key.toLowerCase() === "path") ??
          "PATH";
        const setupEnv = {
          ...env,
          [pathKey]: join(vsRoot, "Installer") + ";" + env[pathKey],
        };
        const setup = spawnSync(
          env.ComSpec ?? "cmd.exe",
          ["/d", "/c", `call "${vcvars}" >nul && set`],
          {
            env: setupEnv,
            encoding: "utf8",
            windowsHide: true,
            windowsVerbatimArguments: true,
          },
        );
        if (setup.status !== 0) continue;
        const initialized = Object.fromEntries(
          setup.stdout.split(/\r?\n/).flatMap((line) => {
            const equal = line.indexOf("=");
            return equal > 0
              ? [[line.slice(0, equal), line.slice(equal + 1)]]
              : [];
          }),
        );
        if (
          !initialized.VCToolsInstallDir ||
          !existsSync(
            join(initialized.VCToolsInstallDir, "bin/Hostx64/x64/link.exe"),
          )
        )
          continue;
        for (const key of Object.keys(env)) delete env[key];
        Object.assign(env, initialized);
        console.log(
          "Initialized Microsoft C++ developer environment for this build.",
        );
        break;
      }
    }
  }
}
const cargoRoot = join(root, ".tools/cargo");
if (existsSync(join(cargoRoot, "bin/cargo.exe"))) {
  env.CARGO_HOME = cargoRoot;
  env.RUSTUP_HOME = join(root, ".tools/rustup");
  env.RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-msvc";
  const pathKey =
    Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  env[pathKey] = join(cargoRoot, "bin") + ";" + env[pathKey];
}
let [mode, ...args] = process.argv.slice(2);
let executable;
let argv;
if (mode === "cargo") {
  executable = existsSync(join(cargoRoot, "bin/cargo.exe"))
    ? join(cargoRoot, "bin/cargo.exe")
    : "cargo";
  argv = args;
} else {
  executable = process.execPath;
  argv = [join(root, "node_modules/@tauri-apps/cli/tauri.js"), mode, ...args];
}
const child = spawn(executable, argv, {
  cwd: root,
  env,
  stdio: "inherit",
  windowsHide: true,
});
child.on("error", (e) => {
  console.error(e.message);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
