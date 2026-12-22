// Checks of the log-full dialog ($C4EC, game-text.md section 5 step 4): the trigger in Messages (a protected entry or running off the
// list), the deferred wipe and insert on dismissal, the unprotected drop (no dialog), a log with room (nothing changes), and the
// dialog itself (src/game/log-full.ts: frame $EC2A, labels $EC32, the $58F8 leave rule). Needs the user's Disk.1 in
// original/utopia-whdload; skipped when it is missing. Run after `npm run build`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const disk1Path = path.join(root, "original", "utopia-whdload", "Disk.1");
if (!fs.existsSync(disk1Path)) {
  console.log("log-full dialog tests skipped: original/utopia-whdload/Disk.1 not found");
  process.exit(0);
}

const { Messages, LOG_IDLE_FRAMES } = await import("../dist/game/messages.js");
const { LogFullScene } = await import("../dist/game/log-full.js");
const { Ui } = await import("../dist/game/screens/ui.js");
const { GameStrings } = await import("../dist/data/gamestrings.js");
const { Screen, SCREEN_WIDTH } = await import("../dist/gfx/screen.js");

const disk1 = new Uint8Array(fs.readFileSync(disk1Path));
const strings = new GameStrings(disk1, 0);

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}

const LOG_STRING = 143; // a log-panel string; its wrapped lines are read from the disk, not assumed
const NEW_STRING = 199; // a second log-panel string used as the pending or queued message

// A host that counts the dialog requests. It does not leave the dialog: the tests call dismissLogFull() themselves.
function host(messages) {
  const calls = { opened: 0 };
  messages.onLogFull = () => calls.opened++;
  return calls;
}

// Post LOG_STRING until a dialog is requested (the entries are protected, so the first overflow asks for it).
function fullProtectedPanel() {
  const m = new Messages(disk1, strings);
  const calls = host(m);
  for (let i = 0; i < 20 && calls.opened === 0; i++) m.push(LOG_STRING);
  return { m, calls };
}

// The log text of a message posted into an empty panel: what the deferred insert must show.
function freshText(index) {
  const probe = new Messages(disk1, strings);
  probe.push(index);
  return JSON.stringify(probe.logText);
}

const textOf = (m) => JSON.stringify(m.logText);

// 1. A log with room: nothing changes, no dialog.
{
  const m = new Messages(disk1, strings);
  const calls = host(m);
  m.push(LOG_STRING);
  check("a message that fits does not open the dialog", calls.opened === 0 && m.logFullPending === false);
  check("a log with room gets the message (one entry)", m.inspect().log.length === 1 && textOf(m) === freshText(LOG_STRING));
  m.update();
  check("with room, the idle timer runs as before", m.inspect().logIdleFrames === LOG_IDLE_FRAMES - 1);
}

// 2. Trigger: a protected entry blocks the walk; the dialog opens once and the log is unchanged while it is pending.
{
  const { m, calls } = fullProtectedPanel();
  check("a protected full panel opens the dialog exactly once", calls.opened === 1 && m.logFullPending === true, `opened=${calls.opened}`);
  const logBefore = textOf(m);
  const countBefore = m.inspect().log.length;
  m.push(NEW_STRING);
  check("a second log message while pending is queued, not inserted", m.inspect().log.length === countBefore && textOf(m) === logBefore);
  check("the queued message does not open a second dialog", calls.opened === 1);
  const idle = m.inspect().logIdleFrames;
  for (let i = 0; i < 5; i++) m.update();
  check("timers are frozen while the dialog is pending (HYPOTHESIS, as the announce modal)", m.inspect().logIdleFrames === idle && m.panelCleared === false);
  check("the log is still unchanged after the timer updates", textOf(m) === logBefore);
}

// 3. Deferred insert: on dismissal the panel is wiped and the pending message starts at the top (protect 10, idle 500).
{
  const m = new Messages(disk1, strings);
  const calls = host(m);
  for (let i = 0; i < 20 && calls.opened === 0; i++) m.push(LOG_STRING);
  m.dismissLogFull();
  check("dismissal clears the pending flag", m.logFullPending === false);
  check("dismissal wipes the panel and marks the pattern fill", m.panelCleared === true);
  check("after dismissal the log holds only the pending message (protect 10)", m.inspect().log.length === 1 && m.inspect().log[0].protectDays === 10, JSON.stringify(m.inspect().log));
  check("the pending message text is the one that was posted", textOf(m) === freshText(LOG_STRING));
  check("dismissal starts the idle timer at 500", m.inspect().logIdleFrames === LOG_IDLE_FRAMES);
  m.dismissLogFull();
  check("a dismissal with nothing pending changes nothing", m.inspect().log.length === 1 && textOf(m) === freshText(LOG_STRING));
}

