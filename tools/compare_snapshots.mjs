// Generic snapshot comparator: replays a capture of the running original (tools/copperline/snapshot.py) in the remake.
//
//   npm run build
//   node tools/compare_snapshots.mjs <capture-run-dir> [--seed LABEL] [--until LABEL] [--each] [--list N] [--pictures DIR]
//
// --pictures writes the remake's frame of every compared picture to DIR (game graphics: outside the repository only).
//
// It seeds a real MapScene from the first snapshot (or --seed), the way test/invasion-original-compare.mjs and
// test/production-original-compare.mjs do, advances it with ordinary MapScene.update() calls to every later snapshot, and
// compares the whole state image ($13034..$14633), the object records, the cell flag bytes, the map words, the entity
// lists, the mapped loop/system flags, the wave cursor and the random seed. It reports the FIRST divergence per region
// and matched/total bytes per region.
//
// Inputs taken from the capture (so agreement on them is not evidence): the seed snapshot; the number of video frames of
// every pass (run.json passTops); the recorded `$2DCC` draws (rng-tape-seg2.jsonl: caller D0 and TOD byte; the result is
// recomputed by dist/game/original-rng.js and checked against the recorded seed and result); TOD/raster rows if the capture
// has any; and, from input-tape.jsonl, what the original's input poll saw in every pass (pointer, both buttons, key cell)
// and every button event of its build-menu loop. Those are fed to MapScene.update() as ordinary input, so the remake's own
// click handling runs. The messages the original posts ($551A / $5A8C) are compared with the remake's. A capture without
// an input tape replays an idle pointer, and then a snapshot taken after a harness input step is not compared.
// The scenario graphics, strings and start data come from original/utopia-whdload Disk.1/Disk.2 (scenario 0, tutorial).
//
// Exit code: 0 every compared byte matches and the draws replayed in order; 1 at least one divergence; 2 the comparison
// could not run (usage, missing files, malformed or unsupported capture). Only compared scalars are printed. Read only.
//
// Pacing caveat: all video frames of a pass are given to the remake as VBLs before its pass body, while the original takes
// them while the pass body runs. A day or the `$2D` special bit that falls due in those frames can be consumed one pass
// apart.
//
// Build-menu exit: the VBLs between the original's thaw and the next pass top are not taken from the capture. The remake's
// own delay (`MENU_EXIT_VBLS`, main-loop.ts) runs, so a wrong delay shows in `$14590`. The VBLs between the poll and the
// freeze, and both ends of a staffing or order window, are still counted from the capture (the replay runs no `game.ts`).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadRawRngRows } from "../test/original-rng-capture.mjs";
import { RASTER_SITES, RNG_SITES, TOD_SITES, checkSiteTable, resolveSiteName, verifySiteBindings } from "../test/invasion-capture-contract.mjs";
import { decodePng, encodePng } from "../test/png-codec.mjs";
import * as lib from "./snapshot_compare_lib.mjs";

const {
  CompareError, hex, STATE_BASE, STATE_BYTES, SEED_ADDR, CURSOR_ADDR, FLAGS_BASE, FLAGS_BYTES, EFFECT_COUNT_ADDR, SPAWNER_GROUP_ADDR,
  POINTER_ADDR, LISTS_BASE, OBJ_BASE, OBJ_BYTES, FLAG_BASE, FLAG_ROW, FLAG_BYTES, MAP_BASE, MAP_ROWS, MAP_COLS, MAP_ROW_WORDS, MAP_BYTES, LISTS,
  COMPARE, DERIVED, EXCLUDED, UNMODELLED,
} = lib;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODE_CODE = { select: 1, build: 2, demolish: 3 };
const LIST_BYTES = OBJ_BASE - LISTS_BASE;

// Call sites of `$2DCC` by return address -> remake method. The invasion contract's audited table, plus the sites only
// test/production-original-compare.mjs lists and the new-game marker draw `$1148A`.
const EXTRA_SITES = [[0xa7c0, "walkEntry"], [0xa7d2, "walkEntry"], [0xa854, "marketWalk"], [0x9bd2, "births"], [0x9cb6, "deaths"], [0x10bee, "crimeMonthly"], [0xa3fe, "production"], [0x1148a, ["initializeScenarioAppearance", "eventAlienAppears"]], [0x11cbc, "bomber"]];
function rngSites() {
  const sites = new Map(Object.values(RNG_SITES).map((s) => [s.ret, s.fn]));
  for (const [ret, fn] of EXTRA_SITES) {
    if (sites.has(ret) && sites.get(ret) !== fn) throw new CompareError("internal", `site tables disagree about ${hex(ret)}: ${sites.get(ret)} / ${fn}`);
    sites.set(ret, fn);
  }
  return sites;
}

// ---- capture -------------------------------------------------------------------------------------------------------------

function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { throw new CompareError("capture", `${path.basename(file)} cannot be read (${e.code ?? e.message})`); }
  try { return JSON.parse(text); } catch (e) { throw new CompareError("capture", `${path.basename(file)}: not JSON (${e.message})`); }
}
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "").map((l, i) => {
    try { return JSON.parse(l); } catch (e) { throw new CompareError("capture", `${path.basename(file)} line ${i + 1}: not JSON`); }
  });
}

export function loadCapture(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new CompareError("capture", `${dir} is not a directory`);
  const run = readJson(path.join(dir, "run.json"));
  if (!Array.isArray(run.snapshots) || !Array.isArray(run.passTops) || !Array.isArray(run.steps)) throw new CompareError("capture", "run.json needs snapshots, passTops and steps");
  if (run.snapshots.length === 0) throw new CompareError("unsupported", `run.json lists no snapshot${run.completed === false ? " (the run did not complete)" : ""}`);
  const inputs = lib.inputsBeforeSnapshots(run.steps, run.snapshots.length);
  // Newer runs record the number of staged writes with each snapshot (a `play:` step takes many snapshots); a run without any
  // staged write needs no count.
  const staged = (run.stagingWrites ?? []).length === 0 ? run.snapshots.map(() => 0)
    : run.snapshots.every((s) => Number.isInteger(s.staged)) ? run.snapshots.map((s) => s.staged) : lib.stagingBeforeSnapshots(run.steps, run.snapshots.length);
  const snapshots = run.snapshots.map((entry, i) => {
    if (typeof entry.file !== "string" || path.basename(entry.file) !== entry.file) throw new CompareError("capture", `run.json snapshot ${i}: bad file name`);
    const snap = lib.parseSnapshot(readJson(path.join(dir, entry.file)), entry.file);
    // run.json carries pc / atPassTop also for the invasion-shaped files, which do not hold them.
    for (const key of ["label", "pass", "frame", "atPassTop", "pc"]) if (entry[key] !== undefined) snap[key] = entry[key];
    snap.inputs = inputs[i];
    snap.staged = staged[i];
    return snap;
  });
  const tapeFile = path.join(dir, "rng-tape-seg2.jsonl");
  let rows = null;
  if (fs.existsSync(tapeFile)) {
    let raw;
    try { raw = loadRawRngRows([tapeFile]); } catch (e) { throw new CompareError("tape", e.message); }
    const passOf = new Map(readJsonl(tapeFile).filter((r) => r.ev === "rng").map((r) => [r.n, r.pass]));
    rows = raw.map((r) => ({ ...r, pass: passOf.get(r.n) }));
  }
  const inputFile = path.join(dir, "input-tape.jsonl");
  const input = fs.existsSync(inputFile) ? readJsonl(inputFile) : null;
  return { dir, run, snapshots, rows, input, tod: readJsonl(path.join(dir, "tape-tod.jsonl")), raster: readJsonl(path.join(dir, "tape-raster.jsonl")), turn: readJsonl(path.join(dir, "tape-turn.jsonl")) };
}

// ---- engine ----------------------------------------------------------------------------------------------------------------

/** `UTOPIA_DIST`: another build output than the repository's dist/ (e.g. a private copy while dist/ is being rebuilt). */
const distDir = () => (process.env.UTOPIA_DIST ? path.resolve(process.env.UTOPIA_DIST) : path.join(root, "dist"));

