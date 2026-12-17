import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { inspect, digest, validate } from "./runtime.mjs";
const [action, path, command, text = "", state = ""] = process.argv.slice(2);
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
if (action === "init") {
  const example = new URL("./example/", import.meta.url);
  const manifest = { ...json(new URL("extension.json", example)), id: path };
  validate(manifest);
  mkdirSync(path);
  writeFileSync(
    join(path, "extension.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  for (const file of ["extension.wat", "extension.wasm"])
    copyFileSync(new URL(file, example), join(path, file));
  console.log(path);
} else if (action === "pack") {
  const manifest = json(join(path, "extension.json"));
  const bytes = readFileSync(join(path, "extension.wasm"));
  const pack = {
    manifest,
    wasm: bytes.toString("base64"),
    sha256: await digest(bytes),
  };
  await inspect(pack);
  const file = join(path, manifest.id + "-" + manifest.version + ".owplugin");
  writeFileSync(file, JSON.stringify(pack) + "\n");
  console.log(file);
} else if (action === "prepare") {
  const { prepare } = await import("./release.mjs");
  const receipt = await prepare(readFileSync(path), readFileSync(command));
  writeFileSync(
    path + ".release.json",
    JSON.stringify(receipt, null, 2) + "\n",
    { flag: "wx" },
  );
  console.log(path + ".release.json", receipt.keyId);
} else if (action === "verify") {
  const { verifyRelease } = await import("./release.mjs");
  console.log(
    JSON.stringify(
      await verifyRelease(
        readFileSync(path),
        json(path + ".release.json"),
        json(command),
      ),
    ),
  );
} else if (action === "check") {
  const pack = json(path);
  await inspect(pack);
  console.log(pack.manifest.id, pack.manifest.version, pack.sha256);
} else if (action === "run") {
  if (state.length > 4096) throw Error("State exceeds 4096 characters");
  const worker = new Worker(new URL("./test-worker.mjs", import.meta.url), {
    workerData: { pack: json(path), command, text, state },
  });
  const timeout = setTimeout(() => {
    console.error("Command exceeded five seconds");
    process.exitCode = 1;
    void worker.terminate();
  }, 5000);
  worker.once("exit", (code) => {
    clearTimeout(timeout);
    if (code) process.exitCode = 1;
  });
  worker.once("message", (result) => console.log(JSON.stringify(result)));
} else
  throw Error(
    "Use init <publisher.slug>, pack <directory>, check <file.owplugin> prepare <file.owplugin> <private.pem>, verify <file.owplugin> <policy.json> or run <file.owplugin> <command> [text] [state]",
  );