// 4. Unprotected drop: once the entries are no longer protected the walk drops the oldest and no dialog opens.
{
  const m = new Messages(disk1, strings);
  const calls = host(m);
  m.push(LOG_STRING);
  for (let i = 0; i < 10; i++) m.dayPassed();
  for (let i = 0; i < 20; i++) m.push(LOG_STRING);
  check("unprotected entries are dropped without a dialog", calls.opened === 0 && m.logFullPending === false);
  check("an unprotected drop keeps the panel (no pattern fill)", m.inspect().log.length >= 1 && m.panelCleared === false);
}

// 5. Without a host the wipe is immediate (the unwired build keeps its behaviour).
{
  const m = new Messages(disk1, strings);
  for (let i = 0; i < 20; i++) m.push(LOG_STRING);
  check("with no host the protected full panel wipes at once", m.logFullPending === false && m.panelCleared === true && m.inspect().log.length >= 1);
}

// 6. Queued messages: two messages wait behind one dialog and are added in order after the dismissal.
{
  const { m, calls } = fullProtectedPanel();
  m.push(NEW_STRING);
  m.push(NEW_STRING);
  m.dismissLogFull();
  // The pending message (LOG_STRING) is at the top; the queued ones follow in posting order (the NEW_STRING lines, twice, if they fit).
  const pendingLines = JSON.parse(freshText(LOG_STRING));
  const newLines = JSON.parse(freshText(NEW_STRING));
  const shown = m.logText;
  const expected = [...pendingLines, ...newLines, ...newLines].slice(0, shown.length);
  check("the pending message is at the top and the queued ones follow in order", JSON.stringify(shown) === JSON.stringify(expected), `shown=${shown.length} lines`);
  check("queued messages that fit do not open another dialog", calls.opened === 1 && m.logFullPending === false);
}

// 7. The dialog ($C4EC): frame $EC2A, labels $EC32 (strings 95, 96, 97), and the $58F8 leave rule.
const ui = new Ui(disk1, strings);
const frame = ui.readWindow(0xec2a);
check("frame $EC2A reads as x 48, y 40, 22 x 8 pieces", frame.x === 48 && frame.y === 40 && frame.w === 22 && frame.h === 8, JSON.stringify(frame));
const labels = ui.readLabels(0xec32);
check("labels $EC32 are strings 95, 96, 97 at (112,49), (56,64), (56,73)", labels.map((l) => `${l.index}@${l.x},${l.y}`).join(" ") === "95@112,49 96@56,64 97@56,73", JSON.stringify(labels));

const BACKDROP = 7;
function backdrop() {
  const s = new Screen();
  s.pixels.fill(BACKDROP);
  return s;
}
function input(left, x, y, right = false) {
  return { leftButton: left, rightButton: right, pointerX: x, pointerY: y, keys: [] };
}
function centre(i) {
  const r = ui.rects[i];
  return { x: (r.x0 + r.x1) >> 1, y: (r.y0 + r.y1) >> 1 };
}

{
  const scene = new LogFullScene(disk1, strings, backdrop());
  const px = scene.screen.pixels;
  const at = (x, y) => px[y * SCREEN_WIDTH + x];
  check("outside the frame the backdrop is untouched", at(10, 10) === BACKDROP && at(240, 150) === BACKDROP);
  let changed = 0;
  for (let y = 40; y < 104; y++) for (let x = 48; x < 224; x++) if (at(x, y) !== BACKDROP) changed++;
  check("the frame covers x 48..223, y 40..103", changed > 176 * 64 * 0.5, `changed=${changed}`);
  let titleInk = 0;
  for (let y = 49; y < 57; y++) for (let x = 112; x < 200; x++) if (at(x, y) !== BACKDROP) titleInk++;
  check("the title (string 95) is drawn at (112,49)", titleInk > 0, `ink=${titleInk}`);
  const c9 = centre(9);
  check("the exit icon (index 9) is drawn in its command rectangle", at(c9.x, c9.y) !== BACKDROP || at(c9.x + 1, c9.y + 1) !== BACKDROP);
}
{
  let clicks = 0;
  const scene = new LogFullScene(disk1, strings, backdrop(), () => clicks++);
  scene.update(input(false, 0, 0));
  const c9 = centre(9);
  check("no press: the dialog stays open", scene.update(input(false, 150, 150)) === false);
  check("a press on a command button does not leave yet and plays the click once", scene.update(input(true, c9.x, c9.y)) === false && clicks === 1, `clicks=${clicks}`);
  check("a release anywhere after a command-button press leaves", scene.update(input(false, 5, 5)) === true);
}
{
  let clicks = 0;
  const scene = new LogFullScene(disk1, strings, backdrop(), () => clicks++);
  scene.update(input(false, 0, 0));
  const pressed = scene.update(input(true, 150, 150));
  const released = scene.update(input(false, 150, 150));
  check("a press and release outside the buttons: stays open, no click", pressed === false && released === false && clicks === 0);
}
{
  const scene = new LogFullScene(disk1, strings, backdrop());
  check("a right button press does not leave", scene.update(input(false, 150, 150, true)) === false);
  check("Escape does not leave", scene.update({ leftButton: false, rightButton: false, pointerX: 150, pointerY: 150, keys: ["Escape"] }) === false);
}
{
  const scene = new LogFullScene(disk1, strings, backdrop());
  const c9 = centre(9);
  scene.update(input(true, c9.x, c9.y));
  check("a button held at open: its release does not leave", scene.update(input(false, c9.x, c9.y)) === false);
}
{
  const scene = new LogFullScene(disk1, strings, backdrop());
  scene.update(input(false, 0, 0));
  const c0 = centre(0);
  scene.update(input(true, c0.x, c0.y));
  check("press and release on button 0 leaves", scene.update(input(false, c0.x, c0.y)) === true);
}
{
  const scene = new LogFullScene(disk1, strings, backdrop());
  scene.update(input(false, 0, 0));
  const c9 = centre(9);
  const before = scene.screen.pixels[c9.y * SCREEN_WIDTH + c9.x];
  scene.update(input(true, c9.x, c9.y));
  check("the pressed command button is drawn flipped", scene.screen.pixels[c9.y * SCREEN_WIDTH + c9.x] === (before ^ 8));
}

