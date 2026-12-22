// Strings that the original patches before drawing (src/data/gamestrings.ts `patched`) and the Earth dialogs that use them
// (src/game/offer.ts). Static trace (Disk.1): every such call site takes the string's first byte, whatever its value, as the offset of
// the patched characters and draws from the byte after it: $E698 / $E6D2 (reports), $C364 (sports), $CC6A (teleport pin), $C802 (tank
// pin), $111E2 / $11230 / $112C0 / $1130E (Earth demands). No game text is stored or printed here.
// Needs the user's own Disk.1 in original/utopia-whdload (read-only); skipped when missing. Run after `npm run build`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const d1 = path.join(root, "original", "utopia-whdload", "Disk.1");
if (!fs.existsSync(d1)) {
  console.log("patched-strings tests skipped: original data not found");
  process.exit(0);
}
const { GameStrings } = await import("../dist/data/gamestrings.js");
const { Screen } = await import("../dist/gfx/screen.js");
const { OfferScene } = await import("../dist/game/offer.js");
const { COLOR } = await import("../dist/data/gamefont.js");
const disk1 = new Uint8Array(fs.readFileSync(d1));

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
  if (!ok) failed++;
}

const X = 0x78;
const MARK = 0x2a;
const LANGUAGES = ["English", "French", "German", "Italian"];
LANGUAGES.forEach((language, l) => {
  const strings = new GameStrings(disk1, l);
  const raw = (index) => {
    const at = (strings.data[index * 2] << 8) | strings.data[index * 2 + 1];
    const end = strings.data.indexOf(0, at + 1);
    return { offset: strings.data[at], text: Array.from(strings.data.subarray(at + 1, end)) };
  };
  // German $51 has no offset byte (checked below); all others have their filler exactly at the offset.
  const sites = [0x51, 0x99, 0x9a, 0x10b, 0x154, 0x155, 0x15e, 0x161, 0x162, 0x163, 0x164, 0xe1, 0xe2, 0xe5, 0xe6, 0xe8].filter((i) => !(l === 2 && i === 0x51));
  const wrong = sites.filter((index) => {
    const { offset, text } = raw(index);
    const patched = strings.patched(index, [MARK]);
    return text[offset] !== X || patched.length !== text.length || patched.some((c, i) => c !== (i === offset ? MARK : text[i]));
  });
  check(`${language}: ${sites.length} patched strings lose their first byte and take the character at the filler`, wrong.length === 0, wrong.map((i) => i.toString(16)).join());
  const again = strings.patched(0xe5, []);
  check(`${language}: patching does not change the table`, again.filter((c) => c === X).length >= 3 && !again.includes(MARK));
});
{
  const german = new GameStrings(disk1, 2);
  const whole = german.get(0x51);
  const shown = german.patched(0x51, [0x23, 0x37]);
  check("German $51 has no offset byte: its first letter is taken for one, no number appears", shown.length === whole.length - 1 && shown.every((c, i) => c === whole[i + 1]));
}
{
  // A patch that runs over the terminator goes on to the next zero byte.
  const s = Object.create(GameStrings.prototype);
  s.data = Uint8Array.from([0, 2, 2, 0x41, 0x42, 0, 0x43, 0x44, 0]);
  check("a patch over the terminator shows the bytes behind it", String(s.patched(0, [0x31])) === String([0x41, 0x42, 0x31, 0x43, 0x44]));
}

// ---- the dialogs: title per layout table, everything in colour 1, numbers in their fields ---------------------------------
const painted = (screen, colour, y0, y1, x0 = 0, x1 = 320) => {
  let left = Infinity, top = Infinity, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (screen.pixels[y * 320 + x] === colour) { n++; left = Math.min(left, x); top = Math.min(top, y); }
  return { n, left, top };
};
const TITLES = { colonists: [108, 33], scientists: [90, 17], tanks: [102, 33] };
LANGUAGES.forEach((language, l) => {
  const strings = new GameStrings(disk1, l);
  for (const [what, [x, y]] of Object.entries(TITLES)) {
    const drawn = (count, price) => {
      const screen = new Screen();
      new OfferScene(disk1, strings, { what, count, price }).draw(screen);
      return screen;
    };
    const screen = drawn(12, 3456);
    // The title rows: outside the frame's own pixels (left column x 44, right column x 275, top row y 24).
    const rows = painted(screen, COLOR.text, y, y + 6, 45, 275);
    const top = y === 17 ? painted(screen, COLOR.text, 17, 24) : rows;
    const start = y === 17 ? top : rows;
    check(`${language} ${what}: the title starts at (${x},${y})`, start.n > 0 && start.left >= x && start.left <= x + 3 && start.top >= y && start.top <= y + 1, `(${start.left},${start.top})`);
    check(`${language} ${what}: no highlight colour above the buttons`, painted(screen, COLOR.highlight, 0, 140).n === 0);
    const other = drawn(34, 7891);
    const differs = (y0, y1) => { for (let i = y0 * 320; i < y1 * 320; i++) if (screen.pixels[i] !== other.pixels[i]) return true; return false; };
    check(`${language} ${what}: the count is drawn in the body and the amount below it`, differs(48, 99) && differs(99, 117) && !differs(0, 48) && !differs(117, 200));
  }
});

console.log(failed === 0 ? "patched-strings: all checks passed" : `patched-strings: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
