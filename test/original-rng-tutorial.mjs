// Capture-backed check of the original random routine `$2DCC` (src/game/original-rng.ts) against Copperline captures of the
// tutorial. Run after `npm run build`.
//
// Three sections, kept separate on purpose:
//   1. CONTROLS (always run; synthetic inputs, no capture data): the TOD search and the isolated model behave as specified.
//   2. CHAIN (optional; set UTOPIA_TUTORIAL_CAPTURE_DIR to a folder holding route2-capture.json, or its out/ or compat/tutorial-rng/):
//      run-independent assertions for ANY tutorial route2 capture. The 32 recorded `$2DCC` entries (D0, D2 at entry, frame, return
//      address, seed before) must form one seed chain: each of the 31 links is reproduced by exactly one TOD byte. The model's result
//      for the births call ($9BCC -> $9BD2) must equal that capture's own recorded births D2 result, and every result must stay below
//      its range. The TOD bytes are INFERRED (the capture records no TOD column), so they are derived, not observed.
//   3. REFERENCE RUN (the 2026-11-12 first pass, notes/formats/game-proper.md "Births draw observed"): constants that belong to that
//      one run only. They are asserted ONLY when the capture's births call starts from that run's seed; any other capture reports the
//      section as not applicable, which is not a failure. The 2026-11-12 capture is not in the repo, so these constants were not
//      re-run here.
//
// NOT covered: the TOD source itself (CIA-A `$BFE801` is not modelled in the engine), the D0 of the other call sites, the seed
// before the first draw of a boot, and the game-wide `Sim` (not wired: `Sim` keeps its own generator).

import fs from "node:fs";
import path from "node:path";
import { originalRngStep, originalRngStep100 } from "../dist/game/original-rng.js";

let failures = 0;
let checks = 0;
const show = (v, hex) => (typeof v === "number" && hex ? "0x" + (v >>> 0).toString(16) : JSON.stringify(v));
const eq = (name, got, want, hex = false) => {
  checks++;
  if (got !== want) {
    failures++;
    console.log(`FAIL ${name}: got ${show(got, hex)}, want ${show(want, hex)}`);
  }
};

/** Every TOD byte (0..255) that makes one `$2DCC` step (d0, range, seed) produce `seedAfter`. Pure search over the model. */
function todBytesForSeed({ d0, range, seed }, seedAfter) {
  const found = [];
  for (let tod = 0; tod < 256; tod++) {
    const o = originalRngStep({ d0, range, tod, seed });
    if (o.seed === (seedAfter >>> 0)) found.push({ tod, result: o.result });
  }
  return found;
}

// ---- 1. controls (synthetic inputs; no capture numbers) ---------------------------------------------------------------------
{
  const input = { d0: 30, range: 30, seed: 0x12345678 };
  const tod = 0xe1;
  const after = originalRngStep({ ...input, tod }).seed;
  const hits = todBytesForSeed(input, after);
  eq("controls: the TOD byte that produced the seed is among the bytes that reproduce it", hits.some((h) => h.tod === tod), true);
  eq("controls: a neighbouring TOD byte does not reproduce the seed", originalRngStep({ ...input, tod: tod ^ 1 }).seed === after, false);
  eq("controls: a seed off the reachable set yields no TOD byte", todBytesForSeed(input, (after ^ 1) >>> 0).length, 0);
  const r = originalRngStep({ ...input, tod }).result;
  eq("controls: the draw stays below its range", r < input.range, true);
  eq("controls: the $2DCA default equals the explicit range 100", originalRngStep100({ d0: 30, tod, seed: 0x12345678 }).result, originalRngStep({ d0: 30, range: 100, tod, seed: 0x12345678 }).result);
}

// ---- 2 and 3. captures ------------------------------------------------------------------------------------------------------
const REFERENCE = {
  // 2026-11-12 first pass: births call inputs, seed before/after and D2 result, and the TOD inferred for it.
  d0: 30, range: 30, seedBefore: 0xa9851fe5, seedAfter: 0x51de46df, observedResult: 26, inferredTod: 0xe1,
};

