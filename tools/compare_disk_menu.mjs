// Disk menu comparator: replays the disk-menu part of a capture (tools/copperline/snapshot.py --tape --from disk-menu, or a run that
// opened the disk menu from the map) in the remake's real `Game` and compares pictures and messages.
//
//   npm run build
//   node tools/compare_disk_menu.mjs <capture-run-dir> [--game-over | --from-map] [--entry LABEL [--load SLOT] [--ended FILE]] [--pictures DIR]
//
// Input: menu-tape.jsonl (every button change, typed text, picture, and each print and erase of the original's disk menu, with video
// frame and pointer). One `Game.update` per video frame gets the buttons and pointer of that frame; the remake decides itself what a click
// does. Compared: each `native:` picture (320 x 200, a box around the pointer left out) and the order of the strings printed on the prompt
// lines and the result lines. Only the rows before the first map pass are used, or with the options below those of the
// first disk-menu visit in a map pass that has a picture: the map is compared by compare_snapshots.mjs.
//
// --game-over: the visit follows the game over dialog. --from-map: the map's disk icon opened it.
// The remake's save and load pages are its own screens by design (slots in the browser), so their pictures differ; everything from the click that opens one is reported apart.
//
// --entry LABEL: also compares the game state the remake has built when the menu is left with snapshot LABEL, taken at the first pass
// top after the original's EXIT. --load SLOT with it: the remake loads that slot of the Disk.4 the original saved to in this run
// (snapshot.py --save-disk) instead of using the scenario picked.
//
// --ended FILE: with --game-over --entry, a snapshot of the game that ended, for what it leaves behind (default: the one before LABEL).
//
// Exit code: 0 all equal, 1 a difference, 2 not comparable. Only scalars are printed. Read only.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodePng, encodePng } from "../test/png-codec.mjs";
import { addCheckpoint, comparePixels, EXCLUDED, formatDiff, parseSnapshot, STATE_BASE, stateField, summaryLine } from "./snapshot_compare_lib.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PROMPT = "prompt", RESULT = "result";

/** The music and effects switches of the disk menu, without sound: what `toggleMusic`, icon 7 and icon 8 read. */
export function silentSound() {
  return {
    music: { active: false, current: -1, setActive(on) { this.active = on; }, play(track) { this.current = track; this.active = true; }, stop() {}, fade() {} },
    sfx: { enabled: true, setEnabled(on) { this.enabled = on; }, play() {} },
  };
}

/** Rows of the disk-menu session to replay. */
export function menuRows(rows, fromMap) {
  if (!fromMap) return rows.filter((r) => r.pass === null);
  // The visit of the first picture of a pass: from the release that opened the menu (the map icon's, or the dialog's button).
  // A run that starts from a save state counts its passes from the restart, so its visit has no pass.
  const picture = rows.find((r) => r.ev === "picture" && r.pass !== null) ?? rows.find((r) => r.ev === "picture");
  const pass = picture?.pass;
  const visit = rows.filter((r) => r.pass === pass);
  return visit.slice(visit.findIndex((r) => r.ev === "button" && !r.left && !r.right));
}

/** The video frame the replay is at. */
export const replayFrame = { now: 0 };

/** Feeds the rows to `game`; `onPicture(row, screen)` sees the frame of each picture. Returns the strings the remake printed, in order. */
export function replayMenu(game, rows, onPicture) {
  const printed = [];
  const input = { leftButton: false, rightButton: false, pointerX: 160, pointerY: 100, keys: [] };
  let scene = null, last = null;
  const watch = () => {
    if (game.diskMenu === null) { scene = null; return; }
    const m = game.diskMenu;
    if (m !== scene) { // the prints of a scene, seen through its two print methods
      scene = m;
      const music = m.openMusicList.bind(m); // prints its prompt itself
      m.openMusicList = (on) => { const open = music(on); if (open) printed.push({ area: PROMPT, strings: [m.promptIndex, 0], frame: last }); return open; };
      for (const [method, area] of [["printPrompt", PROMPT], ["printInfo", RESULT]]) {
        const own = m[method].bind(m);
        m[method] = (...args) => { printed.push({ area, strings: [args[0], args[1] ?? 0], frame: last }); return own(...args); };
      }
    }
  };
  watch();
  let at = rows[0].frame - 5, next = 0;
  while (next < rows.length) {
    last = replayFrame.now = at;
    // Rows are in arrival order; several can carry one frame. A button row takes effect with the update that follows it.
    while (next < rows.length && rows[next].frame <= at) {
      const row = rows[next++];
      input.pointerX = row.x; input.pointerY = row.y;
      if (row.ev === "button") {
        if (row.left !== input.leftButton || row.right !== input.rightButton) { input.leftButton = row.left; input.rightButton = row.right; break; }
      } else if (row.ev === "typed") input.keys.push(...[...row.text].map((c) => (c === "\n" ? "Enter" : c)));
      else if (row.ev === "picture") { game.update(input); watch(); onPicture(row, game); }
    }
    // One key per update, as the raw key cell takes them.
    const keys = input.keys.splice(0);
    game.update({ ...input, keys: keys.slice(0, 1) });
    input.keys = keys.slice(1);
    watch();
    at++;
  }
  return printed;
}

