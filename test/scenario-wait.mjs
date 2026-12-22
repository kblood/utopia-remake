// Icon 2 (scenario list) and the press that picks a row (src/game/game.ts `openScenarioList`; notes/formats/game-proper.md, "Opening click").
// Disk.1's own code asks for the scenario disk first (`$855A`: `$13B`, then a left press in `$2E48`), but the WHDLoad 1.2 slave
// overwrites that call at `$8632` with its own check, which asks nothing. OBSERVED in the running original (capture-harness.md section 12):
// the icon's release opens the list with `$13D`, and the next row release picks. The release that opens the list picks nothing.
// Real Game.update clicks throughout. Needs the user's own Disk.1 / Disk.2 in original/utopia-whdload (read-only); skipped when missing.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const d1 = path.join(root, "original", "utopia-whdload", "Disk.1");
const d2 = path.join(root, "original", "utopia-whdload", "Disk.2");
if (!fs.existsSync(d1) || !fs.existsSync(d2)) {
  console.log("scenario-wait tests skipped: original data not found");
  process.exit(0);
}

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => void storage.set(k, String(v)),
  removeItem: (k) => void storage.delete(k),
};

const { GameStrings } = await import("../dist/data/gamestrings.js");
const { Game } = await import("../dist/game/game.js");
const { DISK_BUTTON, DISK_LIST_GEOMETRY, DISK_MENU_BUTTONS, INFO_LIFETIME_FRAMES, SCENARIO_LOADED_STRING, SCENARIO_OPEN_STRING } = await import("../dist/game/disk-menu.js");

const disk1 = new Uint8Array(fs.readFileSync(d1));
const disk2 = new Uint8Array(fs.readFileSync(d2));
const strings = new GameStrings(disk1, 0);

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}

// A started game proper (scenario 0, boot session closed) with its disk menu open: the state the map's icon 2 is clicked in.
const newGame = () => {
  const g = new Game(disk1, disk2, null, null);
  g.strings = strings;
  g.bootMenuOpen = false;
  g.startScenario(0);
  g.openDiskMenu();
  return g;
};
let game = newGame();

const input = { leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: [] };
const frame = (down, x = 0, y = 0, right = false) => {
  input.leftButton = down;
  input.rightButton = right;
  input.pointerX = x;
  input.pointerY = y;
  game.update({ ...input });
};
const idle = () => frame(false, 0, 0);
const centre = (i) => [DISK_MENU_BUTTONS[i].x0 + 16, DISK_MENU_BUTTONS[i].y0 + 16];
// Row r of the scenario list (the original list geometry: y = $20 + 9 r; x inside the list bounds $38..$88).
const rowY = (row) => DISK_LIST_GEOMETRY.y0 + row * DISK_LIST_GEOMETRY.pitch + 4;
const ROW_X = 100;
// Icon 2 as the user makes it: a press on the icon, a second frame held, and the release that runs `$59C8` -> `$7FE4`.
const iconClick = (i = DISK_BUTTON.scenario) => {
  idle();
  const [x, y] = centre(i);
  frame(true, x, y);
  frame(true, x, y);
  frame(false, x, y);
};
// One fresh left click on a row, released on the same row.
const tapRow = (row) => {
  idle();
  frame(true, ROW_X, rowY(row));
  frame(false, ROW_X, rowY(row));
};

// Guarded accessors: a missing disk menu reports FAIL lines rather than throwing. The scenario list is the disk picture's list (mode 3).
const menu = () => game.diskMenu;
const diskPrompt = () => (menu() ? menu().shownPrompt.join() : "no disk menu");
const pagePrompt = () => (menu() ? menu().promptCodes?.join() ?? "none" : "no disk menu");
const OPEN_PROMPT = strings.get(SCENARIO_OPEN_STRING).join(); // $13D: the list prompt when the page opens ($865A)
const PICK_PROMPT = strings.get(SCENARIO_LOADED_STRING).join(); // the page prompt shows the message codes ($8B, string 139)
const onPage = () => game.stage === "scenario" && menu() !== null && menu().listKind === "scenario";

