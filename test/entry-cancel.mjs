// Cancelling an open number entry with Escape or the right mouse button (remake behaviour, PanelScene.cancelEntry and its
// overrides in staff.ts, intel.ts, trade.ts (trade window and market window)). The entry closes, nothing is applied, the window
// stays open, the exit button still closes it, and a new entry can be completed with Return afterwards. Run after `npm run build`.
//
// The original's entry ($5110) ends only with a number and Return (screens.md; order-input.mjs section 1), so this cancel is a
// remake deviation and these checks test that deviation with synthetic input. They are not an emulator comparison.
//
// Needs the user's own Disk.1 and Disk.2 in original/utopia-whdload; skipped when they are missing.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const disk1Path = path.join(root, "original", "utopia-whdload", "Disk.1");
const disk2Path = path.join(root, "original", "utopia-whdload", "Disk.2");
if (!fs.existsSync(disk1Path) || !fs.existsSync(disk2Path)) {
  console.log("entry-cancel tests skipped: original/utopia-whdload/Disk.1 or Disk.2 not found");
  process.exit(0);
}

const { readScenarioRecords, loadMap } = await import("../dist/data/scenario.js");
const { GameState, A } = await import("../dist/game/state.js");
const { World } = await import("../dist/game/world.js");
const { Sim } = await import("../dist/game/sim.js");
const { createRng } = await import("../dist/game/sim-math.js");
const { GameStrings } = await import("../dist/data/gamestrings.js");
const { createScreen, MarketScreen } = await import("../dist/game/screens/index.js");
const { Ui } = await import("../dist/game/screens/ui.js");
const { STAFF } = await import("../dist/game/screens/staff.js");
const { INTEL } = await import("../dist/game/screens/intel.js");
const { TRADE, marketRefusal } = await import("../dist/game/screens/trade.js");

const disk1 = new Uint8Array(fs.readFileSync(disk1Path));
const disk2 = new Uint8Array(fs.readFileSync(disk2Path));
const records = readScenarioRecords(disk2);
const strings = new GameStrings(disk1, 0);
const ui = new Ui(disk1, strings);

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}

const BUTTON_MARKET_BUY = 1;
const BUTTON_MARKET_ITEM = 3; // item 1 (goods) is button 3: items are buttons 2-7
const BUTTON_MARKET_OPEN = 8; // on the trade window: opens the market
const BUTTON_EXIT = 9;

function fresh() {
  const state = new GameState(disk2, records[0].block);
  const world = new World(state, loadMap(disk2, records[0]));
  const sim = new Sim(world, { rng: createRng(1) });
  const ctx = { disk: disk1, world, sim, strings, say: () => {} };
  return { state, world, ctx };
}

// One frame of input. Scenes keep their own edge state, so a fresh scene is primed with an idle frame first.
const idle = () => ({ leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: [] });
function step(scene, patch = {}) {
  return scene.update({ ...idle(), ...patch, keys: [...(patch.keys ?? [])] });
}
function prime(scene) {
  step(scene);
  return scene;
}
// A press and a release at one point: the press latches a command button or hits the window; the release runs it.
function clickAt(scene, x, y) {
  step(scene, { leftButton: true, pointerX: x, pointerY: y });
  return step(scene, { pointerX: x, pointerY: y });
}
const clickButton = (scene, index) => {
  const { x, y } = ui.buttonPosition(index);
  return clickAt(scene, x + 4, y + 4);
};
const rightClick = (scene) => {
  step(scene, { rightButton: true });
  return step(scene, {});
};
const typeKeys = (scene, keys) => step(scene, { keys });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The open number entry of a scene; the market opened from the trade window keeps its entry on the child scene.
const entryOf = (scene) => (scene.child ?? scene).entry ?? null;

