// Offline release tooling. The policy is supplied by the verifier, never by the package.
import { createPublicKey, createPrivateKey, sign, verify } from "node:crypto";
import { inspect, digest } from "./runtime.mjs";

const domain = Buffer.from("Omniwright SDK 1 package\0");
async function details(bytes, key) {
  if (bytes.length > 1500000) throw Error("Package exceeds 1.5 MB");
  if (key.asymmetricKeyType !== "ed25519")
    throw Error("Expected an Ed25519 key");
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
    keyId: await digest(key.export({ type: "spki", format: "der" })),
  };
}
export async function prepare(bytes, pem) {
  const key = createPrivateKey(pem);
  const metadata = await details(bytes, createPublicKey(key));
  const signature = sign(null, Buffer.concat([domain, bytes]), key).toString(
    "base64",
  );
  return { ...metadata, signature };
}
export async function verifyRelease(bytes, receipt, policy) {
  if (
    policy?.schema !== 1 ||
    !Array.isArray(policy.revoked) ||
    !policy.revoked.every(
      (k) => typeof k === "string" && /^[a-f0-9]{64}$/.test(k),
    ) ||
    !Array.isArray(policy.keys)
  )
    throw Error("Invalid publisher policy");
  if (policy.revoked.includes(receipt.keyId))
    throw Error("Revoked publisher key");
  const entry = policy.keys.find((k) => k.keyId === receipt.keyId);
  if (
    typeof entry?.publicKey !== "string" ||
    !entry.publicKey.startsWith("-----BEGIN PUBLIC KEY-----")
  )
    throw Error("Unknown publisher key");
  const key = createPublicKey(entry.publicKey);
  const metadata = await details(bytes, key);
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
  const raw = Buffer.from(receipt.signature, "base64");
  if (
    raw.toString("base64") !== receipt.signature ||
    !verify(null, Buffer.concat([domain, bytes]), key, raw)
  )
    throw Error("Invalid signature");
  return metadata;
}