export async function loadEngine() {
  const disk1Path = path.join(root, "original", "utopia-whdload", "Disk.1");
  const disk2Path = path.join(root, "original", "utopia-whdload", "Disk.2");
  if (!fs.existsSync(disk1Path) || !fs.existsSync(disk2Path)) throw new CompareError("original-input", "original/utopia-whdload/Disk.1 and Disk.2 are required");
  if (!fs.existsSync(path.join(distDir(), "game", "map.js"))) throw new CompareError("build", "dist/ is missing: run npm run build first");
  const mod = (p) => import(pathToFileURL(path.join(distDir(), p)).href);
  const disk1 = new Uint8Array(fs.readFileSync(disk1Path));
  const disk2 = new Uint8Array(fs.readFileSync(disk2Path));
  checkSiteTable();
  try { verifySiteBindings(disk1); } catch (e) { throw new CompareError("original-input", e.message); }
  const [scenario, sprites, strings, state, world, map, cellFlags, scene, rng] = await Promise.all([
    mod("data/scenario.js"), mod("data/sprites.js"), mod("data/gamestrings.js"), mod("game/state.js"), mod("game/world.js"), mod("game/map.js"),
    mod("game/cell-flags.js"), mod("game/disk4-scene.js"), mod("game/original-rng.js"),
  ]);
  const screens = await mod("game/screens/index.js");
  const [orders, disk4State, disk4Entities, units, sim, enemies, ships, combat] = await Promise.all([
    mod("game/screens/orders.js"), mod("data/disk4-state.js"), mod("data/disk4-entities.js"), mod("game/units.js"), mod("game/sim.js"), mod("game/enemies.js"), mod("game/ship-roster.js"), mod("data/combat.js"),
  ]);
  if (cellFlags.CELL_FLAG_BASE !== FLAG_BASE || cellFlags.CELL_FLAG_BYTES !== FLAG_BYTES || scenario.MAP_WIDTH !== MAP_COLS || scenario.MAP_HEIGHT !== MAP_ROWS) {
    throw new CompareError("layout", "the remake's cell flag / map layout differs from the one this comparator assumes");
  }
  const [buildings, announce, invention, trade, offer, logFull] = await Promise.all([mod("game/screens/buildings.js"), mod("game/announce.js"), mod("game/invention.js"), mod("game/screens/trade.js"), mod("game/offer.js"), mod("game/log-full.js")]);
  const records = scenario.readScenarioRecords(disk2);
  const sectors = (range) => disk2.subarray(range.first * 512, (range.last + 1) * 512);
  /** What belongs to one scenario (graphics, map, start data, intelligence pictures and text), by its index `$135C2`. */
  const useScenario = (index) => {
    const record = records[index];
    if (!record) throw new CompareError("unsupported", `scenario index ${index} is not on Disk.2`);
    return {
      record, scenario: index, tiles: scenario.loadTileSet(disk1, disk2, record).tiles, sprites: sprites.loadSprites(disk1, disk2, record),
      loadMap: () => scenario.loadMap(disk2, record), intelligence: { portraits: sectors(record.intel), text: sectors(record.text[0]) },
    };
  };
  return {
    disk1, disk2, useScenario, ...useScenario(0),
    createBuildingScreen: buildings.createBuildingScreen, reportRefusal: screens.reportRefusal, councilRefusal: screens.councilRefusal, MarketScreen: trade.MarketScreen,
    AnnounceScene: announce.AnnounceScene, InventionScene: invention.InventionScene, OfferScene: offer.OfferScene, LogFullScene: logFull.LogFullScene,
    strings: new strings.GameStrings(disk1, 0),
    GameState: state.GameState, World: world.World, MapScene: map.MapScene,
    readSavedView: scene.readSavedView, readSavedMarkers: scene.readSavedMarkers, createScreen: screens.createScreen,
    OriginalRngModel: rng.OriginalRngModel,
    createOrderScreen: orders.createOrderScreen, decodeDisk4State: disk4State.decodeDisk4State, decodeDisk4Entities: disk4Entities.decodeDisk4Entities,
    UnitSystem: units.UnitSystem, Sim: sim.Sim, EnemyRoster: enemies.EnemyRoster, EnemySystem: enemies.EnemySystem, ShipRoster: ships.ShipRoster, loadCombatTables: combat.loadCombatTables,
  };
}

const COUNT_WORDS = { effects: EFFECT_COUNT_ADDR, enemyAir: 0x142a4, enemyGround: 0x142a2, ships: 0x1429e, tanks: 0x1429c };
function occupied(snap, l) {
  let used = 0;
  for (let i = 0; i < l.count; i++) if (snap.byte(l.first + i * l.stride) !== 0) used++;
  return used;
}

/** Why a snapshot cannot seed a scene, or null. */
export function seedProblem(snap) {
  if (snap.atPassTop !== true) return "it is not at a pass top";
  for (const [name, addr, len] of lib.SEED_AREAS) if (!snap.covered(addr, len)) return `it does not cover the ${name}`;
  for (const [key, l] of Object.entries(LISTS)) {
    const used = occupied(snap, l);
    if (key === "effects" && used > 0) return `the ${l.title} list is not empty; there is no seeding path for it`;
    if (snap.word(COUNT_WORDS[key]) !== used) return `count word ${hex(COUNT_WORDS[key])} is ${snap.word(COUNT_WORDS[key])}, but ${used} ${l.title} slot(s) are used`;
  }
  if (snap.byte(0x156a9) & 0x04) return "the game is paused";
  if (snap.byte(0x156a8) & 0x10) return "the dialog / build-menu freeze is set";
  if (snap.byte(0x14591) !== MODE_CODE.select) return "the map click mode is not select";
  return null;
}

/**
 * A scene with units, ships or enemies at the seed. The snapshot covers the same RAM a save stores, so its records go through
 * the engine's Disk.4 decoders and rosters (disk4-load.ts), and `MapScene.fromPrepared` takes the composed graph. No Disk.4
 * file, scenario step or post-load reset is involved.
 */
function seedPopulatedScene(engine, snap, options) {
  const take = (what, result) => {
    if (!result.ok) throw new CompareError("unsupported", `${snap.what}: ${what}: ${result.error.message ?? JSON.stringify(result.error)}`);
    return result.value;
  };
  const saved = take("state", engine.decodeDisk4State({ name: "snapshot", areaA: snap.ram.slice(0x39e3a, 0x39e3a + 73 * 512), areaB: snap.bytes(STATE_BASE, STATE_BYTES).slice() }));
  const entities = take("entities", engine.decodeDisk4Entities(saved));
  const state = take("state image", engine.GameState.fromSnapshot(saved.areaB));
  const world = take("world", engine.World.fromSnapshot(state, { cells: saved.mapCells, cellFlags: saved.cellFlags, objects: saved.objects.records }));
  const tanks = take("tanks", engine.UnitSystem.fromDisk4(world.cells, world.cellFlags, entities.ownTanks.slots, state.byte(0x144c9), () => state.byte(0x14592)));
  const sim = engine.Sim.fromSnapshot(world, options.simulation);
  const enemies = take("enemies", engine.EnemyRoster.fromDisk4(world.cells, world.cellFlags, entities.enemyGround.slots, entities.enemyAir.slots));
  const ships = take("ships", engine.ShipRoster.fromDisk4(entities.ownShips.slots, { ground: entities.enemyGround.slots, air: entities.enemyAir.slots, objects: { ground: enemies.ground, air: enemies.air } }));
  const enemySystem = take("enemy system", engine.EnemySystem.fromRoster(sim, tanks, engine.loadCombatTables(engine.disk1), enemies, {}, ships));
  return take("scene", engine.MapScene.fromPrepared(engine.disk1, engine.tiles, { world, state, sim, tanks, enemySystem }, engine.strings, options));
}

function screenContext(engine, scene) {
  return {
    disk: engine.disk1, world: scene.world, sim: scene.sim, strings: engine.strings, say: (n) => scene.say(n), scroll: scene.scrollRef,
    objects: scene.objects, pressLatch: () => scene.pressLatch, intelligence: engine.intelligence, otherUnits: () => scene.enemies?.overview() ?? {},
  };
}

