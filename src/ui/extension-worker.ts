import { execute } from "../../sdk/runtime.mjs";
self.onmessage = async ({ data }) => {
  try {
    const result = await execute(
      data.pack,
      data.command,
      data.text,
      data.hardware,
      data.state,
      data.approved,
    );
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
