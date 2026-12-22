// Compares what the original Utopia writes to Paula (captured in Copperline by tools/audio/capture.py) with what the remake's
// player and effect scheduler (src/audio) would program, tick by tick. Optional: skipped (exit 0) without a capture.
//
//   npm run build
//   UTOPIA_AUDIO_CAPTURE_DIR=captures/audio/streams node test/audio-register-compare.mjs [boot|track0..3|click ...]
//
// The capture directory holds boot/, track0/ .. track3/ and click/ (any subset), each with writes.jsonl, meta.json and (for
// tunes) module.bin. The game files come from UTOPIA_GAME_DIR or original/utopia-whdload. Only compared scalars are printed
// (periods, volumes, byte offsets inside the module, tick numbers); no game bytes. Exit 1 on any divergence.
// See notes/formats/audio-verification.md.
//
// Model of one tick: the original's player runs once per vertical blank, so all its writes of one frame are one tick.
// Per channel and tick:
//   trigger  the DMA went off -> on: start pointer and length latched at the DMACON set (or "stop": off and not on again)
//   period   AUDxPER after the tick
//   volume   AUDxVOL after the tick
//   loop     AUDxLC / AUDxLEN after the tick (what Paula reloads when the current buffer ends)
// plus the CIA-A low-pass bit. Pointers are compared as byte offsets inside the module.
// If a stream folder also holds Copperline's paula-N.wav stems (capture.py --wav), each channel's sound is compared too;
// those lines are informative ("info") and never fail the run.
// The streams are aligned on the first tick that triggers any channel; the tick of that first note (lead-in) and the tick rate are checked too.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const captureEnv = process.env.UTOPIA_AUDIO_CAPTURE_DIR;
if (!captureEnv) {
  console.log("audio register comparison skipped: UTOPIA_AUDIO_CAPTURE_DIR is not set (local Copperline capture, optional; tools/audio/capture.py)");
  process.exit(0);
}

function fatal(message) {
  console.log(`FAIL ${message}`);
  process.exit(1);
}

const captureDir = path.resolve(captureEnv);
if (!fs.existsSync(captureDir) || !fs.statSync(captureDir).isDirectory()) fatal("UTOPIA_AUDIO_CAPTURE_DIR is not a directory");
const gameDir = process.env.UTOPIA_GAME_DIR ?? path.join(root, "original", "utopia-whdload");
const disk1Path = path.join(gameDir, "Disk.1");
if (!fs.existsSync(disk1Path)) fatal("Disk.1 not found (set UTOPIA_GAME_DIR): the remake side cannot be derived");

const { ModPlayer, TICK_RATE, PAL_CLOCK, PATTERN_BYTES } = await import("../dist/audio/modplayer.js");
const { unpackTrack, loadSong, TRACKS } = await import("../dist/audio/tracks.js");
const { parseSfxBank, SfxScheduler, SFX } = await import("../dist/audio/sfx.js");

const disk1 = new Uint8Array(fs.readFileSync(disk1Path));
const CHANNELS = 4;
const DMACON = 0x096;
const ADKCON = 0x09e;
const PRA = 0x1001; // capture.py's stand-in offset for CIA-A PRA

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failures++;
}

function readStream(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  if (meta.format !== "utopia-paula-writes-1") fatal(`unknown capture format in ${path.basename(dir)}`);
  const writes = fs
    .readFileSync(path.join(dir, "writes.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [cck, frame, vpos, offset, size, value, pc] = JSON.parse(line);
      return { cck, frame, vpos, offset, size, value, pc };
    });
  return { meta, writes };
}

/** Split long writes into the two word writes the custom bus sees. */
function words(writes) {
  const out = [];
  for (const w of writes) {
    if (w.offset === PRA) out.push(w);
    else if (w.size === 4) {
      out.push({ ...w, size: 2, value: Math.floor(w.value / 0x10000) & 0xffff });
      out.push({ ...w, size: 2, offset: w.offset + 2, value: w.value & 0xffff });
    } else if (w.size === 2) out.push(w);
    else out.push({ ...w, odd: true });
  }
  return out;
}

/** Colour clocks of one word (two samples) at period 0, which Paula counts as 65536. */
const ZERO_WORD = 2 * 65536;

/**
 * Replay the register writes into per-frame states. `frames` lists every frame that wrote an audio register, in order.
 * DMA state starts as unknown/off: the capture starts before the player's initialisation (it writes DMACON $F itself).
 */
