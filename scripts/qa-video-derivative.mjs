import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { cues, signal } from "../../Omniwright-Video/scripts/verify-timed-media.mjs";

const hash = (data) => createHash("sha256").update(data).digest("hex");

function decodeLinux(path) {
  const probe = JSON.parse(execFileSync("ffprobe", [
    "-v", "error", "-count_frames", "-show_streams", "-of", "json", path,
  ]));
  const [video, audio] = probe.streams;
  assert.equal(video.codec_name, "h264");
  assert.equal(video.nb_read_frames, "450");
  assert.equal(video.avg_frame_rate, "30/1");
  assert.equal(audio.codec_name, "aac");
  const decode = (options) => execFileSync("ffmpeg",
    ["-v", "error", "-threads", "1", "-filter_threads", "1", "-i", path,
      ...options, "-threads", "1", "pipe:1"],
    { maxBuffer: 4 * 1024 * 1024 });
  const pcm = decode(["-vn", "-ac", "1", "-ar", "48000", "-f", "f32le"]);
  const rms = (second) => {
    let total = 0;
    for (let index = 9600; index < 38400; index++)
      total += pcm.readFloatLE((second * 48000 + index) * 4) ** 2;
    return Math.sqrt(total / 28800);
  };
  const frame = (second) => decode([
    "-an", "-ss", String(second), "-frames:v", "1", "-vf", "scale=80:45",
    "-pix_fmt", "rgba", "-f", "rawvideo",
  ]);
  const first = frame(5.5), second = frame(6.5), last = frame(7.5);
  const distance = (a, b) => {
    assert.equal(a.length, 80 * 45 * 4);
    assert.equal(b.length, a.length);
    return a.reduce((sum, value, index) => sum + Math.abs(value - b[index]), 0) / a.length;
  };
  return {
    width: video.width, height: video.height, duration: Number(video.duration),
    speech: [rms(2), rms(9)], silence: [rms(1), rms(5), rms(12)],
    artworkFrameDifference: distance(first, second), controlFrameDifference: distance(first, last),
  };
}

export async function approveReplacement({ page, invoke, label, restart, stage }) {
  const first = readFileSync("artifacts/video-browser/timed.mp4");
  const replacement = readFileSync("artifacts/video-browser-speech/timed.mp4");
  const fixture = (name, buffer) => ({ name, buffer, mimeType: "video/mp4" });
  const replacementName = "replacement.mp4";
  const title = () => page().getByLabel("What story should this video tell?", { exact: true });
  const picker = () => page().getByLabel("Approved video clips", { exact: true });
  const select = async (files) => {
    if (!page().reloadFixture) return picker().setInputFiles(files);
    const selections = [files].flat().map(({ name, buffer, mimeType }) => ({
      name, data: buffer.toString("base64"), mimeType,
    }));
    await page().evaluate((files) => {
      const input = document.querySelector('input[accept*=".mp4"]');
      const transfer = new DataTransfer();
      for (const { name, data, mimeType } of files) {
        const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type: mimeType }));
      }
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, selections);
  };
  const enabled = () => page().evaluate(() => [...document.querySelectorAll("button")]
    .some((button) => button.textContent.trim() === "Prepare video plan" && !button.disabled));
  const draft = async () => JSON.parse(await invoke("chat_draft_read", { key: "new/design/video" }) || "{}");
  const projectIds = async () => (await invoke("list_design_projects")).map(({ id }) => id).sort();
  stage("restore draft without its approved video clips");
  const before = await projectIds();
  await title().fill(label);
  await select([
    fixture("opening.mp4", first),
    fixture("second.mp4", first),
  ]);
  await expect.poll(async () => (await draft()).clipCount).toBe(2);
  assert.doesNotMatch(JSON.stringify(await draft()), /opening\.mp4|second\.mp4/);
  await restart();
  await page().evaluate(() => { location.hash = "#/video"; });
  await expect.poll(() => page().evaluate(() => document.body.innerText.includes("2 clips are missing")),
    { timeout: 20000 }).toBe(true);
  assert.equal(await title().inputValue(), label);
  assert.equal(await enabled(), false);
  assert.deepEqual(await projectIds(), before);
  await select({
    name: "invalid.txt", mimeType: "text/plain", buffer: Buffer.from("invalid"),
  });
  await expect.poll(() => page().evaluate(() =>
    document.body.innerText.includes("Choose a valid replacement"))).toBe(true);
  assert.equal(await enabled(), false);
  assert.deepEqual(await projectIds(), before);
  stage("approve replacement source clip");
  await select(fixture(replacementName, replacement));
  assert(await enabled());
  assert.notEqual(hash(first), hash(replacement));
  return { name: replacementName, digest: hash(replacement), missing: 2 };
}

