#!/usr/bin/env node
// What does the browser really output? Plays every track in headless Chrome through the game's own createMusic / createSfx,
// records the signal that reaches the AudioContext destination and compares it with an offline ModPlayer render of the same track:
// dropouts, pitch, tempo and channel balance are all covered by a sample-by-sample comparison.
//
//   npm run build
//   node tools/audio/browser-output.mjs [seconds per track, default 40] [latencyHint to try instead of the game's own]
//
// Four pages play the four tracks at the same time, each with a main thread that is blocked for 120 ms out of every 250 ms (the
// case that broke the old ScriptProcessor output). A fifth page plays effects without music and over track 3. The recorder is
// an AudioWorklet of its own; it numbers its blocks, so a block missing from the recording is not mistaken for a dropout. What
// happens after the destination (driver, sound card) is not visible here, except through Chrome's own underrun counter
// (AudioContext.playbackStats) where the browser has one.
//
// Needs Chrome or Edge (CHROME_PATH overrides) and the user's own Disk.1. All audio stays in the page; only scalars are printed.
// Exit 1 on a difference. Skips (exit 0) without a browser or game files.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../serve.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const GAME_DIR = process.env.UTOPIA_GAME_DIR ?? path.join(ROOT, "original", "utopia-whdload");
const SECONDS = Number(process.argv[2] ?? 40);
const HINT = process.argv[3] === undefined ? null : Number.isNaN(Number(process.argv[3])) ? process.argv[3] : Number(process.argv[3]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((p) => p && fs.existsSync(p));
if (!browser || !fs.existsSync(path.join(GAME_DIR, "Disk.1"))) {
  console.log("skip: no browser or no Disk.1");
  process.exit(0);
}

// ---- page side ---------------------------------------------------------------------------------------------------------------

/** Runs in the page: taps the destination and offers the recording. */
async function setup(hint) {
  if (hint !== null) {
    const Real = window.AudioContext;
    window.AudioContext = function () { return new Real({ latencyHint: hint }); };
  }
  const code = `registerProcessor("tap", class extends AudioWorkletProcessor {
    constructor() { super(); this.chunks = []; this.n = 0; this.first = 0; }
    process([input]) {
      const l = input[0] ?? new Float32Array(128), r = input[1] ?? l;
      if (!this.chunks.length) this.first = currentFrame;
      this.chunks.push(l.slice(), r.slice());
      if (this.chunks.length >= 128) { this.port.postMessage({ first: this.first, chunks: this.chunks }); this.chunks = []; }
      return true;
    }
  });`;
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const { sharedAudioContext, sharedPaulaInput } = await import("/dist/audio/webaudio.js");
  const ctx = sharedAudioContext();
  await ctx.audioWorklet.addModule(url);
  const tap = new AudioWorkletNode(ctx, "tap", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: "explicit" });
  const messages = [];
  tap.port.onmessage = (e) => messages.push(e.data);
  // everything that goes to the destination also goes to the recorder
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (target, ...rest) {
    if (target === ctx.destination) connect.call(this, tap);
    return connect.call(this, target, ...rest);
  };
  sharedPaulaInput(ctx);
  const disk1 = new Uint8Array(await (await fetch("/local/Disk.1")).arrayBuffer());
  await ctx.resume();
  while (!messages.length) await new Promise((resolve) => setTimeout(resolve, 50)); // the output is running
  window.rig = {
    ctx,
    disk1,
    /** The recording from its first block: { start, l, r, missing }. */
    recording() {
      const start = messages[0].first;
      const last = messages.at(-1);
      const length = last.first + (last.chunks.length / 2) * 128 - start;
      const l = new Float32Array(length);
      const r = new Float32Array(length);
      let have = 0;
      for (const m of messages)
        for (let i = 0; i < m.chunks.length; i += 2) {
          l.set(m.chunks[i], m.first - start + i * 64);
          r.set(m.chunks[i + 1], m.first - start + i * 64);
          have += 128;
        }
      return { start, l, r, missing: length - have };
    },
  };
  return ctx.sampleRate;
}

