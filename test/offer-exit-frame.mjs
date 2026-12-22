// Frame after an Earth offer closes (stage "offer", OfferScene draws into map.screen). The offer is a full-screen dialog over the
// map frame; Game's window path restores the frozen map frame when a window closes (showWindow / "screen" stage), but the offer
// path did not, so the offer's panel (a black fill over x 44..275, rows 24..163, which covered the message line's glyph rows) stayed
// on the displayed frame until the next completed pass. These checks pin that the first map frame after the answer is the frame
// that was shown before the offer, with the message line still drawn, and that the next pass keeps the line.
// Real Game.update clicks throughout; uses the user's own Disk.1 / Disk.2 (read-only), skipped when missing.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const d1 = path.join(root, "original", "utopia-whdload", "Disk.1");
const d2 = path.join(root, "original", "utopia-whdload", "Disk.2");
if (!fs.existsSync(d1) || !fs.existsSync(d2)) {
  console.log("offer exit frame tests skipped: original data not found");
  process.exit(0);
}

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => void storage.set(k, String(v)),
  removeItem: (k) => void storage.delete(k),
};

const { Screen } = await import("../dist/gfx/screen.js");
const { decodePicture, PICTURES } = await import("../dist/data/picture.js");
const { Game } = await import("../dist/game/game.js");
const { DISK_BUTTON, DISK_MENU_BUTTONS, TUTORIAL_LOADED_FRAMES, TUTORIAL_LOADING_FRAMES } = await import("../dist/game/disk-menu.js");

const disk1 = new Uint8Array(fs.readFileSync(d1));
const disk2 = new Uint8Array(fs.readFileSync(d2));

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}

function bootGame() {
  const game = new Game(disk1, disk2, null, null);
  game.stage = "language";
  game.language = { pointerVisible: true, screen: new Screen(), picturePalette: decodePicture(disk1, PICTURES.language).palette, update: () => ({ state: "chosen", language: 0 }) };
  return game;
}
function passBoot(g, limit = 20000) {
  let inCheck = 0;
  for (let n = 1; g.stage === "boot"; n++) {
    if (n > limit) throw new Error("the boot stages did not finish");
    if (g.boot.currentPhase === "E") inCheck++;
    g.update({ leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: inCheck === 50 ? ["Enter"] : [] });
  }
}

const input = { leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: [] };
let game = null;
const frame = (down, x = 0, y = 0) => {
  input.leftButton = down;
  input.pointerX = x;
  input.pointerY = y;
  game.update({ ...input });
};
const idle = () => frame(false, 0, 0);
const iconClick = (i) => {
  idle();
  const x = DISK_MENU_BUTTONS[i].x0 + 16;
  const y = DISK_MENU_BUTTONS[i].y0 + 16;
  frame(true, x, y);
  frame(true, x, y);
  frame(false, x, y);
};

const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
const rect = (px, x0, y0, x1, y1) => {
  const out = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(px[y * 320 + x]);
  return out;
};
// The offer's window ($F0C4: x 48..239, rows 24..135) and the column of the two answer buttons.
const PANEL = { x0: 48, y0: 24, x1: 239, y1: 135 };
const ACCEPT = [304, 147], REFUSE = [280, 147]; // rectangles 8 and 9 of $5E06
const LINE = 84;

game = bootGame();
idle();
passBoot(game);
iconClick(DISK_BUTTON.tutorial);
for (let n = 0; n < TUTORIAL_LOADING_FRAMES + TUTORIAL_LOADED_FRAMES; n++) idle(); // `$80C8`: the loading prompts
check("the tutorial enters the map", game.stage === "map" && game.map !== null);
const map = game.map;

// The line is posted and drawn by the next completed pass (a pushed line is not presented on its own). The pass ends the phase at
// 0, so the offer opens on phase 1 and the answer's next update is phase 2: no pass can run before the first frame after the answer.
const picture = map.initialPicture;
const band = (px) => rect(px, 0, 160, 319, 165);
map.messages.push(LINE);
{
  const n = map.loop.passes;
  while (map.loop.passes === n) idle();
}
check("the line is showing before the offer", map.messages.lineShowing);
check("the line is drawn in the frame before the offer (the check can fail)", !same(band(map.screen.pixels), band(picture)));
const before = map.screen.pixels.slice();
check("the offer opens on the update after a completed pass (phase 0)", map.loop.updatesIntoPass === 0);