const captureEnv = process.env.UTOPIA_TUTORIAL_CAPTURE_DIR;
if (!captureEnv) {
  console.log("tutorial chain check skipped: UTOPIA_TUTORIAL_CAPTURE_DIR is not set (local Copperline capture folder, optional)");
} else {
  try {
    const dir = path.resolve(captureEnv);
    let file = path.join(dir, "route2-capture.json");
    if (!fs.existsSync(file)) file = path.join(dir, "out", "route2-capture.json");
    if (!fs.existsSync(file)) file = path.join(dir, "compat", "tutorial-rng", "route2-capture.json");
    if (!fs.existsSync(file)) throw new Error("route2-capture.json not found in the folder (or its out/ or compat/tutorial-rng/)");
    const cap = JSON.parse(fs.readFileSync(file, "utf8"));
    const hits = cap.rng_hits;
    if (!Array.isArray(hits) || hits.length !== 32) throw new Error(`expected 32 rng_hits, found ${Array.isArray(hits) ? hits.length : "none"}`);
    const u32 = (text, label) => {
      if (typeof text !== "string" || !/^[0-9a-f]{1,8}$/i.test(text)) throw new Error(`${label}: not a hex word (${text})`);
      return parseInt(text, 16) >>> 0;
    };
    const rows = hits.map((h, i) => {
      if (!Number.isInteger(h.d0) || h.d0 < 0 || h.d0 > 0xffffffff) throw new Error(`hit ${i + 1}: bad d0`);
      if (!Number.isInteger(h.d2_entry) || h.d2_entry < 0 || h.d2_entry > 0xffffffff) throw new Error(`hit ${i + 1}: bad d2_entry`);
      if (!Number.isInteger(h.frame) || h.frame < 0) throw new Error(`hit ${i + 1}: bad frame`);
      return {
        d0: h.d0 >>> 0,
        range: h.d2_entry & 0xffff,
        ret: u32(h.return_addr, `hit ${i + 1} return_addr`),
        seed: u32(h.seed_before, `hit ${i + 1} seed_before`),
        frame: h.frame,
      };
    });
    // Each link (hit i -> hit i+1) is a call made at hit i's frame. The TOD byte of that call is INFERRED as the unique byte
    // that reproduces hit i+1's seed. The capture records no TOD, so this is a derived value, not an observation.
    const tods = [];
    let unmatched = 0, ambiguous = 0;
    for (let i = 0; i + 1 < rows.length; i++) {
      const found = todBytesForSeed(rows[i], rows[i + 1].seed);
      if (found.length === 0) unmatched++;
      if (found.length > 1) ambiguous++;
      tods.push({ frame: rows[i].frame, tod: found.length === 1 ? found[0].tod : null });
    }
    eq("chain: every seed-to-seed link has a TOD byte", unmatched, 0);
    eq("chain: no link has more than one TOD byte", ambiguous, 0);
    eq("chain: 31 links resolved", tods.filter((t) => t.tod !== null).length, rows.length - 1);

    // Every resolved call: the model's result stays inside its range (a result of 0 for range 0 is the only allowed exception).
    let outOfRange = 0;
    const resultOf = (i) => originalRngStep({ d0: rows[i].d0, range: rows[i].range, tod: tods[i].tod, seed: rows[i].seed }).result;
    for (let i = 0; i + 1 < rows.length; i++) {
      if (tods[i].tod === null) continue;
      const r = resultOf(i);
      if (rows[i].range > 0 ? r >= rows[i].range : r !== 0) outOfRange++;
    }
    eq("chain: every model result is below its range", outOfRange, 0);

    // Market walk control flow ($A7AE, notes/formats/original-rng-callers.md section 6.4): the first draw ($A7BA, range 4) returns
    // 0..3; its second draw ($A7CC, range max-min) runs only when the first is nonzero (`tst.b d2` / `beq $A800`). The counts of
    // zero and nonzero first draws are run data and are in the reference section; only the branch structure is asserted here.
    let walkBad = 0;
    for (let i = 0; i + 1 < rows.length; i++) {
      if (tods[i].tod === null) continue;
      const r = resultOf(i);
      if (rows[i].ret === 0xa7c0) {
        if (r > 3) walkBad++;
        if ((rows[i + 1].ret === 0xa7d2) !== (r !== 0)) walkBad++;
      }
    }
    eq("chain: market walk second draw follows exactly the nonzero first draws", walkBad, 0);

    // Calls in one frame share one inferred TOD byte (the TOD is a frame-level input of these calls).
    const byFrame = new Map();
    for (const t of tods) {
      if (t.tod === null) continue;
      if (!byFrame.has(t.frame)) byFrame.set(t.frame, new Set());
      byFrame.get(t.frame).add(t.tod);
    }
    eq("chain: calls in one frame share one inferred TOD byte", [...byFrame.values()].every((s) => s.size === 1), true);

    // Births call: present exactly once; its model result equals the capture's own recorded births D2 result.
    const bornIdx = rows.map((r, i) => (r.ret === 0x9bd2 ? i : -1)).filter((i) => i >= 0);
    eq("chain: births call ($9BD2 return) appears exactly once", bornIdx.length, 1);
    const births = bornIdx[0] ?? -1;
    const recordedBirths = cap.births_hits?.[0]?.d2_result;
    eq("chain: births_hits records one D2 result", typeof recordedBirths, "number");
    if (births >= 0 && tods[births].tod !== null) {
      eq("chain: model result of the births call equals the recorded births D2 result", resultOf(births), recordedBirths);
    } else {
      eq("chain: births call has a resolved TOD byte", false, true);
    }

    // Traced return and range of the first call (boot-exit marker, notes/formats/game-proper.md): run-independent static facts.
    eq("chain: first draw returns to $1148A (call at $11484 inside $11476)", rows[0].ret, 0x1148a, true);
    eq("chain: first draw range is the marker count $144A6 (10)", rows[0].range, 10);

    // ---- 3. reference run (2026-11-12) -------------------------------------------------------------------------------------
    const isReferenceRun = births >= 0 && rows[births].seed === REFERENCE.seedBefore;
    if (!isReferenceRun) {
      const seen = births >= 0 ? "0x" + rows[births].seed.toString(16) : "none";
      console.log(`reference run (2026-11-12) section not applicable: this capture's births seed is ${seen}, not the reference run`);
    } else {
      const reHits = todBytesForSeed({ d0: REFERENCE.d0, range: REFERENCE.range, seed: REFERENCE.seedBefore }, REFERENCE.seedAfter);
      eq("reference: exactly one TOD byte reproduces the 2026-11-12 births seed", reHits.length, 1);
      eq("reference: the inferred TOD byte of that births call", reHits[0]?.tod, REFERENCE.inferredTod, true);
      eq("reference: computed draw equals the 2026-11-12 observed D2 result", reHits[0]?.result, REFERENCE.observedResult);
      eq("reference: the births call is hit 31 (index 30)", births, 30);
      eq("reference: the call after births starts from the reference seed after", rows[births + 1]?.seed, REFERENCE.seedAfter, true);
      eq("reference: first recorded seed equals the image default $2EA0 ($BFE0450D)", rows[0].seed, 0xbfe0450d, true);
      eq("reference: births_hits D2 result equals 26", recordedBirths, REFERENCE.observedResult);
      let firstZero = 0, firstNonzero = 0;
      for (let i = 0; i + 1 < rows.length; i++) {
        if (tods[i].tod === null || rows[i].ret !== 0xa7c0) continue;
        if (resultOf(i) === 0) firstZero++; else firstNonzero++;
      }
      eq("reference: market walk first draws returning 0 (second draw skipped)", firstZero, 1);
      eq("reference: market walk first draws returning nonzero (second draw taken)", firstNonzero, 11);
      const frames = [...byFrame.keys()].sort((a, b) => a - b);
      eq("reference: two frames observed", frames.length, 2);
      if (frames.length === 2) {
        const todAt = (f) => [...byFrame.get(f)][0];
        const step = (todAt(frames[1]) - todAt(frames[0]) + 256) & 0xff;
        eq("reference: inferred TOD step equals the frame step (6 frames, 6 units)", step, (frames[1] - frames[0]) & 0xff);
      }
    }
  } catch (e) {
    failures++;
    console.log(`FAIL tutorial chain explicitly requested but unusable: ${e.message}`);
  }
}

if (failures > 0) {
  console.log(`original-rng-tutorial: ${failures} failure(s) in ${checks} checks`);
  process.exit(1);
}
console.log(`original-rng-tutorial: ${checks} checks passed (model controls${captureEnv ? " and tutorial capture chain" : ""}; not wired into Sim)`);
