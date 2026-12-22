// Checks for the generic snapshot comparator (tools/compare_snapshots.mjs).
//
// 1. Self-test, always run: the comparator's pure parts on synthetic input. No game data, no dist/ build, no capture.
// 2. Optional comparison of a real harness run, only when UTOPIA_SNAPSHOT_CAPTURE_DIR names a capture run directory
//    (tools/copperline/snapshot.py with --tape; needs `npm run build` and original/utopia-whdload). Without it this part is
//    SKIPPED with a message, which is not a comparison. When the comparison is clean, the same capture is then altered in
//    memory (one byte per region, one tape byte) and each alteration must be reported, so a clean result is not vacuous.
//
//   UTOPIA_SNAPSHOT_CAPTURE_DIR=captures/runs/<stamp>-tutorial node test/compare-snapshots.mjs
//
// Exit code: 0 passed (or skipped), 1 a check failed or the comparison diverged, 2 the requested comparison could not run.
// The capture is read only; nothing is written and only compared scalars are printed.

import assert from "node:assert/strict";
import path from "node:path";
import * as lib from "../tools/snapshot_compare_lib.mjs";
import { loadCapture, loadEngine, main, runComparison, seedProblem } from "../tools/compare_snapshots.mjs";

let checks = 0;
function check(name, fn) {
  try { fn(); checks++; } catch (error) { console.error(`self-test FAILED: ${name}\n${error.stack}`); process.exit(1); }
}
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof lib.CompareError && e.code === code);

// ---- snapshot parsing ----------------------------------------------------------------------------------------------------

check("snapshot segments, coverage and big-endian accessors", () => {
  const snap = lib.parseSnapshot({ label: "a", pass: 3, segs: [{ addr: 0x135ba, len: 4, hex: "0007a120" }] }, "synthetic");
  assert.equal(snap.long(0x135ba), 500000);
  assert.equal(snap.word(0x135bc), 0xa120);
  assert.equal(snap.covered(0x135ba, 4), true);
  assert.equal(snap.covered(0x135ba, 5), false);
  throwsCode(() => snap.byte(0x135be), "coverage");
  throwsCode(() => lib.parseSnapshot({ segs: [{ addr: 0, len: 2, hex: "00" }] }, "short"), "snapshot");
  throwsCode(() => lib.parseSnapshot({ segs: [{ addr: lib.RAM_SIZE - 1, len: 2, hex: "0000" }] }, "outside"), "snapshot");
  throwsCode(() => lib.parseSnapshot({}, "none"), "snapshot");
});

check("a snapshot at a pass top with empty lists can seed; others say why not", () => {
  const segs = lib.SEED_AREAS.map(([, addr, len]) => ({ addr, len, hex: "00".repeat(len) }));
  const make = (patch = {}, atPassTop = true) => {
    const snap = lib.parseSnapshot({ label: "seed", pass: 0, atPassTop, segs }, "seed");
    snap.ram[0x14591] = 1;
    for (const [a, v] of Object.entries(patch)) snap.ram[Number(a)] = v;
    return snap;
  };
  assert.equal(seedProblem(make()), null);
  assert.match(seedProblem(make({}, false)), /pass top/);
  assert.match(seedProblem(make({ [lib.LISTS.tanks.first + 0x18]: 9 })), /count word \$1429C is 0, but 1 own tank slot/);
  assert.equal(seedProblem(make({ [lib.LISTS.tanks.first + 0x18]: 9, 0x1429d: 1 })), null);
  assert.match(seedProblem(make({ [lib.LISTS.effects.first]: 0x12, 0x156af: 1 })), /effect list is not empty/);
  assert.match(seedProblem(make({ 0x156a9: 4 })), /paused/);
  assert.match(seedProblem(lib.parseSnapshot({ atPassTop: true, segs: segs.slice(1) }, "partial")), /state image/);
});

// ---- checkpoints and pacing ------------------------------------------------------------------------------------------------

