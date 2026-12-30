import { writeFileSync } from "node:fs";

const phases = new Set([
  "launch_to_guest_chat", "password_sign_in", "browser_return", "email_code_return",
  "model_first_text", "editor_ready", "editor_save", "verified_export", "isolated_restore",
  "offline_owner_recovery",
]);
export function qaMetrics(run, version) {
  const samples = [];
  return {
    add(phase, started, result = "ok") {
      this.addDuration(phase, Math.round(performance.now() - started), result);
    },
    addDuration(phase, durationMs, result = "ok") {
      if (!phases.has(phase) || !["ok", "failed"].includes(result))
        throw Error("Invalid QA measurement");
      if (!Number.isFinite(durationMs) || durationMs < 0)
        throw Error("Invalid QA duration");
      samples.push({ phase, durationMs, result });
    },
    write() {
      writeFileSync("artifacts/qa-timings-" + run + ".json", JSON.stringify({
        version, platform: process.platform, architecture: process.arch,
        environment: "native_debug_fixture", samples,
      }, null, 2) + "\n");
    },
  };
}
