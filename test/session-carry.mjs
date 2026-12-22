// What a second game of one session keeps from the first, and the log clear of the disk-menu exit (src/game/game.ts
// `carrySessionCells`, `Messages.leaveDiskMenu`). Static trace (Disk.1):
//   The reset `$866E`-`$87DA` and the scenario load `$8AF4` do not write the random seed `$2EA0`, the spawner cursor `$12A94`, the
//   tax copy `$144FC` or the weapon bytes `$145A3`-`$145A9`, so a new game goes on with the values of the last one, from the map icon and from the game-over tail.
//   `$80AE` (every accepted exit) sets the log idle timer `$14634` to 1; the next VBL and `$15850` empty the log, protected lines too.
// Needs the user's own Disk.1 / Disk.2 in original/utopia-whdload (read-only); skipped when missing. Run after `npm run build`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const d1 = path.join(root, "original", "utopia-whdload", "Disk.1");
const d2 = path.join(root, "original", "utopia-whdload", "Disk.2");
if (!fs.existsSync(d1) || !fs.existsSync(d2)) {
  console.log("session-carry tests skipped: original data not found");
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
const { SYS } = await import("../dist/game/sim.js");
const disk1 = new Uint8Array(fs.readFileSync(d1));
const disk2 = new Uint8Array(fs.readFileSync(d2));

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}

const WEAPONS = [3, 0, 6, 12, 6, 9, 3];
const IMAGE = [1, 0, 2, 3, 4, 3, 1];
const weapons = (sim) => WEAPONS.map((_, i) => sim.state.byte(0x145a3 + i));
const idle = { leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: [] };
const LOG_MESSAGE = 82; // a string the original shows in the log

// A running game whose session cells differ from the launch values.
function playing() {
  const game = new Game(disk1, disk2, null, null);
  game.strings = new GameStrings(disk1, 0);
  game.bootMenuOpen = false;
  game.startScenario(0);
  const sim = game.map.sim;
  const launch = { rng: sim.rngState, weapons: weapons(sim), cursor: sim.aliens.spawner.cursor };
  sim.restoreRngState(418211212);
  sim.restoreHardwareState({ ...sim.hardwareState });
  WEAPONS.forEach((v, i) => sim.state.setByte(0x145a3 + i, v));
  sim.aliens.restoreSpawner(5, 0x28);
  return { game, sim, launch };
}
const carried = (sim) => sim.rngState === 418211212 && String(weapons(sim)) === String(WEAPONS) && sim.aliens.spawner.cursor === 0x28 && sim.aliens.spawner.groupIndex === 0;

{
  const { game, launch } = playing();
  check("the first game starts with the image's weapon bytes and cursor $80", String(launch.weapons) === String(IMAGE) && launch.cursor === 0x80);
  game.openMapDiskMenu();
  game.pickScenario(1);
  const held = game.heldScene.map.sim;
  check("a scenario picked from the map's disk menu keeps the generator, the weapon bytes and the spawner cursor", carried(held), `rng ${held.rngState} weapons ${weapons(held)} cursor ${held.aliens.spawner.cursor}`);
  check("the technology level itself starts again", held.state.byte(0x14592) === 1);
}
{
  const { game } = playing();
  game.openMapDiskMenu();
  check("the tutorial from the map's disk menu keeps them too", carried(game.tutorialScene().sim));
}
{
  const { game, sim } = playing();
  sim.sysFlags |= SYS.gameOver;
  game.returnToMap();
  game.pickScenario(2);
  check("so does a restart after a game over", carried(game.heldScene.map.sim));
}
{
  const { game } = playing();
  check("a save is accepted", game.saveToSlot(0) === true);
  const saved = game.map.sim.state.long(0x144fc);
  game.map.sim.state.setByte(0x145a3, 9);
  game.map.sim.state.setLong(0x144fc, saved + 7);
  game.map.sim.aliens.restoreSpawner(5, 0x14); // outside the block a load of the original replaces
  game.openMapDiskMenu();
  check("a load is held", game.loadFromSlot(0, true) === true && game.heldScene !== null);
  check("a load brings its own weapon bytes", String(weapons(game.heldScene.map.sim)) === String(WEAPONS));
  game.openMapDiskMenu();
  game.pickScenario(1);
  check("a scenario picked after a held load keeps the weapon bytes of the load", game.heldScene.map.sim.state.byte(0x145a3) === 3);
  check("and the tax copy of the load", game.heldScene.map.sim.state.long(0x144fc) === saved);
  check("but the spawner cursor of the running session", game.heldScene.map.sim.aliens.spawner.cursor === 0x14 && game.heldScene.map.sim.aliens.spawner.groupIndex === 0);
}

// ---- $80AE ---------------------------------------------------------------------------------------------------------------
{
  const { game } = playing();
  const map = game.map;
  map.messages.push(LOG_MESSAGE);
  const before = map.messages.inspect();
  check("a new log entry is protected for ten days", before.log.length === 1 && before.log[0].protectDays === 10 && before.logIdleFrames === 500);
  game.openMapDiskMenu();
  game.exitMenus(() => {});
  check("EXIT returns to the same map with the entry still listed", game.map === map && game.stage === "map" && map.messages.inspect().log.length === 1);
  game.update(idle);
  check("the first update empties the log and paints the fill", map.messages.inspect().log.length === 0 && map.messages.panelCleared === true);
}
{
  const { game } = playing();
  game.openMapDiskMenu();
  game.exitMenus(() => {});
  game.map.messages.push(LOG_MESSAGE);
  game.update(idle);
  check("an entry added before that clear restarts the 500 frames and stays", game.map.messages.inspect().log.length === 1 && game.map.messages.inspect().logIdleFrames === 499);
}
{
  const { game } = playing();
  game.openMapDiskMenu();
  game.pickScenario(1);
  game.exitMenus(() => {});
  check("a new game starts with the picture's own panel", game.map.messages.panelCleared === false);
  game.update(idle);
  check("its first update paints the fill", game.map.messages.panelCleared === true);
}
{
  const { game } = playing();
  game.openMapDiskMenu();
  game.startTutorial();
  game.update(idle);
  check("the tutorial's own exit does the same", game.map.messages.panelCleared === true);
}
{
  const { game, sim } = playing();
  sim.sysFlags |= SYS.gameOver;
  game.map.messages.push(LOG_MESSAGE);
  game.returnToMap();
  game.exitMenus(() => {});
  check("a refused exit (game over) does not arm the clear", game.map.messages.inspect().logIdleFrames === 500);
}

console.log(failed === 0 ? "session-carry: all checks passed" : `session-carry: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