function replay(writes) {
  const regs = Array.from({ length: CHANNELS }, () => ({ lch: 0, lcl: 0, len: 0, per: 0, vol: 0, dma: false }));
  const frames = [];
  // per channel, in time order: every restart with the length of its DMA gap, and every period 0 (for compareWaves)
  const restarts = regs.map(() => []);
  const zeroPeriods = regs.map(() => []);
  const off = regs.map(() => null);
  let frame = null;
  let ledOn = null;
  const odd = [];
  let adkcon = 0;
  const close = () => {
    if (!frame) return;
    frame.channels = regs.map((r, ch) => {
      const t = frame.pending[ch];
      let trigger = t.trigger;
      if (!trigger && t.cleared && !r.dma) trigger = { stop: true };
      return { trigger, per: r.per, vol: r.vol, lc: r.lch * 0x10000 + r.lcl, len: r.len, dma: r.dma };
    });
    frame.ledOn = ledOn;
    frames.push(frame);
  };
  for (const w of words(writes)) {
    if (!frame || w.frame !== frame.frame) {
      close();
      frame = { frame: w.frame, cck: w.cck, hasPeriod: false, pending: Array.from({ length: CHANNELS }, () => ({ cleared: false, trigger: null })) };
    }
    if (w.odd) {
      odd.push(w);
      continue;
    }
    if (w.offset === PRA) {
      ledOn = (w.value & 2) === 0;
      continue;
    }
    if (w.offset === DMACON) {
      const set = (w.value & 0x8000) !== 0;
      for (let ch = 0; ch < CHANNELS; ch++) {
        if (!(w.value & (1 << ch))) continue;
        const r = regs[ch];
        if (!set) {
          if (r.dma) off[ch] = { cck: w.cck, per: r.per };
          r.dma = false;
          frame.pending[ch].cleared = true;
        } else if (!r.dma) {
          r.dma = true;
          if (!off[ch]) restarts[ch].push({ cck: w.cck, gap: Infinity, word: 0, zero: false });
          else {
            // a word that began at period 0 lasts 2 * 65536 clocks, whatever is written to the period meanwhile
            const zero = zeroPeriods[ch].length > 0 && off[ch].cck - zeroPeriods[ch].at(-1) < ZERO_WORD;
            const gap = w.cck - off[ch].cck;
            const word = zero ? ZERO_WORD : 2 * off[ch].per;
            // a note lost behind a period 0 note leaves that note going
            restarts[ch].push({ cck: w.cck, gap, word, zero: gap < word && (zero || restarts[ch].at(-1)?.zero === true) });
          }
          frame.pending[ch].trigger = { lc: r.lch * 0x10000 + r.lcl, len: r.len };
        }
      }
      continue;
    }
    if (w.offset === ADKCON) {
      adkcon = w.value & 0x8000 ? adkcon | (w.value & 0x7fff) : adkcon & ~w.value;
      continue;
    }
    const ch = (w.offset - 0xa0) >> 4;
    if (ch < 0 || ch >= CHANNELS) continue;
    const r = regs[ch];
    switch ((w.offset - 0xa0) & 15) {
      case 0:
        r.lch = w.value;
        break;
      case 2:
        r.lcl = w.value;
        break;
      case 4:
        r.len = w.value;
        break;
      case 6:
        r.per = w.value;
        if (w.value === 0) zeroPeriods[ch].push(w.cck);
        frame.hasPeriod = true;
        break;
      case 8:
        r.vol = w.value & 0x7f;
        break;
      default:
        odd.push(w);
    }
  }
  close();
  return { frames, odd, adkcon, restarts, zeroPeriods };
}

/** Byte offset of every sample inside the module file. */
function sampleOffsets(song) {
  let at = 1084 + song.patternCount * PATTERN_BYTES;
  return song.samples.map((s) => {
    const here = at;
    at += s.length;
    return here;
  });
}