// 8. End to end: the scene's leave runs the deferred insert.
{
  const m = new Messages(disk1, strings);
  let scene = null;
  m.onLogFull = () => {
    scene = new LogFullScene(disk1, strings, backdrop());
  };
  for (let i = 0; i < 20 && scene === null; i++) m.push(LOG_STRING);
  const c9 = centre(9);
  scene.update(input(false, 0, 0));
  scene.update(input(true, c9.x, c9.y));
  const left = scene.update(input(false, c9.x, c9.y));
  if (left) m.dismissLogFull();
  check("the dialog's release applies the pending message", left && m.logFullPending === false && m.panelCleared === true && m.inspect().log.length === 1);
}

// 9. In the game (Game + the tutorial MapScene, real updates): a log post that needs the dialog opens it in the update that makes the
// post, whether the post comes from a pass (the sim's queue, spliced by MapScene.update) or from the input poll (`say` in the poll's
// branch). No pass runs and no timer moves while it is open; the exit icon's press and release close it; the log then holds only the
// pending message; the game continues. The tutorial entry is the one test/announce-chain-frame.mjs uses (real Game.update clicks).
// HYPOTHESIS (not traced): an announcement queued in the same update waits behind the log-full dialog.
const disk2Path = path.join(root, "original", "utopia-whdload", "Disk.2");
if (!fs.existsSync(disk2Path)) {
  console.log("log-full game tests skipped: original/utopia-whdload/Disk.2 not found");
} else {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => void storage.set(k, String(v)),
    removeItem: (k) => void storage.delete(k),
  };
  const { Game } = await import("../dist/game/game.js");
  const { DISK_BUTTON, DISK_MENU_BUTTONS, TUTORIAL_LOADED_FRAMES, TUTORIAL_LOADING_FRAMES } = await import("../dist/game/disk-menu.js");
  const { decodePicture, PICTURES } = await import("../dist/data/picture.js");
  const disk2 = new Uint8Array(fs.readFileSync(disk2Path));
  const noInput = { leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: [] };
  const tap = (g, down, x, y) => g.update({ leftButton: down, rightButton: false, pointerX: x, pointerY: y, keys: [] });
  const idle = (g) => tap(g, false, 0, 0);
  const sameArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  function bootToTutorial() {
    const g = new Game(disk1, disk2, null, null);
    g.stage = "language";
    g.language = { pointerVisible: true, screen: new Screen(), picturePalette: decodePicture(disk1, PICTURES.language).palette, update: () => ({ state: "chosen", language: 0 }) };
    // The language choice, then the boot stages with Enter after the boot check, as test/announce-chain-frame.mjs does.
    idle(g);
    let inCheck = 0;
    for (let n = 1; g.stage === "boot"; n++) {
      if (n > 20000) throw new Error("the boot stages did not finish");
      if (g.boot.currentPhase === "E") inCheck++;
      g.update({ ...noInput, keys: inCheck === 50 ? ["Enter"] : [] });
    }
    const x = DISK_MENU_BUTTONS[DISK_BUTTON.tutorial].x0 + 16;
    const y = DISK_MENU_BUTTONS[DISK_BUTTON.tutorial].y0 + 16;
    idle(g);
    tap(g, true, x, y);
    tap(g, true, x, y);
    tap(g, false, x, y);
    for (let n = 0; n < TUTORIAL_LOADING_FRAMES + TUTORIAL_LOADED_FRAMES; n++) idle(g); // `$80C8`: the loading prompts
    return g;
  }

  function logFullInGame(kind) {
    const g = bootToTutorial();
    check(`${kind}: the tutorial enters the map`, g.stage === "map" && g.map !== null, `stage=${g.stage}`);
    const map = g.map;
    const probe = new Messages(disk1, strings);
    probe.push(LOG_STRING);
    const lines = probe.logText.length;
    // Fill the panel with protected entries (ten game days each) until one more LOG_STRING does not fit. Nothing is pending yet.
    let guard = 0;
    while (map.messages.logText.length + lines <= 3 && guard++ < 10) map.messages.push(LOG_STRING);
    check(`${kind}: the panel is full of protected entries and no dialog is open`, map.messages.logText.length + lines > 3 && g.stage === "map" && !map.logFullPending, `used=${map.messages.logText.length}`);
    const logBefore = JSON.stringify(map.messages.logText);
    const countBefore = map.messages.inspect().log.length;

    // The one more message. Pass time: the sim queues it and MapScene splices it in its update. Poll time: `say` from the poll's branch.
    if (kind === "pass") {
      map.sim.messages.push(NEW_STRING);
      map.sim.events.push({ kind: "announce", id: 2 }); // queued in the same update: it must wait for the log-full dialog (HYPOTHESIS)
    } else {
      map.polling = true;
      try {
        map.say(NEW_STRING);
      } finally {
        map.polling = false;
      }
    }
    idle(g);
    check(`${kind}: the dialog opens in the update that posts the message`, g.stage === "logfull" && g.logFull !== null && map.logFullPending === true, `stage=${g.stage}`);
    check(`${kind}: the log is unchanged while the message waits`, JSON.stringify(map.messages.logText) === logBefore && map.messages.inspect().log.length === countBefore);
    const passesOpen = map.loop.passes;
    const idleOpen = map.messages.inspect().logIdleFrames;
    const shown = g.screen.pixels.slice();
    for (let i = 0; i < 30; i++) idle(g);
    check(`${kind}: no pass runs while the dialog is open`, map.loop.passes === passesOpen && g.stage === "logfull", `passes ${passesOpen} -> ${map.loop.passes}`);
    check(`${kind}: the log timers are frozen while the dialog is open`, map.messages.inspect().logIdleFrames === idleOpen);
    check(`${kind}: the displayed frame is the dialog's and it is stable`, sameArray(g.screen.pixels, shown));

    // Left press on the exit icon, then release on it: the dialog closes; a press alone does not.
    const c = ui.rects[9];
    const cx = (c.x0 + c.x1) >> 1;
    const cy = (c.y0 + c.y1) >> 1;
    tap(g, true, cx, cy);
    check(`${kind}: a press on the exit icon does not close the dialog yet`, g.stage === "logfull");
    tap(g, false, cx, cy);
    check(`${kind}: the release closes the dialog and returns to the map`, g.stage !== "logfull" && g.logFull === null && map.logFullPending === false, `stage=${g.stage}`);
    const fresh = new Messages(disk1, strings);
    fresh.push(NEW_STRING);
    check(`${kind}: the log holds only the new message afterwards (protect 10)`, JSON.stringify(map.messages.logText) === JSON.stringify(fresh.logText) && map.messages.inspect().log.length === 1 && map.messages.inspect().log[0].protectDays === 10, JSON.stringify(map.messages.inspect().log));
    check(`${kind}: the panel is wiped and repainted (pattern fill)`, map.messages.panelCleared === true);
    if (kind === "pass") {
      check(`${kind}: the announcement queued with the post waits behind the dialog and opens after it (HYPOTHESIS)`, g.stage === "announce" && g.announce !== null && g.announce.id === 2, `stage=${g.stage}`);
      const a = g.announce;
      const ac = a.ui.rects[9];
      idle(g); // the announcement's first update initialises its pointer (announce-chain-frame.mjs), so the press is not that update
      tap(g, true, (ac.x0 + ac.x1) >> 1, (ac.y0 + ac.y1) >> 1);
      tap(g, false, (ac.x0 + ac.x1) >> 1, (ac.y0 + ac.y1) >> 1);
      check(`${kind}: closing the announcement returns to the map`, g.stage === "map" && g.announce === null);
    }
    const passes = map.loop.passes;
    for (let i = 0; i < 20; i++) idle(g);
    check(`${kind}: the game continues (passes run on the same map)`, g.map === map && g.stage === "map" && map.loop.passes > passes, `passes ${passes} -> ${map.loop.passes}`);
  }
  logFullInGame("pass");
  logFullInGame("poll");
}

console.log(failed === 0 ? "log-full dialog tests passed" : `log-full dialog tests: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
