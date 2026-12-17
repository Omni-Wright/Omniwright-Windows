import { inspect, digest } from "./runtime.mjs";

// Shared with the CLI. Never load publisher keys from a package or receipt.
const encoder = new TextEncoder();
const domain = encoder.encode("Omniwright SDK 1 package\0");
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function details(bytes, der) {
  if (bytes.length > 1500000) throw Error("Package exceeds 1.5 MB");
  const pack = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  await inspect(pack);
  return {
    schema: 1,
    id: pack.manifest.id,
    version: pack.manifest.version,
    bytes: bytes.length,
    sha256: await digest(bytes),
    keyId: await digest(der),
  };
}
export function message(bytes) {
  const value = new Uint8Array(domain.length + bytes.length);
  value.set(domain);
  value.set(bytes, domain.length);
  return value;
}
export async function verifyRelease(bytes, receipt, policy) {
  if (
    policy?.schema !== 1 ||
    !Array.isArray(policy.revoked) ||
    !policy.revoked.every(
      (k) => typeof k === "string" && /^[a-f0-9]{64}$/.test(k),
    ) ||
    (policy.withdrawn !== undefined &&
      (!Array.isArray(policy.withdrawn) ||
        !policy.withdrawn.every(
          (k) => typeof k === "string" && /^[a-f0-9]{64}$/.test(k),
        ))) ||
    !Array.isArray(policy.keys)
  )
    throw Error("Invalid publisher policy");
  if (!receipt || typeof receipt.keyId !== "string")
    throw Error("Invalid receipt");
  if (
    policy.revoked.includes(receipt.keyId) ||
    policy.withdrawn?.includes(receipt.sha256)
  )
    throw Error("Revoked publisher key or package");
  const entry = policy.keys.find((k) => k.keyId === receipt.keyId);
  if (
    typeof entry?.publicKey !== "string" ||
    !entry.publicKey.startsWith("-----BEGIN PUBLIC KEY-----")
  )
    throw Error("Unknown publisher key");
  const der = decode(
    entry.publicKey
      .replace("-----BEGIN PUBLIC KEY-----", "")
      .replace("-----END PUBLIC KEY-----", "")
      .replace(/\s/g, ""),
  );
  const key = await crypto.subtle.importKey("spki", der, "Ed25519", false, [
    "verify",
  ]);
  const metadata = await details(bytes, der);
  if (entry.publisher !== metadata.id.split(".")[0])
    throw Error("Wrong publisher");
  if (
    Object.keys(receipt).length !== Object.keys(metadata).length + 1 ||
    Object.entries(metadata).some(([k, v]) => receipt[k] !== v)
  )
    throw Error("Release metadata mismatch");
  if (
    typeof receipt.signature !== "string" ||
    !/^[a-zA-Z0-9+/]{86}==$/.test(receipt.signature)
  )
    throw Error("Invalid signature");
  const raw = decode(receipt.signature);
  if (
    btoa(String.fromCharCode(...raw)) !== receipt.signature ||
    !(await crypto.subtle.verify("Ed25519", key, raw, message(bytes)))
  )
    throw Error("Invalid signature");
  return metadata;
}