/** The same per-tick state, derived from the remake's player: what its Paula channels are told to do. */
function remakeTicks(song, count) {
  const player = new ModPlayer(song, { paulaFilter: "none" });
  const offsets = sampleOffsets(song);
  const channels = player.channels; // compiled-class internals, read only
  const triggers = [null, null, null, null];
  const original = Object.getPrototypeOf(player).trigger;
  if (!Array.isArray(channels) || typeof original !== "function") fatal("ModPlayer internals changed: update the extraction in this test");
  player.trigger = function (c, applyOffset) {
    original.call(this, c, applyOffset);
    const ch = channels.indexOf(c);
    triggers[ch] = c.playing ? { off: offsets[c.sample] + Math.floor(c.pos), len: (c.end - Math.floor(c.pos)) >> 1 } : { stop: true };
  };
  const out = [];
  for (let t = 0; t < count; t++) {
    triggers.fill(null);
    player.advanceTicks(1);
    out.push({
      position: player.position,
      row: player.currentRow,
      ledOn: player.filterEnabled,
      channels: channels.map((c, ch) => {
        let loop = { off: null, len: 0 };
        const index = c.data.length ? song.samples.findIndex((s) => s.data === c.data) : -1;
        if (index >= 0) {
          const s = song.samples[index];
          loop =
            s.loopLength > 2
              ? { off: offsets[index] + c.loopStart, len: c.loopLength >> 1 }
              : { off: offsets[index] + s.loopStart, len: s.loopLength >> 1 };
        }
        // AUDxPER is a 16-bit register: vibrato below period 0 on a never used channel is -1 here and 65535 in the original
        return { trigger: triggers[ch], per: c.hwPeriod & 0xffff, vol: c.hwVolume, loop, cmd: c.cmd, param: c.param, note: c.note, sampleNum: c.sampleNum };
      }),
    });
  }
  return out;
}

const anyTrigger = (tick) => tick.channels.some((c) => c.trigger && !c.trigger.stop);

function describe(v) {
  if (v === null) return "none";
  if (typeof v !== "object") return String(v);
  if (v.stop) return "stop";
  return `${v.off === null ? "null" : "+0x" + v.off.toString(16)}/${v.len}w`;
}
const same = (a, b) => describe(a) === describe(b);
const hex = (n) => n.toString(16).toUpperCase();

function checkModule(name, dir, meta) {
  const file = path.join(dir, "module.bin");
  if (meta.moduleBase === undefined || !fs.existsSync(file)) fatal(`${name}: no module in the capture`);
  const ram = new Uint8Array(fs.readFileSync(file));
  const own = unpackTrack(disk1, meta.tableTrack);
  const song = loadSong(disk1, meta.tableTrack);
  const offsets = sampleOffsets(song);
  const leading = new Set(offsets.flatMap((o) => [o, o + 1, o + 2, o + 3]));
  let outside = 0;
  let firstOutside = -1;
  for (let i = 0; i < Math.max(ram.length, own.length); i++) {
    if (ram[i] === own[i] || (leading.has(i) && ram[i] === 0)) continue;
    outside++;
    if (firstOutside < 0) firstOutside = i;
  }
  check(
    `${name}: module in RAM = the unpacked track ${meta.tableTrack} (headers, patterns, sample data; bytes the player cleared at sample starts apart)`,
    ram.length === own.length && outside === 0,
    `size ${ram.length}/${own.length}, ${outside} other differing bytes${firstOutside >= 0 ? ` (first at +0x${firstOutside.toString(16)})` : ""}`,
  );
  // what the two players actually play: the remake's sample data (after its own clearing) against the original's RAM
  const where = new Map();
  let differing = 0;
  song.samples.forEach((s, i) => {
    for (let k = 0; k < s.data.length; k++) {
      if (((s.data[k] + 256) & 255) === ram[offsets[i] + k]) continue;
      differing++;
      where.set(k, (where.get(k) ?? 0) + 1);
    }
  });
  check(
    `${name}: sample data as played`,
    differing === 0,
    differing ? `${differing} bytes differ, at sample-relative offsets ${[...where].map(([k, n]) => `${k} (${n} samples)`).slice(0, 8).join(", ")}` : `${song.samples.filter((s) => s.data.length).length} samples`,
  );
  return song;
}