export async function checkVideoDerivative({ page, invoke, label, run, replacement, artwork, stage, metrics }) {
  const selector = '.design-studio-surface[data-project-ready] iframe[title="Video editor"]';
  const editor = page.locator(selector);
  await editor.waitFor({ timeout: 60000 });
  const evaluate = (fn, value) => page.reloadFixture
    ? page.evaluate(
      Function("arg", "return (" + fn.toString() + ")(document.querySelector(" +
        JSON.stringify(selector) + "), arg)"), value,
    )
    : editor.evaluate(fn, value);
  const edit = (command, params) => evaluate(
    (frame, args) => frame.contentWindow.filmcraft.execute(args.command, args.params),
    { command, params },
  );
  const project = (await invoke("list_design_projects"))
    .find((row) => row.name === label && row.kind === "video");
  assert(project);
  stage("build native timed video");
  await edit("sequence.settings", { fps: 30, width: 320, height: 180 });
  const checkSources = async () => {
    stage("verify persisted PNG and replacement clip");
    const source = await evaluate(async (frame) => {
      const editor = frame.contentWindow.filmcraft;
      const paths = editor.files().filter((entry) => entry.kind === "blob" && /\.(mp4|png)$/.test(entry.path))
        .map(({ path }) => path).sort();
      const digests = await Promise.all(paths.map(async (path) =>
        Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await editor.readFile(path))),
          (byte) => byte.toString(16).padStart(2, "0")).join(""),
      ));
      return { paths, digests };
    });
    const png = source.paths.find((path) => path.includes(artwork.digest.slice(0, 16)));
    assert(png);
    assert.deepEqual(source.paths, [png, "/files/" + replacement.name].sort());
    assert.equal(source.digests[source.paths.indexOf(png)], artwork.digest);
    assert.equal(source.digests[source.paths.indexOf("/files/" + replacement.name)], replacement.digest);
    return png.split("/").at(-1);
  };
  const heroName = await checkSources();
  stage("place replacement clip and PNG");
  const { root } = await edit("project.inspect");
  const { item } = root.children.find((entry) => entry.name === replacement.name) ?? {};
  assert(Number.isSafeInteger(item), "The approved replacement must be present in the project bin");
  await edit("timeline.place", { item, track: "V1", frame: 0, audio: false });
  const hero = root.children.find((entry) => entry.name === heroName)?.item;
  assert(Number.isSafeInteger(hero), "The approved artwork must be present in the project bin");
  await edit("timeline.place", {
    item: hero, track: "new", seconds: 6, duration: { seconds: 1 }, audio: false,
  });
  const source = process.platform === "linux"
    ? readFileSync("artifacts/video-browser-speech/timed.wav").toString("base64")
    : signal("speech");
  stage("import timed narration");
  const audio = await evaluate((frame, encoded) => {
    const win = frame.contentWindow;
    const pcm = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    return win.filmcraft.importFiles([new win.File([pcm], "timed.wav", { type: "audio/wav" })]);
  }, source);
  assert.deepEqual(audio.errors, []);
  assert.equal(audio.items.length, 1);
  await edit("timeline.place", { item: audio.items[0], track: "A1", frame: 0, video: false });
  for (const cue of cues) await edit("captions.add", cue);
  stage("save 450-frame timeline");
  assert.equal((await edit("sequence.inspect")).durationFrames, 450);
  await evaluate((frame) => {
    frame.contentDocument.querySelector("canvas").dispatchEvent(new CustomEvent("studio:saveProject"));
  });
  await expect.poll(async () => (await invoke("get_design_project", { id: project.id })).revision,
    { timeout: 20000 }).toBeGreaterThan(project.revision);
  await page.getByRole("button", { name: "Back to Video timelines", exact: true }).click();
  stage("reopen timed timeline");
  // Leaving the studio flushes pending edits before the gallery becomes available.
  const open = page.getByRole("button", { name: "Open " + label, exact: true });
  await open.waitFor({ timeout: 20000 });
  const saved = await invoke("get_design_project", { id: project.id });
  await open.click();
  await editor.waitFor({ timeout: 40000 });
  await checkSources();
  stage("verify reopened timeline and cue revisions");
  assert.equal((await edit("sequence.inspect")).durationFrames, 450);
  const tracks = await edit("captions.list");
  assert.deepEqual(tracks.tracks[0].captions.map((cue) => cue.text), cues.map((cue) => cue.text));
  assert.equal((await invoke("get_design_project", { id: project.id })).revision, saved.revision);

  // Stage only these two disposable outputs inside the fixture.
  await evaluate((frame) => {
    frame.contentDocument.querySelector("canvas").addEventListener("filmcraft:save", (event) => {
      if (/^qa-timed\.(?:mp4|vtt)$/.test(event.detail?.name)) event.stopImmediatePropagation();
    }, true);
  });
  stage("render native timed video");
  const started = performance.now();
  const mediaPath = "/exports/qa-timed.mp4";
  const { job } = await edit("file.exportMedia", {
    format: "h264", width: 320, height: 180, fps: 30, audio: true, path: mediaPath,
  });
  const jobState = async () => (await edit("jobs.list")).find((row) => row.id === job);
  await expect.poll(async () => !!(await jobState())?.finished, { timeout: 120000 }).toBe(true);
  assert.equal((await jobState()).result?.frames, 450);
  const caption = await edit("captions.export", { path: "/exports/qa-timed.vtt", track: "C1" });
  assert.equal(caption.captions, cues.length);
  stage("decode native video export");

  const checked = await evaluate(async (frame, paths) => {
    const win = frame.contentWindow;
    const media = await win.filmcraft.readFile(paths.media);
    const captions = await win.filmcraft.readFile(paths.caption);
    if (paths.externalDecoder) return { size: media.length, caption: Array.from(captions) };
    const context = new OfflineAudioContext(1, 1, 48000);
    const pcm = (await context.decodeAudioData(media.slice().buffer)).getChannelData(0);
    const rms = (second) => {
      const center = pcm.slice((second + 0.2) * 48000, (second + 0.8) * 48000);
      return Math.sqrt(center.reduce((sum, value) => sum + value * value, 0) / center.length);
    };
    const video = document.createElement("video");
    const url = URL.createObjectURL(new Blob([media], { type: "video/mp4" }));
    try {
      await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(Error("Native MP4 did not decode")), 15000);
        video.onloadeddata = () => { clearTimeout(deadline); resolve(); };
        video.onerror = () => { clearTimeout(deadline); reject(Error("Native MP4 is unreadable")); };
        video.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 45;
      const drawing = canvas.getContext("2d", { willReadFrequently: true });
      const sample = async (time) => {
        await new Promise((resolve, reject) => {
          const deadline = setTimeout(() => reject(Error("Native MP4 frame seek timed out")), 10000);
          video.onseeked = () => { clearTimeout(deadline); resolve(); };
          video.currentTime = time;
        });
        drawing.drawImage(video, 0, 0, 80, 45);
        return drawing.getImageData(0, 0, 80, 45).data;
      };
      const first = await sample(5.5);
      const second = await sample(6.5);
      const last = await sample(7.5);
      const distance = (a, b) => a.reduce((sum, value, index) => sum + Math.abs(value - b[index]), 0) / a.length;
      return {
        media: Array.from(media), caption: Array.from(captions),
        width: video.videoWidth, height: video.videoHeight, duration: video.duration,
        speech: [rms(2), rms(9)], silence: [rms(1), rms(5), rms(12)],
        artworkFrameDifference: distance(first, second), controlFrameDifference: distance(first, last),
      };
    } finally {
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    }
  }, { media: mediaPath, caption: caption.path, externalDecoder: process.platform === "linux" });
  const folder = join("artifacts", "video-native-" + run);
  mkdirSync(folder);
  const savePreview = () => {
    const path = join(folder, "preview.mp4");
    writeFileSync(path, Buffer.from(checked.media), { flag: "wx" });
    assert.equal(hash(readFileSync(path)), hash(Buffer.from(checked.media)));
    return path;
  };
  if (process.platform === "linux") {
    // Keep each WebKit driver reply small even for a large encoded file.
    assert(Number.isSafeInteger(checked.size) && checked.size > 0 && checked.size <= 8 * 1024 * 1024);
    const parts = [];
    for (let offset = 0; offset < checked.size; offset += 32768) {
      const part = await evaluate(async (frame, { path, offset }) => {
        const data = await frame.contentWindow.filmcraft.readFile(path);
        return btoa(String.fromCharCode(...data.subarray(offset, offset + 32768)));
      }, { path: mediaPath, offset });
      parts.push(Buffer.from(part, "base64"));
    }
    checked.media = Buffer.concat(parts);
    assert.equal(checked.media.length, checked.size);
    stage("verify saved Linux preview with FFmpeg");
    Object.assign(checked, decodeLinux(savePreview()));
  } else savePreview();
  assert.deepEqual([checked.width, checked.height], [320, 180]);
  assert(Math.abs(checked.duration - 15) <= 1 / 30);
  assert(checked.speech.every((level) => level > 0.035));
  assert(checked.silence.every((level) => level < 0.002));
  assert(checked.artworkFrameDifference > checked.controlFrameDifference + 5);
  assert.notEqual(hash(Buffer.from(checked.media)), replacement.digest);
  const checkCaptions = Buffer.from(checked.caption).toString("utf8").replaceAll("\r", "");
  assert.match(checkCaptions, /^WEBVTT/);
  for (const { seconds, text } of cues) {
    const stamp = (at) => String(at).padStart(2, "0") + "\\.000";
    assert.match(checkCaptions, new RegExp(
      "(?:00:)?00:" + stamp(seconds) + " --> (?:00:)?00:" + stamp(seconds + 1) + "[^\\n]*\\n" + text,
    ));
  }
  assert.equal(checkCaptions.split("-->").length, cues.length + 1);
  writeFileSync(join(folder, "captions.vtt"), Buffer.from(checked.caption), { flag: "wx" });
  metrics.add("verified_export", started);
  return {
    run, project: project.id, revision: saved.revision,
    framesReported: 450, fpsRequested: 30, width: checked.width, height: checked.height,
    duration: checked.duration, cueCount: cues.length, sourceDigest: hash(Buffer.from(source, "base64")),
    videoDigest: hash(Buffer.from(checked.media)), captionsDigest: hash(Buffer.from(checked.caption)),
    reopened: true, audioDecoded: true, replacement,
    ...(process.platform === "linux" ? { decoder: "ffmpeg" } : {}),
    artwork: { digest: artwork.digest, framesVerified: true },
  };
}