check("checkpoint pass numbers and unsupported mid-pass stops", () => {
  assert.deepEqual(lib.checkpointPass({ pass: 10, atPassTop: true }), { ok: true, pass: 10, midPass: false });
  assert.deepEqual(lib.checkpointPass({ pass: 0, atPassTop: false, pc: lib.PC_AFTER_PERIODIC }), { ok: true, pass: 1, midPass: true });
  assert.equal(lib.checkpointPass({ pass: 4, atPassTop: false, pc: 0x8000 }).ok, false);
  assert.equal(lib.checkpointPass({ atPassTop: true }).ok, false);
});

check("input steps are counted per snapshot", () => {
  const steps = ["snap:a", "pass:3", "invasion:b", "screenshot:x", "click:1,2", "after:1", "file:c", "snap:d"];
  assert.deepEqual(lib.inputsBeforeSnapshots(steps, 4), [0, 0, 1, 1]);
  assert.deepEqual(lib.inputsBeforeSnapshots(steps, 2), [0, 1], "unmatched steps: nothing is comparable across the input");
  assert.deepEqual(lib.inputsBeforeSnapshots(["snap:a"], 2), [0, 0]);
  const buttons = ["press:left", "snap:a", "release:left", "snap:b", "cell:49,37", "snap:c", "rclick", "snap:d"];
  assert.deepEqual(lib.inputsBeforeSnapshots(buttons, 4), [1, 2, 3, 4]);
});

check("pass lengths come from the recorded pass tops", () => {
  const tops = [{ pass: 0, frame: 100 }, { pass: 1, frame: 106 }, { pass: 2, frame: 110 }];
  assert.deepEqual(lib.passPlan(tops, 0, 2), [{ pass: 0, frames: 6 }, { pass: 1, frames: 4 }]);
  throwsCode(() => lib.passPlan(tops, 0, 3), "pass-tops");
  throwsCode(() => lib.passPlan([{ pass: 0, frame: 5 }, { pass: 1, frame: 5 }], 0, 1), "pass-tops");
  // A pass that opened the build menu: its own frames end at the poll; the menu is replayed from the input tape.
  assert.deepEqual(lib.passPlan([{ pass: 0, frame: 100 }, { pass: 1, frame: 300 }], 0, 1, new Map([[0, 105]])), [{ pass: 0, frames: 5 }]);
});

// ---- recorded input -------------------------------------------------------------------------------------------------------

const poll = (pass, frame, extra = {}) => ({ ev: "poll", pass, frame, event: false, x: 1, y: 2, left: false, right: false, ...extra });

check("key cell codes the map acts on", () => {
  assert.deepEqual([0x01, 0x08, 0x50, 0x55, 0x19, 0x22, 0x40].map(lib.keyName), ["1", "8", "F1", "F6", "p", "d", " "]);
  assert.deepEqual([0x00, 0x09, 0x56, 0x81, 0xc0].map(lib.keyName), [null, null, null, null, null]);
});

