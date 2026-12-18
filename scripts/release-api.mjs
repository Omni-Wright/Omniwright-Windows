// Restricted subset of the S3 operations used by fetch-modules and publish-modules.
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const flag = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const op = args[args.indexOf("s3api") + 1];
const key = flag("--key") ?? flag("--prefix");
const token = process.env.OMNI_API_TOKEN;
if (
  !/^[a-f0-9]{64}$/.test(token ?? "") ||
  flag("--bucket") !== "omniwright-modules" ||
  !key ||
  key.includes("..") ||
  !/^[a-zA-Z0-9./_-]+$/.test(key)
)
  throw Error("Invalid scoped R2 request");
const method = {
  "list-objects-v2": "GET",
  "get-object": "GET",
  "head-object": "HEAD",
  "put-object": "PUT",
}[op];
if (!method) throw Error("Unknown R2 operation");
const headers = {
  "user-agent": "Omniwright-Release-Check",
  authorization: "Bearer " + token,
};
let body;
if (method === "PUT") {
  if (flag("--if-none-match") !== "*") throw Error("Immutable writes only");
  headers["x-content-sha256"] = flag("--metadata")?.split("=")[1];
  body = readFileSync(flag("--body"));
}

for (let i = 0; i < 5; i++) {
  let response;
  try {
    response = await fetch("https://omniwright.in/api/v1/uploads/" + key, {
      method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(180000),
    });
    if (response.ok && response.headers.get("x-omni-r2") === "linux-v1") {
      if (op === "get-object")
        writeFileSync(
          args[args.indexOf("--key") + 2],
          new Uint8Array(await response.arrayBuffer()),
        );
      else if (op === "list-objects-v2")
        console.log(JSON.stringify(await response.json()));
      else if (method === "HEAD")
        console.log(
          JSON.stringify({
            ContentLength: Number(response.headers.get("content-length")),
            Metadata: { sha256: response.headers.get("x-content-sha256") },
          }),
        );
      break;
    }
    await response.body?.cancel();
    if (
      i === 4 ||
      (response.headers.has("x-omni-r2") &&
        response.status < 500 &&
        response.status !== 429)
    ) {
      console.error(
        "Scoped R2 request failed (" +
          response.status +
          ") source=" +
          (response.headers.get("x-omni-r2") ?? "upstream"),
      );
      process.exitCode = 1;
      break;
    }
  } catch (e) {
    if (i === 4 || !(e instanceof TypeError || e.name === "TimeoutError"))
      throw e;
  }
  await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** i));
}
