// Input bookkeeping for the browser shell. Pure: the DOM listeners in src/main.ts call these methods.
// Button releases are applied only after the next game update (`afterUpdate`), so a click shorter than one
// frame is still seen. Held keys are tracked so that losing focus can release them.
// Key entries keep their real spacing in updates. A stalled frame delivers a press and its release together and then runs the
// owed updates in one burst; the single key cell (map.ts foldKeys) would then keep only the release, so a tap that the original
// (keyboard IRQ, one poll per pass) sees would be lost. Each entry therefore waits until as many updates have run since the
// previous one as real time passed between the two, at most one pass.

import { keyUpToken, type Input } from "../game/intro.js";
import { DEFAULT_VBL_PER_PASS } from "../game/main-loop.js";
import { FRAME_MS } from "./frame-clock.js";

const LEFT_BUTTON = 0;
const RIGHT_BUTTON = 2;

export class InputState {
  /** The object handed to `game.update`. Fields are changed only through the methods below. */
  readonly input: Input = { leftButton: false, rightButton: false, pointerX: 0, pointerY: 0, keys: [] };

  private releaseLeft = false;
  private releaseRight = false;
  // Keys pressed and not yet released, by KeyboardEvent.key, in press order.
  private readonly held: string[] = [];
  // Entries not yet in `input.keys`, in order, each with the updates that must run after the previous entry.
  private readonly pending: { entry: string; gap: number }[] = [];
  private updatesSinceEntry = Number.POSITIVE_INFINITY;
  private lastEntryMs: number | undefined;

  /** A mouse button went down on the canvas. Other buttons are ignored. */
  pressButton(button: number): void {
    if (button === LEFT_BUTTON) this.input.leftButton = true;
    if (button === RIGHT_BUTTON) this.input.rightButton = true;
  }

  /** A mouse button went up anywhere. The release takes effect after the next `afterUpdate`. */
  releaseButton(button: number): void {
    if (button === LEFT_BUTTON) this.releaseLeft = true;
    if (button === RIGHT_BUTTON) this.releaseRight = true;
  }

  /** Applies pending button releases and hands over key entries that are now due. Call once after each `game.update`. */
  afterUpdate(): void {
    this.updatesSinceEntry++;
    this.deliverKeys();
    if (this.releaseLeft) this.input.leftButton = false;
    if (this.releaseRight) this.input.rightButton = false;
    this.releaseLeft = false;
    this.releaseRight = false;
  }

  /**
   * A key went down. `token` is the entry pushed into `input.keys` (for example a keypad token); `key` is the
   * KeyboardEvent.key used to match the release. Callers ignore auto-repeat before calling this.
   */
  keyDown(key: string, token: string = key, timeMs?: number): void {
    if (!this.held.includes(key)) this.held.push(key);
    this.addKey(token, timeMs);
  }

  /** A key went up. Pushes the release entry, as the original stores releases in the same key cell. */
  keyUp(key: string, timeMs?: number): void {
    const at = this.held.indexOf(key);
    if (at >= 0) this.held.splice(at, 1);
    this.addKey(keyUpToken(key), timeMs);
  }

  /**
   * The window lost focus: both buttons are released at once, and every held key gets its release entry, in press order.
   * Releases pending from earlier mouseups are dropped because the buttons are already up.
   */
  blur(): void {
    this.input.leftButton = false;
    this.input.rightButton = false;
    this.releaseLeft = false;
    this.releaseRight = false;
    for (const key of this.held.splice(0)) this.addKey(keyUpToken(key));
  }

  // `timeMs` is the DOM event's `timeStamp`; without it (or the previous one) the entry is not spaced.
  private addKey(entry: string, timeMs?: number): void {
    const elapsed = timeMs !== undefined && this.lastEntryMs !== undefined ? timeMs - this.lastEntryMs : 0;
    this.lastEntryMs = timeMs;
    this.pending.push({ entry, gap: Math.min(Math.max(0, Math.floor(elapsed / FRAME_MS)), DEFAULT_VBL_PER_PASS) });
    this.deliverKeys();
  }

  private deliverKeys(): void {
    while (this.pending.length > 0 && this.updatesSinceEntry >= this.pending[0].gap) {
      this.input.keys?.push(this.pending.shift()!.entry);
      this.updatesSinceEntry = 0;
    }
  }

  /** Keys currently held, in press order (a copy). */
  heldKeys(): string[] {
    return [...this.held];
  }

  setPointer(x: number, y: number): void {
    this.input.pointerX = x;
    this.input.pointerY = y;
  }
}
