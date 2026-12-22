// Compares effects, effects over music and the music / effects switches of the original (Copperline, tools/audio/capture.py targets
// sfx, mixN, toggleN, effectsN with --wav) with the remake's real createMusic + createSfx. Optional: skipped without a capture.
//
//   npm run build
//   UTOPIA_AUDIO_MIX_DIR=captures/audio/streams-mix node test/audio-mix-compare.mjs
//
// Two checks per stream:
//   starts  every effect the original's starter put on a channel (frame, channel, sample, length, period, volume) against what
//           SfxScheduler does for the same requests: exact
//   sound   the calls are replayed at their original times into createMusic/createSfx on a simulated AudioContext; the result is
//           compared, per Paula channel, with Copperline's stem of the channel, in 100 ms windows. A window may slide by one video
//           frame: a switch-on continues the remake's own tick phase, not the original's blank grid.
// Only scalars are printed. Exit 1 on a difference. See notes/formats/audio-verification.md.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env.UTOPIA_AUDIO_MIX_DIR;
if (!env) {
  console.log("audio mix comparison skipped: UTOPIA_AUDIO_MIX_DIR is not set (local Copperline capture, optional; tools/audio/capture.py)");
  process.exit(0);
}
const disk1Path = path.join(process.env.UTOPIA_GAME_DIR ?? path.join(root, "original", "utopia-whdload"), "Disk.1");
if (!fs.existsSync(env) || !fs.existsSync(disk1Path)) {
  console.log("FAIL capture directory or Disk.1 not found");
  process.exit(1);
}
const disk1 = new Uint8Array(fs.readFileSync(disk1Path));

const RATE = 44100;
const BLOCK = 64; // small blocks, so that the replayed calls land within 1.5 ms of their time
const NEAR = 0.75; // gain of a voice on its own side with the stereo separation Music uses (0.5)

// ---- simulated AudioContext: ScriptProcessor and buffer sources summed into one stereo output -------------------------------
// Its clock counts the original's video frames as 1/50 s (the effect model's unit), so both sides share one frame grid.
const { ModPlayer, PAL_CLOCK, TICK_RATE } = await import("../dist/audio/modplayer.js");
const TIME_SCALE = TICK_RATE / 50;
class FakeContext {
  sampleRate = RATE;
  state = "running";
  destination = {};
  frame = 0;
  processors = [];
  sources = [];
  get currentTime() {
    return (this.frame / RATE) * TIME_SCALE;
  }
  param() {
    return { value: 1, setValueAtTime(v) { this.value = v; }, cancelScheduledValues() {}, linearRampToValueAtTime() {} };
  }
  createGain() {
    return { gain: this.param(), connect() {}, disconnect() {} };
  }
  createIIRFilter() {
    return this.createGain();
  }
  createScriptProcessor() {
    const p = { ...this.createGain(), onaudioprocess: null };
    this.processors.push(p);
    return p;
  }
  createBuffer(_n, length) {
    const data = [new Float32Array(length), new Float32Array(length)];
    return { length, data, copyToChannel: (from, c) => data[c].set(from) };
  }
  createBufferSource() {
    const s = { buffer: null, from: -1, stopped: false, onended: null, connect() {}, disconnect() {} };
    s.start = (when) => {
      s.from = Math.round((when / TIME_SCALE) * RATE);
      s.channel = channelOfStart(Math.round(when * 50));
      this.sources.push(s);
    };
    s.stop = () => (s.stopped = true);
    return s;
  }
  resume() {
    return Promise.resolve();
  }
  /** Render one block; module voices go into `stems` through the ModPlayer.mix wrapper below, effects are added here. */
  block(out, at) {
    stems = out;
    stemAt = at;
    const scratch = { getChannelData: () => new Float32Array(BLOCK) };
    for (const p of this.processors) p.onaudioprocess?.({ playbackTime: this.currentTime, outputBuffer: scratch });
    for (const s of this.sources) {
      if (s.stopped) continue;
      const side = s.channel === 0 || s.channel === 3 ? 0 : 1;
      for (let i = 0; i < BLOCK; i++) {
        const k = this.frame + i - s.from;
        if (k >= 0 && k < s.buffer.length) out[s.channel][at + i] += s.buffer.data[side][k] / NEAR;
      }
    }
    this.sources = this.sources.filter((s) => !s.stopped && s.from + s.buffer.length > this.frame + BLOCK);
    this.frame += BLOCK;
  }
}
/** Where the module's voices are written, one buffer per Paula channel. */
let stems = null;
let stemAt = 0;
/** Effect start frame (absolute 1/50 s) -> channel, from the scheduler model; at most one effect starts per frame. */
let channelOfStart = () => 0;
const mix = ModPlayer.prototype.mix;
if (typeof mix !== "function") throw new Error("ModPlayer internals changed: update the per-channel rendering in this test");
ModPlayer.prototype.mix = function (_left, _right, at, n) {
  const channels = this.channels;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let ch = 0; ch < 4; ch++) {
    this.channels = channels.map((c, k) => (k === ch ? c : { playing: false }));
    mix.call(this, l, r, 0, n);
    const own = ch === 0 || ch === 3 ? l : r;
    for (let i = 0; i < n; i++) stems[ch][stemAt + at + i] += own[i] / NEAR;
  }
  this.channels = channels;
};
globalThis.AudioContext = FakeContext;