function compareTune(name, dir) {
  const { meta, writes } = readStream(dir);
  check(`${name}: capture has no dropped events`, meta.dropped_events === 0 && meta.dropped_notifications === 0, `${writes.length} register writes`);
  const song = checkModule(name, dir, meta);
  const base = meta.moduleBase;
  const replayed = replay(writes);
  const { frames, odd, adkcon } = replayed;
  check(`${name}: no byte or data-register writes, no audio modulation (ADKCON)`, odd.length === 0 && (adkcon & 0xff) === 0, `${odd.length} odd writes, ADKCON audio bits 0x${hex(adkcon & 0xff)}`);

  // player ticks: the frames that write a period
  const ticks = frames.filter((f) => f.hasPeriod);
  if (ticks.length < 2) fatal(`${name}: no player ticks in the capture`);
  for (const f of ticks)
    for (const c of f.channels) {
      c.loop = { off: c.lc === 0 ? null : c.lc - base, len: c.len };
      if (c.trigger && !c.trigger.stop) c.trigger = { off: c.trigger.lc - base, len: c.trigger.len };
    }

  // timing
  const gaps = [];
  for (let i = 1; i < ticks.length; i++) if (ticks[i].frame !== ticks[i - 1].frame + 1) gaps.push([i, ticks[i].frame - ticks[i - 1].frame]);
  check(`${name}: one player tick per video frame`, gaps.length === 0, gaps.length ? `${gaps.length} gaps, first at tick ${gaps[0][0]} (${gaps[0][1]} frames)` : `${ticks.length} ticks`);
  const spanFrames = ticks[ticks.length - 1].frame - ticks[0].frame;
  const rate = (PAL_CLOCK * spanFrames) / (ticks[ticks.length - 1].cck - ticks[0].cck);
  // one call per PAL frame: the remake's rate must follow the measured one (tolerance 0.01 %, i.e. 0.03 s in 5 minutes)
  check(`${name}: tick rate`, Math.abs(TICK_RATE - rate) / rate < 1e-4, `original ${rate.toFixed(3)} Hz, remake ${TICK_RATE.toFixed(3)} Hz (${(((TICK_RATE - rate) / rate) * 100).toFixed(3)} % faster)`);

  const origFirst = ticks.findIndex(anyTrigger);
  const remake = remakeTicks(song, ticks.length + 64);
  const again = remakeTicks(song, ticks.length + 64);
  if (JSON.stringify(remake) !== JSON.stringify(again)) fatal(`${name}: the remake extraction is not deterministic`);
  const remakeFirst = remake.findIndex(anyTrigger);
  if (origFirst < 0 || remakeFirst < 0) fatal(`${name}: no note was triggered (original tick ${origFirst}, remake tick ${remakeFirst})`);
  check(`${name}: lead-in (tick of the first note)`, origFirst === remakeFirst, `original tick ${origFirst}, remake tick ${remakeFirst}`);
  const count = Math.min(ticks.length - origFirst, remake.length - remakeFirst);
  const last = remake[remakeFirst + count - 1];
  console.log(`info ${name}: comparing ${count} ticks (${(count / TICK_RATE).toFixed(1)} s), remake reaches song position ${last.position} row ${last.row}`);

  const fields = ["trigger", "period", "volume", "loop"];
  const pick = { trigger: (c) => c.trigger, period: (c) => c.per, volume: (c) => c.vol, loop: (c) => c.loop };
  for (let ch = 0; ch < CHANNELS; ch++) {
    let earliest = null;
    for (const field of fields) {
      let bad = 0;
      let first = null;
      let events = 0;
      const byCommand = new Map();
      const originals = new Map();
      for (let k = 0; k < count; k++) {
        const o = ticks[origFirst + k].channels[ch];
        const r = remake[remakeFirst + k];
        const a = pick[field](o);
        const b = pick[field](r.channels[ch]);
        if (field === "trigger" && (a || b)) events++;
        if (same(a, b)) continue;
        bad++;
        const key = `effect ${hex(r.channels[ch].cmd)}${r.channels[ch].cmd === 0xe ? hex(r.channels[ch].param >> 4) : ""}${r.channels[ch].cmd === 0 && r.channels[ch].param === 0 ? " (none)" : ""}`;
        byCommand.set(key, (byCommand.get(key) ?? 0) + 1);
        originals.set(describe(a), (originals.get(describe(a)) ?? 0) + 1);
        first ??= { k, a, b, r };
      }
      const label = `${name}: channel ${ch} ${field}`;
      const total = field === "trigger" ? `${events} trigger ticks` : `${count} ticks`;
      if (!first) check(label, true, total);
      else {
        const c = first.r.channels[ch];
        const commands = [...byCommand].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([key, n]) => `${key}: ${n}`).join(", ");
        check(
          label,
          false,
          `${bad} of ${total} differ; first at tick ${first.k} (song pos ${first.r.position}, row ${first.r.row === 0 ? 63 : first.r.row - 1}, cell sample ${c.sampleNum} note ${c.note} effect ${hex(c.cmd)}${hex(c.param).padStart(2, "0")}): original ${describe(first.a)}, remake ${describe(first.b)}; by remake effect: ${commands}; original values there: ${[...originals].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([v, n]) => `${v} x${n}`).join(", ")}`,
        );
        if (!earliest || first.k < earliest.k) earliest = { k: first.k, field };
      }
    }
    console.log(`info ${name}: channel ${ch} ${earliest ? `first divergence at tick ${earliest.k} in ${earliest.field}` : "identical over the compared ticks"}`);
  }

  // low-pass filter bit, once the original has written it
  let bad = 0;
  let first = -1;
  for (let k = 0; k < count; k++) {
    const o = ticks[origFirst + k].ledOn;
    if (o === null || o === remake[remakeFirst + k].ledOn) continue;
    bad++;
    if (first < 0) first = k;
  }
  const engaged = ticks.slice(origFirst, origFirst + count).filter((t) => t.ledOn === true).length;
  check(`${name}: low-pass filter bit`, bad === 0, bad ? `${bad} of ${count} ticks differ, first at tick ${first}` : `${count} ticks, original engaged on ${engaged}`);

  if (fs.existsSync(path.join(dir, "paula-0.wav")))
    compareWaves(name, dir, meta, song, ticks[origFirst].cck / PAL_CLOCK - meta.wavStartSeconds, remakeFirst / rate, rate, ticks[origFirst].cck, replayed);
}