// ---- 1. The icon's release opens the list, with no prompt for the disk and no second click -----------------------------------------
game = newGame();
idle();
check("before icon 2 the disk menu has no prompt line (0,0)", diskPrompt() === "0,0", `prompt ${diskPrompt()}`);
const [cx, cy] = centre(DISK_BUTTON.scenario);
frame(true, cx, cy);
check("icon 2's press alone opens nothing", game.stage === "disk" && !menu().listOpen);
frame(false, cx, cy);
check("icon 2's release opens the scenario list at once with $13D (no $13B, no second press)", onPage() && game.heldScene === null && game.menu === null && pagePrompt() === OPEN_PROMPT, `stage ${game.stage} prompt ${diskPrompt()}`);

// ---- 2. Opening click cannot select: icon pressed, dragged and released over row 2 ---------------------------------------------
game = newGame();
idle();
frame(true, cx, cy);
frame(true, ROW_X, rowY(2));
frame(false, ROW_X, rowY(2));
check("the icon's press dragged over row 2 and released there opens the list and picks nothing", onPage() && game.heldScene === null && pagePrompt() === OPEN_PROMPT);
for (let i = 0; i < 10; i++) frame(false, ROW_X, rowY(2));
check("ten idle frames over the row pick nothing", onPage() && game.heldScene === null && pagePrompt() === OPEN_PROMPT);
frame(false, 0, 0, true);
idle();
check("a right click leaves the list as it is: no remake submenu", onPage() && game.menu === null && pagePrompt() === OPEN_PROMPT);

// ---- 3. A row is picked on the release, and it is the row under the press ----------------------------------------------------------
game = newGame();
iconClick();
frame(true, ROW_X, rowY(2));
check("a press on row 2 picks nothing yet", onPage() && game.heldScene === null);
frame(true, ROW_X, rowY(5));
frame(false, ROW_X, rowY(5));
check("released over row 5: the pressed row 2 is picked, the list stays open with $8B", onPage() && game.heldScene?.index === 2 && pagePrompt() === PICK_PROMPT, `held ${game.heldScene?.index}`);
game = newGame();
iconClick();
frame(true, 0, 0);
frame(false, ROW_X, rowY(4));
check("a press off the rows arms nothing: a release over row 4 picks nothing", onPage() && game.heldScene === null, `held ${game.heldScene?.index}`);

// ---- 4. Result lines keep counting down while the list is open ------------------------------------------------------------------
game = newGame();
game.diskMenu.printRemakeNote("REMAKE: TEST LINE");
iconClick();
const left = game.diskMenu.infoFramesLeft;
check("a result line printed before icon 2 is still up when the list opens", left > 0 && left < INFO_LIFETIME_FRAMES && game.diskMenu.shownInfo[1] === -1, `left ${left}`);
for (let i = 0; i < left; i++) idle();
check("it expires while the list is open", onPage() && game.diskMenu.infoFramesLeft === 0 && game.diskMenu.shownInfo.join() === "0,0");

// ---- 5. Last-selection EXIT: after picks on the open list, EXIT enters the last pick, once ---------------------------------------
game = newGame();
iconClick();
frame(true, ROW_X, rowY(1));
frame(true, ROW_X, rowY(1));
frame(false, ROW_X, rowY(1));
check("first pick (row 1, scenario 1) holds it and keeps the list open with $8B", game.heldScene?.index === 1 && onPage() && pagePrompt() === PICK_PROMPT);
tapRow(2);
check("a second pick (row 2) replaces the held scene; the list is still open", game.heldScene?.index === 2 && onPage());
const heldMap = game.heldScene.map;
iconClick(DISK_BUTTON.exit); // icon 5 (`$802C`) leaves the list directly: the list has no EXIT row
check("EXIT (icon 5) enters the LAST selection (scenario 2) once: stage map, nothing held, the list gone", game.stage === "map" && game.scenario === 2 && game.heldScene === null && game.diskMenu === null && game.map === heldMap, `stage ${game.stage} scenario ${game.scenario}`);
check("the replaced scenario (1) never runs: the entered scene has its single immediate pass", heldMap.loop.passes === 1 && heldMap.loop.immediatePassPending === false, `passes ${heldMap.loop.passes}`);

console.log(failed === 0 ? "all scenario opening checks passed" : `${failed} scenario opening check(s) FAILED`);
process.exit(failed === 0 ? 0 : 1);