const { createMusic } = await import("../dist/audio/music.js");
const { sharedAudioContext } = await import("../dist/audio/webaudio.js");
const { createSfx, effectChannelsFor, parseSfxBank, renderEffect, SfxScheduler } = await import("../dist/audio/sfx.js");
const bank = parseSfxBank(disk1);
const CCK_PER_FRAME = 313 * 227;

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failures++;
}

/** Left channel of a 32-bit float stereo WAV, the part from `fromSeconds`, resampled to RATE by area averaging. */
function readStem(file, fromSeconds, seconds) {
  const b = fs.readFileSync(file);
  let at = 12;
  let rate = 0;
  let stride = 0;
  while (b.toString("latin1", at, at + 4) !== "data") {
    if (b.toString("latin1", at, at + 4) === "fmt ") {
      rate = b.readUInt32LE(at + 12);
      stride = b.readUInt16LE(at + 20);
    }
    const size = b.readUInt32LE(at + 4);
    at += 8 + size + (size & 1);
  }
  at += 8;
  const have = Math.floor((b.length - at) / stride);
  const out = new Float32Array(Math.floor(seconds * RATE));
  const sample = (i) => (i >= 0 && i < have ? b.readFloatLE(at + i * stride) : 0);
  for (let i = 0; i < out.length; i++) {
    if (rate === RATE) out[i] = sample(Math.round(fromSeconds * rate) + i);
    else {
      const p = (fromSeconds + i / RATE) * rate;
      const k = Math.floor(p);
      out[i] = sample(k) + (sample(k + 1) - sample(k)) * (p - k);
    }
  }
  return out;
}

const deviation = (x, from, n) => {
  let s = 0;
  let q = 0;
  for (let i = from; i < from + n; i++) {
    s += x[i];
    q += x[i] * x[i];
  }
  return Math.sqrt(Math.max(0, q / n - (s / n) ** 2));
};

function correlation(a, b, from, lag, n) {
  if (from + lag < 0 || from + lag + n > a.length) return -1;
  let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
  for (let i = from; i < from + n; i++) {
    const x = a[i + lag];
    const y = b[i];
    sa += x; sb += y; aa += x * x; bb += y * y; ab += x * y;
  }
  const d = (aa - (sa * sa) / n) * (bb - (sb * sb) / n);
  return d > 1e-14 ? (ab - (sa * sb) / n) / Math.sqrt(d) : 0;
}