// Each case builds a window with a known state, opens one entry, and completes it with `complete` keys.
const cases = [
  {
    label: "staff (pool 0)",
    make() {
      const { state, ctx } = fresh();
      const scene = prime(createScreen("staff", ctx));
      return { scene, state };
    },
    open: (scene) => clickAt(scene, 115, 43), // row 0: pool 0
    value: (state) => state.long(STAFF.cap),
    complete: ["4", "2", "Enter"],
    applied: (after) => after === 42,
    expected: 42,
  },
  {
    label: "intel (grant)",
    make() {
      const { state, ctx } = fresh();
      state.setLong(INTEL.grant, 0);
      state.setLong(A.money, 50000);
      const scene = prime(createScreen("intel", ctx));
      return { scene, state };
    },
    open: (scene) => clickAt(scene, 100, 31), // the grant line, y 0x1d-0x25
    value: (state) => [state.long(INTEL.grant), state.signedLong(A.money)],
    complete: ["2", "0", "0", "0", "Enter"],
    applied: (after) => after[0] === 2000 && after[1] === 48000,
    expected: "grant 2000, money 48000",
  },
  {
    label: "trade (tax)",
    make() {
      const { state, ctx } = fresh();
      const scene = prime(createScreen("trade", ctx));
      return { scene, state };
    },
    open: (scene) => clickAt(scene, 0x40, 0x80), // next-year tax, bottom left of the window
    value: (state) => state.long(A.nextTax),
    complete: ["1", "5", "Enter"],
    applied: (after) => after === 15,
    expected: 15,
  },
  {
    label: "trade (retain, row 2)",
    make() {
      const { state, ctx } = fresh();
      const scene = prime(createScreen("trade", ctx));
      return { scene, state };
    },
    open: (scene) => clickAt(scene, 0xa5, 0x36 + 9 * 2 + 3),
    value: (state) => state.long(A.retainPercent + 4 * 2),
    complete: ["4", "0", "Enter"],
    applied: (after) => after === 40,
    expected: 40,
  },
  {
    label: "trade (military grant)",
    make() {
      const { state, ctx } = fresh();
      state.setLong(TRADE.militaryGrant, 0);
      state.setLong(A.money, 50000);
      const scene = prime(createScreen("trade", ctx));
      return { scene, state };
    },
    open: (scene) => clickAt(scene, 0xc0, 0x7c),
    value: (state) => [state.long(TRADE.militaryGrant), state.signedLong(A.money)],
    complete: ["1", "0", "0", "0", "Enter"],
    applied: (after, before) => after[0] === before[0] + 1000 && after[1] === before[1] - 1000,
    expected: "grant +1000",
  },
  {
    label: "trade (civilian grant)",
    make() {
      const { state, ctx } = fresh();
      state.setLong(TRADE.civilianGrant, 0);
      state.setLong(A.money, 50000);
      const scene = prime(createScreen("trade", ctx));
      return { scene, state };
    },
    open: (scene) => clickAt(scene, 0xc0, 0x85),
    value: (state) => [state.long(TRADE.civilianGrant), state.signedLong(A.money)],
    complete: ["1", "0", "0", "0", "Enter"],
    applied: (after, before) => after[0] === before[0] + 1000 && after[1] === before[1] - 1000,
    expected: "grant +1000",
  },
  {
    label: "market (buy, goods)",
    make() {
      const { state, ctx } = fresh();
      state.setByte(TRADE.flags, state.byte(TRADE.flags) & ~2);
      state.setByte(TRADE.tradeFailure, 0);
      state.setWord(TRADE.tradeAllowed, 1);
      state.setLong(TRADE.supply + 4, 100);
      state.setLong(A.money, 1000000);
      const scene = createScreen("market", ctx);
      if (!(scene instanceof MarketScreen) || marketRefusal(state) !== -1) throw new Error("market refused in setup");
      prime(scene);
      return { scene, state };
    },
    open: (scene) => {
      clickButton(scene, BUTTON_MARKET_ITEM);
      clickButton(scene, BUTTON_MARKET_BUY);
    },
    value: (state) => [state.long(TRADE.supply + 4), state.signedLong(A.money)],
    complete: ["3", "Enter"],
    applied: (after, before) => after[0] < before[0],
    expected: "goods supply goes down",
  },
  {
    label: "market (buy, goods; opened from the trade window)",
    make() {
      const { state, ctx } = fresh();
      state.setByte(TRADE.flags, state.byte(TRADE.flags) & ~2);
      state.setByte(TRADE.tradeFailure, 0);
      state.setWord(TRADE.tradeAllowed, 1);
      state.setLong(TRADE.supply + 4, 100);
      state.setLong(A.money, 1000000);
      const trade = prime(createScreen("trade", ctx));
      clickButton(trade, BUTTON_MARKET_OPEN);
      prime(trade); // the market child is primed by an idle frame, as the first update of a new window
      if (!trade.child) throw new Error("the market did not open from the trade window");
      return { scene: trade, state };
    },
    open: (scene) => {
      clickButton(scene, BUTTON_MARKET_ITEM);
      clickButton(scene, BUTTON_MARKET_BUY);
    },
    value: (state) => [state.long(TRADE.supply + 4), state.signedLong(A.money)],
    complete: ["3", "Enter"],
    applied: (after, before) => after[0] < before[0],
    expected: "goods supply goes down",
  },
];

