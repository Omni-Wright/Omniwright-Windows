import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import { ids, safePath } from "./module-packs.mjs";
import { fileURLToPath } from "node:url";

export const products = {
  all: "Omniwright-Windows",
  code: "Omniwright-Code",
  uiux: "Omniwright-UIUX",
  image: "Omniwright-Image",
  video: "Omniwright-Video",
};
const version = /^(0|[1-9]\d*)\.[0-9]\.(0|[1-9]\d?)$/;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
function identity(env) {
  const selected = env.RELEASE_MODULE;
  if (
    !products[selected] ||
    env.SOURCE_REPOSITORY !== `Omni-Wright/${products[selected]}` ||
    !/^[a-f0-9]{40}$/.test(env.SOURCE_SHA ?? "") ||
    !/^[a-f0-9]{40}$/.test(env.HOST_SHA ?? "") ||
    !/^refs\/(heads|tags|pull)\/[A-Za-z0-9_./-]+$/.test(env.SOURCE_REF ?? "") ||
    !/^[1-9]\d*$/.test(env.BUILD_RUN_ID ?? "") ||
    !/^[1-9]\d*$/.test(env.BUILD_RUN_ATTEMPT ?? "")
  )
    throw Error("Invalid repository, module or CI build identity");
  return {
    module: selected,
    repository: env.SOURCE_REPOSITORY,
    sha: env.SOURCE_SHA,
    ref: env.SOURCE_REF,
    hostSha: env.HOST_SHA,
    runId: env.BUILD_RUN_ID,
    runAttempt: env.BUILD_RUN_ATTEMPT,
  };
}
export function catalogCheck(catalog, selected, ref) {
  const count = selected === "all" ? ids.length : 1;
  if (
    catalog.schema !== 1 ||
    catalog.target !== "windows-x64" ||
    !version.test(catalog.host) ||
    !/^[a-f0-9]{64}$/.test(catalog.build) ||
    !Array.isArray(catalog.modules) ||
    catalog.modules.length !== count ||
    new Set(catalog.modules.map((m) => m.id)).size !== count ||
    !catalog.modules.every(
      (m) =>
        ids.includes(m.id) &&
        (selected === "all" || selected === m.id) &&
        version.test(m.version) &&
        m.archive === `${m.id}-${m.version}.tar.gz` &&
        safePath(m.archive) &&
        /^[a-f0-9]{64}$/.test(m.sha256) &&
        Number.isSafeInteger(m.bytes) &&
        m.bytes > 0,
    )
  )
    throw Error("Invalid release selection or harness catalog");
  const productVersion =
    selected === "all"
      ? catalog.host
      : catalog.modules.find((m) => m.id === selected).version;
  if (ref.startsWith("refs/tags/") && ref !== `refs/tags/v${productVersion}`)
    throw Error("The release tag must match the independent product version");
  return productVersion;
}
const selectedModules = (catalog, selected) =>
  catalog.modules.filter((m) => selected === "all" || m.id === selected);