check("the input tape is grouped by pass, with the menu session and its freeze frames", () => {
  const rows = [
    { ev: "freeze", pass: 0, frame: 90 }, // another dialog: ignored
    poll(0, 105, { left: true }), { ev: "menu-open", pass: 0, frame: 105 }, { ev: "freeze", pass: 0, frame: 105 },
    { ev: "menu", pass: 0, frame: 150, x: 3, y: 4, left: true, right: false }, { ev: "menu-exit", pass: 0, frame: 160 },
    { ev: "thaw", pass: 0, frame: 162 }, { ev: "message", pass: 0, frame: 163, index: 0 },
    poll(1, 168), { ev: "key", pass: 1, frame: 168, code: 0x19 }, poll(2, 172),
  ];
  const passes = lib.groupInput(rows, 0, 2);
  assert.equal(passes.size, 2);
  const menu = passes.get(0).menu;
  assert.deepEqual([menu.events.length, menu.closed, menu.freeze, menu.thaw], [1, true, 105, 162]);
  assert.deepEqual(passes.get(0).messages, [0]);
  assert.deepEqual([passes.get(1).keys, passes.get(1).menu], [[0x19], null]);
  assert.deepEqual(lib.menuSlack(menu, 105, 164), { before: 0, after: 2 });
  assert.deepEqual(lib.menuSlack({ freeze: null, thaw: null }, 105, 164), { before: 0, after: 0 });
  throwsCode(() => lib.menuSlack({ freeze: 105, thaw: null }, 105, 164), "input-tape");
  throwsCode(() => lib.menuSlack(menu, 105, 200), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 1), poll(0, 2)], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 1), { ev: "menu", pass: 0 }], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 1), { ev: "menu-open", pass: 0 }], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 1, { left: 1 })], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 1), { ev: "other", pass: 0 }], 0, 1), "input-tape");
});

check("a hooked window: its events, typed text, stored levels and freeze frames", () => {
  const rows = [
    poll(0, 10), { ev: "screen-open", pass: 0, frame: 10, kind: "staff" }, { ev: "freeze", pass: 0, frame: 10 },
    { ev: "screen", pass: 0, frame: 40, x: 100, y: 78, left: true, right: false }, { ev: "typed", pass: 0, frame: 60, text: "10\n" },
    { ev: "entry", pass: 0, frame: 70, pool: 4, value: 10 }, { ev: "screen-exit", pass: 0, frame: 90 }, { ev: "thaw", pass: 0, frame: 92 },
  ];
  const session = lib.groupInput(rows, 0, 1).get(0).screen;
  assert.deepEqual(session.events.map((e) => e.type), ["mouse", "typed"]);
  assert.equal(session.events[1].frame, 70); // typed text is replayed when the original stored it
  assert.deepEqual([session.kind, session.entries, session.closed], ["staff", [{ pool: 4, value: 10 }], true]);
  assert.deepEqual(lib.menuSlack(session, 10, 94), { before: 0, after: 2 });
  throwsCode(() => lib.groupInput(rows.slice(0, 6), 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 1), { ev: "typed", pass: 0, frame: 2, text: "1" }], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([...rows, { ev: "menu-open", pass: 0, frame: 95 }, { ev: "screen-open", pass: 0, frame: 96, kind: "staff" }], 0, 1), "input-tape");
});

check("trade opens the market in the same pass; any other second window is an error", () => {
  const session = (kind, at) => [{ ev: "screen-open", pass: 0, frame: at, kind }, { ev: "freeze", pass: 0, frame: at }, { ev: "picture", pass: 0, frame: at + 5, name: "p", x: 1, y: 2 },
    { ev: "screen-exit", pass: 0, frame: at + 9 }, { ev: "thaw", pass: 0, frame: at + 9 }];
  const p = lib.groupInput([poll(0, 10), ...session("trade", 10), ...session("market", 20), { ev: "picture", pass: 0, frame: 40, name: "map", x: 1, y: 2 }], 0, 1).get(0);
  assert.deepEqual(p.screens.map((s) => [s.kind, s.freeze, s.thaw, s.events.length]), [["trade", 10, 19, 1], ["market", 20, 29, 1]]);
  assert.deepEqual([p.screen.kind, p.pictures], ["trade", 1]);
  throwsCode(() => lib.groupInput([poll(0, 10), ...session("f1", 10), ...session("market", 20)], 0, 1), "input-tape");
  throwsCode(() => lib.groupInput([poll(0, 10), ...session("trade", 10).slice(0, 2), ...session("market", 20)], 0, 1), "input-tape");
});