// `$1453A` points to the header of the current scenario. The original always writes it before it reads it, and the remake does not keep it.
const HEADER_POINTER = [0x1453a, 0x1453e];
// `$13034`: addresses of the scenario graphics in the original's memory (the remake has its own tile sets).
const GRAPHICS = "scenario graphics descriptors";

const nativeSize = (file) => { const p = decodePng(fs.readFileSync(file)); return p.width === 320 && p.height === 200; };

/** Compares two sets of region images (`images` in compare_snapshots.mjs); returns the number of regions that differ. */
function compareEntry(totals, all, label, pass) {
  let bad = 0;
  for (const [id, img] of Object.entries(all)) {
    if (id === "state") {
      for (let i = 0; i < img.status.length; i++) {
        const addr = STATE_BASE + i;
        if ((addr >= HEADER_POINTER[0] && addr < HEADER_POINTER[1]) || stateField(addr)?.name.startsWith(GRAPHICS)) img.status[i] = EXCLUDED;
      }
    }
    addCheckpoint(totals[id], { at: pass, orig: img.orig, mine: img.mine, seedOrig: img.orig, seedMine: img.mine, status: img.status });
    const diff = totals[id].diffAddresses;
    if (diff.size > 0) bad++;
    console.log(`entry ${label}: ${summaryLine(totals[id])}${diff.size ? `; DIFFER, first ${formatDiff(totals[id].first)}` : ""}`);
  }
  return bad;
}

