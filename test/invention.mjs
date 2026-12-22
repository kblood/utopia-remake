// Checks of the invention dialog ($DF5A, src/game/invention.ts) and of the name word `$1447A` that F5 draws ($D7A0): layout from the
// disassembly, both picture sheets, the $58F8 leaving rule, and the path from the sim's event 2 ($1135A) through the real Game.
// Run after `npm run build`. Needs the user's own Disk.1 / Disk.2 (read-only); skipped when they are missing. No emulator comparison.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const d1 = path.join(root, "original", "utopia-whdload", "Disk.1");
const d2 = path.join(root, "original", "utopia-whdload", "Disk.2");
if (!fs.existsSync(d1) || !fs.existsSync(d2)) {
  console.log("invention tests skipped: original data not found");
  process.exit(0);
}

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => void storage.set(k, String(v)),
  removeItem: (k) => void storage.delete(k),
};

const { InventionScene } = await import("../dist/game/invention.js");
const { AnnounceScene, readMessageContext } = await import("../dist/game/announce.js");
const { Game } = await import("../dist/game/game.js");
const { DISK_BUTTON, DISK_MENU_BUTTONS, TUTORIAL_LOADED_FRAMES, TUTORIAL_LOADING_FRAMES } = await import("../dist/game/disk-menu.js");
const { ResearchScreen } = await import("../dist/game/screens/reports.js");
const { GameStrings } = await import("../dist/data/gamestrings.js");
const { drawGameText, wrapText } = await import("../dist/data/gamefont.js");
const { decodePicture, PICTURES } = await import("../dist/data/picture.js");
const { unpackLz } = await import("../dist/data/unpack.js");
const { Screen } = await import("../dist/gfx/screen.js");
const { Ui } = await import("../dist/game/screens/ui.js");

const disk1 = new Uint8Array(fs.readFileSync(d1));
const disk2 = new Uint8Array(fs.readFileSync(d2));
const strings = new GameStrings(disk1, 0);
const ui = new Ui(disk1, strings);
const W = 320;
const BITS = 18;
const TITLE_WORD = 0x1447a;
const TITLE_TABLE = 0xb1cc;

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const flat = (color) => {
  const s = new Screen();
  s.pixels.fill(color);
  return s;
};
const input = (left, x = 0, y = 0, extra = {}) => ({ leftButton: left, rightButton: false, pointerX: x, pointerY: y, keys: [], ...extra });
const exit = { x: (ui.rects[9].x0 + ui.rects[9].x1) >> 1, y: (ui.rects[9].y0 + ui.rects[9].y1) >> 1 };

// 1. Every invention: the whole frame against one composed here from the traced coordinates.
{
  const sheets = [[0x2a1, 0x2bf], [0x34c, 0x367]].map(([a, b]) => unpackLz(disk1.subarray(a * 512, (b + 1) * 512)));
  check("both sheets hold nine 64 x 64 pictures of five planes", sheets.every((s) => s.length === 9 * 5 * 8 * 64), sheets.map((s) => s.length).join());
  const context = readMessageContext(disk1);
  const pictures = new Set();
  let wrong = 0;
  let outside = 0;
  let clipped = 0;
  for (let bit = 0; bit < BITS; bit++) {
    const got = new InventionScene(disk1, strings, flat(7), bit).screen;
    const want = flat(7);
    ui.frame(want, { x: 96, y: 106, w: 10, h: 10 });
    ui.frame(want, { x: 0, y: 8, w: 31, h: 11 });
    const inner = new Screen();
    inner.pixels.fill(0);
    for (const s of [want, inner]) {
      drawGameText(disk1, s, strings.get(0x108), 40, 12, 1);
      drawGameText(disk1, s, strings.get(ui.image.word(TITLE_TABLE + 4 * bit)), 8, 25, 21);
      drawGameText(disk1, s, wrapText(disk1, strings.get(ui.image.word(TITLE_TABLE + 4 * bit + 2)), context.width).text, context.x, context.y, 1);
    }
    for (let i = 0; i < inner.pixels.length; i++) {
      if (inner.pixels[i] && (i % W >= 248 || i < 8 * W || i >= 96 * W)) clipped++;
    }
    ui.drawButtons(want, ui.readButtonTable(0xe930));
    const sheet = sheets[bit < 9 ? 0 : 1];
    const at = (bit % 9) * 5 * 512;
    const cells = [];
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        let v = 0;
        for (let p = 4; p >= 0; p--) v = v * 2 + ((sheet[at + p * 512 + y * 8 + (x >> 3)] & (0x80 >> (x & 7))) ? 1 : 0);
        want.pixels[(114 + y) * W + 104 + x] = v;
        cells.push(v);
      }
    }
    pictures.add(cells.join());
    if (!same(got.pixels, want.pixels)) wrong++;
    if (got.pixels[150 * W + 20] !== 7 || got.pixels[150 * W + 200] !== 7) outside++;
  }
  check("all 18 inventions draw the traced layout", wrong === 0, `wrong=${wrong}`);
  check("the map stays visible outside the windows", outside === 0);
  check("all texts fit the text window", clipped === 0, `pixels=${clipped}`);
  check("the 18 pictures are all different", pictures.size === BITS, `n=${pictures.size}`);
}