function compare(name, dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  check(`${name}: capture has no dropped events`, meta.dropped_events === 0 && meta.dropped_notifications === 0);
  const writes = fs.readFileSync(path.join(dir, "writes.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const calls = meta.calls;
  const isPeriod = (w) => w[3] >= 0xa0 && w[3] < 0xe0 && (w[3] & 15) === 6;
  // a track load ends with the first player tick after it
  const loads = calls.filter((c) => c.op === "load").map((c) => ({ from: c.cck, tick: writes.find((w) => w[0] > c.cck && isPeriod(w)) }));
  const first = loads.length ? loads[0].tick : writes[0];
  // origin of the shared grid: the vertical blank (line 0) of the first tick (or write) is frame 100
  const originCck = first[0] - first[2] * 227;
  const frameAt = (cck) => 100 + (cck - originCck) / CCK_PER_FRAME;

  // ---- effect starts -----------------------------------------------------------------------------------------------------
  const effectAddress = new Set(bank.effects.map((e) => e.address));
  const regs = [{}, {}, {}, {}];
  const starts = [];
  /** Per start: the module had period 0 on the channel (never used so far). Paula then takes 18 ms per sample, does not notice the
   * short DMA gap and starts the effect only after the rest of the previous buffer. Known, not reproduced (audio-verification.md). */
  const zeroPeriod = [];
  for (const [cck, , , offset, size, value] of writes) {
    if (offset < 0xa0 || offset >= 0xe0) continue;
    const ch = (offset - 0xa0) >> 4;
    const at = offset & 15;
    if (at === 4) regs[ch].len = value;
    if (at === 6) {
      regs[ch].before = regs[ch].per; // what the module had left there
      regs[ch].per = size === 4 ? value >>> 16 : value;
    }
    if (at === 8) regs[ch].vol = value;
    if (at !== 0 || size !== 4 || !effectAddress.has(value)) continue;
    zeroPeriod.push(regs[ch].before === 0);
    starts.push(`${Math.floor(frameAt(cck))} ch${ch} ${value.toString(16)}/${regs[ch].len}w per ${regs[ch].per} vol ${regs[ch].vol}`);
  }
  const model = new SfxScheduler(bank);
  model.advanceTo(0);
  let active = false;
  const pair = () => effectChannelsFor({ current: meta.tableTrack, active });
  for (const c of calls) {
    const f = Math.floor(frameAt(c.cck));
    if (c.op === "sfx") model.request(c.args[0], f, pair(), c.args[1]);
    if (c.op === "music") model.musicChanged(f, ((active = !active), pair()), !active);
    if (c.op === "effects") model.setEnabled(f, !model.enabled);
    if (c.op === "load") model.musicChanged(f, ((active = true), pair()), true);
  }
  model.advanceTo(Math.floor(frameAt(calls.at(-1).cck)) + 200);
  const ownStarts = model.take().filter((e) => e.type === "start");
  const own = ownStarts.map(({ frame, voice: v }) => {
    const e = bank.effects[v.effectId];
    return `${frame} ch${v.channel} ${e.address.toString(16)}/${e.lengthWords}w per ${e.period} vol ${v.volume}`;
  });
  const wrong = starts.findIndex((s, i) => s !== own[i]);
  check(`${name}: effect starts (frame, channel, sample, length, period, volume)`, starts.length > 0 && starts.length === own.length && wrong < 0, `${starts.length} starts of ${calls.filter((c) => c.op === "sfx").length} requests${wrong >= 0 ? `; first difference: original ${starts[wrong]}, remake ${own[wrong]}` : ""}`);

  // ---- sound -------------------------------------------------------------------------------------------------------------
  if (!fs.existsSync(path.join(dir, "paula-0.wav"))) {
    console.log(`info ${name}: no stems, sound not compared`);
    return;
  }
  const music = createMusic(disk1);
  const sfx = createSfx(disk1, undefined, { music });
  const context = sharedAudioContext();
  const events = [];
  for (const c of calls) {
    if (c.op === "sfx") events.push([frameAt(c.cck), () => sfx.play(...c.args)]);
    if (c.op === "music") events.push([frameAt(c.cck), () => music.setActive(!music.active)]);
    if (c.op === "effects") events.push([frameAt(c.cck), () => sfx.setEnabled(!sfx.enabled)]);
  }
  for (const l of loads) {
    events.push([frameAt(l.from), () => music.setActive(false)]); // the original is silent while it unpacks; the remake is not
    events.push([frameAt(l.tick[0]), () => music.play(meta.tableTrack, true)]);
  }
  events.sort((a, b) => a[0] - b[0]);
  music.setVolume(1); // creates the graph, and with it the block clock, also when no track is played
  const startFrame = context.frame; // the grid restarts on a whole effect frame for every stream
  const align = Math.ceil((startFrame / RATE) * TICK_RATE);
  context.frame = Math.round((align / TICK_RATE) * RATE);
  const base = context.frame;
  const total = Math.floor((frameAt(calls[0].cck + meta.seconds * PAL_CLOCK) / TICK_RATE) * RATE / BLOCK) * BLOCK;
  const byFrame = new Map(ownStarts.map((e) => [e.frame, e.voice.channel]));
  channelOfStart = (frame) => byFrame.get(frame - align) ?? 0;
  const step = (BLOCK / RATE) * TICK_RATE;
  const remakeStems = [0, 1, 2, 3].map(() => new Float32Array(total));
  for (let at = 0; at < total; at += BLOCK) {
    const f = ((context.frame - base) / RATE) * TICK_RATE;
    // a call lands on the block nearest before it, but never in the video frame before its own
    while (events.length && (events[0][0] <= f || (events[0][0] < f + step && Math.floor(events[0][0]) <= Math.floor(f)))) events.shift()[1]();
    context.block(remakeStems, at);
  }
  sfx.dispose();
  music.dispose();
  // sample 0 of the render is frame 0 of the grid
  const from = originCck / PAL_CLOCK - meta.wavStartSeconds - 100 / TICK_RATE;
  const n = RATE / 10;
  const second = (frame) => ((frame - frameAt(calls[0].cck)) / TICK_RATE).toFixed(1); // time in the script
  const originals = [0, 1, 2, 3].map((ch) => readStem(path.join(dir, `paula-${ch}.wav`), from, total / RATE));

  // onset: how far after the remake's start the effect is found in the original's stem
  const onsets = ownStarts.map(({ frame, voice }, i) => {
    const e = bank.effects[voice.effectId];
    if (e.data.length < 100 || voice.status === "cut") return null;
    const w = Math.round((frame / TICK_RATE) * RATE);
    const { left } = renderEffect(e, { sampleRate: RATE, channel: 0 });
    const reference = new Float32Array(w + RATE);
    reference.set(left.subarray(0, RATE / 2), w);
    let best = { r: 0, lag: 0 };
    for (let lag = -200; lag < RATE * 0.35; lag += 2) {
      const r = correlation(originals[voice.channel], reference, w + 1000, lag, 6000);
      if (r > best.r) best = { r, lag };
    }
    return { at: second(frame), id: voice.effectId, ch: voice.channel, ms: (best.lag / RATE) * 1000, r: best.r, zero: zeroPeriod[i] };
  }).filter(Boolean);
  console.log(`info ${name}: onset of each sampled effect against its start frame: ${onsets.map((o) => `${o.at} s effect ${o.id} ch${o.ch} +${o.ms.toFixed(0)} ms (r ${o.r.toFixed(2)}${o.zero ? ", period was 0" : ""})`).join(", ")}`);

  check(`${name}: onset within 5 ms wherever the module had used the channel`, onsets.every((o) => o.zero || o.ms < 5));
  const delayed = ownStarts.filter((_, i) => zeroPeriod[i]).map(({ voice: v }) => ({ ch: v.channel, from: v.startFrame - 6, to: v.endFrame + 25 }));

  for (let ch = 0; ch < 4; ch++) {
    const original = originals[ch];
    const remake = remakeStems[ch];
    const rows = [];
    const ratios = [];
    let last = 0;
    let skipped = 0;
    const slide = Math.round(RATE / TICK_RATE);
    for (let w = Math.ceil(((100 / TICK_RATE) * RATE) / n) * n; w + n * 2 < total; w += n) {
      let lo = deviation(original, w, n);
      const lr = deviation(remake, w, n);
      if (Math.max(lo, lr) <= 0.003) continue;
      const at50 = (w / RATE) * TICK_RATE;
      if (delayed.some((d) => d.ch === ch && at50 >= d.from && at50 <= d.to)) {
        skipped++;
        continue;
      }
      if (lo > 0.003 && lr > 0.003) ratios.push(lo / lr);
      let best = -1;
      let at = last;
      for (let k = 0; k <= 2 * slide && best < 0.99; k++) {
        const lag = last + (k & 1 ? (k + 1) >> 1 : -(k >> 1));
        if (Math.abs(lag) > slide) continue;
        const r = correlation(original, remake, w, lag, n);
        if (r > best) [best, at] = [r, lag];
      }
      if (best > 0.8) {
        last = at;
        lo = deviation(original, w + at, n);
      }
      rows.push({ t: (w / RATE) * TICK_RATE, best, lo, lr });
    }
    if (!rows.length) {
      console.log(`info ${name}: channel ${ch} silent in both`);
      continue;
    }
    ratios.sort((x, y) => x - y);
    const gain = ratios[ratios.length >> 1] ?? 1;
    // a window counts as different when the shape differs or one side is much louder than the other
    const bad = rows.filter((r) => r.best < 0.6 || Math.abs(Math.log((r.lo + 0.005) / (r.lr * gain + 0.005))) > Math.log(1.5));
    const sorted = rows.map((r) => r.best).sort((x, y) => x - y);
    check(
      `${name}: sound of channel ${ch}`,
      // single windows at a cut or a note edge: a stem steps between the held levels of an idle channel, and the tick phase may differ
      bad.length <= Math.max(5, rows.length * 0.03),
      `${rows.length} windows of 100 ms${skipped ? ` (${skipped} left out: effect on a channel with period 0)` : ""}, correlation median ${sorted[sorted.length >> 1].toFixed(3)}, 5th percentile ${sorted[Math.floor(sorted.length * 0.05)].toFixed(3)}, level original/remake ${gain.toFixed(3)}, ${bad.length} different${bad.length ? ": " + bad.slice(0, 14).map((r) => `${second(r.t)} s (r ${r.best.toFixed(2)}, ${r.lo.toFixed(3)}/${(r.lr * gain).toFixed(3)})`).join(", ") : ""}`,
    );
  }
}

const only = process.argv.slice(2);
const names = fs.readdirSync(env).filter((d) => /^(sfx|mix\d|toggle\d|effects\d)$/.test(d) && fs.existsSync(path.join(env, d, "meta.json")) && (!only.length || only.includes(d)));
if (!names.length) {
  console.log("FAIL no sfx/mixN/toggleN/effectsN stream in the capture directory");
  process.exit(1);
}
for (const name of names) compare(name, path.join(env, name));
console.log(failures ? `${failures} audio mix check(s) differ from the original (${names.length} streams)` : `audio mix comparison passed (${names.length} streams)`);
process.exit(failures ? 1 : 0);
