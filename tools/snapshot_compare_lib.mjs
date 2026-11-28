// Pure core of tools/compare_snapshots.mjs: RAM layout, address names, byte-level region diffing, the pass pacing and the
// recorded-draw replay. It reads no file and no game data (test/compare-snapshots.mjs checks it with synthetic input).
//
// Address names are short forms of notes/formats/game-state.md (sections 2, 3, 7); an address without an entry there is
// reported as "(no name in game-state.md)". Nothing here upgrades the evidence level of any name.

export const RAM_SIZE = 0x43100;
export const STATE_BASE = 0x13034, STATE_BYTES = 0x1600;
export const SEED_ADDR = 0x2ea0, CURSOR_ADDR = 0x12a94;
export const FLAGS_BASE = 0x156a8, FLAGS_BYTES = 12;
export const EFFECT_COUNT_ADDR = 0x156ae, SPAWNER_GROUP_ADDR = 0x156b2;
export const POINTER_ADDR = 0x161a6;
export const LISTS_BASE = 0x39d42;
export const OBJ_BASE = 0x3b466, OBJ_BYTES = 8000;
export const FLAG_BASE = 0x3d3a6, FLAG_ROW = 102, MAP_ROWS = 75, MAP_COLS = 100, FLAG_BYTES = MAP_ROWS * FLAG_ROW;
export const MAP_BASE = 0x3f256, MAP_ROW_WORDS = 102, MAP_BYTES = MAP_ROWS * MAP_ROW_WORDS * 2;
export const LISTS = {
  effects: { first: 0x39d4a, count: 30, stride: 8, title: "effect" },
  enemyAir: { first: 0x39e3a, count: 30, stride: 0x1a, title: "enemy air" },
  enemyGround: { first: 0x3a146, count: 60, stride: 0x1a, title: "enemy ground" },
  ships: { first: 0x3a75e, count: 40, stride: 0x18, title: "own ship" },
  tanks: { first: 0x3ab1e, count: 99, stride: 0x18, title: "own tank" },
};
/** Areas a snapshot must cover to seed a scene. */
export const SEED_AREAS = [
  ["state image", STATE_BASE, STATE_BYTES],
  ["loop / system flags", FLAGS_BASE, FLAGS_BYTES],
  ["wave cursor", CURSOR_ADDR, 2],
  ["entity lists", LISTS_BASE, OBJ_BASE - LISTS_BASE],
  ["object records", OBJ_BASE, OBJ_BYTES],
  ["cell flag bytes", FLAG_BASE, FLAG_BYTES],
  ["map words", MAP_BASE, MAP_BYTES],
];
/** PC of the harness stop right after the first `$99C4` of a pass (before the input poll). */
export const PC_AFTER_PERIODIC = 0x1588e;

export const hex = (v, width = 5) => `$${(v >>> 0).toString(16).toUpperCase().padStart(width, "0")}`;

export class CompareError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---- snapshots -----------------------------------------------------------------------------------------------------------

/** Parses one harness snapshot object into a RAM image plus a coverage map. Throws CompareError on malformed input. */
export function parseSnapshot(json, what) {
  if (!json || typeof json !== "object" || !Array.isArray(json.segs)) throw new CompareError("snapshot", `${what}: no segs array`);
  const ram = new Uint8Array(RAM_SIZE);
  const cov = new Uint8Array(RAM_SIZE);
  for (const s of json.segs) {
    if (!s || !Number.isInteger(s.addr) || !Number.isInteger(s.len) || s.addr < 0 || s.len < 1 || s.addr + s.len > RAM_SIZE
      || typeof s.hex !== "string" || s.hex.length !== s.len * 2 || !/^[0-9a-fA-F]*$/.test(s.hex)) throw new CompareError("snapshot", `${what}: malformed segment`);
    ram.set(Buffer.from(s.hex, "hex"), s.addr);
    cov.fill(1, s.addr, s.addr + s.len);
  }
  const snap = { what, ram, cov, label: json.label, pass: json.pass, frame: json.frame, atPassTop: json.atPassTop, pc: json.pc };
  snap.covered = (addr, len = 1) => { for (let i = 0; i < len; i++) if (!cov[addr + i]) return false; return true; };
  const need = (addr, len) => { if (!snap.covered(addr, len)) throw new CompareError("coverage", `${what}: ${hex(addr)}+${len} is not covered`); };
  snap.bytes = (addr, len) => { need(addr, len); return ram.subarray(addr, addr + len); };
  snap.byte = (addr) => { need(addr, 1); return ram[addr]; };
  snap.word = (addr) => (snap.byte(addr) << 8) | snap.byte(addr + 1);
  snap.long = (addr) => ((snap.word(addr) << 16) | snap.word(addr + 2)) >>> 0;
  return snap;
}