/** Left channel of a 32-bit float stereo WAV (Copperline's per-channel stem has equal levels on both sides). */
function readWave(file) {
  const bytes = fs.readFileSync(file);
  let at = 12;
  let sampleRate = 0;
  let stride = 0;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === "fmt ") {
      sampleRate = bytes.readUInt32LE(at + 12);
      stride = bytes.readUInt16LE(at + 20);
      if (bytes.readUInt16LE(at + 22) !== 32) fatal("stem WAV is not 32-bit");
    }
    if (id === "data") {
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / stride);
      const data = new Float32Array(frames);
      for (let i = 0; i < frames; i++) data[i] = bytes.readFloatLE(at + 8 + i * stride);
      return { sampleRate, data };
    }
    at += 8 + size + (size & 1);
  }
  return fatal("stem WAV without data");
}

/** Standard deviation of `b[from, from+n)`: its level without any constant offset. */
function level(b, from, n) {
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < n; i++) {
    sum += b[from + i];
    squares += b[from + i] * b[from + i];
  }
  return Math.sqrt(Math.max(0, squares - (sum * sum) / n) / n);
}

/**
 * Best normalised correlation of `b[from, from+n)` against `a` shifted by a lag within centre +/- radius. Both windows have
 * their mean removed: a stem keeps the constant level an idle channel's output was left at, which the output stage of a real
 * machine (AC coupled) does not pass on.
 */
function bestLag(a, b, from, n, centre, radius) {
  let sb = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    sb += b[from + i];
    bb += b[from + i] * b[from + i];
  }
  bb -= (sb * sb) / n;
  let best = { r: -2, lag: centre, gain: 0 };
  for (let step = 0; step <= 2 * radius; step++) {
    // nearest lags first, so that a periodic signal keeps the lag closest to the expected one
    const lag = centre + (step & 1 ? (step + 1) >> 1 : -(step >> 1));
    if (from + lag < 0 || from + lag + n > a.length) continue;
    let sa = 0;
    let ab = 0;
    let aa = 0;
    for (let i = 0; i < n; i++) {
      const v = a[from + lag + i];
      sa += v;
      ab += v * b[from + i];
      aa += v * v;
    }
    ab -= (sa * sb) / n;
    aa -= (sa * sa) / n;
    const r = aa > 1e-12 && bb > 1e-12 ? ab / Math.sqrt(aa * bb) : 0;
    if (r > best.r + 1e-4) best = { r, lag, gain: Math.sqrt(Math.max(0, aa) / bb) };
  }
  return best;
}