export function seedScene(engine, snap, rng, hardware, vblPerPass) {
  const state = new engine.GameState(engine.disk2, engine.record.block);
  const world = new engine.World(state, engine.loadMap());
  state.restore(snap.bytes(STATE_BASE, STATE_BYTES));
  const view = engine.readSavedView(state);
  if (view.clamped) throw new CompareError("unsupported", `${snap.what}: the view words lie outside the legal origin range`);
  const pins = engine.readSavedMarkers(state);
  if (!pins.ok) throw new CompareError("unsupported", `${snap.what}: ${pins.error.message}`);
  world.objects.set(snap.bytes(OBJ_BASE, OBJ_BYTES));
  world.objectCount = state.word(0x142c2);
  world.cellFlags.set(snap.bytes(FLAG_BASE, FLAG_BYTES));
  for (let y = 0; y < MAP_ROWS; y++) for (let x = 0; x < MAP_COLS; x++) world.cells[y * MAP_COLS + x] = snap.word(MAP_BASE + 2 * (y * MAP_ROW_WORDS + x));
  // The scene is built after the state is seeded (the alien handle is hydrated from $144A8 in the constructor).
  // The window a recorded click asked for; the replay builds it (as Game.openScreen does) when the pass has its session.
  const opened = { kind: null, window: null };
  let scene = null;
  const options = {
    sprites: engine.sprites, vblPerPass, simulation: { rng, hardware }, onScreen: (kind) => {
      const refusal = kind === "council" ? engine.councilRefusal(screenContext(engine, scene)) : -1; // as openCouncil
      if (refusal >= 0) scene.say(refusal);
      else opened.kind = kind;
    },
    // As Game.pickUnit: a right click in select mode builds the order window at once, or posts a refusal.
    onPick: (px, py) => {
      const pick = scene.pickObject(px, py);
      opened.window = pick ? engine.createOrderScreen(screenContext(engine, scene), pick) : null;
      if (opened.window) opened.kind = pick.kind;
    },
    // As Game.selectCell and Game.windowKey.
    onSelect: (x, y) => {
      opened.window = engine.createBuildingScreen(screenContext(engine, scene), x, y, {
        findTarget: (range, tx, ty) => scene.enemies?.findTarget(range, tx, ty) ?? null,
        launchMissile: (from, target) => scene.enemies?.launchMissile(from, target) ?? false,
      });
      if (opened.window) opened.kind = "building";
    },
    onWindowKey: (key) => {
      const refusal = engine.reportRefusal(scene.world.state);
      if (refusal >= 0) scene.say(refusal);
      else opened.kind = key.toLowerCase();
    },
  };
  const populated = Object.values(LISTS).some((l) => occupied(snap, l) > 0);
  scene = populated ? seedPopulatedScene(engine, snap, options) : new engine.MapScene(engine.disk1, engine.tiles, world, engine.strings, options);
  scene.openedWindow = opened;
  scene.onLogFull = () => {}; // a host that shows the dialog: the message then waits for dismissLogFull()
  if (!scene.objects || !scene.enemies) throw new CompareError("internal", "the scene has no object layer / enemy system");
  const sim = scene.sim;
  sim.sysFlags = snap.byte(0x156aa);
  sim.paused = false;
  sim.blastMark = (snap.byte(0x156a9) & 0x20) !== 0;
  sim.dayQueued = (snap.byte(0x156a8) & 0x80) !== 0;
  scene.objects.units.clock.sub = snap.byte(0x144c9);
  sim.aliens.restoreSpawner(snap.byte(SPAWNER_GROUP_ADDR), snap.word(CURSOR_ADDR));
  scene.scrollX = view.x;
  scene.scrollY = view.y;
  scene.objects.restoreMarkers(pins.value);
  // $142AA: the item last picked in the build menu. The original keeps it after the selection is gone; the next opening overwrites it.
  const pending = snap.long(0x142aa);
  for (let type = 0; pending !== 0 && type < 34; type++) if (world.typeAddress(type) === snap.long(0x142ae)) scene.controls.pending = { tile: pending, type };
  // Raw +$16 of every fixed enemy slot, free ones included (enemies.md 3b): the slot owns the pointer.
  for (let i = 0; i < LISTS.enemyGround.count; i++) scene.enemies.groundFlagPointers[i] = snap.long(LISTS.enemyGround.first + i * LISTS.enemyGround.stride + 0x16);
  for (let i = 0; i < LISTS.enemyAir.count; i++) scene.enemies.airFlagPointers[i] = snap.long(LISTS.enemyAir.first + i * LISTS.enemyAir.stride + 0x16);
  return scene;
}

// ---- images of one side ------------------------------------------------------------------------------------------------------

const putBytes = (image, at, value, width) => { for (let i = 0; i < width; i++) image[at + i] = Math.floor(value / 256 ** (width - 1 - i)) & 0xff; };

function stateImage(scene, cp) {
  const image = scene.world.state.snapshot();
  const status = new Uint8Array(STATE_BYTES); // COMPARE
  const derive = (addr, value, width = 1) => {
    putBytes(image, addr - STATE_BASE, value, width);
    status.fill(DERIVED, addr - STATE_BASE, addr - STATE_BASE + width);
  };
  derive(0x144c9, cp.passClock.sub);
  derive(0x144e4, cp.view.x, 2);
  derive(0x144e6, cp.view.y, 2);
  cp.markers.forEach((m, i) => {
    if (m.y !== 0xff) derive(0x14540 + 10 * i + 1, m.x);
    derive(0x14540 + 10 * i + 2, m.y);
  });
  // $144B0: one bit per pin in use, set and cleared with the pin's y ($316E, $31BC, $324C).
  derive(0x144b0, cp.markers.reduce((mask, m, i) => mask | (m.y !== 0xff ? 1 << i : 0), 0));
  derive(0x14591, MODE_CODE[scene.controls.mode] ?? 0xff);
  // $142AA/$142AE: the build menu's pending item; $142B2/$142B6: the selection (tile long, type-entry address long).
  for (const [addr, item] of [[0x142aa, scene.controls.menuState.pending], [0x142b2, scene.controls.selection]]) {
    derive(addr, item?.tile ?? 0, 4);
    derive(addr + 4, item ? scene.world.typeAddress(item.type) : 0, 4);
  }
  const date = cp.time.dateText;
  if (date.length !== 10) throw new CompareError("internal", `dateText() returned ${date.length} characters, expected 10`);
  for (let i = 0; i < 10; i++) derive(0x14594 + i, date.charCodeAt(i));
  status[0x14590 - STATE_BASE] = EXCLUDED; // pacing input, checked as a premise
  return { image, status };
}

/** The remake's bytes of the entity lists, laid out as in the original, with what it holds marked per byte. */
function listImage(snap, cp) {
  const image = new Uint8Array(LIST_BYTES);
  const status = new Uint8Array(LIST_BYTES).fill(UNMODELLED);
  const eachList = (l, slots, encode, always) => {
    for (let i = 0; i < l.count; i++) {
      const at = l.first - LISTS_BASE + i * l.stride;
      const record = slots[i];
      const originalType = snap.byte(l.first + i * l.stride);
      image[at] = record ? record.type & 0xff : 0;
      status[at] = COMPARE;
      const put = (offset, value, width = 1) => {
        if (value === null || value === undefined) return;
        putBytes(image, at + offset, value < 0 ? value + 256 ** width : value, width);
        status.fill(record && originalType !== 0 ? COMPARE : EXCLUDED, at + offset, at + offset + width);
      };
      if (record) encode(record, put);
      else if (originalType !== 0) status.fill(EXCLUDED, at + 1, at + l.stride); // only the occupancy byte is compared
      if (always) {
        const [offset, value, width] = always(i);
        putBytes(image, at + offset, value, width);
        status.fill(COMPARE, at + offset, at + offset + width);
      }
    }
  };
  const common = (r, put) => {
    [[1, r.x], [2, r.y], [3, r.dx], [4, r.dy], [5, r.dir], [8, r.hp], [0xa, r.tech], [0xb, r.targetX], [0xc, r.targetY]].forEach(([o, v]) => put(o, v));
  };
  const tank = (r, put) => {
    common(r, put);
    put(6, r.vx); put(7, r.vy); put(9, r.control);
    r.recent.forEach((v, k) => put(0x10 + k, v));
    put(0x14, r.reservation?.pointer, 4);
  };
  const enemy = (r, put) => {
    common(r, put);
    put(6, r.vx); put(7, r.vy);
    put(9, r.list === "ground" ? (r.waiting ? 0x80 : 0) | (r.mode & 0x7f) : r.mode);
    put(0xd, r.steps); put(0xe, r.bombChance); put(0xf, r.damage);
    if (r.list === "ground") r.recent.forEach((v, k) => put(0x10 + k, v));
    else put(0x10, r.lift);
    put(0x13, r.crusher ? (r.crusher.toggle ? 0x80 : 0) | r.crusher.counter : r.aux);
    put(0x14, r.crusher ? r.crusher.anim : r.byte14);
    put(0x15, r.byte15);
  };
  const ship = (r, put) => {
    common(r, put);
    put(9, r.mode); put(0x10, r.lift);
    if (r.kind === "ship") { put(0xd, r.cls); put(0xe, r.fuel, 2); }
    else put(0xd, r.target ? r.target.address : null, 3);
    if (r.extra) { put(6, r.extra.vx); put(7, r.extra.vy); put(0x11, r.extra.next); put(0x12, r.extra.turn); put(0x14, r.extra.reservation?.pointer, 4); }
  };
  const effect = (r, put) => { put(1, r.x); put(2, r.y); put(5, r.frame); put(6, r.lift); };
  eachList(LISTS.effects, cp.queues.effectSlots, effect);
  eachList(LISTS.enemyAir, cp.enemies.air, enemy, (i) => [0x16, cp.enemies.airFlagPointers[i] >>> 0, 4]);
  eachList(LISTS.enemyGround, cp.enemies.ground, enemy, (i) => [0x16, cp.enemies.groundFlagPointers[i] >>> 0, 4]);
  eachList(LISTS.ships, cp.ships, ship);
  eachList(LISTS.tanks, cp.tanks, tank);
  return { image, status };
}