// ---- which snapshots can be compared ---------------------------------------------------------------------------------------

const SNAPSHOT_STEP = /^(snap|file|invasion):/;
const INPUT_STEP = /^(move|click|type|key)(:|$)/;

/**
 * For every snapshot-producing step of a run: how many input steps ran before it. Two snapshots with the same number have no
 * harness input between them. When the steps do not match the `count` snapshots one to one (a run that stopped early), any
 * input step makes every number different, so that nothing is compared across an unknown input.
 */
export function inputsBeforeSnapshots(steps, count) {
  const out = [];
  let inputs = 0;
  for (const step of steps) {
    if (INPUT_STEP.test(step)) inputs++;
    else if (SNAPSHOT_STEP.test(step)) out.push(inputs);
  }
  if (out.length === count) return out;
  return Array.from({ length: count }, (_, i) => (inputs === 0 ? 0 : i));
}

/**
 * The remake pass count a snapshot corresponds to, or a reason why it has none. A pass-top snapshot at pass N is the state
 * after N passes. The one supported mid-pass stop, `$1588E` (after `$99C4`, before the input poll) in pass N, is compared
 * with the state after pass N + 1 completed: with idle input the poll writes nothing the comparison reads.
 */
export function checkpointPass(entry) {
  if (!Number.isInteger(entry.pass) || entry.pass < 0) return { ok: false, reason: "no pass number" };
  if (entry.atPassTop === true) return { ok: true, pass: entry.pass, midPass: false };
  if (entry.pc === PC_AFTER_PERIODIC) return { ok: true, pass: entry.pass + 1, midPass: true };
  return { ok: false, reason: `stopped mid-pass at ${entry.pc === undefined ? "an unknown address" : hex(entry.pc)}; no matching remake boundary` };
}

/** Video frames of every pass in [from, to), from the recorded pass tops. */
export function passPlan(passTops, from, to) {
  const frame = new Map(passTops.map((t) => [t.pass, t.frame]));
  const plan = [];
  for (let pass = from; pass < to; pass++) {
    const a = frame.get(pass), b = frame.get(pass + 1);
    if (!Number.isInteger(a) || !Number.isInteger(b)) throw new CompareError("pass-tops", `run.json has no pass top for pass ${a === undefined ? pass : pass + 1}`);
    if (b - a < 1 || b - a > 64) throw new CompareError("pass-tops", `pass ${pass} lasted ${b - a} video frames (supported 1..64)`);
    plan.push({ pass, frames: b - a });
  }
  return plan;
}

// ---- recorded draws ------------------------------------------------------------------------------------------------------

/**
 * Name of the function that called the adapter, from a stack string. `skip` lists the adapter's own frames.
 */