function fingerprint(directory, path) {
  if (!safePath(path)) throw Error("Invalid artifact path");
  for (
    let parent = directory, parts = path.split("/"), i = 0;
    i < parts.length;
    i++
  ) {
    parent = join(parent, parts[i]);
    if (lstatSync(parent).isSymbolicLink())
      throw Error("Artifact links are not allowed");
  }
  const data = readFileSync(join(directory, path));
  return { path, bytes: data.length, sha256: sha(data) };
}
function nativeBinary(directory, path) {
  const data = readFileSync(join(directory, path));
  if (data.length < 64 || data.toString("ascii", 0, 2) !== "MZ")
    throw Error("Missing Windows native binary: " + path);
}
export function prepareBuild({
  root = resolve(import.meta.dirname, ".."),
  directory = join(root, "artifacts/r2-release"),
  env = process.env,
} = {}) {
  const source = identity(env),
    packs = join(root, "artifacts/module-packs"),
    catalog = json(join(packs, "catalog.json"));
  const productVersion = catalogCheck(catalog, source.module, source.ref);
  if (existsSync(directory) && readdirSync(directory).length)
    throw Error("R2 staging directory must be empty");
  mkdirSync(directory, { recursive: true });
  const copy = (from, path) => {
    mkdirSync(join(directory, path, ".."), { recursive: true });
    cpSync(from, join(directory, path));
    return path;
  };
  const files = [copy(join(packs, "catalog.json"), "catalog.json")];
  for (const module of selectedModules(catalog, source.module)) {
    const path = copy(join(packs, module.archive), `packs/${module.archive}`);
    const actual = fingerprint(directory, path);
    if (actual.bytes !== module.bytes || actual.sha256 !== module.sha256)
      throw Error(`Damaged module ${module.id}`);
    files.push(path);
  }
  if (source.module === "all") {
    const release = join(
      root,
      "src-tauri/target/x86_64-pc-windows-msvc/release",
    );
    files.push(copy(join(release, "omniwright.exe"), "desktop/omniwright.exe"));
    const installers = readdirSync(join(release, "bundle/nsis")).filter(
      (file) => file.endsWith(".exe"),
    );
    if (installers.length !== 1)
      throw Error("Build exactly one fresh NSIS installer before publishing");
    files.push(
      copy(
        join(release, "bundle/nsis", installers[0]),
        "desktop/installer.exe",
      ),
    );
    nativeBinary(directory, "desktop/omniwright.exe");
    nativeBinary(directory, "desktop/installer.exe");
    const result = json(join(root, "artifacts/module-native/result.json"));
    if (result.passed !== true || result.build !== catalog.build)
      throw Error(
        "Native module verification must pass for this exact harness",
      );
    files.push(
      copy(
        join(root, "artifacts/module-native/result.json"),
        "checks/native.json",
      ),
    );
  }
  const manifest = {
    schema: 1,
    ...source,
    version: productVersion,
    target: catalog.target,
    harness: catalog.build,
    files: files.sort().map((path) => fingerprint(directory, path)),
  };
  writeFileSync(
    join(directory, "build.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  writeFileSync(
    join(directory, "SHA256SUMS.txt"),
    [...manifest.files, fingerprint(directory, "build.json")]
      .map((file) => `${file.sha256}  ${file.path}`)
      .join("\n") + "\n",
  );
  return manifest;
}
export function r2Options(env) {
  for (const name of [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "R2_ACCOUNT_ID",
    "R2_BUCKET",
  ])
    if (!env[name])
      throw Error(
        `Configure ${name} in this repository's r2-release environment`,
      );
  if (
    !/^[a-f0-9]{32}$/.test(env.R2_ACCOUNT_ID) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.R2_BUCKET)
  )
    throw Error("Invalid R2 account or bucket");
  return [
    "--endpoint-url",
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    "--region",
    "auto",
    "--no-cli-pager",
  ];
}
export function publishModules({
  directory = resolve("artifacts/r2-release"),
  env = process.env,
  inspect = spawnSync,
  upload = execFileSync,
  log = console.log,
} = {}) {
  const source = identity(env),
    manifest = json(join(directory, "build.json")),
    catalog = json(join(directory, "catalog.json"));
  const productVersion = catalogCheck(catalog, source.module, source.ref);
  if (
    manifest.schema !== 1 ||
    manifest.target !== catalog.target ||
    manifest.harness !== catalog.build ||
    manifest.version !== productVersion ||
    Object.entries(source).some(([key, value]) => manifest[key] !== value)
  )
    throw Error("Build artifact does not match this CI run");
  const expected = [
    "catalog.json",
    ...(source.module === "all"
      ? [
          "desktop/omniwright.exe",
          "desktop/installer.exe",
          "checks/native.json",
        ]
      : []),
    ...selectedModules(catalog, source.module).map((m) => `packs/${m.archive}`),
  ].sort();
  if (
    !Array.isArray(manifest.files) ||
    JSON.stringify(manifest.files.map((f) => f.path).sort()) !==
      JSON.stringify(expected)
  )
    throw Error("Incomplete or unexpected build artifacts");
  const files = manifest.files.map((file) => {
    const actual = fingerprint(directory, file.path);
    if (actual.bytes !== file.bytes || actual.sha256 !== file.sha256)
      throw Error("Damaged artifact " + file.path);
    return actual;
  });
  for (const module of selectedModules(catalog, source.module)) {
    const file = files.find((f) => f.path === `packs/${module.archive}`);
    if (file.bytes !== module.bytes || file.sha256 !== module.sha256)
      throw Error(`Damaged module ${module.id}`);
  }
  if (source.module === "all") {
    nativeBinary(directory, "desktop/omniwright.exe");
    nativeBinary(directory, "desktop/installer.exe");
    const result = json(join(directory, "checks/native.json"));
    if (!result.passed || result.build !== catalog.build)
      throw Error("Native module verification is missing");
  }
  const buildFile = fingerprint(directory, "build.json");
  const checksums =
    [...files, buildFile]
      .map((file) => `${file.sha256}  ${file.path}`)
      .join("\n") + "\n";
  if (readFileSync(join(directory, "SHA256SUMS.txt"), "utf8") !== checksums)
    throw Error("Build checksums do not match");
  const common = r2Options(env);
  const options = { env: { ...process.env, ...env }, encoding: "utf8" },
    prefix = `builds/${products[source.module]}/${source.sha}/${source.runId}-${source.runAttempt}/${catalog.target}`;
  function head(key) {
    const previous = inspect(
      "aws",
      [
        ...common,
        "s3api",
        "head-object",
        "--bucket",
        env.R2_BUCKET,
        "--key",
        key,
      ],
      options,
    );
    if (previous.status === 0) return JSON.parse(previous.stdout);
    if (
      previous.error ||
      !/\(404\)|Not Found|NoSuchKey/.test(previous.stderr ?? "")
    )
      throw Error(
        "Cannot inspect R2 objects; check AWS CLI and bucket permissions",
      );
    return undefined;
  }
  const matches = (object, file) =>
    object?.Metadata?.sha256 === file.sha256 &&
    object.ContentLength === file.bytes;
  function put(file, key) {
    const previous = head(key);
    if (previous) {
      if (!matches(previous, file))
        throw Error(`Refusing to replace an immutable artifact: ${key}`);
    } else {
      try {
        upload(
          "aws",
          [
            ...common,
            "s3api",
            "put-object",
            "--bucket",
            env.R2_BUCKET,
            "--key",
            key,
            "--body",
            join(directory, file.path),
            "--content-type",
            file.path.endsWith(".json")
              ? "application/json"
              : file.path.endsWith(".gz")
                ? "application/gzip"
                : "application/octet-stream",
            "--cache-control",
            "public,max-age=31536000,immutable",
            "--metadata",
            `sha256=${file.sha256}`,
            "--if-none-match",
            "*",
          ],
          { env: options.env, stdio: "inherit" },
        );
      } catch (failure) {
        // A concurrent identical upload or a lost success response is safe after verification.
        if (!matches(head(key), file)) throw failure;
      }
      if (!matches(head(key), file))
        throw Error(`R2 upload verification failed: ${key}`);
    }
    log(`Verified s3://${env.R2_BUCKET}/${key}`);
  }
  for (const file of files) put(file, `${prefix}/${file.path}`);
  for (const module of selectedModules(catalog, source.module))
    put(
      files.find((f) => f.path === `packs/${module.archive}`),
      `modules/${catalog.target}/${catalog.build}/${module.archive}`,
    );
  put(fingerprint(directory, "SHA256SUMS.txt"), `${prefix}/SHA256SUMS.txt`);
  // A build becomes complete only after every binary and plugin object has been verified in R2.
  put(buildFile, `${prefix}/build.json`);
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `\n### Verified R2 build\n\n- Repository: ${source.repository}\n- Version: ${productVersion}\n- Commit: ${source.sha}\n- Storage: \`s3://${env.R2_BUCKET}/${prefix}/\`\n- Completion manifest: \`build.json\`\n`,
    );
  return prefix;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes("--prepare")) prepareBuild();
  else publishModules();
}