/**
 * Sound check, only when the capture has stems: each Paula channel as Copperline rendered it against the same channel
 * rendered by ModPlayer (mono, no filter, at the original's measured tick rate so that the tempo difference reported above
 * does not enter), in 100 ms windows that may slide against each other. Informative only: emulator and mixer filtering
 * differ, so no pass threshold is claimed. Windows that stay different are sorted by what the original wrote before them:
 *  - period 0: an arpeggio's upper notes since the channel's last restart (the known deviation), or
 *  - short DMA gap: the last restart switched the DMA off for less than one word of the old note. Paula looks at the DMA bit
 *    only between two words, so the old sample may simply play on and the new note is lost. The gap is a CPU delay loop
 *    (`$1B12`), i.e. it depends on the machine's speed (notes/formats/audio-verification.md).
 *  - neither: unexplained.
 * The stereo stage (separation) and the webaudio output are not covered.
 */
function compareWaves(name, dir, meta, song, originalStart, remakeStart, tickRate, firstCck, { restarts, zeroPeriods }) {
  const seconds = meta.seconds - 3;
  // the two other interpolation modes are only of interest side by side, on the short captures
  for (const interpolation of seconds > 100 ? ["paula"] : ["nearest", "paula", "linear"]) {
    for (let ch = 0; ch < CHANNELS; ch++) {
      const wave = readWave(path.join(dir, `paula-${ch}.wav`));
      const sr = wave.sampleRate;
      const player = new ModPlayer(song, { sampleRate: sr, interpolation, separation: 0, paulaFilter: "none" });
      for (let other = 0; other < CHANNELS; other++) player.setChannelMuted(other, other !== ch);
      if (player.bpm !== 2.5 * TICK_RATE) fatal("ModPlayer internals changed: update the waveform rendering in this test");
      player.bpm = 2.5 * tickRate; // private field: samples per tick = sampleRate / tickRate
      const frames = Math.floor(sr * (seconds + remakeStart));
      const left = new Float32Array(frames);
      player.render(left, new Float32Array(frames));
      const n = Math.round(sr / 10);
      let lag = Math.round((originalStart - remakeStart) * sr);
      let locked = false;
      let silent = 0;
      const rs = [];
      const gains = [];
      let worst = null;
      // a window below 0.8 is looked at again in 20 ms pieces, each with its own lag: a note, a period change or a restart that
      // falls a fraction of a millisecond apart moves the lag inside the window, a wrong sound stays wrong in every piece
      const piece = Math.round(sr / 50);
      const bad = [];
      const causes = { "period 0": new Set(), "short DMA gap": new Set(), unexplained: new Set() };
      const cause = (t) => {
        const from = firstCck + t * PAL_CLOCK;
        const to = from + (n / sr) * PAL_CLOCK;
        // the note that sounds at the window's start and every restart inside it
        const i = restarts[ch].findLastIndex((r) => r.cck <= from);
        const notes = restarts[ch].slice(Math.max(0, i)).filter((r) => r.cck <= to);
        for (const note of notes) {
          const next = restarts[ch].find((r) => r.cck > note.cck)?.cck ?? Infinity;
          if (note.zero || zeroPeriods[ch].some((z) => z >= note.cck && z <= Math.min(to, next))) return ["period 0", note.cck];
        }
        const lost = notes.find((r) => r.gap < r.word);
        return lost ? ["short DMA gap", lost.cck] : ["unexplained", t];
      };
      const start = Math.round(remakeStart * sr);
      const short = restarts[ch].filter((r) => r.gap < r.word);
      for (let from = start; from + n < frames; from += n) {
        if (level(left, from, n) < 0.002) {
          silent++;
          continue;
        }
        let found = bestLag(wave.data, left, from, n, lag, locked ? 60 : Math.round(sr * 0.05));
        if (locked && found.r < 0.8) {
          const wide = bestLag(wave.data, left, from, n, lag, Math.round(sr * 0.025));
          if (wide.r > found.r) found = wide;
        }
        if (found.r >= 0.8) {
          lag = found.lag;
          locked = true;
        }
        rs.push(found.r);
        gains.push(found.gain);
        if (found.r < 0.8) {
          let low = 0;
          let heard = 0;
          for (let p = from; p + piece <= from + n; p += piece) {
            if (level(left, p, piece) < 0.002) continue;
            heard++;
            if (bestLag(wave.data, left, p, piece, lag, Math.round(sr * 0.002)).r < 0.8) low++;
          }
          if (low * 2 > heard) {
            const t = (from - start) / sr;
            const [why, id] = cause(t);
            causes[why].add(id);
            bad.push(t);
          }
        }
        if (!worst || found.r < worst.r) worst = { r: found.r, t: (from - start) / sr };
      }
      const quantile = (list, q) => (list.length ? [...list].sort((x, y) => x - y)[Math.floor(q * (list.length - 1))] : NaN);
      console.log(
        `info ${name}: wave channel ${ch} (${interpolation}): ${rs.length} windows of 100 ms (${silent} silent), correlation median ${quantile(rs, 0.5).toFixed(3)}, ` +
          `5th percentile ${quantile(rs, 0.05).toFixed(3)}, ${rs.filter((r) => r < 0.8).length} below 0.8 (${bad.length} of them in most of their 20 ms pieces too${bad.length ? `; notes with period 0: ${causes["period 0"].size}, lost in a short DMA gap: ${causes["short DMA gap"].size}, unexplained windows: ${[...causes.unexplained].map((t) => t.toFixed(1)).join(" ") || "none"}` : ""})${worst ? ` (worst ${worst.r.toFixed(3)} at ${worst.t.toFixed(1)} s)` : ""}; ` +
          `level original/remake median ${quantile(gains, 0.5).toFixed(4)} (5..95 % ${quantile(gains, 0.05).toFixed(4)}..${quantile(gains, 0.95).toFixed(4)}); ${short.length} of ${restarts[ch].length} restarts had a DMA gap shorter than one word`,
      );
    }
  }
}

