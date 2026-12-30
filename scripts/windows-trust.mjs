import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export function unsignedRelease(env) {
  const policy = env.OMNIWRIGHT_WINDOWS_RELEASE ?? "signed";
  if (!["signed", "unsigned"].includes(policy))
    throw Error("Invalid Windows release policy");
  return policy === "unsigned";
}

export function windowsDigests(packages, env = process.env) {
  const unsigned = unsignedRelease(env);
  const hashes = {};
  for (const pack of packages) {
    for (const [name, path] of [
      [pack.path, pack.source],
      ...(unsigned ? [] : [[pack.path + ".sig", pack.source + ".sig"]]),
      [pack.path.replace("installer", "omniwright"), pack.binary],
    ])
      hashes[name] = createHash("sha256")
        .update(readFileSync(path))
        .digest("hex");
  }
  return hashes;
}

export function verifyWindowsTrust(directory, env, packages) {
  const unsigned = unsignedRelease(env);
  const pin = env.OMNIWRIGHT_CERT_THUMBPRINT;
  const publisher = env.OMNIWRIGHT_PUBLISHER_SUBJECT;
  const key = env.OMNIWRIGHT_UPDATER_PUBLIC_KEY_FILE;
  if (
    !unsigned &&
    (!/^[a-f0-9]{40}$/i.test(pin ?? "") || !publisher?.trim() || !key)
  )
    throw Error(
      "Windows release blocked until publisher and updater trust are configured",
    );
  const options = {
    windowsHide: true,
    timeout: 90000,
    stdio: "pipe",
    env: Object.fromEntries(
      Object.entries(env).filter(([name]) =>
        /^(SystemRoot|windir|TEMP|TMP|ProgramFiles\(x86\)|USERPROFILE|LOCALAPPDATA|OMNIWRIGHT_WINDOWS_RELEASE|OMNIWRIGHT_CERT_THUMBPRINT|OMNIWRIGHT_PUBLISHER_SUBJECT)$/i.test(
          name,
        ),
      ),
    ),
  };
  const powershell = join(
    env.SystemRoot,
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const verifier = resolve(
    import.meta.dirname,
    "../src-tauri/target/debug/examples/verify-update.exe",
  );
  for (const { source: installer, binary } of packages ??
    ["", "-arm64"].map((suffix) => ({
      source: join(directory, "desktop/installer" + suffix + ".exe"),
      binary: join(directory, "desktop/omniwright" + suffix + ".exe"),
    }))) {
    for (const path of [binary, installer])
      execFileSync(
        powershell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "RemoteSigned",
          "-File",
          join(import.meta.dirname, "verify-publisher.ps1"),
          "-Candidate",
          path,
        ],
        options,
      );
    if (unsigned) {
      if (existsSync(installer + ".sig"))
        throw Error("Unexpected updater signature in unsigned release");
    } else
      execFileSync(verifier, [key, installer, installer + ".sig"], options);
  }
  if (unsigned) return { authenticode: "unsigned", updater: "disabled" };
  return {
    publisher,
    thumbprint: pin.toUpperCase(),
    authenticode: "valid",
    timestamp: "verified",
    updater: "verified",
  };
}
