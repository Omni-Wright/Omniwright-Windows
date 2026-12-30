// Test-only local publisher for the disposable debug profile. The key stays
// in this process. Only the public policy is passed to the QA compiler.
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { details, message } from "../sdk/trust.mjs";

const [kits, destination] = process.argv.slice(2);
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const der = publicKey.export({ type: "spki", format: "der" });
const keyId = createHash("sha256").update(der).digest("hex");
mkdirSync(destination);
for (const lang of ["Java", "Python", "Rust", "TypeScript"]) {
  const id = "example." + lang.toLowerCase();
  const source = readFileSync(join(kits, lang, "build", id + "-0.1.0.owplugin"));
  const metadata = await details(source, der);
  if (metadata.id !== id || metadata.keyId !== keyId) throw Error("Unexpected example identity");
  writeFileSync(join(destination, id + ".json"), JSON.stringify({
    ...metadata, signature: sign(null, message(source), privateKey).toString("base64"),
  }), { flag: "wx" });
}
const policy = {
  schema: 1, revoked: [], withdrawn: [],
  keys: [{ publisher: "example", keyId, publicKey: publicKey.export({type:"spki",format:"pem"}) }],
};
writeFileSync(join(destination, "policy.json"), JSON.stringify(policy), { flag: "wx" });

