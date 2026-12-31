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
import { ids, listing, safePath } from "./module-packs.mjs";
import { fileURLToPath } from "node:url";
import {
  unsignedRelease,
  verifyWindowsTrust,
  windowsDigests,
} from "./windows-trust.mjs";

export const products = {
  all: "Omniwright",
  code: "Omniwright-Code",
  uiux: "Omniwright-UIUX",
  image: "Omniwright-Image",
  video: "Omniwright-Video",
};
const version = /^(0|[1-9]\d*)\.[0-9]\.(0|[1-9]\d?)$/;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
export const targets = {
  "windows-x64": "refs/heads/main",
  "linux-x64": "refs/heads/main",
  portable: "refs/heads/main",
};
function repository(module, target) {
  return module === "all"
    ? target === "linux-x64"
      ? "Omniwright-Linux"
      : "Omniwright-Windows"
    : products[module];
}
function identity(env) {
  const selected = env.RELEASE_MODULE;
  if (
    !Object.hasOwn(products, selected) ||
    !Object.hasOwn(targets, env.BUILD_TARGET) ||
    targets[env.BUILD_TARGET] !== env.SOURCE_REF ||
    (selected === "all") === (env.BUILD_TARGET === "portable") ||
    env.SOURCE_REPOSITORY !==
      `Omni-Wright/${repository(selected, env.BUILD_TARGET)}` ||
    !/^[a-f0-9]{40}$/.test(env.SOURCE_SHA ?? "") ||
    !/^[a-f0-9]{40}$/.test(env.HOST_SHA ?? "") ||
    (selected === "all" && env.HOST_SHA !== env.SOURCE_SHA) ||
    !/^refs\/(heads|tags|pull)\/[A-Za-z0-9_./-]+$/.test(env.SOURCE_REF ?? "") ||
    !/^[1-9]\d*$/.test(env.BUILD_RUN_ID ?? "") ||
    !/^[1-9]\d*$/.test(env.BUILD_RUN_ATTEMPT ?? "")
  )
    throw Error("Invalid repository, module or CI build identity");
  return {
    target: env.BUILD_TARGET,
    module: selected,
    repository: env.SOURCE_REPOSITORY,
    sha: env.SOURCE_SHA,
    ref: env.SOURCE_REF,
    hostSha: env.HOST_SHA,
    runId: env.BUILD_RUN_ID,
    runAttempt: env.BUILD_RUN_ATTEMPT,
  };
}
export function catalogCheck(catalog, selected, ref, target) {
  const count = selected === "all" ? ids.length : 1;
  if (
    catalog.schema !== 1 ||
    !Object.hasOwn(targets, target) ||
    (selected === "all") === (target === "portable") ||
    catalog.target !== target ||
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
  if (targets[target] !== ref) throw Error("Unexpected release branch");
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
export function installerPaths(target) {
  return target === "linux-x64"
    ? [
        "desktop/installer.deb",
        "desktop/installer-arm64.deb",
        "desktop/installer.rpm",
        "desktop/installer-arm64.rpm",
      ]
    : ["desktop/installer.exe", "desktop/installer-arm64.exe"];
}
function binaries(target, env) {
  return [
    target === "linux-x64" ? "desktop/omniwright" : "desktop/omniwright.exe",
    ...installerPaths(target),
    ...(target === "windows-x64"
      ? [
          "desktop/omniwright-arm64.exe",
          ...(unsignedRelease(env)
            ? []
            : installerPaths(target).map((path) => path + ".sig")),
        ]
      : []),
  ];
}
export function packageInputs(root, target, env = process.env) {
  const linux = target === "linux-x64";
  return installerPaths(target).map((path) => {
    const arm = path.includes("-arm64");
    const triple =
      (arm ? "aarch64" : "x86_64") +
      (linux ? "-unknown-linux-gnu" : "-pc-windows-msvc");
    const release = join(root, "src-tauri/target", triple, "release");
    const extension = path.slice(path.lastIndexOf("."));
    const bundle = join(release, "bundle", linux ? extension.slice(1) : "nsis");
    const installers = readdirSync(bundle).filter((file) =>
      file.endsWith(extension),
    );
    if (installers.length !== 1)
      throw Error(
        "Build exactly one fresh " +
          (linux ? extension : "NSIS") +
          " installer per target",
      );
    return {
      path,
      arm,
      source: join(bundle, installers[0]),
      binary: join(
        release,
        linux
          ? "omniwright"
          : unsignedRelease(env)
            ? "omniwright.exe"
            : "omniwright.exe.nsis.exe",
      ),
    };
  });
}
function verifyInstallers(directory, target, result, env, windowsTrust) {
  if (
    result.cleanup?.revokedSessions !== 3 ||
    result.cleanup.profileRemoved !== true
  )
    throw Error("Native session or profile cleanup is incomplete");
  if (target === "windows-x64") {
    if (JSON.stringify(windowsTrust) !== JSON.stringify(result.windowsTrust))
      throw Error("Native and staged Windows trust evidence differ");
    if (
      unsignedRelease(env) &&
      (result.windowsTrust?.authenticode !== "unsigned" ||
        result.windowsTrust.updater !== "disabled" ||
        Object.keys(result.windowsTrust).length !== 2 ||
        Object.keys(result.beforeInstall ?? {}).length !== 4)
    )
      throw Error("Inconsistent unsigned Windows release evidence");
    for (const file of binaries(target, env))
      if (fingerprint(directory, file).sha256 !== result.beforeInstall?.[file])
        throw Error("Unverified or duplicate installer evidence for " + file);
  }
  const seen = new Set();
  for (const path of installerPaths(target)) {
    const digest = fingerprint(directory, path).sha256;
    if (seen.has(digest) || result.installers?.[path] !== digest)
      throw Error("Unverified or duplicate installer " + path);
    seen.add(digest);
    nativeBinary(directory, path);
  }
}
function nativeBinary(directory, path) {
  const data = readFileSync(join(directory, path));
  if (data.length < 64) throw Error("Missing native binary: " + path);
  if (
    path.endsWith(".exe")
      ? data.toString("ascii", 0, 2) !== "MZ"
      : path.endsWith(".rpm")
        ? data.readUInt32BE(0) !== 0xedabeedb
        : path.endsWith(".deb")
          ? !data.subarray(0, 21).equals(Buffer.from("!<arch>\ndebian-binary"))
          : !data.subarray(0, 5).equals(Buffer.from([127, 69, 76, 70, 2])) ||
            data.readUInt16LE(18) !== 62
  )
    throw Error("Wrong native binary format: " + path);
}
export function notes(root, source, productVersion) {
  const file = join(
    root,
    ...(source.module === "all" ? [] : ["..", products[source.module]]),
    "releases",
    productVersion + ".md",
  );
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
  if (
    !text.startsWith(
      "# " +
        repository(source.module, source.target) +
        " " +
        productVersion +
        "\n",
    ) ||
    !text.includes("\n- ") ||
    text.length > 64000
  )
    throw Error("Expected version-specific release notes in " + file);
  return text;
}
export function prepareBuild({
  root = resolve(import.meta.dirname, ".."),
  directory = join(root, "artifacts/r2-release"),
  env = process.env,
  trust = verifyWindowsTrust,
} = {}) {
  const source = identity(env),
    packs = join(root, "artifacts/module-packs"),
    catalog = json(join(packs, "catalog.json"));
  const productVersion = catalogCheck(
    catalog,
    source.module,
    source.ref,
    source.target,
  );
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
  let windowsTrust;
  if (source.module === "all") {
    const packages = packageInputs(root, source.target, env);
    const [binary] = binaries(source.target, env);
    files.push(copy(packages[0].binary, binary));
    for (const pack of packages) files.push(copy(pack.source, pack.path));
    nativeBinary(directory, binary);
    const result = json(join(root, "artifacts/module-native/result.json"));
    if (result.passed !== true || result.build !== catalog.build)
      throw Error(
        "Native module verification must pass for this exact harness",
      );
    if (source.target === "windows-x64") {
      files.push(copy(packages[1].binary, "desktop/omniwright-arm64.exe"));
      if (!unsignedRelease(env))
        for (const pack of packages)
          files.push(copy(pack.source + ".sig", pack.path + ".sig"));
      windowsTrust = trust(directory, env);
    }
    verifyInstallers(directory, source.target, result, env, windowsTrust);
    files.push(
      copy(
        join(root, "artifacts/module-native/result.json"),
        "checks/native.json",
      ),
    );
  }
  const manifest = {
    schema: 1,
    windowsTrust,
    ...source,
    version: productVersion,
    createdAt: new Date().toISOString(),
    changelog: notes(root, source, productVersion),
    listing:
      source.module === "all" ? undefined : listing(catalog.modules[0].listing),
    os: source.target.split("-")[0],
    architecture: source.target === "portable" ? "any" : "x64",
    architectures: source.module === "all" ? ["x64", "arm64"] : undefined,
    components: catalog.modules.map(({ id, version, sha256 }) => ({
      id,
      version,
      sha256,
    })),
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
  if (
    !/^[a-f0-9]{64}$/.test(env.OMNI_API_TOKEN ?? "") ||
    env.R2_BUCKET !== "omniwright-modules"
  )
    throw Error("Missing scoped release API credential or unexpected bucket");
  return [fileURLToPath(new URL("./release-api.mjs", import.meta.url))];
}
export function releaseRecord(manifest) {
  const product = manifest.module === "all" ? manifest.os : manifest.module;
  const file = manifest.files.find(
    (f) =>
      f.path ===
      (manifest.module === "all"
        ? installerPaths(manifest.target)[0]
        : "packs/" + product + "-" + manifest.version + ".tar.gz"),
  );
  if (!file) throw Error("Missing public artifact");
  return {
    api: 1,
    product,
    version: manifest.version,
    sha: manifest.sha,
    build: manifest.runId + "-" + manifest.runAttempt,
    bytes: file.bytes,
    sha256: file.sha256,
    date: manifest.createdAt,
    notes: manifest.changelog,
  };
}
export function publishModules({
  root = resolve(import.meta.dirname, ".."),
  directory = resolve("artifacts/r2-release"),
  env = process.env,
  inspect = spawnSync,
  upload = execFileSync,
  download = execFileSync,
  log = console.log,
  trust = verifyWindowsTrust,
} = {}) {
  const source = identity(env),
    manifest = json(join(directory, "build.json")),
    catalog = json(join(directory, "catalog.json"));
  const productVersion = catalogCheck(
    catalog,
    source.module,
    source.ref,
    source.target,
  );
  if (
    manifest.schema !== 1 ||
    (source.module === "all" &&
      JSON.stringify(manifest.architectures) !== '["x64","arm64"]') ||
    manifest.os !== source.target.split("-")[0] ||
    manifest.architecture !== (source.target === "portable" ? "any" : "x64") ||
    new Date(manifest.createdAt).toISOString() !== manifest.createdAt ||
    manifest.changelog !== notes(root, source, productVersion) ||
    JSON.stringify(manifest.listing) !==
      JSON.stringify(
        source.module === "all"
          ? undefined
          : listing(catalog.modules[0].listing),
      ) ||
    JSON.stringify(manifest.components) !==
      JSON.stringify(
        catalog.modules.map(({ id, version, sha256 }) => ({
          id,
          version,
          sha256,
        })),
      ) ||
    manifest.target !== catalog.target ||
    manifest.harness !== catalog.build ||
    manifest.version !== productVersion ||
    Object.entries(source).some(([key, value]) => manifest[key] !== value)
  )
    throw Error("Build artifact does not match this CI run");
  const expected = [
    "catalog.json",
    ...(source.module === "all"
      ? [...binaries(source.target, env), "checks/native.json"]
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
    const result = json(join(directory, "checks/native.json"));
    nativeBinary(directory, binaries(source.target, env)[0]);
    verifyInstallers(directory, source.target, result, env, manifest.windowsTrust);
    if (!result.passed || result.build !== catalog.build)
      throw Error("Native module verification is missing");
    if (
      source.target === "windows-x64" &&
      JSON.stringify(trust(directory, env)) !==
        JSON.stringify(manifest.windowsTrust)
    )
      throw Error(
        "Windows trust evidence no longer matches the staged release",
      );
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
    prefix = [
      "builds",
      source.target,
      repository(source.module, source.target),
      productVersion,
      source.sha,
      source.runId + "-" + source.runAttempt,
    ].join("/");
  function head(key) {
    const previous = inspect(
      process.execPath,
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
        "Cannot inspect R2 objects; check release API and bucket permissions",
      );
    return undefined;
  }
  const matches = (object, file) =>
    object?.Metadata?.sha256 === file.sha256 &&
    object.ContentLength === file.bytes;
  function readBack(key) {
    const path = join(directory, ".r2-verify");
    download(
      process.execPath,
      [
        ...common,
        "s3api",
        "get-object",
        "--bucket",
        env.R2_BUCKET,
        "--key",
        key,
        path,
      ],
      options,
    );
    return readFileSync(path);
  }
  function put(file, key) {
    const previous = head(key);
    if (previous) {
      if (!matches(previous, file))
        throw Error(`Refusing to replace an immutable artifact: ${key}`);
    } else {
      try {
        upload(
          process.execPath,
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
    const bytes = readBack(key);
    if (bytes.length !== file.bytes || sha(bytes) !== file.sha256)
      throw Error("R2 content mismatch: " + key);
    log(`Verified s3://${env.R2_BUCKET}/${key}`);
  }
  const record = releaseRecord(manifest);
  const key = "releases/" + record.product + "/" + record.version + ".json";
  function existingRelease() {
    if (!head(key)) return false;
    const old = JSON.parse(readBack(key));
    if (
      ["api", "product", "version", "sha", "sha256", "bytes"].some(
        (k) => old[k] !== record[k],
      )
    )
      throw Error("Conflicting release for " + key);
    return true;
  }
  // Check before uploading the build and again in case another run won the race.
  existingRelease();
  for (const file of files) put(file, `${prefix}/${file.path}`);
  if (source.module === "all")
    for (const module of catalog.modules)
      put(
        files.find((f) => f.path === `packs/${module.archive}`),
        `modules/${catalog.target}/${catalog.build}/${module.archive}`,
      );
  put(fingerprint(directory, "SHA256SUMS.txt"), `${prefix}/SHA256SUMS.txt`);
  // A build becomes complete only after every binary and plugin object has been verified in R2.
  put(buildFile, `${prefix}/build.json`);
  if (!existingRelease()) {
    writeFileSync(
      join(directory, "release.json"),
      JSON.stringify(record) + "\n",
    );
    put(fingerprint(directory, "release.json"), key);
  }
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `\n### Verified R2 build\n\n- Repository: ${source.repository}\n- Target: ${source.target}\n- Built UTC: ${manifest.createdAt}\n- Version: ${productVersion}\n- Commit: ${source.sha}\n- Storage: \`s3://${env.R2_BUCKET}/${prefix}/\`\n- Completion manifest: \`build.json\`\n`,
    );
  return prefix;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (
    process.env.BUILD_TARGET !== "portable" &&
    process.env.BUILD_TARGET !==
      process.platform.replace("win32", "windows") + "-" + process.arch
  )
    throw Error("Runner and release target differ");
  if (process.argv[2] === "--verify-windows") {
    const packages = packageInputs(process.cwd(), "windows-x64");
    const before = windowsDigests(packages);
    const trust = verifyWindowsTrust(process.cwd(), process.env, packages);
    if (JSON.stringify(before) !== JSON.stringify(windowsDigests(packages)))
      throw Error("Windows inputs changed during verification");
    writeFileSync(
      "artifacts/windows-before-install.json",
      JSON.stringify({ before, trust }),
    );
  } else if (process.argv[2] === "--prepare") prepareBuild();
  else if (process.argv.length === 2) publishModules();
  else throw Error("Unrecognized release operation");
}
