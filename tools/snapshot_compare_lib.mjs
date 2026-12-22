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
const INPUT_STEP = /^(move|click|rclick|press|release|cell|over|type|key)(:|$)/;
/** Steps that write into the original's RAM (tools/copperline/staging.py). */
const STAGING_STEP = /^(poke|tank|ship|pin|gun|launcher|building|invention|spawn|wave):/;

/**
 * For every snapshot-producing step of a run: how many input steps ran before it. Two snapshots with the same number have no
 * harness input between them. When the steps do not match the `count` snapshots one to one (a run that stopped early), any
 * input step makes every number different, so that nothing is compared across an unknown input.
 */
export function inputsBeforeSnapshots(steps, count) {
  return stepsBeforeSnapshots(steps, count, INPUT_STEP);
}
/**
 * The same count for staged RAM writes: a comparison may not cross one, because the remake never receives it. Steps run in
 * order, so a run that stopped early wrote the first `count` snapshots.
 */
export function stagingBeforeSnapshots(steps, count) {
  const planned = steps.filter((s) => SNAPSHOT_STEP.test(s)).length;
  return stepsBeforeSnapshots(steps, planned, STAGING_STEP).slice(0, count);
}
function stepsBeforeSnapshots(steps, count, pattern) {
  const out = [];
  let inputs = 0;
  for (const step of steps) {
    if (pattern.test(step)) inputs++;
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

/**
 * Video frames of every pass in [from, to), from the recorded pass tops. A pass whose input poll opened the build menu
 * spends the whole menu session before the next pass top; `pollFrames` (pass -> frame of that pass's poll) then gives the
 * pass its own frames only, and the menu is replayed separately from the input tape.
 */
export function passPlan(passTops, from, to, pollFrames = new Map()) {
  const frame = new Map(passTops.map((t) => [t.pass, t.frame]));
  const plan = [];
  for (let pass = from; pass < to; pass++) {
    const a = frame.get(pass), b = frame.get(pass + 1);
    if (!Number.isInteger(a) || !Number.isInteger(b)) throw new CompareError("pass-tops", `run.json has no pass top for pass ${a === undefined ? pass : pass + 1}`);
    const frames = pollFrames.has(pass) ? Math.max(1, pollFrames.get(pass) - a) : b - a;
    if (frames < 1 || frames > 64) throw new CompareError("pass-tops", `pass ${pass} lasted ${frames} video frames (supported 1..64)`);
    plan.push({ pass, frames });
  }
  return plan;
}

// ---- recorded input ------------------------------------------------------------------------------------------------------

/**
 * Key name MapScene handles for a byte of the original's key cell `$161A0` (the raw Amiga key code, bit 7 = release), or null
 * for a release and for keys the map's dispatcher `$15B4A` does not act on.
 */
export function keyName(code) {
  if (code >= 0x01 && code <= 0x08) return String(code);
  if (code >= 0x50 && code <= 0x55) return `F${code - 0x4f}`;
  return { 0x19: "p", 0x22: "d", 0x40: " " }[code] ?? null;
}

/**
 * The harness input tape (input-tape.jsonl) grouped by pass for the passes [from, to): `{ poll, keys, menu, messages }`.
 * `menu` is null or `{ events, closed, freeze, thaw }`; `freeze` / `thaw` are the video frames at which the original set and
 * cleared the countdown freeze ($156A8 bit 4) around that menu session, or null for a tape without those rows. Freeze rows of
 * other dialogs are ignored. `screen` is null or `{ kind, events, entries, closed, freeze, thaw }` for a window the harness
 * hooks (staffing, tank orders, ship orders): `events` holds its button events and the text the harness typed, in tape order (typed text carries the frame of its
 * `entry` row, when the original stored it); `entries` the levels the original stored. Every pass needs exactly one poll row.
 */
export function groupInput(rows, from, to, { gameOverPass = null } = {}) {
  const passes = new Map();
  for (let pass = from; pass < to; pass++) passes.set(pass, { pass, poll: null, keys: [], menu: null, screens: [], get screen() { return this.screens[0] ?? null; }, day: false, messages: [], pictures: 0 });
  for (const row of rows) {
    const p = passes.get(row.pass);
    if (!p) continue;
    const bad = (why) => { throw new CompareError("input-tape", `pass ${row.pass}: ${why}`); };
    const open = p.screens[p.screens.length - 1];
    if (row.ev === "poll") {
      if (p.poll) bad("two input polls");
      if (![row.x, row.y, row.frame].every(Number.isInteger) || typeof row.left !== "boolean" || typeof row.right !== "boolean") bad("malformed poll row");
      p.poll = row;
    } else if (row.ev === "key") p.keys.push(row.code);
    else if (row.ev === "menu-open") {
      if (p.menu) bad("the build menu opened twice");
      p.menu = { events: [], closed: false, freeze: null, thaw: null };
    } else if (row.ev === "menu" || row.ev === "menu-exit") {
      if (!p.menu || p.menu.closed) bad("a menu row without an open menu");
      if (row.ev === "menu") p.menu.events.push(row);
      else p.menu.closed = true;
    } else if (row.ev === "screen-open") {
      if (p.menu || (open && !open.closed)) bad("a window opened over another one");
      const dialogs = open && DIALOGS.includes(open.kind) && DIALOGS.includes(row.kind); // one day's work can raise several
      if (open && !dialogs && !(open.kind === "trade" && row.kind === "market")) bad(`a second window in one pass (${open.kind}, then ${row.kind})`);
      p.screens.push({ kind: row.kind, id: row.id ?? null, events: [], entries: [], closed: false, freeze: null, thaw: null, innerThaw: null, between: 0 });
    } else if (row.ev === "screen" || row.ev === "typed" || row.ev === "entry" || row.ev === "screen-exit") {
      if (!open || open.closed) bad(`a ${row.ev} row without an open window`);
      if (row.ev === "screen") open.events.push({ type: "mouse", row });
      else if (row.ev === "typed") open.events.push({ type: "typed", text: row.text, frame: row.frame });
      else if (row.ev === "entry") {
        open.entries.push({ pool: row.pool, value: row.value });
        // The original stores the number some frames after the harness sent it; timed holds (the market's) start here.
        const typed = open.events.findLast((e) => e.type === "typed");
        if (typed && Number.isInteger(row.frame)) typed.frame = row.frame;
      }
      else open.closed = true;
    } else if (row.ev === "picture") {
      if (open && !open.closed) open.events.push({ type: "picture", row });
      else p.pictures++;
    } else if (row.ev === "freeze" || row.ev === "thaw") {
      if (!Number.isInteger(row.frame)) bad(`malformed ${row.ev} row`);
      // Only the pair around a session is used: the freeze while it is open, the first thaw after its exit.
      const session = p.menu ?? open;
      if (session && (row.ev === "freeze" ? !session.closed : session.closed) && session[row.ev] === null) session[row.ev] = row.frame;
      else if (session && !session.closed && row.ev === "thaw") session.innerThaw = row.frame;
      else if (session && !session.closed && session.innerThaw !== null) { // the next page of the intelligence window
        session.between += row.frame - session.innerThaw;
        session.innerThaw = null;
      }
    } else if (row.ev === "day") p.day = true;
    else if (row.ev === "message") p.messages.push(row.index);
    else bad(`unknown row ${row.ev}`);
  }
  for (const p of passes.values()) {
    for (const session of p.screens) if (session.closed && session.thaw === null) session.thaw = session.innerThaw; // thawed before it returned
    if (p.pass === gameOverPass) { // the dialog came before the poll of this pass, and the pass never went on
      p.poll ??= { ...(passes.get(p.pass - 1)?.poll ?? { x: 160, y: 100, left: false, right: false }), pass: p.pass, event: false };
      continue;
    }
    if (!p.poll) throw new CompareError("input-tape", `no input poll recorded for pass ${p.pass}`);
    if (p.menu && !p.menu.closed) throw new CompareError("input-tape", `pass ${p.pass}: the menu was not closed before the capture ended`);
    if (p.screens.some((session) => !session.closed)) throw new CompareError("input-tape", `pass ${p.pass}: the window was not closed before the capture ended`);
  }
  return passes;
}

/**
 * Video frames the original's countdown counted inside a menu pass but outside the freeze: `before` between the pass's poll and
 * the freeze, `after` between the thaw and the next pass top. Both depend on how long the original took to draw, so like the
 * pass lengths they are measured from the capture. The comparator counts both for a window session, but only `before` for a
 * build-menu session: there the remake's own menu-exit delay stands for `after`. Zero for a tape without freeze / thaw rows.
 */
export function menuSlack(menu, pollFrame, nextTopFrame) {
  // The overview and the council room unpack their picture before they set the freeze bit (12 and 14 VBLs seen).
  const most = menu.kind === "overview" || menu.kind === "council" ? 40 : 8;
  if (menu.freeze === null && menu.thaw === null) return { before: 0, after: 0 };
  const before = menu.freeze - pollFrame, after = nextTopFrame - menu.thaw;
  if (menu.freeze === null || menu.thaw === null || !(before >= 0 && before <= most) || !(after >= 0 && after <= 8)) {
    throw new CompareError("input-tape", `freeze ${menu.freeze} / thaw ${menu.thaw} do not fit the pass (poll ${pollFrame}, next pass top ${nextTopFrame})`);
  }
  return { before, after };
}

/** Kinds the original opens from its daily work, before the input poll of the pass. */
export const DIALOGS = ["announce", "invention", "offer", "logfull"];

/**
 * The end of the recorded frames of a pass that opened the menu or a window: its poll, or for a dialog of the daily work the
 * pass's own frames without the frozen ones. `gameOverPass` has no next pass top; its frames end at the freeze.
 */
export function sessionFrames(passes, passTops, gameOverPass = null) {
  const frame = new Map(passTops.map((t) => [t.pass, t.frame]));
  const out = new Map();
  for (const p of passes.values()) {
    const dialogs = p.screens.filter((session) => DIALOGS.includes(session.kind));
    const over = p.pass === gameOverPass ? dialogs.pop() : null; // the last one: it never closed
    const frozen = dialogs.reduce((n, session) => n + session.thaw - session.freeze, 0);
    if (over) out.set(p.pass, over.freeze - frozen);
    else if (dialogs.length) out.set(p.pass, frame.get(p.pass + 1) - frozen);
    else if (p.menu || p.screen) out.set(p.pass, p.poll.frame);
  }
  return out;
}

/**
 * The pass in which the original raised its game over (announcement 0 or 1) and left the map loop for good, or null. No pass
 * top follows it, so nothing after it can be compared.
 */
export function gameOverPass(rows, passTops) {
  const row = rows.find((r) => r.ev === "screen-open" && r.kind === "announce" && r.id < 2);
  return row && !passTops.some((t) => t.pass > row.pass) ? row.pass : null;
}

/**
 * Pixels of a native 320x200 capture that differ from a remake frame, without the box of the pointer sprite. The log panel
 * (x 8..311, rows 171..194) is counted apart: a snapshot holds no RAM that says what it shows, so the replay cannot seed it.
 */
export function comparePixels(capture, frame, pointer) {
  const out = { compared: 0, differ: 0, masked: 0, panel: 0, box: null, first: [] };
  if (capture.width !== 320 || capture.height !== 200) throw new CompareError("capture", `a native frame is ${capture.width}x${capture.height}, expected 320x200`);
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 320; x++) {
      const dx = x - pointer.x, dy = y - pointer.y;
      if (dx >= -POINTER_BOX && dx <= POINTER_BOX && dy >= -POINTER_BOX && dy <= POINTER_BOX) { out.masked++; continue; }
      out.compared++;
      const at = (y * 320 + x) * 4, index = frame.pixels[y * 320 + x], mine = frame.palette[index];
      if (mine && capture.rgba[at] === mine[0] && capture.rgba[at + 1] === mine[1] && capture.rgba[at + 2] === mine[2]) continue;
      if (y >= 171 && y <= 194 && x >= 8 && x <= 311) { out.panel++; continue; }
      out.differ++;
      out.box = out.box ? [Math.min(out.box[0], x), Math.min(out.box[1], y), Math.max(out.box[2], x), Math.max(out.box[3], y)] : [x, y, x, y];
      if (out.first.length < 4) out.first.push({ x, y, original: [...capture.rgba.slice(at, at + 3)], remake: mine ?? null });
    }
  }
  return out;
}
const POINTER_BOX = 16;

/** First place where two `{ pass, index }` message lists differ, as text, or null. */
export function messageDifference(original, remake) {
  const show = (m) => (m ? `string ${m.index} in pass ${m.pass}` : "nothing");
  for (let i = 0; i < Math.max(original.length, remake.length); i++) {
    const a = original[i], b = remake[i];
    if (!a || !b || a.pass !== b.pass || a.index !== b.index) return `message ${i + 1}: original ${show(a)}, remake ${show(b)}`;
  }
  return null;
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
 * method (when the row's call site is in `sites`, keyed by return address: a name, or a list for code with several callers) and range; the result is computed by the isolated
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
    if (row.range !== range || (site !== undefined && !(Array.isArray(site) ? site.includes(fn) : site === fn))) { replay.diverge(`original ${where}${site ? ` from ${site}` : ""}; remake draws range ${range} from ${fn}`); return 0; }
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
