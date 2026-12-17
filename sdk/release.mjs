import { createPublicKey, createPrivateKey, sign } from "node:crypto";
import { details, message } from "./trust.mjs";
export { verifyRelease } from "./trust.mjs";
export async function prepare(bytes, pem) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519")
    throw Error("Expected an Ed25519 key");
  const metadata = await details(
    bytes,
    createPublicKey(key).export({ type: "spki", format: "der" }),
  );
  const signature = sign(null, message(bytes), key).toString("base64");
  return { ...metadata, signature };
}