async function main(argv) {
  const gameOver = argv.includes("--game-over"), fromMap = argv.includes("--from-map");
  const VALUED = ["--pictures", "--entry", "--load", "--ended"];
  const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const out = option("--pictures") === null ? null : path.resolve(option("--pictures"));
  const entry = option("--entry"), slot = option("--load"), ended = option("--ended");
  const dir = argv.find((a, i) => !a.startsWith("--") && !VALUED.includes(argv[i - 1]));
  if (dir === undefined) { console.error("usage: node tools/compare_disk_menu.mjs <capture-run-dir> [--game-over | --from-map] [--entry LABEL [--load SLOT] [--ended FILE]] [--pictures DIR]"); return 2; }
  if (out !== null) {
    if (!path.relative(root, out).startsWith("..")) { console.error("--pictures: choose a folder outside the repository (the frames hold game graphics)"); return 2; }
    fs.mkdirSync(out, { recursive: true });
  }
  const tape = path.join(dir, "menu-tape.jsonl");
  if (!fs.existsSync(tape)) { console.error("cannot compare: no menu-tape.jsonl (record with --tape)"); return 2; }
  const rows = menuRows(fs.readFileSync(tape, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)), gameOver || fromMap);
  if (rows.some((r) => r.ev === "picture") && !rows.every((r) => r.ev !== "picture" || nativeSize(path.join(dir, "screens", `${r.name}.png`)))) { console.error("cannot compare: a picture is not 320 x 200 (the game had left the screen, e.g. for a WHDLoad requester)"); return 2; }
  if (!rows.some((r) => r.ev === "picture")) { console.error("cannot compare: the tape holds no picture of the disk menu"); return 2; }

  const store = new Map();
  globalThis.localStorage ??= { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k) };
  const dist = process.env.UTOPIA_DIST ? path.resolve(process.env.UTOPIA_DIST) : path.join(root, "dist");
  const mod = (p) => import(pathToFileURL(path.join(dist, p)).href);
  const disk = (n) => new Uint8Array(fs.readFileSync(path.join(root, "original", "utopia-whdload", n)));
  const [{ Game }, { GameStrings }] = await Promise.all([mod("game/game.js"), mod("data/gamestrings.js")]);
  const disk1 = disk("Disk.1"), { music, sfx } = silentSound();
  const game = new Game(disk1, disk("Disk.2"), music, sfx);
  game.strings = new GameStrings(disk1, 0);
  let entryImage = () => null, draw = null, previous = null;
  if (entry !== null) {
    const { images, loadCapture, regions } = await import("./compare_snapshots.mjs");
    const snapshots = loadCapture(path.resolve(dir)).snapshots;
    const snap = snapshots.find((x) => x.label === entry);
    if (snap === undefined) { console.error(`cannot compare: no snapshot labelled ${entry}`); return 2; }
    previous = ended === null ? snapshots[snapshots.indexOf(snap) - 1] ?? null : parseSnapshot(JSON.parse(fs.readFileSync(ended, "utf8")), ended);
    const before = slot === null ? (r) => r.pass === null || (r.pass < snap.pass && r.ret === "$1148A") : () => false;
    draw = fs.readFileSync(path.join(dir, "tape-rng.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).filter(before).pop() ?? null;
    entryImage = (scene) => { const all = images(snap, scene, null, false); return () => compareEntry(regions(), all, entry, snap.pass); };
  }
  if (gameOver) {
    game.bootMenuOpen = false;
    game.startScenario(0);
    game.map.sim.sysFlags |= 8; // `$156AA` bit 3
    if (previous !== null) { // what the ended game leaves for the next one, from the last snapshot before LABEL
      game.map.sim.aliens.restoreSpawner(0, previous.word(0x12a94));
      game.map.world.state.setLong(0x144fc, previous.long(0x144fc));
    }
    game.returnToMap();
  } else if (fromMap) {
    game.bootMenuOpen = false;
    game.startScenario(0);
    game.openMapDiskMenu();
  } else game.openDiskMenu(); // as the boot stage's end does

  let bad = 0, apart = 0;
  let ownFrom = Infinity; // frame of the click that opened a page of the remake's own: nothing after it is comparable
  const open = game.openMenu.bind(game);
  game.openMenu = (...args) => { ownFrom = Math.min(ownFrom, lastButton); return open(...args); };
  let lastButton = 0;
  // The state at the exit from the menu, before the first pass. The exit draws once ($1148A); the remake has its own generator, so
  // it gets the recorded result.
  let entered = null;
  const enter = game.enterScene.bind(game);
  game.enterScene = (index, scene, ...rest) => {
    const own = scene.sim.rng;
    if (draw) scene.sim.rng = () => draw.result;
    enter(index, scene, ...rest);
    scene.sim.rng = own;
    entered ??= entryImage(scene);
  };
  const update = game.update.bind(game);
  game.update = (input) => { lastButton = replayFrame.now; return update(input); };
  const printed = replayMenu(game, rows, (row, g) => {
    const screen = g.screen;
    if (out !== null) {
      const rgba = new Uint8Array(320 * 200 * 4);
      screen.pixels.forEach((p, i) => { const c = screen.palette[p] ?? [255, 0, 255]; rgba.set([c[0], c[1], c[2], 255], 4 * i); });
      fs.writeFileSync(path.join(out, `${row.name}.png`), encodePng(320, 200, rgba));
    }
    const r = comparePixels(decodePng(fs.readFileSync(path.join(dir, "screens", `${row.name}.png`))), screen, row);
    const differ = r.differ + r.panel; // no log panel on this picture
    const own = ownFrom < Infinity;
    if (differ > 0) { if (own) apart++; else bad++; }
    console.log(`pixels ${row.name} (list mode ${row.list}, remake stage ${g.stage}): ${r.compared - differ}/${r.compared} equal${differ ? `; ${differ} DIFFER${r.box ? ` in box ${r.box}` : ""}, first ${JSON.stringify(r.first[0] ?? "in the bottom area")}` : ""}${own ? " (after the remake opened its own page: not counted)" : ""}`);
  });
  if (entry !== null) {
    if (slot !== null) {
      entered = null;
      const loaded = game.activateDisk4({ bytes: new Uint8Array(fs.readFileSync(path.join(dir, "boot", "Utopia", "disk.4"))), slot: Number(slot) });
      if (!loaded.ok) { console.error(`cannot compare: the remake refuses the save: ${JSON.stringify(loaded.error)}`); return 2; }
      if (game.heldScene !== null) game.exitMenus(() => {});
    }
    if (entered === null) { console.error("cannot compare: the remake did not enter a game"); return 2; }
    bad += entered();
  }
  const show = (list) => list.map((p) => `${p.area} ${p.strings.map((s) => s.toString(16)).join("/")}`);
  const original = show(rows.filter((r) => (r.ev === PROMPT || r.ev === RESULT) && r.frame < ownFrom - 1).map((r) => ({ area: r.ev, strings: r.strings })));
  const mine = show(printed.filter((p) => p.frame < ownFrom));
  const first = original.findIndex((s, i) => s !== mine[i]);
  const same = first < 0 && original.length === mine.length;
  console.log(`strings printed: original ${original.length}, remake ${mine.length}; ${same ? "the same in the same order" : `first difference at ${first < 0 ? original.length + 1 : first + 1}`}`);
  if (!same) { console.log(`  original: ${original.join(", ")}`); console.log(`  remake:   ${mine.join(", ")}`); }
  if (ownFrom < Infinity) console.log(`frame ${ownFrom}: the remake opens its own save/load page; compared up to there (${apart} later picture(s) differ by design)`);
  console.log(bad || !same ? "RESULT: DIFFERENCE (see above)" : "RESULT: equal");
  return bad || !same ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
