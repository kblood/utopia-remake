// Job allocation $9F4A, shared by the simulation (monthly pass, crime deaths, scientist requisition) and by the demolition
// of a staffed workplace ($74F8 inside $7372). Notes: notes/formats/game-state.md section 5 and 7.

import { divuQ, mulu } from "./sim-math.js";
import { JOB_POOL_TYPES } from "./sim-tables.js";
import { T, type World } from "./world.js";

const MAX_POOL = 9;
const J = {
  freeColonists: 0x13136,
  employed: 0x1313a,
  medics: 0x1313e,
  scientists: 0x13142,
  security: 0x13146,
  required: 0x143c6,
  assigned: 0x143ea,
  shortage: 0x1440e,
  cap: 0x14500,
} as const;

// $9F4A: `avail` (D0) = colonists available for filling jobs. Staff above the requirement is released, shortages are filled
// proportionally; the remainder goes back to the free pool. The per-pool caps $14500[] are the player's staffing choices
// (0 by default).
export function allocateJobs(world: World, avail: number): void {
  const s = world.state;
  let d0 = avail | 0;
  let totalShort = 0;
  for (let i = 0; i < MAX_POOL; i++) {
    const required = mulu(s.word(world.typeAddress(JOB_POOL_TYPES[i]) + T.total), i === 6 ? 20 : 10);
    s.setLong(J.required + 4 * i, required);
    let short = 0;
    const assigned = s.long(J.assigned + 4 * i);
    const excess = (assigned - required) | 0;
    if (excess >= 0) {
      d0 = (d0 + excess) | 0;
      s.setLong(J.assigned + 4 * i, required);
    } else {
      const cap = s.long(J.cap + 4 * i);
      short = ((cap - required) | 0) >= 0 ? required : cap;
      short = (short - assigned) | 0;
    }
    s.setLong(J.shortage + 4 * i, short);
    totalShort = (totalShort + short) | 0;
  }
  if (totalShort !== 0) {
    const pool = d0;
    for (let i = 0; i < MAX_POOL; i++) {
      const short = s.long(J.shortage + 4 * i) | 0;
      if (short === 0) continue;
      let share = divuQ(mulu(short, pool), totalShort);
      if (share > short) share = short;
      s.setLong(J.assigned + 4 * i, s.long(J.assigned + 4 * i) + share);
      s.setLong(J.shortage + 4 * i, short - share);
      d0 -= share;
    }
  }
  s.setLong(J.freeColonists, s.long(J.freeColonists) + d0);
  s.setLong(J.medics, s.long(J.assigned + 4 * 6));
  s.setLong(J.scientists, s.long(J.assigned + 4 * 7));
  s.setLong(J.security, s.long(J.assigned + 4 * 8));
  let employed = 0;
  for (let i = 0; i < MAX_POOL; i++) employed += s.long(J.assigned + 4 * i);
  s.setLong(J.employed, employed >>> 0);
}