export function callerName(stack, skip) {
  for (const line of stack.split("\n").slice(1)) {
    const m = /at (?:new )?(?:async )?([^\s(]+) \(/.exec(line);
    if (!m) continue;
    const name = m[1].split(".").pop();
    if (!skip.has(name)) return name;
  }
  return "?";
}

// The replay's own frames and the Sim's `roll` helper; `rng` is the wrapper compare_snapshots.mjs passes to the Sim.
const SKIP_FRAMES = new Set(["currentCaller", "draw", "adapter", "rng", "roll"]);
function currentCaller() {
  const previous = Error.stackTraceLimit;
  Error.stackTraceLimit = 16;
  const stack = new Error().stack;
  Error.stackTraceLimit = previous;
  return callerName(stack, SKIP_FRAMES);
}

/**
 * Replays the recorded `$2DCC` tape as the Sim's generator. Each draw is matched with the next row by pass, calling Sim
 * method (when the row's call site is in `sites`, keyed by return address) and range; the result is computed by the isolated
 * model of the original routine from the row's recorded D0 / TOD byte and the model's own seed, and checked against the
 * recorded seed and result. After the first mismatch the tape is not applied any more: draws return 0 and are only counted.
 */
export function createRngReplay({ rows, sites, model, caller = currentCaller }) {
  const replay = {
    pass: 0, index: 0, calls: 0, matched: 0, unmappedSites: new Map(), divergence: null,
    get seed() { return model.seed >>> 0; },
    diverge(message) { if (!replay.divergence) replay.divergence = { pass: replay.pass, message }; },
    adapter(range) { return draw(range); },
    /** Call after pass `pass`: every recorded draw of that pass must have been taken. */
    endPass(pass) {
      const row = rows[replay.index];
      if (!replay.divergence && row && row.pass <= pass) {
        const site = sites.get(row.ret);
        replay.diverge(`pass ${pass} ended without taking tape row ${row.n} (${hex(row.ret)}${site ? ` ${site}` : ""}, range ${row.range}) recorded in pass ${row.pass}`);
      }
    },
  };
  function draw(range) {
    replay.calls++;
    if (replay.divergence) return 0;
    const fn = caller();
    const row = rows[replay.index];
    if (!row) { replay.diverge(`draw from ${fn} with range ${range}: the tape has no further row`); return 0; }
    const site = sites.get(row.ret);
    const where = `tape row ${row.n} (${hex(row.ret)}, range ${row.range}, pass ${row.pass})`;
    if (row.pass !== replay.pass) { replay.diverge(`draw from ${fn} with range ${range}: the next is ${where}${site ? ` of ${site}` : ""}`); return 0; }
    if (row.range !== range || (site !== undefined && site !== fn)) { replay.diverge(`original ${where}${site ? ` from ${site}` : ""}; remake draws range ${range} from ${fn}`); return 0; }
    if (site === undefined) replay.unmappedSites.set(row.ret, fn);
    if ((model.seed >>> 0) !== row.seedBefore) { replay.diverge(`${where}: model seed ${hex(model.seed, 8)} differs from the recorded seed before the call ${hex(row.seedBefore, 8)}`); return 0; }
    const out = model.draw(row.d0, range, row.tod);
    if ((out.seed >>> 0) !== row.seedAfter || out.result !== row.result) { replay.diverge(`${where}: model gives seed ${hex(out.seed, 8)} result ${out.result}; recorded ${hex(row.seedAfter, 8)} result ${row.result}`); return 0; }
    replay.index++;
    replay.matched++;
    return out.result;
  }
  return replay;
}

// ---- address names ---------------------------------------------------------------------------------------------------------

const names = [];
/** [start, byte length, name, element width (0 = no element), element count] */
const field = (start, name, width = 1, count = 1) => names.push({ start, end: start + width * count, name, width, count });
const block = (start, last, name) => names.push({ start, end: last + 1, name, width: 0, count: 1 });

block(0x13034, 0x130ff, "scenario graphics descriptors (sprite types 22-27)");
field(0x13100, "air plant A production", 2); field(0x13102, "air plant B production", 2); field(0x13104, "air plant A storage", 2); field(0x13106, "air plant B storage", 2);
field(0x13108, "food per worker, farm A", 2); field(0x1310a, "food per worker, farm B", 2); field(0x1310c, "power storage per flux pod", 2);
field(0x1310e, "gun A damage", 4); field(0x13112, "gun B damage", 4); field(0x13116, "ground acid base damage", 1);
field(0x13118, "daily event chance bytes", 1, 20);
field(0x13136, "free colonists", 4); field(0x1313a, "employed total", 4); field(0x1313e, "medics", 4); field(0x13142, "scientists", 4); field(0x13146, "security", 4); field(0x1314a, "total population", 4);
field(0x1314e, "trade stock row 0 (fuel)", 4); field(0x13152, "goods stock", 4, 5); field(0x13166, "stored goods weight", 4);
field(0x1316a, "market table (12 x 10 bytes)", 10, 12); field(0x131e2, "object type table (34 x 18)", 18, 34); block(0x13446, 0x13455, "$FF fill");
block(0x13456, 0x13475, "alien record"); block(0x13476, 0x135b5, "wave entries by alien level");
field(0x135b6, "spent last month", 4); field(0x135ba, "money", 4); field(0x135be, "research grant remaining", 4); field(0x135c2, "scenario index", 2);
field(0x135c4, "enemy-city order target x,y", 1, 2); field(0x135c6, "wave spawn groups (16 x $92)", 0x92, 16);
block(0x13ee6, 0x141af, "spy report records / chance tables"); field(0x141b0, "string 340 patch characters", 1, 2); field(0x141b2, "attack countdown", 1);
field(0x14234, "tradable units per good", 4, 6); field(0x14254, "own units by type 9-16", 4, 8); field(0x14274, "units that left the map by type", 4, 8);
field(0x14294, "own units lost", 4); field(0x14298, "enemy kills", 4); field(0x1429c, "own tank count", 2); field(0x1429e, "own ship count", 2); field(0x142a0, "draw-list count of the pass", 2);
field(0x142a2, "enemy ground count", 2); field(0x142a4, "enemy air count", 2); field(0x142a6, "elapsed years", 4);
field(0x142c2, "used object records", 2); field(0x142c4, "construction sites", 2); field(0x142c6, "quality of life", 4); field(0x142ca, "construction spend this month", 4); field(0x142ce, "crime level", 4);
field(0x142d2, "research funds", 4, 2); field(0x142da, "research accumulator", 4); field(0x142de, "research progress", 4);
block(0x142e2, 0x14301, "monthly statistics / income pieces"); block(0x14302, 0x14315, "previous-year statistics"); block(0x14316, 0x14329, "cumulative-year statistics");
field(0x1432a, "construction workers", 4); field(0x1432e, "births last month", 4); field(0x14332, "deaths last month", 4); field(0x14336, "event deaths", 4);
field(0x1433a, "air stock before update", 4); field(0x1433e, "food stock before", 4); field(0x14342, "fuel stored in tanks", 4); field(0x14346, "stored power / 10", 4);
field(0x1434a, "ore stock copy", 4); field(0x1434e, "air produced this month", 4); field(0x14352, "food production", 4); field(0x14356, "fuel produced this month", 4);
field(0x1435a, "power produced this month", 4); field(0x1435e, "ore produced this month", 4); field(0x14362, "population snapshot for air", 4); field(0x14366, "food consumption", 4);
field(0x1436e, "power consumed", 4); field(0x14376, "fuel consumed (running month)", 4); field(0x1437a, "ore consumed (running month)", 4);
block(0x1437e, 0x14391, "yearly consumption, previous"); field(0x14392, "yearly consumption, running (air, food, fuel, power, ore)", 4, 5);
field(0x143a6, "monthly production values (jobs screen)", 4); block(0x143aa, 0x143bd, "monthly production outputs");
field(0x143be, "farm A workers", 4); field(0x143c2, "farm B workers", 4); field(0x143c6, "job pool required", 4, 9); field(0x143ea, "job pool assigned", 4, 9); field(0x1440e, "job pool shortage", 4, 9);
field(0x14432, "goods weight capacity", 4); field(0x14436, "monthly production output", 4); field(0x1443a, "market supply", 4, 6); field(0x14452, "market demand", 4, 6);
field(0x14472, "invention bits", 4); field(0x14476, "invention queue bits", 4); field(0x1447a, "research screen message index", 2);
block(0x1449c, 0x144a3, "meteor record"); field(0x144a4, "alien frame index", 2); block(0x144a6, 0x144a7, "marker table word"); block(0x144a8, 0x144af, "alien sprite record");
field(0x144b1, "sports event bits", 1); field(0x144b2, "weeks to next sports event", 1); field(0x144b4, "starvation level", 1); field(0x144b5, "air shortage flag", 1);
field(0x144b7, "virus severity", 1); field(0x144b8, "virus remaining duration", 1); field(0x144b9, "virus severity x2", 1); field(0x144ba, "trade computer failure", 1); field(0x144bb, "eclipse weeks", 1);
field(0x144bd, "event bookmark countdown", 1); field(0x144bf, "event index", 1); field(0x144c1, "pending period bits", 1); field(0x144c2, "trade bits", 1); field(0x144c4, "overcrowding flag", 1); field(0x144c6, "security percent", 1);
field(0x144c7, "invention delay", 1); field(0x144c8, "power shortage level", 1); field(0x144c9, "pass sub-tick", 1); field(0x144cc, "retain percent per good", 4, 6);
field(0x144e4, "view x", 2); field(0x144e6, "view y", 2); field(0x144e8, "bookmark x", 2); field(0x144ea, "bookmark y", 2); field(0x144ec, "morale", 4); field(0x144f0, "pollution counter", 4);
field(0x144f4, "tax per month", 4); field(0x144f8, "next year's tax", 4); field(0x144fc, "tax display copy", 4); field(0x14500, "job pool staffing cap", 4, 9);
field(0x1453e, "scenario disk id", 2); field(0x14540, "marker pins (8 x 10 bytes)", 10, 8);
field(0x14590, "frame countdown", 1); field(0x14591, "map click mode", 1); field(0x14592, "tech level", 1); field(0x14594, "date text dd/mm/yyyy", 10);
field(0x1459f, "day", 1); field(0x145a0, "month", 1); field(0x145a1, "weekday", 1); field(0x145a2, "difficulty", 1); field(0x145a3, "own tank weapon damage", 1);

const sorted = [...names].sort((a, b) => a.start - b.start);

/** The named field that holds a state-image address: `{ name, start, width, index, count }`, or null. */
export function stateField(addr) {
  const f = sorted.find((n) => addr >= n.start && addr < n.end);
  if (!f) return null;
  const index = f.width ? Math.floor((addr - f.start) / f.width) : 0;
  return { name: f.name, start: f.width ? f.start + index * f.width : f.start, width: f.width, index, count: f.count };
}

/** Name of a state-image address; for 2- and 4-byte fields also the field value on both sides. */
export function describeStateByte(addr, orig, mine) {
  const f = stateField(addr);
  if (!f) return "(no name in game-state.md)";
  const element = f.count > 1 ? `[${f.index}]` : "";
  const offset = addr - f.start;
  let text = `${f.name}${element}${offset ? ` +${offset}` : ""}`;
  if (orig && mine && (f.width === 2 || f.width === 4)) {
    const read = (img) => { let v = 0; for (let i = 0; i < f.width; i++) v = v * 256 + img[f.start - STATE_BASE + i]; return v; };
    text += ` (field ${hex(f.start)}: original ${read(orig)}, remake ${read(mine)})`;
  }
  return text;
}

// ---- region diffing ----------------------------------------------------------------------------------------------------------

export const COMPARE = 0, DERIVED = 1, EXCLUDED = 2, UNMODELLED = 3;

/**
 * Running totals of one region over all checkpoints. `status[i]`: COMPARE (the remake holds this byte), DERIVED (compared
 * with a value derived from remake state held outside the original layout), EXCLUDED (documented; not counted), UNMODELLED
 * (the remake holds no such byte; not counted as a match, original changes since the seed are reported).
 */
export function createRegion({ id, title, base, length, describe, addrOf }) {
  return {
    id, title, base, length, describe, addrOf: addrOf ?? ((i) => base + i),
    checkpoints: 0, compared: 0, matched: 0, derived: 0, excluded: 0, unmodelled: 0,
    /** Compared bytes that the original or the remake changed since the seed: the ones a match is evidence for. */
    active: 0, activeMatched: 0, activeAddresses: new Set(),
    first: null, diffAddresses: new Map(), unmodelledChanged: new Map(), perCheckpoint: [],
  };
}

/**
 * Adds one checkpoint. All four images are `length` bytes: original and remake now, and both at the seed.
 * `at` is the checkpoint's pass number. Returns the number of differing compared bytes.
 */
export function addCheckpoint(region, { at, orig, mine, seedOrig, seedMine, status }) {
  for (const [name, a] of [["orig", orig], ["mine", mine], ["seedOrig", seedOrig], ["seedMine", seedMine], ["status", status]]) {
    if (a.length !== region.length) throw new CompareError("internal", `${region.id}: ${name} has ${a.length} bytes, expected ${region.length}`);
  }
  region.checkpoints++;
  let diffs = 0;
  for (let i = 0; i < region.length; i++) {
    const s = status[i];
    if (s === EXCLUDED) { region.excluded++; continue; }
    if (s === UNMODELLED) {
      region.unmodelled++;
      if (orig[i] !== seedOrig[i] && !region.unmodelledChanged.has(region.addrOf(i))) region.unmodelledChanged.set(region.addrOf(i), at);
      continue;
    }
    region.compared++;
    if (s === DERIVED) region.derived++;
    const same = orig[i] === mine[i];
    if (same) region.matched++;
    if (orig[i] !== seedOrig[i] || mine[i] !== seedMine[i]) {
      region.active++;
      region.activeAddresses.add(region.addrOf(i));
      if (same) region.activeMatched++;
    }
    if (!same) {
      diffs++;
      const addr = region.addrOf(i);
      if (!region.diffAddresses.has(i)) {
        const entry = { pass: at, addr, orig: orig[i], mine: mine[i], seed: seedOrig[i], name: region.describe ? region.describe(addr, orig, mine, i) : "" };
        region.diffAddresses.set(i, entry);
        if (!region.first) region.first = entry;
      }
    }
  }
  region.perCheckpoint.push({ at, diffs });
  return diffs;
}

export const formatDiff = (d) => `pass ${d.pass}: ${hex(d.addr)} ${d.name}: original ${hex(d.orig, 2)} remake ${hex(d.mine, 2)} (original at seed ${hex(d.seed, 2)})`;

/** `$39D4A-$39D4F, $39D55` style list of addresses, at most `limit` ranges. */
export function ranges(addresses, limit = 8) {
  const list = [...addresses].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(j === i ? hex(list[i]) : `${hex(list[i])}-${hex(list[j])}`);
    i = j + 1;
  }
  return out.length > limit ? `${out.slice(0, limit).join(", ")}, and ${out.length - limit} more ranges` : out.join(", ");
}

export function summaryLine(r) {
  return `${r.title}: matched ${r.matched}/${r.compared} bytes over ${r.checkpoints} checkpoint(s); changed since seed ${r.activeMatched}/${r.active}`
    + `; derived ${r.derived}, excluded ${r.excluded}, unmodelled ${r.unmodelled} (original changed ${r.unmodelledChanged.size} of those addresses)`;
}