function describeListByte(addr) {
  for (const l of Object.values(LISTS)) {
    const offset = addr - l.first;
    if (offset >= 0 && offset < l.count * l.stride) return `${l.title} slot ${Math.floor(offset / l.stride)} +$${(offset % l.stride).toString(16).toUpperCase()}`;
  }
  return "effect list header";
}

const FLAG_FIELDS = [
  { addr: 0x156a8, name: "bit 7 day queued", orig: (s) => (s.byte(0x156a8) >> 7) & 1, mine: (c) => Number(c.time.dayQueued) },
  { addr: 0x156a9, name: "bit 2 paused", orig: (s) => (s.byte(0x156a9) >> 2) & 1, mine: (c) => Number(c.time.paused) },
  { addr: 0x156a9, name: "bit 5 blast mark", orig: (s) => (s.byte(0x156a9) >> 5) & 1, mine: (c) => Number(c.time.blastMark) },
  { addr: 0x156a9, name: "bit 6 enemy tick", orig: (s) => (s.byte(0x156a9) >> 6) & 1, mine: (c) => Number(c.passClock.enemyTick), afterSeed: true },
  { addr: 0x156a9, name: "bit 7 move tick", orig: (s) => (s.byte(0x156a9) >> 7) & 1, mine: (c) => Number(c.passClock.moveTick), afterSeed: true },
  { addr: 0x156aa, name: "system flags", orig: (s) => s.byte(0x156aa), mine: (c) => c.time.sysFlags & 0xff },
  { addr: 0x156ae, name: "effect count, high byte", orig: (s) => s.byte(0x156ae), mine: (c) => c.queues.effectCount >> 8 },
  { addr: 0x156af, name: "effect count, low byte", orig: (s) => s.byte(0x156af), mine: (c) => c.queues.effectCount & 0xff },
  { addr: SPAWNER_GROUP_ADDR, name: "spawner group", orig: (s) => s.byte(SPAWNER_GROUP_ADDR), mine: (c, scene) => scene.sim.aliens.spawner.groupIndex },
];
// Bits of $156A8..$156B3 the comparison does not hold, per byte offset.
const UNMAPPED_MASK = [0x7f, 0x1b, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0xff, 0xff, 0x00, 0xff];

export function regions() {
  const make = (id, title, base, length, describe, addrOf) => lib.createRegion({ id, title, base, length, describe, addrOf });
  return {
    state: make("state", "state image $13034-$14633", STATE_BASE, STATE_BYTES, (addr, orig, mine) => lib.describeStateByte(addr, orig, mine)),
    objects: make("objects", "object records $3B466", OBJ_BASE, OBJ_BYTES, (addr) => `object record ${Math.floor((addr - OBJ_BASE) / 8)} +${(addr - OBJ_BASE) % 8}`),
    flags: make("flags", "cell flag bytes $3D3A6", FLAG_BASE, FLAG_BYTES, (addr) => `flag byte of cell ${(addr - FLAG_BASE) % FLAG_ROW},${Math.floor((addr - FLAG_BASE) / FLAG_ROW)}`),
    map: make("map", "map words $3F256", MAP_BASE, MAP_BYTES, (addr, orig, mine) => {
      const at = addr - MAP_BASE, word = at & ~1, cell = at >> 1;
      const value = (img) => ((img[word] << 8) | img[word + 1]);
      return `map word of cell ${cell % MAP_ROW_WORDS},${Math.floor(cell / MAP_ROW_WORDS)} (original ${hex(value(orig), 4)}, remake ${hex(value(mine), 4)})`;
    }),
    lists: make("lists", "entity lists $39D42-$3B465", LISTS_BASE, LIST_BYTES, (addr) => describeListByte(addr)),
    loop: make("loop", "mapped loop/system fields $156A8-$156B2 (counted per field)", FLAGS_BASE, FLAG_FIELDS.length, (addr, o, m, i) => FLAG_FIELDS[i].name, (i) => FLAG_FIELDS[i].addr),
    cursor: make("cursor", "wave cursor $12A94", CURSOR_ADDR, 2, () => "wave queue cursor"),
    seed: make("seed", "random seed $2EA0 (remake side: replayed model)", SEED_ADDR, 4, () => "random seed"),
  };
}

/** Both sides of every region the snapshot covers. */
export function images(snap, scene, replaySeed, isSeed) {
  const cp = scene.captureCheckpoint({ includeObjectRecords: false, includeCells: false });
  const out = {};
  const add = (id, base, length, mine, status) => { if (snap.covered(base, length)) out[id] = { orig: snap.bytes(base, length).slice(), mine, status: status ?? new Uint8Array(length) }; };
  const state = stateImage(scene, cp);
  add("state", STATE_BASE, STATE_BYTES, state.image, state.status);
  add("objects", OBJ_BASE, OBJ_BYTES, scene.world.objects.slice());
  add("flags", FLAG_BASE, FLAG_BYTES, scene.world.cellFlags.slice());
  const map = new Uint8Array(MAP_BYTES), mapStatus = new Uint8Array(MAP_BYTES);
  for (let y = 0; y < MAP_ROWS; y++) {
    for (let x = 0; x < MAP_ROW_WORDS; x++) {
      const at = 2 * (y * MAP_ROW_WORDS + x);
      if (x >= MAP_COLS) { mapStatus[at] = mapStatus[at + 1] = UNMODELLED; continue; }
      putBytes(map, at, scene.world.cells[y * MAP_COLS + x], 2);
    }
  }
  add("map", MAP_BASE, MAP_BYTES, map, mapStatus);
  if (snap.covered(LISTS_BASE, LIST_BYTES)) { const lists = listImage(snap, cp); add("lists", LISTS_BASE, LIST_BYTES, lists.image, lists.status); }
  if (snap.covered(FLAGS_BASE, FLAGS_BYTES)) {
    out.loop = {
      orig: Uint8Array.from(FLAG_FIELDS, (f) => f.orig(snap)),
      mine: Uint8Array.from(FLAG_FIELDS, (f) => f.mine(cp, scene)),
      status: Uint8Array.from(FLAG_FIELDS, (f) => (isSeed && f.afterSeed ? EXCLUDED : COMPARE)),
    };
  }
  const cursor = new Uint8Array(2);
  putBytes(cursor, 0, scene.sim.aliens.spawner.cursor, 2);
  add("cursor", CURSOR_ADDR, 2, cursor);
  if (replaySeed !== null) { const seed = new Uint8Array(4); putBytes(seed, 0, replaySeed, 4); add("seed", SEED_ADDR, 4, seed); }
  return out;
}

// ---- run -------------------------------------------------------------------------------------------------------------------

function selectCheckpoints(capture, seedLabel, untilLabel) {
  const index = (label) => {
    const i = capture.snapshots.findIndex((s) => s.label === label);
    if (i < 0) throw new CompareError("usage", `no snapshot labelled ${label} (have: ${capture.snapshots.map((s) => s.label).join(", ")})`);
    return i;
  };
  const from = seedLabel === undefined ? 0 : index(seedLabel);
  const to = untilLabel === undefined ? capture.snapshots.length - 1 : index(untilLabel);
  const seed = capture.snapshots[from];
  const problem = seedProblem(seed);
  if (problem) throw new CompareError("unsupported", `${seed.what} cannot seed a scene: ${problem}`);
  const targets = [], skipped = [];
  for (const snap of capture.snapshots.slice(from + 1, to + 1)) {
    if (capture.input === null && snap.inputs !== seed.inputs) { skipped.push({ snap, reason: "the harness applied input between the seed and it and recorded no input tape" }); continue; }
    const at = lib.checkpointPass(snap);
    if (!at.ok) { skipped.push({ snap, reason: at.reason }); continue; }
    if (snap.staged !== seed.staged) { skipped.push({ snap, reason: "RAM was staged between the seed and it" }); continue; }
    if (at.pass < seed.pass) { skipped.push({ snap, reason: "earlier than the seed" }); continue; }
    // A stop before the poll matches the end of that pass only when the poll did nothing.
    if (at.midPass && capture.input?.some((r) => r.pass === snap.pass && ((r.ev === "poll" && r.event) || r.ev === "key"))) { skipped.push({ snap, reason: "stopped before an input poll that acted" }); continue; }
    targets.push({ snap, pass: at.pass, midPass: at.midPass });
  }
  targets.sort((a, b) => a.pass - b.pass);
  return { seed, targets, skipped };
}

