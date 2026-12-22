// In-game string tables (408 strings per language), unpacked from Disk.1 at runtime.
// Layout: notes/formats/game-proper.md section 7 and game-text.md section 6.

import { SECTOR_SIZE, type SectorRange } from "./picture.js";
import { unpackLz } from "./unpack.js";

export const GAME_STRING_RANGES: SectorRange[] = [
  { first: 0x209, last: 0x221 }, // English
  { first: 0x387, last: 0x3a0 }, // French
  { first: 0x6ec, last: 0x707 }, // German
  { first: 0x3a2, last: 0x3bb }, // Italian
];

export const STRING_COUNT = 408;

export class GameStrings {
  private readonly data: Uint8Array;

  constructor(disk: Uint8Array, language: number) {
    const range = GAME_STRING_RANGES[language];
    this.data = unpackLz(disk.subarray(range.first * SECTOR_SIZE, (range.last + 1) * SECTOR_SIZE));
  }

  // Bytes of string `index` (0-based) without its terminator. Strings that start with a
  // placeholder-offset byte (below $20, or above $8A for long strings) lose that prefix.
  get(index: number): number[] {
    if (index < 0 || index >= STRING_COUNT) return [];
    let at = (this.data[index * 2] << 8) | this.data[index * 2 + 1];
    const out: number[] = [];
    if (this.data[at] < 0x20 || (this.data[at] >= 0x8b && this.data[at] <= 0x96 && this.data[at + 1] >= 0x20)) at++;
    while (this.data[at] !== 0 && at < this.data.length) out.push(this.data[at++]);
    return out;
  }

  // A string whose call site patches it: the original takes the first byte, whatever its value, as the offset of the patched
  // characters and draws from the byte after it. The value cannot be told from text by its range ($33 or $4C is a letter or an
  // offset), so only a caller that knows the string is patched may use this. `chars` go in at that offset; where they run past
  // the end of the string they replace its terminator, and the text goes on to the next zero byte, as in the original. The table
  // itself is not changed (the original's write stays in memory).
  patched(index: number, chars: ArrayLike<number>): number[] {
    if (index < 0 || index >= STRING_COUNT) return [];
    const at = (this.data[index * 2] << 8) | this.data[index * 2 + 1];
    const text = this.data.slice(at + 1, at + 1 + 1024);
    for (let i = 0; i < chars.length; i++) text[this.data[at] + i] = chars[i];
    const end = text.indexOf(0);
    return Array.from(end < 0 ? text : text.subarray(0, end));
  }

  // A message with a number placeholder (text with four filler characters, prefixed by the offset
  // of the first one). Returns the text with `digits` (four characters, see $15C5A) put in place.
  // Strings without a placeholder prefix come back unchanged.
  withNumber(index: number, digits: ArrayLike<number>): number[] {
    if (index < 0 || index >= STRING_COUNT) return [];
    const at = (this.data[index * 2] << 8) | this.data[index * 2 + 1];
    const offset = this.data[at] < 0x20 ? this.data[at] : -1;
    const out = this.get(index);
    if (offset >= 0) for (let i = 0; i < 4 && offset + i < out.length; i++) out[offset + i] = digits[i];
    return out;
  }

  // Offset (in the text `get` returns) of the number placeholder of string `index`, or -1 when the string
  // has no placeholder prefix. Callers patch as many characters as their number has digits.
  placeholder(index: number): number {
    if (index < 0 || index >= STRING_COUNT) return -1;
    const at = (this.data[index * 2] << 8) | this.data[index * 2 + 1];
    const prefix = this.data[at];
    if (prefix < 0x20) return prefix;
    return prefix >= 0x8b && prefix <= 0x96 && this.data[at + 1] >= 0x20 ? prefix : -1;
  }
}