check("one day's work can raise several dialogs; all their frozen frames leave the pass", () => {
  const dialog = (kind, a, b) => [{ ev: "screen-open", pass: 0, frame: a, kind }, { ev: "freeze", pass: 0, frame: a }, { ev: "thaw", pass: 0, frame: b }, { ev: "screen-exit", pass: 0, frame: b }];
  const passes = lib.groupInput([...dialog("logfull", 10, 30), ...dialog("offer", 31, 71), poll(0, 74)], 0, 1);
  assert.deepEqual(passes.get(0).screens.map((s) => s.kind), ["logfull", "offer"]);
  assert.equal(lib.sessionFrames(passes, [{ pass: 0, frame: 8 }, { pass: 1, frame: 74 }]).get(0), 14); // 74 - 20 - 40
  throwsCode(() => lib.groupInput([...dialog("offer", 10, 30), ...dialog("f1", 31, 71), poll(0, 74)], 0, 1), "input-tape");
});

check("the overview and the council room may load their picture before the freeze", () => {
  for (const kind of ["overview", "council"]) assert.deepEqual(lib.menuSlack({ kind, freeze: 119, thaw: 160 }, 105, 162), { before: 14, after: 2 });
  throwsCode(() => lib.menuSlack({ kind: "f1", freeze: 119, thaw: 160 }, 105, 162), "input-tape");
});

check("the intelligence window thaws between its pages and before it returns", () => {
  const e = (ev, frame, rest = {}) => ({ ev, pass: 0, frame, ...rest });
  const [s] = lib.groupInput([poll(0, 10), e("screen-open", 10, { kind: "intel" }), e("freeze", 11), e("thaw", 50), e("freeze", 53), e("thaw", 90), e("screen-exit", 91)], 0, 1).get(0).screens;
  assert.deepEqual([s.freeze, s.thaw, s.between], [11, 90, 3]);
});

check("a dialog of the daily work takes no frames of its pass; a game over ends the recorded passes", () => {
  const open = { ev: "screen-open", pass: 1, frame: 24, kind: "announce", id: 1 }, freeze = { ev: "freeze", pass: 1, frame: 24 };
  const tops = [{ pass: 0, frame: 10 }, { pass: 1, frame: 20 }];
  const closed = [poll(0, 12), open, freeze, { ev: "screen-exit", pass: 1, frame: 100 }, { ev: "thaw", pass: 1, frame: 101 }, poll(1, 102)];
  assert.deepEqual([...lib.sessionFrames(lib.groupInput(closed, 0, 2), [...tops, { pass: 2, frame: 103 }])], [[1, 26]]);
  assert.equal(lib.gameOverPass(closed, [...tops, { pass: 2, frame: 103 }]), null);
  const over = [poll(0, 12), open, freeze];
  assert.equal(lib.gameOverPass(over, tops), 1);
  assert.equal(lib.gameOverPass([{ ...open, id: 2 }], tops), null);
  throwsCode(() => lib.groupInput(over, 0, 2), "input-tape");
  const passes = lib.groupInput(over, 0, 2, { gameOverPass: 1 });
  assert.equal(passes.get(1).poll.event, false);
  assert.deepEqual([...lib.sessionFrames(passes, tops, 1)], [[1, 24]]);
});

check("pixels: a wrong colour is counted, the pointer box is masked, the log panel is counted apart", () => {
  const frame = { pixels: new Uint8Array(64000), palette: [[0, 0, 0], [255, 0, 0]] };
  const capture = { width: 320, height: 200, rgba: new Uint8Array(256000) };
  const pointer = { x: 100, y: 100 };
  assert.deepEqual([lib.comparePixels(capture, frame, pointer).differ, lib.comparePixels(capture, frame, pointer).masked], [0, 33 * 33]);
  frame.pixels[100 * 320 + 100] = frame.pixels[180 * 320 + 20] = frame.pixels[5 * 320 + 7] = 1;
  const r = lib.comparePixels(capture, frame, pointer);
  assert.deepEqual([r.differ, r.panel, r.box], [1, 1, [7, 5, 7, 5]]);
  assert.deepEqual(r.first, [{ x: 7, y: 5, original: [0, 0, 0], remake: [255, 0, 0] }]);
  throwsCode(() => lib.comparePixels({ ...capture, width: 716 }, frame, pointer), "capture");
});