/** The button click (effect 4) with no music: pointer, length, period, volume, channel and DMA duration against SfxScheduler. */
function compareClick(dir) {
  const { meta, writes } = readStream(dir);
  check("click: capture has no dropped events", meta.dropped_events === 0 && meta.dropped_notifications === 0, `${writes.length} register writes`);
  const { frames } = replay(writes);
  const bank = parseSfxBank(disk1);
  const effect = bank.effects[SFX.CLICK];
  const engine = new SfxScheduler(bank);
  const voice = engine.request(SFX.CLICK, 0, null);
  if (!voice) fatal("click: the remake scheduler dropped the request");
  engine.advanceTo(voice.endFrame + 2);
  const starts = [];
  const stops = [];
  const on = [false, false, false, false];
  for (const f of frames)
    f.channels.forEach((c, ch) => {
      if (c.trigger && !c.trigger.stop) starts.push({ ch, frame: f.frame, ...c.trigger, per: c.per, vol: c.vol });
      if (on[ch] && !c.dma) stops.push({ ch, frame: f.frame });
      on[ch] = c.dma;
    });
  check("click: the original starts exactly one voice", starts.length === 1, `${starts.length} DMA starts on channels [${starts.map((s) => s.ch).join(",")}]`);
  const s = starts[0];
  if (!s) return;
  check("click: channel", s.ch === voice.channel, `original ${s.ch}, remake ${voice.channel}`);
  check("click: sample address", s.lc === effect.address, `original 0x${hex(s.lc)}, remake 0x${hex(effect.address)}`);
  check("click: length (words)", s.len === effect.lengthWords, `original ${s.len}, remake ${effect.lengthWords}`);
  check("click: period", s.per === effect.period, `original ${s.per}, remake ${effect.period}`);
  check("click: volume", s.vol === voice.volume, `original ${s.vol}, remake ${voice.volume}`);
  const stop = stops.find((x) => x.ch === s.ch && x.frame >= s.frame);
  const remakeFrames = voice.endFrame - voice.startFrame;
  check("click: DMA on for the same number of frames", !!stop && stop.frame - s.frame === remakeFrames, `original ${stop ? stop.frame - s.frame : "never stopped"}, remake ${remakeFrames}`);
}

let compared = 0;
const only = process.argv.slice(2);
for (const name of ["boot", ...TRACKS.map((_, i) => `track${i}`), "click"]) {
  if (only.length && !only.includes(name)) continue;
  const dir = path.join(captureDir, name);
  if (!fs.existsSync(path.join(dir, "meta.json"))) {
    console.log(`skip ${name}: not in the capture directory`);
    continue;
  }
  compared++;
  if (name === "click") compareClick(dir);
  else compareTune(name, dir);
}
if (!compared) fatal("no stream found in the capture directory (expected boot/, track0/ .. track3/, click/)");

console.log(failures ? `${failures} audio register check(s) differ from the original (${compared} streams)` : `audio register comparison passed (${compared} streams)`);
process.exit(failures ? 1 : 0);
