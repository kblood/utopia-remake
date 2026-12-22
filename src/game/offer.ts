// Earth dialogs ($DECC): colonist offer ($110FE), scientist ($111A6) and tank ($11280) requisition. Text and
// coordinates follow the call sites (title per layout table $116EA / $116F8 / $11706, body (56,48), amount (56,99), question
// (56,117)); the original's two bitmap buttons are replaced by plain text buttons.

import { COLOR, drawGameText } from "../data/gamefont.js";
import type { GameStrings } from "../data/gamestrings.js";
import type { Screen } from "../gfx/screen.js";
import type { Input } from "./intro.js";
import { numberText } from "./screens/ui.js";
import type { Offer } from "./sim.js";

const LINE_BREAK = 0xff;
const QUESTION = 0xe3;
const TEXTS = {
  colonists: { title: 0xe0, x: 108, y: 33, body: 0xe1, amount: 0xe2, amountDigits: 4 }, // $116EA
  scientists: { title: 0xe4, x: 90, y: 17, body: 0xe5, amount: 0xe6, amountDigits: 6 }, // $116F8
  tanks: { title: 0xe7, x: 102, y: 33, body: 0xe8, amount: 0xe6, amountDigits: 6 }, // $11706
} as const;
const BUTTONS = [
  { label: "ACCEPT", x: 76, y: 140, w: 72, h: 16, accept: true },
  { label: "REFUSE", x: 172, y: 140, w: 72, h: 16, accept: false },
];
const PANEL = { x: 44, y: 24, w: 232, h: 140 };

function lines(text: number[]): number[][] {
  const out: number[][] = [[]];
  for (const c of text) {
    if (c === LINE_BREAK) out.push([]);
    else out[out.length - 1].push(c);
  }
  return out;
}

export class OfferScene {
  private wasDown = true;

  constructor(
    private readonly disk: Uint8Array,
    private readonly strings: GameStrings,
    readonly offer: Offer,
  ) {}

  // Returns true (accept) or false (refuse) once a button is clicked, otherwise null.
  update(input: Input): boolean | null {
    const pressed = input.leftButton && !this.wasDown;
    this.wasDown = input.leftButton;
    if (!pressed) return null;
    const hit = BUTTONS.find((b) => input.pointerX >= b.x && input.pointerX < b.x + b.w && input.pointerY >= b.y && input.pointerY < b.y + b.h);
    return hit ? hit.accept : null;
  }

  draw(screen: Screen): void {
    for (let y = PANEL.y; y < PANEL.y + PANEL.h; y++) {
      for (let x = PANEL.x; x < PANEL.x + PANEL.w; x++) screen.pixels[y * 320 + x] = 0;
    }
    this.frame(screen, PANEL.x, PANEL.y, PANEL.w, PANEL.h);
    const set = TEXTS[this.offer.what];
    const amount = this.offer.what === "colonists" ? this.offer.count : this.offer.price;
    const text = (glyphs: number[], y: number): void => {
      lines(glyphs).forEach((line, i) => drawGameText(this.disk, screen, line, 56, y + 9 * i, COLOR.text));
    };
    // Everything is drawn in colour 1: `$DECC`, `$55CA` and `$538A` do not touch `$156AB`, which is 1 outside highlighted text.
    drawGameText(this.disk, screen, this.strings.get(set.title), set.x, set.y, COLOR.text);
    // `$15C5A` writes 4 digits for the count and 6 for a price (4 for the second colonist count), over whatever stands there.
    text(this.strings.patched(set.body, numberText(this.offer.count, 4)), 48);
    text(this.strings.patched(set.amount, numberText(amount, set.amountDigits)), 99);
    text(this.strings.get(QUESTION), 117);
    for (const b of BUTTONS) {
      this.frame(screen, b.x, b.y, b.w, b.h);
      drawGameText(this.disk, screen, Array.from(b.label, (c) => c.charCodeAt(0)), b.x + 12, b.y + 4, COLOR.highlight);
    }
  }

  private frame(screen: Screen, x: number, y: number, w: number, h: number): void {
    for (let i = 0; i < w; i++) {
      screen.set(x + i, y, COLOR.text);
      screen.set(x + i, y + h - 1, COLOR.text);
    }
    for (let j = 0; j < h; j++) {
      screen.set(x, y + j, COLOR.text);
      screen.set(x + w - 1, y + j, COLOR.text);
    }
  }
}
