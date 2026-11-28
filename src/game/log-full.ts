// Log-full dialog ($C4EC, traced in notes/formats/game-text.md section 5 step 4): raised by `$5B46` when a new log message needs room
// that a protected entry (or the end of the list) does not give. Drawn like the announcement dialog (announce.ts): a window frame
// $EC2A (x 48, y 40, 22 x 8 pieces) over the frozen map, three labels from the list $EC32 (strings 95, 96, 97), and the ten command
// buttons ($E930 images, $5E06 rectangles) of which only the exit icon (index 9) is drawn.
// It leaves like `$58F8`: a left press on a command-button rectangle latches it and plays the click (id 4, `$5756`), and the release
// anywhere returns to the caller (`$57FA`). A press elsewhere does nothing; Escape and the right button do not leave.
// HYPOTHESIS: the bit-5 report-screen path ($2E48, left click only) is not modelled; this dialog always uses the $58F8 rules.
// The caller applies the pending message with `Messages.dismissLogFull()` when this returns true.

import { COLOR } from "../data/gamefont.js";
import type { GameStrings } from "../data/gamestrings.js";
import { Screen } from "../gfx/screen.js";
import type { Input } from "./intro.js";
import { Pointer, Ui } from "./screens/ui.js";

const FRAME = 0xec2a; // $EC2A: window rectangle (x, y, width in bytes, height in 8-pixel rows)
const LABELS = 0xec32; // $EC32: label list {string index, x, y}, ended by $FFFF
const BUTTON_IMAGES = 0xe930; // $E930: ten image pointers, index 9 = exit icon

export class LogFullScene {
  // The displayed frame. It is re-rendered in place when the pressed button changes.
  readonly screen: Screen;
  private readonly base: Screen;
  private readonly ui: Ui;
  private readonly buttons: number[];
  private readonly pointer = new Pointer();
  private pressed = -1;

  constructor(
    disk: Uint8Array,
    strings: GameStrings,
    backdrop: Screen,
    private readonly onPress: () => void = () => {},
  ) {
    this.ui = new Ui(disk, strings);
    this.buttons = this.ui.readButtonTable(BUTTON_IMAGES);

    this.base = new Screen();
    this.base.pixels.set(backdrop.pixels);
    this.base.palette = backdrop.palette.map((c) => [...c] as [number, number, number]);
    this.ui.frame(this.base, this.ui.readWindow(FRAME));
    // $55CA: the labels take the text colour the window screens use (COLOR.text), as announce.ts does for its heading.
    this.ui.labels(this.base, this.ui.readLabels(LABELS), COLOR.text);
    this.ui.drawButtons(this.base, this.buttons);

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

  private render(): void {
    this.screen.pixels.set(this.base.pixels);
    if (this.pressed >= 0) this.ui.invertButton(this.screen, this.pressed);
  }
}