for (const c of cases) {
  // Route A: Escape cancels, the window stays open, the exit button still closes it.
  {
    const { scene, state } = c.make();
    const before = c.value(state);
    c.open(scene);
    check(`${c.label}: the number entry opens`, entryOf(scene) !== null);
    typeKeys(scene, ["9"]);
    check(`${c.label}: a typed digit goes into the entry`, entryOf(scene)?.digits === "9");
    const r = typeKeys(scene, ["Escape"]);
    check(`${c.label}: Escape closes the entry and the window stays open`, r === "running" && entryOf(scene) === null, `returned ${r}`);
    check(`${c.label}: Escape leaves the underlying value unchanged`, same(c.value(state), before), `before ${JSON.stringify(before)} now ${JSON.stringify(c.value(state))}`);
    check(`${c.label}: the exit button then closes the window`, clickButton(scene, BUTTON_EXIT) === "close");
    check(`${c.label}: the exit after an Escape cancel leaves the value unchanged`, same(c.value(state), before));
  }

  // Route B: a right click cancels, a new entry is completed with Return, and the exit still works afterwards.
  {
    const { scene, state } = c.make();
    const before = c.value(state);
    c.open(scene);
    typeKeys(scene, ["9"]);
    const r = rightClick(scene);
    check(`${c.label}: a right click closes the entry and the window stays open`, r === "running" && entryOf(scene) === null, `returned ${r}`);
    check(`${c.label}: a right click leaves the underlying value unchanged`, same(c.value(state), before), `before ${JSON.stringify(before)} now ${JSON.stringify(c.value(state))}`);

    c.open(scene);
    check(`${c.label}: a new entry opens after the cancel`, entryOf(scene) !== null);
    typeKeys(scene, c.complete.slice(0, -1));
    typeKeys(scene, ["Enter"]);
    const after = c.value(state);
    check(`${c.label}: a new entry is completed with Return (${c.expected})`, entryOf(scene) === null && c.applied(after, before), `now ${JSON.stringify(after)}`);
    // A market result holds the window for 76 frames (`$D33C`, trade.ts hold()) and ignores input; wait it out first.
    for (let i = 0; i < 80; i++) step(scene, {});
    check(`${c.label}: the window is still open after the completed entry`, step(scene, {}) === "running");
    check(`${c.label}: the exit button closes it after the completed entry`, clickButton(scene, BUTTON_EXIT) === "close");
  }
}

if (failed > 0) {
  console.log(`${failed} entry-cancel check(s) FAILED`);
  process.exit(1);
}
console.log("entry-cancel checks passed");
