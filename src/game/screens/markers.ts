// Icon column button 3 ($30FE) and the marker placement routine $311E.
//
// $30FE is not a screen: it shows message $6F and sets the flag $144B3. The next left click on a map
// cell ($158CA) in select mode (screen mode 1) then calls $311E with that cell instead of the normal cell
// selection, and clears the flag. Build and demolish mode never read the flag ($158F6), so it stays set through them. $311E toggles one of the eight marker pins: a pin already on the cell is
// lifted (message $72); otherwise the first unused pin (lowest number) is put there (message $71 with
// the pin number, '1'-'8', written into the text); with all eight in use nothing happens (message
// $70). The overview map ($F3CE) calls the same routine for clicks in its preview window, which clears
// the flag as well (`ScreenContext.disarmMarker`); messages are suppressed there ($156A8 bit 4). Notes: notes/formats/screens.md section 8.

import type { GameStrings } from "../../data/gamestrings.js";
import type { ObjectLayer } from "../objects.js";

export const MARKER_MESSAGE = { armed: 0x6f, full: 0x70, placed: 0x71, removed: 0x72 } as const;

export interface MarkerResult {
  action: "placed" | "removed" | "full";
  message: number; // string index for the message line ($70 / $71 / $72)
  pin: number | null; // pin number 1-8 for messages $71 and $72 (the original writes it into the text), null for $70
}

// $311E: toggle a marker on map cell (x, y).
export function placeNextMarker(layer: ObjectLayer, x: number, y: number): MarkerResult {
  const there = layer.markers.find((m) => m.y !== 0xff && m.x === x && m.y === y);
  if (there) {
    layer.toggleMarker(there.type, x, y);
    return { action: "removed", message: MARKER_MESSAGE.removed, pin: there.type }; // $31BC: d1 = the pin found
  }
  const free = layer.markers.find((m) => m.y === 0xff);
  if (!free) return { action: "full", message: MARKER_MESSAGE.full, pin: null };
  layer.toggleMarker(free.type, x, y);
  return { action: "placed", message: MARKER_MESSAGE.placed, pin: free.type };
}

// Keys 1-8 ($3202): a pin already on the cell is lifted, whichever key was pressed ($31BC); otherwise pin `n` goes there. The
// armed flag $144B3 is not touched.
export function pressMarkerKey(layer: ObjectLayer, n: number, x: number, y: number): MarkerResult {
  const there = layer.markers.find((m) => m.y !== 0xff && m.x === x && m.y === y);
  layer.toggleMarker(n, x, y);
  return there
    ? { action: "removed", message: MARKER_MESSAGE.removed, pin: there.type }
    : { action: "placed", message: MARKER_MESSAGE.placed, pin: n };
}

// Text of message $71 or $72 with the pin number written in ($318C-$31B2: the first byte of the string is the offset of the
// character to replace, the value is the pin index + '1').
export function markerMessageText(strings: GameStrings, pin: number, message: number = MARKER_MESSAGE.placed): number[] {
  return strings.patched(message, [0x30 + pin]);
}

// The flag $144B3 and what clicking does with it.
export class MarkerMode {
  armed = false;

  // Button 3 pressed: returns the message to show ($6F). The caller returns to the map screen first
  // when another screen mode is active ($15EF0); in this port the map is always the base scene.
  arm(): number {
    this.armed = true;
    return MARKER_MESSAGE.armed;
  }

  // A left click on map cell (x, y) in screen mode 1. Returns null when marker mode is not armed (the
  // click is then a normal cell selection). The flag is cleared even when all pins are in use.
  click(layer: ObjectLayer, x: number, y: number): MarkerResult | null {
    if (!this.armed) return null;
    this.armed = false;
    return placeNextMarker(layer, x, y);
  }
}