// 2. Leaving ($58F8).
{
  let clicks = 0;
  const scene = new InventionScene(disk1, strings, flat(7), 0, () => clicks++);
  scene.update(input(false));
  const shown = scene.screen.pixels.slice();
  check("a click elsewhere, Escape and the right button do not leave", !scene.update(input(true, 200, 150)) && !scene.update(input(false, 200, 150)) &&
    !scene.update(input(false, 0, 0, { keys: ["Escape"], rightButton: true })) && clicks === 0 && same(shown, scene.screen.pixels));
  check("a press on the exit icon flips it and clicks once", !scene.update(input(true, exit.x, exit.y)) && clicks === 1 && !same(shown, scene.screen.pixels));
  check("the release anywhere leaves", scene.update(input(false, 10, 10)));
}

// 3. The real Game: the sim's own event handler queues the invention.
const played = [];
const game = new Game(disk1, disk2, null, { play: (id) => played.push(id) });
const step = (down, x = 0, y = 0) => game.update(input(down, x, y));
game.stage = "language";
game.language = { pointerVisible: true, screen: new Screen(), picturePalette: decodePicture(disk1, PICTURES.language).palette, update: () => ({ state: "chosen", language: 0 }) };
step(false);
for (let n = 0, inCheck = 0; game.stage === "boot" && n < 20000; n++) {
  if (game.boot.currentPhase === "E") inCheck++;
  game.update(input(false, 0, 0, { keys: inCheck === 50 ? ["Enter"] : [] }));
}
{
  const b = DISK_MENU_BUTTONS[DISK_BUTTON.tutorial];
  step(false);
  step(true, b.x0 + 16, b.y0 + 16);
  step(true, b.x0 + 16, b.y0 + 16);
  step(false, b.x0 + 16, b.y0 + 16);
  for (let n = 0; n < TUTORIAL_LOADING_FRAMES + TUTORIAL_LOADED_FRAMES; n++) step(false); // `$80C8`: the loading prompts
}
check("the tutorial enters the map", game.stage === "map" && game.map !== null);
const map = game.map;
const state = map.world.state;
const f5 = () => {
  const s = new ResearchScreen({ disk: disk1, world: map.world, sim: map.sim, strings });
  const out = flat(0);
  s.drawContent(out);
  return out.pixels;
};
check("no invention yet: `$1447A` is 0", state.word(TITLE_WORD) === 0);
const f5Before = f5();

state.setLong(0x14476, 1 << 9);
state.setByte(0x144c7, 0);
map.sim.eventInvention();
check("event 2 moves the bit from the queue into `$14472`", state.long(0x14476) === 0 && (state.long(0x14472) & (1 << 9)) !== 0);
map.sim.events.push({ kind: "announce", id: 2 }, { kind: "invention", bit: 0 });
const logged = [];
const push = map.messages.push.bind(map.messages);
map.messages.push = (index, ...rest) => {
  logged.push(index);
  return push(index, ...rest);
};
step(false);
const first = game.announce;
check("the invention dialog opens over the map", game.stage === "announce" && first instanceof InventionScene && first.bit === 9 && game.screen === first.screen);
check("nothing is posted to the log", logged.length === 0, logged.join());
const passes = map.loop.passes;
const frame = map.screen.pixels.slice();
for (let i = 0; i < 30; i++) step(false);
check("the game is blocked while it is open", map.loop.passes === passes && same(frame, map.screen.pixels));

const leave = () => {
  step(false, exit.x, exit.y);
  step(true, exit.x, exit.y);
  step(false, exit.x, exit.y);
};
played.length = 0;
leave();
check("closing plays one click and opens the queued announcement (sim order)", played.join() === "4" && game.announce instanceof AnnounceScene && game.announce.id === 2, played.join());
leave();
check("then the second invention", game.announce instanceof InventionScene && game.announce.bit === 0);
leave();
check("then the map", game.stage === "map" && game.announce === null && same(frame, map.screen.pixels));

// 4. F5 ($D7A0): the name of the last invention at (35,104), colour $15.
for (const bit of [9, 0, 17]) {
  map.sim.events.push({ kind: "invention", bit });
  step(false);
  const title = ui.image.word(TITLE_TABLE + 4 * bit);
  const want = flat(0);
  want.pixels.set(f5Before);
  drawGameText(disk1, want, strings.get(title), 35, 104, 21);
  check(`bit ${bit}: \`$1447A\` holds the title index and F5 adds the name`, state.word(TITLE_WORD) === title && !same(f5Before, want.pixels) && same(f5(), want.pixels));
  leave();
}

if (failed) {
  console.log(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("invention tests passed");