export function runComparison(baseEngine, capture, { seedLabel, untilLabel, picturesDir } = {}) {
  const { seed, targets, skipped } = selectCheckpoints(capture, seedLabel, untilLabel);
  const scenario = seed.covered(0x135c2, 2) ? seed.word(0x135c2) : 0;
  const engine = scenario === 0 ? baseEngine : { ...baseEngine, ...baseEngine.useScenario(scenario) };
  // The original left the map loop for good: replay up to and including the pass of its game over dialog.
  const gameOverPass = untilLabel === undefined && capture.input ? lib.gameOverPass(capture.input, capture.run.passTops) : null;
  if (gameOverPass !== null && gameOverPass >= seed.pass) targets.push({ snap: null, pass: gameOverPass + 1, midPass: false });
  if (targets.length === 0) throw new CompareError("unsupported", `no comparable snapshot after ${seed.label}`);
  if (capture.rows === null) throw new CompareError("unsupported", "the capture has no rng-tape-seg2.jsonl (record it with --tape)");
  const lastPass = targets[targets.length - 1].pass;
  const taped = capture.input === null ? null : lib.groupInput(capture.input, seed.pass, lastPass, { gameOverPass });
  const menuFrames = taped === null ? new Map() : lib.sessionFrames(taped, capture.run.passTops, gameOverPass);
  const plan = lib.passPlan(gameOverPass === null ? capture.run.passTops : [...capture.run.passTops, { pass: gameOverPass + 1, frame: menuFrames.get(gameOverPass) }], seed.pass, lastPass, menuFrames);
  // One more than the longest pass, so that the updates after a modal-return pass cannot complete a second pass.
  const vblPerPass = plan.reduce((v, p) => Math.max(v, p.frames), 1) + 1;
  const rows = capture.rows.filter((r) => Number.isInteger(r.pass) && r.pass >= seed.pass);
  const seedValue = seed.covered(SEED_ADDR, 4) ? seed.long(SEED_ADDR) : rows[0]?.seedBefore ?? null;
  const replay = lib.createRngReplay({ rows, sites: rngSites(), model: new engine.OriginalRngModel(seedValue ?? 0) });
  replay.pass = seed.pass;

  // TOD / raster rows (invasion shapes): consumed in order, matched by site table and pass.
  const hardwareProblems = [];
  const hardwareReader = (kind, tape, sites) => {
    const list = tape.filter((r) => r.pass >= seed.pass);
    let next = 0;
    return () => {
      const row = list[next];
      const label = row ? resolveSiteName(sites, row.site) : null;
      if (!row || row.pass !== replay.pass || label === null) {
        hardwareProblems.push(`pass ${replay.pass}: the remake read ${kind}; ${row ? `the next recorded read is ${row.site} in pass ${row.pass}` : "the capture has no further recorded read"}`);
        return 0;
      }
      next++;
      return row.value;
    };
  };
  const hardware = { todLow: hardwareReader("TOD", capture.tod, TOD_SITES), rasterParity: hardwareReader("raster parity", capture.raster, RASTER_SITES) };
  const rng = (range) => replay.adapter(range);
  const scene = seedScene(engine, seed, rng, hardware, vblPerPass);
  // $6E4A / $70EC: the first turn direction of a new gun, a raster read too. Captures without that tape keep the remake's own stream.
  if (capture.turn?.length) {
    const read = hardwareReader("gun turn parity", capture.turn, { "gun-turn-raster": true });
    scene.world.nextSolarPhase = () => read() !== 0;
  }

  const model = () => (seedValue === null ? null : replay.seed);
  const totals = regions();
  const readBack = regions();
  const seedImages = images(seed, scene, model(), true);
  for (const [id, img] of Object.entries(seedImages)) {
    lib.addCheckpoint(readBack[id], { at: seed.pass, orig: img.orig, mine: img.mine, seedOrig: img.orig, seedMine: img.mine, status: img.status });
  }

  const pointer = seed.covered(POINTER_ADDR, 4) ? [seed.word(POINTER_ADDR), seed.word(POINTER_ADDR + 2)] : [160, 100];
  const inputOf = (row, keys = []) => (row === undefined
    ? { leftButton: false, rightButton: false, pointerX: pointer[0], pointerY: pointer[1], keys: [] }
    : { leftButton: row.left, rightButton: row.right, pointerX: row.x, pointerY: row.y, keys });
  const messages = { original: [], remake: [] };
  const inputProblems = [];
  const replayed = { events: 0, keys: 0, menus: 0, menuEvents: 0, slack: 0, exitDelays: [], windows: 0, windowEvents: 0, lateDays: 0, typed: [], offers: [], dialogs: 0 };
  // $142BA/$142BC: the cell of the last map click, a scratch pair the remake does not keep. Listed as unmodelled once a
  // click was recorded; without one it stays compared.
  const clicked = (capture.input ?? []).some((r) => r.ev === "poll" && r.left === true);
  const dayRows = (capture.input ?? []).some((r) => r.ev === "day");
  const topFrame = new Map(capture.run.passTops.map((t) => [t.pass, t.frame]));
  const countVbls = (n) => { for (let i = 0; i < n; i++) scene.sim.countFrame(false); replayed.slack += n; };
  const pictures = [];
  let gameOver = null;
  const pictureFile = (name) => {
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new CompareError("input-tape", `bad picture name ${JSON.stringify(name)}`);
    const file = path.join(capture.dir, "screens", `${name}.png`);
    if (!fs.existsSync(file)) throw new CompareError("capture", `screens/${name}.png is missing`);
    return decodePng(fs.readFileSync(file));
  };
  const comparePicture = (row, frame, extra) => {
    if (picturesDir !== undefined) {
      const rgba = new Uint8Array(320 * 200 * 4);
      frame.pixels.forEach((p, i) => { const c = frame.palette[p] ?? [255, 0, 255]; rgba.set([c[0], c[1], c[2], 255], 4 * i); });
      fs.writeFileSync(path.join(picturesDir, `${row.name}.png`), encodePng(320, 200, rgba));
    }
    pictures.push({ pass: row.pass, name: row.name, ...extra, ...lib.comparePixels(pictureFile(row.name), frame, row) });
  };
  // The windows of a pass over the frozen map: the remake's own screen objects get the recorded button events and typed text.
  const replayWindows = (pass, here, sessions = here.screens) => {
    const first = sessions[0], final = sessions[sessions.length - 1];
    const dialog = lib.DIALOGS.includes(first.kind);
    const map = scene.screen, frozen = map.pixels.slice(), palette = map.palette;
    let window = scene.openedWindow.window;
    scene.openedWindow.window = null;
    let answer = null;
    if (first.kind === "offer") {
      const view = new engine.OfferScene(engine.disk1, engine.strings, scene.sim.pending.offer);
      const draw = () => { map.pixels.set(frozen); view.draw(map); return map; }; // as Game.update, case "offer"
      window = { update: (input) => { answer = view.update(input); return answer === null ? "running" : "close"; }, frame: draw };
    } else if (first.kind === "logfull") {
      const view = new engine.LogFullScene(engine.disk1, engine.strings, map);
      window = { update: (input) => (view.update(input) ? "close" : "running"), frame: () => view.screen };
    } else if (first.kind === "announce" || first.kind === "invention") {
      const Dialog = first.kind === "announce" ? engine.AnnounceScene : engine.InventionScene;
      const view = new Dialog(engine.disk1, engine.strings, map, first.id);
      window = { update: (input) => (view.update(input) ? "close" : "running"), frame: () => view.screen };
    } else window ??= engine.createScreen(first.kind, screenContext(engine, scene));
    // As Game.update: the frozen frame, then the window over it.
    const frame = window.frame ?? (() => { map.pixels.set(frozen); window.draw(map); return map; });
    const slack = dialog ? { before: 0, after: 0 } : lib.menuSlack({ kind: first.kind, freeze: first.freeze, thaw: final.thaw }, here.poll.frame, topFrame.get(pass + 1));
    countVbls(slack.before);
    let result = "running", at = first.freeze ?? here.poll.frame;
    sessions.forEach((session, i) => {
      const paced = !["tank", "ship", "staff"].includes(session.kind);
      if (i > 0) {
        countVbls(session.freeze - sessions[i - 1].thaw);
        if (result === "close") { inputProblems.push(`pass ${pass}: the original went on to the ${session.kind} window; the remake's closed`); return; }
      }
      // The first frame after opening. A window that opens on the press of the poll starts with that button down.
      let last = i > 0 || paced ? { ...here.poll, ...(i > 0 ? { left: false, right: false } : {}) } : { x: here.poll.x, y: here.poll.y, left: false, right: false };
      result = window.update(inputOf(last));
      replayed.windows++;
      for (const event of session.events) {
        if (result === "close") { inputProblems.push(`pass ${pass}: the remake closed the window before the original did`); return; }
        const when = event.frame ?? event.row.frame;
        // The frames in between, with the buttons as they are (the market shows a result for 76 frames without polling).
        for (let k = Math.min(200, when - at - 1); paced && k > 0; k--) result = window.update(inputOf(last));
        at = when;
        if (window.blinkPending) result = window.update(inputOf(last)); // the overview polls nothing while its blink waits for a VBL
        if (event.type === "typed") {
          replayed.typed.push(event.text);
          result = window.update(inputOf(last, [...event.text].map((c) => (c === "\n" ? "Enter" : c))));
        } else if (event.type === "picture") {
          // The overview's pins blink every 10 VBLs or so; the phase depends on idle loop speed, which is not modelled exactly. The
          // other phase is accepted, and said.
          const drawn = frame();
          if (session.kind === "overview" && window.pinsDrawn !== undefined && lib.comparePixels(pictureFile(event.row.name), drawn, event.row).differ > 0) {
            window.pinsShown = !window.pinsShown;
            const other = lib.comparePixels(pictureFile(event.row.name), frame(), event.row).differ === 0;
            if (other) comparePicture(event.row, frame(), { kind: session.kind, otherPhase: true });
            window.pinsShown = !window.pinsShown;
            if (other) continue;
          }
          comparePicture(event.row, frame(), { kind: session.kind });
        } else {
          last = event.row;
          result = window.update(inputOf(event.row));
          replayed.windowEvents++;
        }
      }
      // A window that waits for a VBL (the overview's pin blink) sees its last event only afterwards: run on to the thaw.
      for (let k = Math.min(200, (session.thaw ?? at) - at); paced && k > 0 && result !== "close"; k--) result = window.update(inputOf(last));
      // Premise: the original stored what the harness typed (otherwise the two sides were not given the same input).
      const sent = session.events.filter((e) => e.type === "typed").map((e) => Number.parseInt(e.text, 10));
      const stored = session.entries.map((e) => e.value);
      if (JSON.stringify(sent) !== JSON.stringify(stored)) inputProblems.push(`pass ${pass}: the harness typed ${sent.join(", ") || "nothing"}; the original stored ${stored.join(", ") || "nothing"}`);
    });
    if (result !== "close" && inputProblems.length === 0) inputProblems.push(`pass ${pass}: the original left the ${final.kind} window; the remake's is still open`);
    map.pixels.set(frozen);
    map.palette = palette;
    if (first.kind === "offer" && result === "close") { replayed.offers.push({ pass, accepted: answer }); scene.sim.resolveOffer(answer); }
    if (first.kind === "logfull" && result === "close") scene.dismissLogFull();
    countVbls(slack.after + sessions.reduce((n, session) => n + session.between, 0));
  };
  const premises = { countdown: [], pointerMoved: [] };
  const unmappedFlags = new Map();
  const results = [];
  let pass = seed.pass;
  let planAt = 0;
  // VBLs the original counted after its thaw in the build-menu session of the pass before; null when there was none.
  let menuExit = null;
  // VBLs of the remake's own menu-exit delay that have not run yet (it runs with the pass that follows the menu).
  const exitDelay = () => (menuExit === null ? 0 : scene.loop.vblPerPass - scene.loop.updatesIntoPass);
  // The remake's message requests, tagged with the pass (MessageLog's passive observer; PATCHED_TEXT_MESSAGE is -1).
  scene.messages.observer = (index) => { if (index >= 0) messages.remake.push({ pass, index }); };
  for (const target of targets) {
    for (; pass < target.pass && inputProblems.length === 0; pass++, planAt++) {
      const frames = plan[planAt].frames;
      replay.pass = pass;
      const here = taped?.get(pass);
      const keys = (here?.keys ?? []).map(lib.keyName).filter((k) => k !== null);
      const before = scene.loop.passes;
      // VBLs after the pass body. A poll that opened the menu or a window froze the map: those VBLs came before it and are
      // only counted here. They carry the next pass's buttons, so that nothing is latched that its poll did not see.
      const rest = (count) => {
        for (let k = 0; k < count; k++) {
          if (scene.controls.menuVisible || scene.openedWindow.kind !== null) scene.sim.countFrame(false);
          else scene.update(inputOf((taped?.get(pass + 1) ?? here)?.poll));
        }
      };
      if (menuExit !== null) {
        // The pass after the build menu: the remake's own delay runs up to its pass body, then the recorded frames of the pass.
        const delay = exitDelay();
        replayed.exitDelays.push({ pass, remake: delay, original: menuExit });
        menuExit = null;
        for (let k = 1; k <= delay; k++) {
          scene.update(inputOf(here?.poll, k === delay ? keys : []));
          if (scene.loop.passes !== before + (k === delay ? 1 : 0)) throw new CompareError("internal", `pacing failed at the pass after the menu, pass ${pass}, update ${k}/${delay}`);
        }
        rest(frames);
        if (scene.loop.passes !== before + 1) throw new CompareError("internal", `pacing failed at the pass after the menu, pass ${pass}`);
      } else if (scene.loop.immediatePassPending) {
        // A build without the menu-exit delay: the pass runs before its first VBL, in the first update.
        scene.update(inputOf(here?.poll, keys));
        rest(frames - 1);
        if (scene.loop.passes !== before + 1) throw new CompareError("internal", `pacing failed at the immediate pass, pass ${pass}`);
      } else {
        // Where in a pass the original's date check ($4D1C) falls depends on its drawing load. A countdown that ends after
        // the check is seen one pass later. The tape records the pass of each date step ("day" rows); when the countdown
        // ends in this pass and the original did not step the date in it, the pass completes before that VBL.
        const left = scene.world.state.byte(0x14590);
        const late = dayRows && left > 1 && left <= frames && !here.day && !scene.sim.dayQueued;
        const work = late ? left - 1 : frames;
        replayed.lateDays += Number(late);
        scene.loop.restoreAt(scene.loop.passes * vblPerPass + (vblPerPass - work));
        const at = scene.loop.passes;
        for (let k = 1; k <= work; k++) {
          scene.update(inputOf(here?.poll, k === work ? keys : []));
          if (scene.loop.passes !== at + (k === work ? 1 : 0)) throw new CompareError("internal", `pacing failed at pass ${pass}, update ${k}/${work}`);
        }
        rest(frames - work);
      }
      if (here) {
        replayed.events += Number(here.poll.event === true);
        replayed.keys += keys.length;
        for (const index of here.messages) messages.original.push({ pass, index });
      }
      if (here?.menu) {
        if (!scene.controls.menuVisible) inputProblems.push(`pass ${pass}: the original's poll opened the build menu (pointer ${here.poll.x},${here.poll.y}); the remake's did not`);
        else {
          replayed.menus++;
          const slack = lib.menuSlack(here.menu, here.poll.frame, topFrame.get(pass + 1));
          countVbls(slack.before);
          for (const row of here.menu.events) {
            if (!scene.controls.menuVisible) { inputProblems.push(`pass ${pass}: the remake left the build menu before the original did`); break; }
            scene.update(inputOf(row));
            replayed.menuEvents++;
          }
          if (scene.controls.menuVisible) inputProblems.push(`pass ${pass}: the original left the build menu; the remake's is still open`);
          // The VBLs from the thaw to the next pass top are the remake's own (`resumeAfterVbls`); the captured number is only reported.
          menuExit = slack.after;
        }
      } else if (scene.controls.menuVisible) inputProblems.push(`pass ${pass}: the remake opened the build menu; the original did not`);
      const asked = scene.openedWindow.kind;
      scene.openedWindow.kind = null;
      // As Game.updateMap and openWaitingDialog: the dialogs of the daily work.
      const sessions = here?.screens ?? [];
      const dialogs = sessions.filter((session) => lib.DIALOGS.includes(session.kind));
      const queue = [];
      const nextDialog = () => {
        for (const event of scene.sim.events.splice(0)) {
          if (event.kind === "invention") scene.announceInvention(event.bit);
          if (event.kind === "invention" || event.kind === "announce") queue.push({ kind: event.kind, id: event.kind === "invention" ? event.bit : event.id });
        }
        if (scene.logFullPending) return { kind: "logfull", id: null };
        return queue.shift() ?? (scene.sim.pending ? { kind: "offer", id: null } : null);
      };
      for (const session of dialogs) {
        const mine = nextDialog();
        const name = (d) => (d === null ? "nothing" : `${d.kind}${d.id === null ? "" : ` ${d.id}`}`);
        if (pass === gameOverPass && session === dialogs[dialogs.length - 1]) {
          gameOver = { pass, original: session.id, remake: mine?.kind === "announce" && scene.sim.gameOver ? mine.id : null };
          for (const event of session.events) if (event.type === "picture" && gameOver.remake !== null) {
            const view = new engine.AnnounceScene(engine.disk1, engine.strings, scene.screen, mine.id);
            comparePicture(event.row, view.screen, { kind: "announce" });
          }
          if (gameOver.remake !== gameOver.original) inputProblems.push(`pass ${pass}: the original raised game over (announcement ${session.id}); the remake ${gameOver.remake === null ? "did not" : `raised ${gameOver.remake}`}`);
        } else if (mine === null || mine.kind !== session.kind || mine.id !== session.id) inputProblems.push(`pass ${pass}: the original's daily work raised ${name(session)}; the remake's ${name(mine)}`);
        else { replayWindows(pass, here, [session]); replayed.dialogs++; }
        if (inputProblems.length) break;
      }
      if (inputProblems.length === 0) {
        const extra = nextDialog();
        if (extra !== null) inputProblems.push(`pass ${pass}: the remake raised the ${extra.kind} dialog${extra.id === null ? "" : ` ${extra.id}`}; the original did not`);
        const windows = sessions.filter((session) => !lib.DIALOGS.includes(session.kind));
        if (windows.length === 0) { if (asked !== null) inputProblems.push(`pass ${pass}: the remake asked for the ${asked} window; the original opened none`); }
        else if (asked !== windows[0].kind) inputProblems.push(`pass ${pass}: the original's poll opened the ${windows[0].kind} window; the remake asked for ${asked ?? "none"}`);
        else replayWindows(pass, here, windows);
      }
      replay.endPass(pass);
    }
    if (inputProblems.length) break;
    if (target.snap === null) break;
    const snap = target.snap;
    const now = images(snap, scene, model(), false);
    if (clicked) now.state.status.fill(UNMODELLED, 0x142ba - STATE_BASE, 0x142be - STATE_BASE);
    const diffs = {};
    for (const [id, img] of Object.entries(now)) {
      const at = seedImages[id];
      if (!at) continue;
      diffs[id] = lib.addCheckpoint(totals[id], { at: target.pass, orig: img.orig, mine: img.mine, seedOrig: at.orig, seedMine: at.mine, status: img.status });
    }
    // A snapshot right after a menu pass: the original has counted its exit VBLs, the remake's run with the next pass.
    if (snap.covered(0x14590, 1)) premises.countdown.push({ pass: target.pass, label: snap.label, orig: snap.byte(0x14590), mine: scene.world.state.byte(0x14590) - exitDelay(), midPass: target.midPass });
    if (taped === null && snap.covered(POINTER_ADDR, 4) && (snap.word(POINTER_ADDR) !== pointer[0] || snap.word(POINTER_ADDR + 2) !== pointer[1])) premises.pointerMoved.push(snap.label);
    if (snap.covered(FLAGS_BASE, FLAGS_BYTES)) {
      UNMAPPED_MASK.forEach((mask, i) => {
        const changed = (snap.byte(FLAGS_BASE + i) ^ seed.byte(FLAGS_BASE + i)) & mask;
        if (changed) unmappedFlags.set(FLAGS_BASE + i, (unmappedFlags.get(FLAGS_BASE + i) ?? 0) | changed);
      });
    }
    results.push({ pass: target.pass, label: snap.label, midPass: target.midPass, diffs, drawsMatched: replay.matched, covered: Object.keys(diffs) });
  }
  const expectedDraws = rows.filter((r) => r.pass < lastPass).length;
  const messageProblem = taped === null ? null : lib.messageDifference(messages.original, messages.remake);
  const diverged = Object.values(totals).some((r) => r.diffAddresses.size > 0) || replay.divergence !== null || replay.matched !== expectedDraws
    || hardwareProblems.length > 0 || premises.countdown.some((c) => c.orig !== c.mine) || inputProblems.length > 0 || messageProblem !== null || pictures.some((p) => p.differ > 0);
  return { seed, results, skipped, totals, readBack, replay, expectedDraws, hardwareProblems, premises, unmappedFlags, plan, vblPerPass, pointer, diverged,
    taped: taped !== null, replayed, inputProblems, messages, messageProblem, pictures, gameOver, scenario };
}