async function playTrack(track, seconds) {
  const { createMusic } = await import("/dist/audio/music.js");
  const { ModPlayer } = await import("/dist/audio/modplayer.js");
  const { loadSong } = await import("/dist/audio/tracks.js");
  const { ctx, disk1 } = window.rig;
  const rate = ctx.sampleRate;
  const music = createMusic(disk1);
  music.play(track);
  const t0 = performance.now();
  const c0 = ctx.currentTime;
  let blocked = 0;
  while (performance.now() - t0 < seconds * 1000) {
    const until = performance.now() + 120;
    while (performance.now() < until);
    blocked += 120;
    await new Promise((resolve) => setTimeout(resolve, 130));
  }
  const wall = (performance.now() - t0) / 1000;
  const clock = ctx.currentTime - c0;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { l, r, missing } = window.rig.recording();
  music.dispose();
  const player = new ModPlayer(loadSong(disk1, track), { sampleRate: rate, paulaFilter: "none" });
  const n = Math.min(Math.floor((seconds - 1) * rate), l.length - rate); // the audio clock falls behind when the output underruns
  const refL = new Float32Array(n);
  const refR = new Float32Array(n);
  player.render(refL, refR);
  // the first sound comes with row 0, well inside the second that n leaves
  const firstSound = (a, b) => a.findIndex((v, i) => v !== 0 || b[i] !== 0);
  const offset = firstSound(l, r) - firstSound(refL, refR);
  let worst = 0;
  let different = 0;
  let firstBad = -1;
  let eL = 0, eR = 0, oL = 0, oR = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.max(Math.abs(l[offset + i] - refL[i]), Math.abs(r[offset + i] - refR[i]));
    if (!(d < 1e-6)) {
      different++;
      if (firstBad < 0) firstBad = i;
    }
    if (d > worst) worst = d;
    eL += refL[i] ** 2; eR += refR[i] ** 2; oL += l[offset + i] ** 2; oR += r[offset + i] ** 2;
  }
  const stats = ctx.playbackStats ?? ctx.playoutStats ?? null;
  return {
    rate, compared: n, different, worst, firstBad: firstBad / rate, missing, clock, wall, blocked: blocked / 1000 / wall,
    balance: Math.sqrt(oL / oR), expectedBalance: Math.sqrt(eL / eR),
    latency: ctx.baseLatency + (ctx.outputLatency || 0),
    lost: stats?.underrunDuration ?? null,
    underruns: stats?.underrunEvents ?? stats?.fallbackFramesEvents ?? null,
  };
}

async function playEffects() {
  const { createMusic } = await import("/dist/audio/music.js");
  const { createSfx, parseSfxBank, renderEffect } = await import("/dist/audio/sfx.js");
  const { PAL_CLOCK } = await import("/dist/audio/modplayer.js");
  const { ctx, disk1 } = window.rig;
  const rate = ctx.sampleRate;
  const bank = parseSfxBank(disk1);
  const music = createMusic(disk1);
  const sfx = createSfx(disk1, undefined, { music });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const out = [];
  await wait(300);
  const marks = [];
  for (const e of bank.effects) {
    marks.push(ctx.currentTime);
    sfx.play(e.id);
    await wait((e.frames / 50) * 1000 + 150);
  }
  music.play(3);
  await wait(4000);
  // track 3 gives its effects channels 1 and 3: effect 1 goes to channel 1 (right), its rest plays on at the module's period
  marks.push(ctx.currentTime);
  sfx.play(1, 64);
  await wait(2200);
  const rec = window.rig.recording();
  const at = (time) => Math.round(time * rate) - rec.start;
  bank.effects.forEach((e, i) => {
    const { left, right } = renderEffect(e, { sampleRate: rate, channel: 0 });
    const from = at(marks[i]) - 128;
    let start = from;
    while (start < from + rate / 5 && Math.abs(rec.l[start]) < 1e-6) start++;
    let head = 0;
    while (Math.abs(left[head]) < 1e-6) head++;
    start -= head;
    let worst = 0;
    for (let k = 0; k < left.length; k++) worst = Math.max(worst, Math.abs(rec.l[start + k] - left[k]), Math.abs(rec.r[start + k] - right[k]));
    const after = Math.max(...rec.l.subarray(start + left.length, start + left.length + 1000).map(Math.abs));
    out.push({ id: e.id, latency: start / rate + rec.start / rate - marks[i], worst, after });
  });
  // over music: the module's other voices are still there, so the effect is found by correlation and the joint is checked by
  // continuity of the right side's effect share: high level on both sides of the effect's end, no silent run
  const e = bank.effects[1];
  const { right } = renderEffect(e, { sampleRate: rate, channel: 1, volume: 64 });
  let best = { r: 0, k: 0 };
  const from = at(marks.at(-1));
  for (let k = 0; k < rate * 0.06; k++) {
    let ab = 0, aa = 0, bb = 0;
    for (let i = 8000; i < 20000; i += 3) {
      const a = rec.r[from + k + i], b = right[i];
      ab += a * b; aa += a * a; bb += b * b;
    }
    const r = ab / Math.sqrt(aa * bb);
    if (r > best.r) best = { r, k };
  }
  const end = from + best.k + right.length;
  // what is left of the sample, at the effect's period until the next tick, is the same waveform: compare the first 8 ms
  const step = PAL_CLOCK / e.period / rate;
  let quiet = 0;
  let longest = 0;
  for (let i = end - 200; i < end + rate / 50; i++) {
    quiet = rec.r[i] === rec.r[i - 1] && rec.l[i] === rec.l[i - 1] ? quiet + 1 : 0;
    longest = Math.max(longest, quiet);
  }
  sfx.dispose();
  music.dispose();
  return { rate, effects: out, over: { r: best.r, latency: best.k / rate, heldRun: longest, samplePeriod: 1 / step }, missing: rec.missing };
}