check("message lists differ at the first pass or string that does not match", () => {
  const a = [{ pass: 1, index: 0 }, { pass: 4, index: 2 }];
  assert.equal(lib.messageDifference(a, [...a]), null);
  assert.match(lib.messageDifference(a, [a[0]]), /message 2: original string 2 in pass 4, remake nothing/);
  assert.match(lib.messageDifference(a, [a[0], { pass: 5, index: 2 }]), /remake string 2 in pass 5/);
});

// ---- names and diffing --------------------------------------------------------------------------------------------------

check("state names, array elements and field values", () => {
  assert.equal(lib.stateField(0x135bd).name, "money");
  assert.deepEqual([lib.stateField(0x13157).index, lib.stateField(0x13157).start], [1, 0x13156]);
  const orig = new Uint8Array(lib.STATE_BYTES), mine = new Uint8Array(lib.STATE_BYTES);
  orig.set([0, 0x07, 0xa1, 0x20], 0x135ba - lib.STATE_BASE);
  assert.equal(lib.describeStateByte(0x135bd, orig, mine), "money +3 (field $135BA: original 500000, remake 0)");
  assert.equal(lib.describeStateByte(0x14600), "(no name in game-state.md)");
});

check("region totals: first divergence, changed-since-seed, derived, excluded and unmodelled bytes", () => {
  const region = lib.createRegion({ id: "r", title: "synthetic", base: 0x1000, length: 6, describe: (a) => `byte ${a}` });
  const status = Uint8Array.from([lib.COMPARE, lib.COMPARE, lib.DERIVED, lib.EXCLUDED, lib.UNMODELLED, lib.COMPARE]);
  const seed = Uint8Array.from([1, 2, 3, 4, 5, 6]);
  // checkpoint 1: byte 1 changed identically, byte 3 differs (excluded), byte 4 changed in the original (unmodelled).
  const first = lib.addCheckpoint(region, { at: 7, orig: Uint8Array.from([1, 20, 3, 40, 50, 6]), mine: Uint8Array.from([1, 20, 3, 4, 5, 6]), seedOrig: seed, seedMine: seed, status });
  assert.equal(first, 0);
  assert.equal(region.first, null);
  // checkpoint 2: byte 5 changed only in the remake, byte 0 only in the original.
  const second = lib.addCheckpoint(region, { at: 9, orig: Uint8Array.from([9, 20, 3, 4, 5, 6]), mine: Uint8Array.from([1, 20, 3, 4, 5, 60]), seedOrig: seed, seedMine: seed, status });
  assert.equal(second, 2);
  assert.deepEqual([region.compared, region.matched, region.derived, region.excluded, region.unmodelled], [8, 6, 2, 2, 2]);
  assert.deepEqual([region.active, region.activeMatched], [4, 2]);
  assert.deepEqual([region.first.pass, region.first.addr, region.first.orig, region.first.mine, region.first.seed], [9, 0x1000, 9, 1, 1]);
  assert.deepEqual([...region.unmodelledChanged], [[0x1004, 7]]);
  assert.match(lib.summaryLine(region), /matched 6\/8 bytes over 2 checkpoint\(s\); changed since seed 2\/4/);
  assert.equal(lib.ranges([0x10, 0x11, 0x12, 0x20]), "$00010-$00012, $00020");
  throwsCode(() => lib.addCheckpoint(region, { at: 1, orig: seed, mine: seed.subarray(1), seedOrig: seed, seedMine: seed, status }), "internal");
});

// ---- draw replay (with a stand-in generator: result = tod, seed + 1) -------------------------------------------------------------

