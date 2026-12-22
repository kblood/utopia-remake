// Earth dialogs ($DECC): colonist offer ($110FE), scientist requisition ($111A6) and tank requisition ($11280). Static trace of
// Disk.1 (notes/formats/screens-misc.md, "Earth offer"), compared with the running original (capture-harness.md section 11):
//   - $B680 draws the window $F0C4 over the map frame; $55CA draws the caller's label list (title and question);
//   - $538A draws the body at (56,48) and the amount at (56,99), each with its number patched in by $15C5A (leading zeros blank)
//     at the offset the string's first byte gives (`GameStrings.patched`);
//   - $58A0 draws the ten command buttons from $F0CC: only index 8 (accept) and index 9 (refuse) have their own image.
// It leaves like the announcement: `$58F8` flips and clicks a pressed command button and returns on the release. `$DF48` goes back
// to the loop for a button below 8 and returns index - 8, so 0 = accept ($1118E `tst.b d2`).

import { COLOR } from "../data/gamefont.js";
import type { GameStrings } from "../data/gamestrings.js";
import type { Screen } from "../gfx/screen.js";
import type { Input } from "./intro.js";
import { Pointer, Ui } from "./screens/ui.js";
import type { Offer } from "./sim.js";

const WINDOW = 0xf0c4;
const BUTTON_IMAGES = 0xf0cc;
const ACCEPT_BUTTON = 8; // index 9 refuses
const TEXT_X = 0x38;
const BODY_Y = 0x30;
const AMOUNT_Y = 0x63;
// Label list, body and amount strings, and the digits each number is written with (the divisor the caller gives $15C5A).
const KINDS = {
  colonists: { labels: 0x116ea, body: 0xe1, amount: 0xe2, amountDigits: 4 },
  scientists: { labels: 0x116f8, body: 0xe5, amount: 0xe6, amountDigits: 6 },
  tanks: { labels: 0x11706, body: 0xe8, amount: 0xe6, amountDigits: 6 },
} as const;
const BODY_DIGITS = 4;

export class OfferScene {
  private readonly ui: Ui;
  private readonly buttons: number[];
  private readonly pointer = new Pointer();
  private pressed = -1;

  constructor(
    disk: Uint8Array,
    private readonly strings: GameStrings,
    readonly offer: Offer,
    private readonly onPress: () => void = () => {},
  ) {
    this.ui = new Ui(disk, strings);
    this.buttons = this.ui.readButtonTable(BUTTON_IMAGES);
  }

  // Returns true (accept) or false (refuse) once one of the two buttons was pressed and the button let go, otherwise null.
  update(input: Input): boolean | null {
    this.pointer.update(input);
    const p = this.pointer;
    if (p.pressedEdge) {
      const b = this.ui.buttonAt(p.x, p.y);
      if (b >= 0) {
        this.pressed = b;
        this.onPress();
      }
    }
    if (p.releasedEdge && this.pressed >= 0) {
      const b = this.pressed;
      this.pressed = -1;
      if (b >= ACCEPT_BUTTON) return b === ACCEPT_BUTTON;
    }
    return null;
  }

  /** Draws the dialog over the map frame `screen` holds. */
  draw(screen: Screen): void {
    const ui = this.ui;
    const kind = KINDS[this.offer.what];
    ui.frame(screen, ui.readWindow(WINDOW));
    ui.labels(screen, ui.readLabels(kind.labels), COLOR.text);
    const line = (index: number, y: number, value: number, digits: number): void => {
      ui.text(screen, this.strings.patched(index, ui.numberText(value, digits)), TEXT_X, y, COLOR.text);
    };
    line(kind.body, BODY_Y, this.offer.count, BODY_DIGITS);
    line(kind.amount, AMOUNT_Y, this.offer.what === "colonists" ? this.offer.count : this.offer.price, kind.amountDigits);
    ui.drawButtons(screen, this.buttons);
    if (this.pressed >= 0) ui.invertButton(screen, this.pressed);
  }
}
