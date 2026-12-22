// Invention dialog ($DF5A, called only from $11398 with d1 = invention bit). It shares the windows, buttons and leaving rule of the
// announcement dialog ($E770, announce.ts) and is drawn over the frozen map picture:
//   - the picture window $F0F8 around the 64 x 64 picture at (104,114);
//   - the text window $F108 with the heading (string $108) at (40,12), the invention's name at (8,25) in the highlight colour
//     and its description wrapped at the $15668 text context;
//   - the ten command buttons (images $E930): blank, except index 9, the exit icon.
// Pictures: two packed sheets on Disk.1, nine pictures each; bits 0-8 use the first and bits 9-17 the second ($DF6A, $E03C).
// It leaves like `$58F8`: a press on a command button flips it and plays the click, and the release anywhere returns. A press elsewhere
// does nothing; Escape and the right button do not leave.
// Evidence: static trace of Disk.1 `$DF5A`-`$E084`; no capture of the running original.

import { COLOR, wrapText } from "../data/gamefont.js";
import { readInvention } from "../data/gameimage.js";
import type { GameStrings } from "../data/gamestrings.js";
import { SECTOR_SIZE } from "../data/picture.js";
import { unpackLz } from "../data/unpack.js";
import { Screen } from "../gfx/screen.js";
import { readMessageContext } from "./announce.js";
import type { Input } from "./intro.js";
import { Pointer, Ui } from "./screens/ui.js";

const SHEETS = [
  { first: 0x2a1, last: 0x2bf },
  { first: 0x34c, last: 0x367 },
];
const PICTURES_PER_SHEET = 9;
const PICTURE_SIZE = 64;
const PLANES = 5;
const ROW_BYTES = PICTURE_SIZE / 8;
const PLANE_BYTES = ROW_BYTES * PICTURE_SIZE;
const PICTURE_X = 0x68;
const PICTURE_Y = 0x72;
const PICTURE_WINDOW = 0xf0f8;
const TEXT_WINDOW = 0xf108;
const BUTTON_IMAGES = 0xe930;
const HEADING = { index: 0x108, x: 0x28, y: 0x0c };
const TITLE = { x: 0x08, y: 0x19 };

export class InventionScene {
  // The displayed frame. It is re-rendered in place when the pressed button changes.
  readonly screen: Screen;
  private readonly base: Screen;
  private readonly ui: Ui;
  private readonly pointer = new Pointer();
  private pressed = -1;

  constructor(
    disk: Uint8Array,
    strings: GameStrings,
    backdrop: Screen,
    readonly bit: number,
    private readonly onPress: () => void = () => {},
  ) {
    this.ui = new Ui(disk, strings);
    this.base = new Screen();
    this.base.pixels.set(backdrop.pixels);
    this.base.palette = backdrop.palette.map((c) => [...c] as [number, number, number]);
    this.ui.frame(this.base, this.ui.readWindow(PICTURE_WINDOW));
    this.ui.frame(this.base, this.ui.readWindow(TEXT_WINDOW));

    const { title, description } = readInvention(disk, bit);
    // The heading takes the inherited text colour, 1, as in announce.ts; the name sets $15 and restores 1 ($DFDE, $E00A).
    this.ui.str(this.base, HEADING.index, HEADING.x, HEADING.y, COLOR.text);
    this.ui.str(this.base, title, TITLE.x, TITLE.y, COLOR.highlight);
    const context = readMessageContext(disk);
    this.ui.text(this.base, wrapText(disk, strings.get(description), context.width).text, context.x, context.y, COLOR.text);
    this.ui.drawButtons(this.base, this.ui.readButtonTable(BUTTON_IMAGES));
    this.drawPicture(disk);

    this.screen = new Screen();
    this.screen.palette = this.base.palette.map((c) => [...c] as [number, number, number]);
    this.render();
  }

  // Returns true when the dialog is left: a release after a press on a command button.
  update(input: Input): boolean {
    this.pointer.update(input);
    const p = this.pointer;
    if (p.pressedEdge) {
      const b = this.ui.buttonAt(p.x, p.y);
      if (b >= 0) {
        this.pressed = b;
        this.onPress();
        this.render();
      }
    }
    if (p.releasedEdge && this.pressed >= 0) {
      this.pressed = -1;
      return true;
    }
    return false;
  }

  // $2E5E: five planes of 64 rows x 8 bytes per picture, one after the other, copied without a mask.
  private drawPicture(disk: Uint8Array): void {
    const second = this.bit >= PICTURES_PER_SHEET;
    const sheet = SHEETS[second ? 1 : 0];
    const data = unpackLz(disk.subarray(sheet.first * SECTOR_SIZE, (sheet.last + 1) * SECTOR_SIZE));
    const at = (second ? this.bit - PICTURES_PER_SHEET : this.bit) * PLANES * PLANE_BYTES;
    for (let y = 0; y < PICTURE_SIZE; y++) {
      for (let x = 0; x < PICTURE_SIZE; x++) {
        let index = 0;
        for (let plane = 0; plane < PLANES; plane++) {
          index |= ((data[at + plane * PLANE_BYTES + y * ROW_BYTES + (x >> 3)] >> (7 - (x & 7))) & 1) << plane;
        }
        this.base.set(PICTURE_X + x, PICTURE_Y + y, index);
      }
    }
  }

  private render(): void {
    this.screen.pixels.set(this.base.pixels);
    if (this.pressed >= 0) this.ui.invertButton(this.screen, this.pressed);
  }
}