export function report(capture, r, { list = 0 } = {}, print = console.log) {
  const frames = new Map();
  for (const p of r.plan) frames.set(p.frames, (frames.get(p.frames) ?? 0) + 1);
  print(`capture ${path.basename(capture.dir)}: seed ${r.seed.label} (pass ${r.seed.pass}, frame ${r.seed.frame}); ${r.results.length} checkpoint(s); scenario ${r.scenario}; ${r.plan.length} pass(es) replayed with recorded lengths ${[...frames].sort((a, b) => a[0] - b[0]).map(([f, n]) => `${f} VBL x${n}`).join(", ")}; ${r.taped ? "recorded input" : `idle pointer ${r.pointer.join(",")}`}`);
  if (r.taped) {
    const x = r.replayed;
    print(`input replayed: ${x.events} poll event(s), ${x.keys} key(s), ${x.menus} build-menu session(s) with ${x.menuEvents} button event(s)${x.windows ? `, ${x.windows} window session(s) with ${x.windowEvents} button event(s), typed ${JSON.stringify(x.typed)}` : ""}${x.dialogs ? `; ${x.dialogs} dialog(s) of the daily work${x.offers.length ? ` (offers: ${x.offers.map((o) => `pass ${o.pass} ${o.accepted ? "accepted" : "refused"}`).join(", ")})` : ""}` : ""}${x.lateDays ? `; ${x.lateDays} day end(s) after the date check of their pass (recorded)` : ""}${x.slack ? `; ${x.slack} VBL(s) counted outside a freeze (measured from the capture)` : ""}`);
    if (x.exitDelays.length) print(`build-menu exit, VBLs before the next pass (the remake's own delay; original as measured): ${x.exitDelays.map((d) => `pass ${d.pass} remake ${d.remake} original ${d.original}`).join(", ")}`);
    print(`input replay: ${r.inputProblems.length ? `STOPPED: ${r.inputProblems[0]}` : "the remake opened and closed the build menu where the original did"}`);
    print(`messages posted: original ${r.messages.original.length}, remake ${r.messages.remake.length}; ${r.messageProblem ?? "same strings in the same passes"}`);
  }
  if (r.gameOver) print(`game over: the original raised announcement ${r.gameOver.original} in pass ${r.gameOver.pass} and left the map loop; the remake ${r.gameOver.remake === null ? "did not" : `raised ${r.gameOver.remake} in the same pass`}`);
  for (const p of r.pictures) print(`pixels ${p.name} (${p.kind} window, pass ${p.pass}): ${p.compared - p.differ - p.panel}/${p.compared} equal, ${p.masked} under the pointer not compared${p.otherPhase ? " (the pins in the other blink phase)" : ""}${p.panel ? `, ${p.panel} in the log panel differ (not seeded, not counted)` : ""}${p.differ ? `; ${p.differ} DIFFER in box ${p.box.join(",")}; first ${p.first.map((q) => `(${q.x},${q.y}) original ${q.original.join("/")} remake ${q.remake?.join("/") ?? "none"}`).join("; ")}` : ""}`);
  const staged = (capture.run.stagingWrites ?? []).filter((w) => w.frame <= r.seed.frame);
  if (staged.length) print(`STAGED before the seed (input to both sides, not evidence), ${staged.length} write(s) into the original's RAM:`);
  for (const w of staged) print(`  ${hex(w.addr)}+${w.after.length / 2} at frame ${w.frame}: ${w.reason}`);
  for (const s of r.skipped) print(`not compared: ${s.snap.label} (${s.reason})`);

  const readBack = Object.values(r.readBack).filter((x) => x.diffAddresses.size > 0);
  print(`seed read-back (remake right after seeding against the seed snapshot): ${readBack.length === 0 ? "every compared byte equal" : "DIFFERENCES"}`);
  for (const x of readBack) print(`  ${x.title}: ${x.diffAddresses.size} byte(s); first ${lib.formatDiff(x.first)}`);

  print("checkpoints (differing compared bytes per region; regions not listed are equal):");
  for (const c of r.results) {
    const diffs = Object.entries(c.diffs).filter(([, n]) => n > 0).map(([id, n]) => `${id} ${n}`);
    const partial = Object.keys(r.totals).filter((id) => !c.covered.includes(id));
    print(`  pass ${c.pass} ${c.label}${c.midPass ? " (mid-pass stop after $99C4, compared at the end of that pass)" : ""}: ${diffs.join(", ") || "equal"}; draws replayed so far ${c.drawsMatched}${partial.length ? `; not dumped: ${partial.join(", ")}` : ""}`);
  }

  print("first divergence per region:");
  for (const x of Object.values(r.totals)) {
    if (x.diffAddresses.size === 0) { print(`  ${x.title}: none`); continue; }
    print(`  ${x.title}: ${lib.formatDiff(x.first)}`);
    print(`    ${x.diffAddresses.size} address(es) differ at one or more checkpoints: ${lib.ranges(new Set([...x.diffAddresses.values()].map((d) => d.addr)))}`);
    if (list > 0) for (const d of [...x.diffAddresses.values()].slice(0, list)) print(`      ${lib.formatDiff(d)}`);
  }
  const d = r.replay.divergence;
  print(`random draws: ${r.replay.matched}/${r.expectedDraws} recorded draws taken in order with matching pass, caller, range, seed and result; remake draw calls ${r.replay.calls}; ${d ? `FIRST DIVERGENCE in pass ${d.pass}: ${d.message} (later draws returned 0)` : "no divergence"}`);
  for (const [ret, fn] of r.replay.unmappedSites) print(`  call site ${hex(ret)} is in no site table: matched by pass and range only (remake caller ${fn})`);
  if (r.hardwareProblems.length) print(`hardware reads: ${r.hardwareProblems.length} mismatch(es); first: ${r.hardwareProblems[0]}`);

  const bad = r.premises.countdown.filter((c) => c.orig !== c.mine);
  print(`premise $14590 frame countdown (pass lengths from the capture; not counted as a match): ${bad.length === 0 ? `equal at ${r.premises.countdown.length}/${r.premises.countdown.length} checkpoints` : `DIFFERS at ${bad.map((c) => `pass ${c.pass} ${c.label} (original ${c.orig}, remake ${c.mine})`).join("; ")}`}`);
  if (!r.taped) print(`premise idle pointer: ${r.premises.pointerMoved.length === 0 ? "the original's pointer words equal the seed's at every checkpoint that holds them" : `the original's pointer differs at ${r.premises.pointerMoved.join(", ")}`}`);
  const flags = [...r.unmappedFlags].map(([a, m]) => `${hex(a)} mask ${hex(m, 2)}`);
  print(`unmapped bits of $156A8-$156B3 the original changed (not compared): ${flags.join(", ") || "none"}`);
  const unmodelled = Object.values(r.totals).filter((x) => x.unmodelledChanged.size > 0);
  print("unmodelled bytes the original changed since the seed (the remake holds no such byte; not compared):");
  if (unmodelled.length === 0) print("  none");
  for (const x of unmodelled) print(`  ${x.title}: ${x.unmodelledChanged.size} address(es): ${lib.ranges(x.unmodelledChanged.keys())}`);
  print("exclusions: $14590 (pacing input); $161A6 pointer (input); free entity slots except occupancy and enemy +$16; fields of a slot only one side occupies; $156A9 bits 6/7 at the seed.");
  print("derived (remake value built from state held outside the original layout, counted): $144C9, $144E4-$144E7, $14540 marker +1/+2 and $144B0 pin mask, $14591, $14594-$1459D date text, $142AA-$142B9 pending item and selection.");
  const fields = [...new Set([...r.totals.state.activeAddresses].sort((a, b) => a - b).map((a) => {
    const f = lib.stateField(a);
    return f ? `${hex(f.start - f.index * f.width)} ${f.name}` : `${hex(a)} (unnamed)`;
  }))];
  print(`state image fields that changed since the seed on either side (where a match says something): ${fields.join("; ") || "none"}`);
  print("summary (byte-checkpoints):");
  for (const x of Object.values(r.totals)) print(`  ${lib.summaryLine(x)}`);
  print(r.diverged ? "RESULT: DIVERGENCE (see above)" : "RESULT: every compared byte matches at every compared checkpoint");
}

export async function main(argv, print = console.log) {
  const options = { list: 0, each: false };
  let dir;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new CompareError("usage", `${a} needs a value`); return argv[++i]; };
    if (a === "--seed") options.seedLabel = value();
    else if (a === "--until") options.untilLabel = value();
    else if (a === "--list") { options.list = Number(value()); if (!Number.isInteger(options.list) || options.list < 0) throw new CompareError("usage", "--list needs a non-negative integer"); }
    else if (a === "--each") options.each = true;
    else if (a === "--pictures") {
      options.picturesDir = path.resolve(value());
      if (!path.relative(root, options.picturesDir).startsWith("..")) throw new CompareError("usage", "--pictures: choose a folder outside the repository (the frames hold game graphics)");
      fs.mkdirSync(options.picturesDir, { recursive: true });
    }
    else if (a.startsWith("--") || dir !== undefined) throw new CompareError("usage", `unexpected argument ${a}`);
    else dir = a;
  }
  if (dir === undefined) throw new CompareError("usage", "usage: node tools/compare_snapshots.mjs <capture-run-dir> [--seed LABEL] [--until LABEL] [--each] [--list N]");
  const capture = loadCapture(path.resolve(dir));
  const engine = await loadEngine();
  if (!options.each) {
    const result = runComparison(engine, capture, options);
    report(capture, result, options, print);
    return result.diverged ? 1 : 0;
  }
  // --each: seed at every snapshot that can seed a scene and compare up to the next comparable one, so that one early
  // divergence does not carry into later intervals. State the remake keeps outside the seeded bytes starts fresh each time.
  if (options.seedLabel !== undefined || options.untilLabel !== undefined) throw new CompareError("usage", "--each cannot be combined with --seed or --until");
  let diverged = false, intervals = 0;
  const comparable = capture.snapshots.filter((s) => lib.checkpointPass(s).ok);
  for (let i = 0; i + 1 < comparable.length; i++) {
    const a = comparable[i], b = comparable[i + 1];
    if (seedProblem(a)) { print(`interval ${a.label} -> ${b.label}: not run (${seedProblem(a)})`); continue; }
    if (lib.checkpointPass(b).pass <= a.pass) continue;
    if (a.staged !== b.staged) { print(`interval ${a.label} -> ${b.label}: not run (RAM was staged in between)`); continue; }
    if (capture.input === null && a.inputs !== b.inputs) { print(`interval ${a.label} -> ${b.label}: not run (harness input in between, no input tape)`); continue; }
    intervals++;
    const r = runComparison(engine, capture, { seedLabel: a.label, untilLabel: b.label });
    diverged ||= r.diverged;
    const parts = Object.values(r.totals).filter((x) => x.diffAddresses.size > 0).map((x) => `${x.id}: ${x.diffAddresses.size} byte(s), first ${lib.formatDiff(x.first)}`);
    if (r.hardwareProblems.length) parts.push(`hardware reads: ${r.hardwareProblems[0]}`);
    if (r.inputProblems.length) parts.push(`input: ${r.inputProblems[0]}`);
    if (r.messageProblem) parts.push(`messages: ${r.messageProblem}`);
    for (const c of r.premises.countdown) if (c.orig !== c.mine) parts.push(`frame countdown at pass ${c.pass}: original ${c.orig}, remake ${c.mine}`);
    print(`interval ${a.label} (pass ${a.pass}) -> ${b.label} (pass ${lib.checkpointPass(b).pass}): draws ${r.replay.matched}/${r.expectedDraws}${r.replay.divergence ? ` (diverged: ${r.replay.divergence.message})` : ""}; ${parts.length ? "" : r.diverged ? "region bytes equal" : "equal"}`);
    for (const p of r.pictures) if (p.differ) parts.push(`pixels ${p.name}: ${p.differ} differ`);
    for (const p of parts) print(`  ${p}`);
  }
  if (intervals === 0) throw new CompareError("unsupported", "no interval could be run");
  print(diverged ? "RESULT: DIVERGENCE in at least one interval" : `RESULT: every compared byte matches in all ${intervals} intervals`);
  return diverged ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof CompareError ? `cannot compare [${error.code}]: ${error.message}` : `cannot compare [exception]: ${error.stack}`);
    process.exitCode = 2;
  }
}