// ---- driver ------------------------------------------------------------------------------------------------------------------

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "utopia-audio-profile-"));
const server = createServer(ROOT, { localDir: GAME_DIR });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const child = spawn(browser, [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--autoplay-policy=no-user-gesture-required", "--mute-audio", "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank",
], { stdio: "ignore" });

const deadline = sleep(SECONDS * 1000 + 60_000).then(() => Promise.reject(new Error("timed out")));
deadline.catch(() => {});
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failures++;
};

try {
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 150 && !(fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").includes("\n")); i++) await sleep(100);
  const [port, wsPath] = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  const pending = new Map();
  let id = 0;
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  };
  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  /** Open a page, run setup() and then `fn(...args)` in it. The page is the served index.html (same origin as /dist and /local). */
  const run = async (fn, ...args) => {
    // a window of its own: a hidden tab would throttle the page's timers
    const { targetId } = await send("Target.createTarget", { url: `${origin}/dist/audio/tracks.js`, newWindow: true });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    for (let i = 0; i < 100 && (await evaluate("location.origin + document.readyState")) !== `${origin}complete`; i++) await sleep(50);
    await evaluate(`(${setup})(${JSON.stringify(HINT)})`);
    const result = await evaluate(`(${fn})(...${JSON.stringify(args)})`);
    await send("Target.closeTarget", { targetId });
    return result;
  };
  const [effects, ...tracks] = await Promise.race([deadline, Promise.all([run(playEffects), ...[0, 1, 2, 3].map((t) => run(playTrack, t, SECONDS))])]);
  tracks.forEach((t, i) => {
    check(
      `track ${i}: the browser's output is the offline render, sample by sample`,
      t.compared > t.rate * SECONDS * 0.5 && t.different === 0 && t.missing === 0,
      `${(t.compared / t.rate).toFixed(0)} s at ${t.rate} Hz, ${t.different} of ${t.compared} frames differ by 1e-6 or more${t.different ? ` (first at ${t.firstBad.toFixed(3)} s)` : ""}, largest difference ${t.worst.toExponential(1)}, ${t.missing} frames not recorded`,
    );
    check(`track ${i}: left/right level`, Math.abs(t.balance / t.expectedBalance - 1) < 1e-4, `${t.balance.toFixed(4)}, offline ${t.expectedBalance.toFixed(4)}`);
    check(
      `track ${i}: audio clock against wall clock`,
      Math.abs(t.clock / t.wall - 1) < 0.005,
      `${t.clock.toFixed(3)} s in ${t.wall.toFixed(3)} s, main thread blocked ${(t.blocked * 100).toFixed(0)} % of the time${t.underruns === null ? "" : `, ${t.underruns} output underruns reported (${((t.lost ?? 0) * 1000).toFixed(0)} ms)`}, output latency ${(t.latency * 1000).toFixed(0)} ms`,
    );
  });
  for (const e of effects.effects)
    check(`effect ${e.id} without music: the output is renderEffect, then silence`, e.worst < 1e-6 && e.after === 0, `starts ${(e.latency * 1000).toFixed(0)} ms after the call, largest difference ${e.worst.toExponential(1)}`);
  check(
    "effect 1 over track 3: found in the output, no gap where the module takes the voice back",
    effects.over.r > 0.8 && effects.over.heldRun < 4 * effects.over.samplePeriod + 20,
    `correlation ${effects.over.r.toFixed(3)}, ${(effects.over.latency * 1000).toFixed(0)} ms after the call, longest constant run ${effects.over.heldRun} frames`,
  );
} catch (err) {
  check("run", false, err instanceof Error ? err.message : String(err));
} finally {
  child.kill("SIGKILL");
  if (process.platform === "win32") {
    // Chrome's helper processes: only those started with this run's own profile directory
    const script = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${profile}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    try {
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore", timeout: 20_000 });
    } catch {
      // nothing left
    }
  }
  server.close();
  server.closeAllConnections?.();
  await sleep(300);
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    console.log(`info could not remove the temporary profile ${profile}`);
  }
}
console.log(failures ? `${failures} browser output check(s) FAILED` : "browser output checks passed");
process.exit(failures ? 1 : 0);