let accepted = null;
// An Earth offer becomes pending; the next map update opens the dialog (Game.updateMap).
map.sim.pending = { offer: { what: "colonists", count: 100, price: 1000 }, apply: (yes) => { accepted = yes; } };
idle();
check("the offer opens (stage offer)", game.stage === "offer");
idle();
check("the offer is drawn over the map frame (the check can fail)", !same(rect(map.screen.pixels, PANEL.x0, PANEL.y0, PANEL.x1, PANEL.y1), rect(before, PANEL.x0, PANEL.y0, PANEL.x1, PANEL.y1)));

// $58F8: a press outside the buttons does nothing, a press on a button only flips it, its release answers. $DF48: a release of a
// button below 8 goes back to the loop.
const blank = [304, 128]; // rectangle 7
const pending = () => game.stage === "offer" && map.sim.pending !== null;
frame(true, 100, 148);
frame(false, 100, 148);
check("a click outside the command buttons does not answer", pending());
frame(true, ...blank);
frame(false, ...blank);
check("a click on another command button does not answer", pending());
const upright = rect(map.screen.pixels, 296, 139, 311, 154);
frame(true, ...ACCEPT);
frame(true, ...ACCEPT); // the pressed look is drawn by the update after the press
check("the press flips the button and does not answer yet", pending() && same(rect(map.screen.pixels, 296, 139, 311, 154), upright.map((v) => v ^ 8)));
frame(false, 0, 0);
check("the release leaves the offer (stage map), accepted", game.stage === "map" && map.sim.pending === null && accepted === true);
check("the line is still showing after the answer (no timer ticks during the dialog)", map.messages.lineShowing);

// The first map frame after the answer, before any pass, is the frame that was shown before the offer.
const passStart = map.loop.passes;
idle();
check("the first frame after the answer runs no pass", map.loop.passes === passStart);
check("the first frame after the answer has no offer panel (equals the frame before the offer)", same(map.screen.pixels, before), `panel differs in ${rect(map.screen.pixels, PANEL.x0, PANEL.y0, PANEL.x1, PANEL.y1).filter((v, i) => v !== rect(before, PANEL.x0, PANEL.y0, PANEL.x1, PANEL.y1)[i]).length} pixels`);
check("the line glyph rows are drawn in the first frame after the answer", same(band(map.screen.pixels), band(before)));

// The next completed pass keeps the line in its band.
while (map.loop.passes === passStart) idle();
check("the next pass keeps the line in the message band", same(band(map.screen.pixels), band(before)));

// The dialog on its own: positions from the label tables, the number in the placeholder, both answers, for each kind.
const { OfferScene } = await import("../dist/game/offer.js");
const { Ui } = await import("../dist/game/screens/ui.js");
const { GameStrings } = await import("../dist/data/gamestrings.js");
const strings = new GameStrings(disk1, 0);
const ui = new Ui(disk1, strings);
for (const [what, table, title, titleAt] of [["colonists", 0x116ea, 0xe0, [108, 33]], ["scientists", 0x116f8, 0xe4, [90, 17]], ["tanks", 0x11706, 0xe7, [102, 33]]]) {
  const labels = ui.readLabels(table);
  check(`${what}: the label table holds the title and the question`, labels.length === 2 && labels[0].index === title && labels[0].x === titleAt[0] && labels[0].y === titleAt[1] && labels[1].index === 0xe3 && labels[1].x === 56 && labels[1].y === 117);
  const draw = (count, price) => { const s = new Screen(); new OfferScene(disk1, strings, { what, count, price }).draw(s); return s.pixels; };
  const a = draw(7, 1234), b = draw(8, 1234), c = draw(7, 4321);
  check(`${what}: the count shows in the body`, !same(rect(a, 56, 48, 239, 98), rect(b, 56, 48, 239, 98)));
  check(`${what}: the amount line shows the ${what === "colonists" ? "count" : "price"}`, same(rect(a, 56, 99, 239, 116), rect(c, 56, 99, 239, 116)) === (what === "colonists") && same(rect(a, 56, 99, 239, 116), rect(b, 56, 99, 239, 116)) !== (what === "colonists"));
  const answer = (at) => {
    let clicks = 0;
    const scene = new OfferScene(disk1, strings, { what, count: 7, price: 1234 }, () => { clicks++; });
    const at0 = { leftButton: false, rightButton: false, pointerX: at[0], pointerY: at[1], keys: [] };
    return [scene.update(at0), scene.update({ ...at0, leftButton: true }), scene.update(at0), clicks];
  };
  check(`${what}: button 8 accepts, button 9 refuses, on the release, one click each`, same(answer(ACCEPT), [null, null, true, 1]) && same(answer(REFUSE), [null, null, false, 1]));
}

if (failed) {
  console.log(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("offer exit frame tests passed");