const fakeModel = (seed) => ({ seed, draw(d0, range, tod) { this.seed += 1; return { seed: this.seed, result: tod % range }; } });
const row = (n, pass, extra = {}) => ({ n, pass, ret: 0x9bd2, range: 30, d0: 0, tod: n, seedBefore: 99 + n, seedAfter: 100 + n, result: n, ...extra });
const replayOf = (rows, fn = "births") => lib.createRngReplay({ rows, sites: new Map([[0x9bd2, "births"]]), model: fakeModel(100), caller: () => fn });

check("draw replay: matching rows give the model's results", () => {
  const replay = replayOf([row(1, 0), row(2, 1)]);
  assert.equal(replay.adapter(30), 1);
  replay.endPass(0);
  replay.pass = 1;
  assert.equal(replay.adapter(30), 2);
  replay.endPass(1);
  assert.deepEqual([replay.matched, replay.calls, replay.divergence, replay.seed], [2, 2, null, 102]);
});

check("draw replay: caller, range, pass, extra, missing and model mismatches stop the tape", () => {
  const cases = [
    [replayOf([row(1, 0)], "deaths"), (r) => r.adapter(30), /from births; remake draws range 30 from deaths/],
    [replayOf([row(1, 0)]), (r) => r.adapter(31), /remake draws range 31/],
    [replayOf([row(1, 2)]), (r) => r.adapter(30), /the next is tape row 1/],
    [replayOf([]), (r) => r.adapter(30), /no further row/],
    [replayOf([row(1, 0)]), (r) => r.endPass(0), /ended without taking tape row 1/],
    [replayOf([row(1, 0, { seedBefore: 5 })]), (r) => r.adapter(30), /seed before the call/],
    [replayOf([row(1, 0, { result: 8 })]), (r) => r.adapter(30), /recorded \$00000065 result 8/],
  ];
  for (const [replay, act, message] of cases) {
    act(replay);
    assert.match(replay.divergence.message, message);
    assert.equal(replay.adapter(30), 0);
    assert.equal(replay.matched, 0);
  }
});

check("a recorded date step marks its pass; a call site may list several callers", () => {
  const passes = lib.groupInput([poll(0, 1), { ev: "day", pass: 1, frame: 5 }, poll(1, 6)], 0, 2);
  assert.deepEqual([passes.get(0).day, passes.get(1).day], [false, true]);
  const listed = (fn) => lib.createRngReplay({ rows: [row(1, 0)], sites: new Map([[0x9bd2, ["births", "deaths"]]]), model: fakeModel(100), caller: () => fn });
  const good = listed("deaths"), bad = listed("crime");
  good.adapter(30); bad.adapter(30);
  assert.equal(good.divergence, null);
  assert.match(bad.divergence.message, /remake draws range 30 from crime/);
});

check("draw replay: an unlisted call site is matched and listed", () => {
  const replay = replayOf([row(1, 0, { ret: 0x1234 })], "anything");
  assert.equal(replay.adapter(30), 1);
  assert.deepEqual([...replay.unmappedSites], [[0x1234, "anything"]]);
});

check("the caller name is read from the stack", () => {
  const stack = ["Error", "    at Object.adapter (file:1:1)", "    at Sim.roll (file:2:1)", "    at Sim.births (file:3:1)"].join("\n");
  assert.equal(lib.callerName(stack, new Set(["adapter", "roll"])), "births");
});

await assert.rejects(main([], () => {}), (e) => e.code === "usage");
await assert.rejects(main(["--bogus"], () => {}), (e) => e.code === "usage");
checks += 2;
console.log(`self-test: ${checks} checks passed (synthetic input only; no comparison with the original)`);

// ---- optional comparison -----------------------------------------------------------------------------------------------------

