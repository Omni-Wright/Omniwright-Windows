import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function windowsDigests(packages) {
  const hashes = {};
  for (const pack of packages) {
    for (const [name, path] of [
      [pack.path, pack.source],
      [pack.path + ".sig", pack.source + ".sig"],
      [pack.path.replace("installer", "omniwright"), pack.binary],
    ])
      hashes[name] = createHash("sha256")
        .update(readFileSync(path))
        .digest("hex");
  }
  return hashes;
}

export function verifyWindowsTrust(directory, env, packages) {
  const pin = env.OMNIWRIGHT_CERT_THUMBPRINT;
  const publisher = env.OMNIWRIGHT_PUBLISHER_SUBJECT;
  const key = env.OMNIWRIGHT_UPDATER_PUBLIC_KEY_FILE;
  if (!/^[a-f0-9]{40}$/i.test(pin ?? "") || !publisher?.trim() || !key)
    throw Error(
      "Windows release blocked until publisher and updater trust are configured",
    );
  const options = {
    windowsHide: true,
    timeout: 90000,
    stdio: "pipe",
    env: Object.fromEntries(
      Object.entries(env).filter(([name]) =>
        /^(SystemRoot|windir|TEMP|TMP|ProgramFiles\(x86\)|USERPROFILE|LOCALAPPDATA|OMNIWRIGHT_CERT_THUMBPRINT|OMNIWRIGHT_PUBLISHER_SUBJECT)$/i.test(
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
          "-File",
          join(import.meta.dirname, "verify-publisher.ps1"),
          "-Candidate",
          path,
        ],
        options,
      );
    execFileSync(verifier, [key, installer, installer + ".sig"], options);
  }
  return {
    publisher,
    thumbprint: pin.toUpperCase(),
    authenticode: "valid",
    timestamp: "verified",
    updater: "verified",
  };
}