const env = process.env.UTOPIA_SNAPSHOT_CAPTURE_DIR;
if (env === undefined) {
  console.log("SKIPPED: set UTOPIA_SNAPSHOT_CAPTURE_DIR to a harness run directory (tools/copperline/snapshot.py --tape) to compare it. Nothing was compared.");
  process.exit(0);
}
try {
  if (env === "") throw new lib.CompareError("capture", "UTOPIA_SNAPSHOT_CAPTURE_DIR is set but empty");
  const dir = path.resolve(env);
  const code = await main([dir]);
  if (code !== 0) {
    console.log("sensitivity checks not run: the comparison is not clean");
    process.exit(code);
  }

  // Sensitivity: alter the loaded capture in memory; the comparator must report each alteration at its address.
  const engine = await loadEngine();
  const capture = loadCapture(dir);
  const clean = runComparison(engine, capture);
  const label = clean.results[clean.results.length - 1].label;
  const failures = [];
  const alterations = [
    ["state", 0x135bd], ["objects", lib.OBJ_BASE + 9], ["flags", lib.FLAG_BASE + 105], ["map", lib.MAP_BASE + 3],
    ["lists", lib.LISTS.enemyGround.first], ["loop", 0x156aa], ["cursor", lib.CURSOR_ADDR + 1],
  ];
  let ran = 0;
  for (const [region, addr] of alterations) {
    const altered = loadCapture(dir);
    const snap = altered.snapshots.find((s) => s.label === label);
    if (!snap.covered(addr, 1)) continue;
    snap.ram[addr] ^= 1;
    ran++;
    const first = runComparison(engine, altered).totals[region].first;
    if (!first || first.addr !== addr) failures.push(`altering $${addr.toString(16)} in ${label} was not reported in region ${region}`);
  }
  const todRow = capture.rows.findIndex((r) => Number.isInteger(r.pass) && r.pass >= clean.seed.pass && r.pass < clean.results[clean.results.length - 1].pass);
  if (todRow >= 0) {
    const altered = loadCapture(dir);
    altered.rows[todRow].tod ^= 1;
    ran++;
    if (runComparison(engine, altered).replay.divergence === null) failures.push("altering a recorded TOD byte was not reported by the draw replay");
  }
  // A taped capture: moving the pointer of one recorded click must be reported (the remake replays the tape, not the result).
  const pressRow = (capture.input ?? []).findIndex((r) => r.ev === "menu" && r.left === true && r.pass >= clean.seed.pass && r.pass < clean.results[clean.results.length - 1].pass);
  if (pressRow >= 0) {
    const altered = loadCapture(dir);
    const pass = altered.input[pressRow].pass;
    for (const r of altered.input) if (r.ev === "menu" && r.pass === pass) r.x = 2;
    ran++;
    if (!runComparison(engine, altered).diverged) failures.push(`moving the recorded menu clicks of pass ${pass} was not reported`);
  }
  // A recorded number entry: give the remake one more than the original was given (tape premise kept consistent), and the
  // state image must differ, so the typed value really reaches the compared bytes.
  const entry = (capture.input ?? []).findIndex((r) => r.ev === "entry" && r.pass >= clean.seed.pass && r.pass < clean.results[clean.results.length - 1].pass);
  if (entry >= 0) {
    const altered = loadCapture(dir);
    const { pass, value } = altered.input[entry];
    const typed = altered.input.find((r) => r.ev === "typed" && r.pass === pass && Number.parseInt(r.text, 10) === value);
    typed.text = `${value + 1}\n`;
    altered.input[entry].value = value + 1;
    ran++;
    if (runComparison(engine, altered).totals.state.diffAddresses.size === 0) failures.push(`changing the number typed in pass ${pass} was not reported in the state image`);
  }
  if (failures.length) {
    for (const f of failures) console.error(`sensitivity FAILED: ${f}`);
    process.exit(1);
  }
  console.log(`sensitivity: ${ran} in-memory alterations of this capture, each reported`);
} catch (error) {
  console.error(error instanceof lib.CompareError ? `cannot compare [${error.code}]: ${error.message}` : `cannot compare [exception]: ${error.stack}`);
  process.exit(2);
}
