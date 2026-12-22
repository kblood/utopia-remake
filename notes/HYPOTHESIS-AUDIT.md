# HYPOTHESIS audit (stream R3, 2026-11-28)

Every line under `notes/` that matches `hypothes*`, `unverified`, `assum*`, `plausib*` or an `[H]` tag, as extracted by
`tools/hypothesis_audit.py`:

```
python -I tools/hypothesis_audit.py                      # table with context
python -I tools/hypothesis_audit.py --format counts      # per file
python -I tools/hypothesis_audit.py --check notes/HYPOTHESIS-AUDIT.md   # exit 1 if a claim line is not listed here
```

Line numbers are those of 2026-11-28; other streams edit some notes, so rerun `--check` after any note change. A listed line that
only moved will be reported as missing. The check proves that every line is listed, not that its class is right. Claims worded
without one of the matched words (for example "not established" or "not traced") are not extracted and are not covered.

## Classes

- **A**: settleable by further static work on the original data.
- **B**: needs the running original, hardware knowledge or a measurement.
- **C**: already settled or contradicted by a later note or trace.
- **N**: not an open claim about the original (legend, heading, remake statement, premise). This class is added to the three asked
  for, because the word match catches many such lines.

| Class | Claim lines | Matched claims |
|---|---|---|
| A | 6 | 6 |
| B | 40 | 44 |
| C | 22 | 22 |
| N | 75 | 78 |
| Total | 143 | 150 |

Before the static work the extraction gave 225 matched claims on 217 lines (a smaller set of notes: some files were added by other
streams since). A line is counted once; a line with two matched words counts as two claims in the last column.

## Class A

| Claim lines | Claim | Basis / what would settle it |
|---|---|---|
| `formats/game-proper.md:251` | The sector table in Disk.1's own header is left over from the mastering tool. | Attempted. STATIC: every traced read of `$1453A` follows a scenario-disk check (`$888A`, `$8AF4`, `$E2D2`) and no read of Disk.1's records was found. The reason the table exists is not observable by trace or capture; stays HYPOTHESIS. |
| `formats/music.md:33` | The in-game player and the boot-stage player behave identically (labelled HYPOTHESIS from matching structure). | Settled, note not edited (not owned): boot `$7C940`-`$7DDEB` and game `$15DE`-`$2A89` are byte-identical (`graphics-and-music-blocks.md`, compared 2026-11-28). The shared code is identical; each copy's callers and data still differ. |
| `formats/music.md:97` | The remake's clearing of the selected track after the boot stop is an assumption. | Settled, note not edited (not owned): the boot code does not write `$1580`, but the game load `$7898E`-`$7899C` covers it with the image byte `$FF`; `$1062` reads a negative value as "none" (`$1088`). Matches the remake (`graphics-and-music-blocks.md` step 5). |
| `formats/sfx.md:116` | Which in-game event each caller of `$12332` is. | Settled, note not edited (not owned): `$10D60` arson (event 19, handler `$10C72`); `$116B8` meteor (event 8, `$1160E`); `$11A50` kamikaze dive impact; `$11CFC` bomber drop; `$122AC` crusher entering a building cell; `$12798` random building bomb of the enemy attack `$1266A`. |
| `formats/sfx.md:175` | The pause bit stays set across an F-key window. | Settled, note not edited (not owned): the only writers are `bset` at `$159C4` / `$15C02`, `bclr` at `$159FC` (reached from `$159A6` / `$15C0C`) and the byte write `$87C2` in the load reset; no window routine writes it. |
| `formats/utopia-disks.md:71` | ADF A's code is the second game version the slave supports. | Not attempted: a static comparison would settle it, but the ADF images are not under `original/`. |

## Class B

| Claim lines | Claim | Basis / what would settle it |
|---|---|---|
| `ARCHITECTURE.md:82` | Alien apparition artwork and palette parity. | Pixel capture with the apparition on screen. |
| `ARCHITECTURE.md:88` | Browser pass timing and visual parity of the map background cadence. | Capture of consecutive map frames and pass timing. |
| `HANDOFF-2026-11-07.md:11` | Seed provenance of `$2DA0` (as of that handoff). | Same item as sim-port.md:243. |
| `HANDOFF-2026-11-10.md:75` | Cause of the 68000 blink period. | Same item as screens.md:200. |
| `HANDOFF-2026-11-14-error-picture.md:56` | What the original does with a damaged save record. | Emulator run with a bad save. |
| `HANDOFF-2026-11-14-key-cell-batch.md:19` | Bit 7 of the key byte is the release flag. | The IRQ decode is `not.b` / `ror.b #1` at `$2BC2` into `$161A0` (STATIC), which fits; the meaning of the serial bit is hardware convention. |
| `HANDOFF-2026-11-14-key-cell-batch.md:92` | Keyboard auto-repeat while a key is held. | Hardware behaviour; needs a run. |
| `HANDOFF-2026-11-14-load-return.md:61` | What the original does with a damaged save record. | Emulator run with a bad save. |
| `formats/audio-verification.md:112` | What other hardware, memory maps and the unpatched floppy boot hold at the address in question and so play. | Runs on those configurations. |
| `formats/audio-verification.md:152` | The tick-boundary effect also explains the unexamined dips. | Analysis of further captured audio (stream R6). |
| `formats/building.md:307` | The captured message-line timer belongs to the site prompt (no later `$551A` call; line text not read). | Read the message line in that capture, or watch `$551A`. |
| `formats/building.md:374` | The disk menu's own draws go to the disk bitmap and not to the pre-menu one. | Read from the disassembly already; the front/back meaning of `$4E08` needs the capture the note names. |
| `formats/building.md:392` | The command-button column is untouched by the passes. | `$16012` never writes x 272..319 (map-rendering.md section 9), but the x = 255 sprite quirk (7.3) can draw up to x 286; the capture the note names is still needed. |
| `formats/capture-harness.md:224` | Observers and options of the capture harness that never fired. | Harness runs that reach those states. |
| `formats/enemies.md:163` | The two `bclr` writes of a zero flag pointer are no-ops. | Address 0 is chip RAM and `$FC4B0A` is ROM (recalled hardware); whether the bit at 0 is already clear needs a runtime read. |
| `formats/enemies.md:268` | Original post-load fidelity of Disk.4 hydration. | Load a save in the original and compare passes. |
| `formats/game-proper.md:50` | RAM equals the program image for `$156AA` at first boot. | Static writers are listed; the first-boot RAM value needs a dump. |
| `formats/game-proper.md:125` | First-frame alignment and runtime parity of the traced loop order. | Frame capture. |
| `formats/game-proper.md:299` | Original runtime fidelity of the restore preparation. | Load in the original and compare. |
| `formats/game-proper.md:307` | Saved ship mode / next / turn bytes and missile bytes behave after load as in a live game. | Load in the original and compare passes. |
| `formats/game-proper.md:311` | Full-fidelity restore, post-load initialisation, untraced record states. | Needs comparison with the original. Two sub-items are not capture-only: "stale freed-enemy-record bytes" is settled by enemies.md 3e (no free-record byte other than +0..+2 is read; wording corrected 2026-11-28); missile modes outside 1/2/4 could be settled statically (launch writes 4, `$4408` writes 1 and 2; other writers of +9 were not excluded). |
| `formats/game-state.md:442` | Raster parity of the turret turn-direction roll in a live start-up. | Capture with raster position. |
| `formats/graphics-and-music-blocks.md:45` | The linear register-to-level mapping of the display. | Measurement of the real or emulated video output. |
| `formats/graphics-and-music-blocks.md:50` | Nominal 68000 cycle figures recalled from memory. | A timing table or a cycle-exact capture; the image cannot supply it. |
| `formats/graphics-and-music-blocks.md:86` | Pending-fade claims under assumed PAL VBL timing and CPU speed. | Capture of the update numbers. |
| `formats/map-rendering.md:192` | Alien apparition drawing: artwork and palette parity. | Pixel capture. |
| `formats/map-rendering.md:280` | First presented frame after a scenario transition; the frame showing the pre-menu picture after exit. | Frame capture. |
| `formats/map-rendering.md:281` | Which shifted background patterns the original screen shows; sprite and tile parity. | Pixel captures of other regions. |
| `formats/map-rendering.md:288` | Apparition artwork parity and meteor visual parity. | Pixel capture. |
| `formats/remake-save.md:316` | The v2..v10 descriptor-parity migration value matches the original. | Static part settled (menu-state value 0, HANDOFF-2026-11-13-weekly-transition 5); not verified by a run. |
| `formats/screens.md:127` | Trade screen refusals, flow and quirk (read from code, not run). | Emulator run of the trade screen. |
| `formats/screens.md:158` | A playable colony reaches the power state that refuses F1. | Played run. |
| `formats/screens.md:200` | Chip-RAM / DMA contention causes the 68000 blink period. | Cycle-level measurement. |
| `formats/sfx.md:93` | Effect DMA keeps running after expiry under music. | Settled 2026-12-22: VERIFIED in Copperline (`audio-verification.md`, "Third pass"). |
| `formats/sfx.md:94` | How module voices resume after sound off / on. | Settled 2026-12-22: VERIFIED in Copperline (`audio-verification.md`, "Third pass"). |
| `formats/sfx.md:190` | Audible waveform, filter and loudness parity. | Waveform and relative loudness settled 2026-12-22 (Copperline, `audio-verification.md`, "Third pass"); the A1200's output filter is still open. |
| `formats/sim-port.md:243` | Runtime use of the seed initialiser `$2DA0`. | No static caller found; an indirect or external start-up path needs a watchpoint run. |
| `formats/text.md:59` | First-frame latency of the pointer routine; register-indirect writes. | Capture; a computed-address writer is not excluded by the scan. |
| `formats/text.md:80` | Horizontal pointer origin and the inferred pointer positions. | Capture that reads the pointer position. |
| `formats/units.md:130` | The four-cell list relies on the initial terminator at `$7C38`. | Runtime watchpoint; computed writes are not excluded statically. |

## Class C

| Claim lines | Claim | Basis / what would settle it |
|---|---|---|
| `ARCHITECTURE.md:94` | The boot apparition call's reading of a loaded state is an unverified edge. | game-proper.md "Static boot-tail trace": disk menu `$7E52`, then `$15EF0`, then `$11476` once per launch, so it reads whatever the first menu exit left. Reworded 2026-11-28; no emulator run with a loaded state. |
| `EVIDENCE.md:184` | music.md words equal player behaviour as a HYPOTHESIS. | EVIDENCE.md reworded 2026-11-28 (byte identity recorded); the music.md:33 label is owned by the music stream. |
| `HANDOFF-2026-11-10.md:91` | Real-time title-word flash period unmeasured. | game-text.md now cites the measurement. map-rendering.md "Main-loop timing": 4 or 5 VBL per pass observed in Copperline 1.0.1 (A1200, 68020) only; other machines are not measured. |
| `HANDOFF-2026-11-13-eclipse-parity.md:68` | v10 parity-0 assumption: map parity equals bit 6; carry through tail and Disk.4 paths. | STATIC 2026-11-28, same note ("Added by static trace") and weekly-transition section 5. No emulator run. |
| `HANDOFF-2026-11-13-line-expiry.md:64` | Original open point about row 159 and the strip source. | Resolved; the line cites row159-erase and game-text.md "Strip source". |
| `HANDOFF-2026-11-13-preview-clearing.md:5` | The request assumed the preview is kept. | The note's trace shows the opposite. |
| `HANDOFF-2026-11-13-solar-phase.md:24` | Whether the original reads record +6. | Contradicted by the correction at the end of the note: turret turn direction, read by `$11D34`-`$11E46`. |
| `formats/building.md:432` | Cursor blink phase assumed by the comparator. | Resolved two lines below (2026-11-12, comparator staging). |
| `formats/enemies.md:132` | Old "release the spawn cell" hypothesis. | The line records it as superseded (section 3b). |
| `formats/game-state.md:303` | Event handler details tagged [H]. | Handlers since traced: sim-port.md ("Ported" table and "Alien events and intelligence"), units.md 6a (tank requisition), enemies.md. |
| `formats/music.md:16` | Sound-effect channel arbitration. | The line records that sfx.md replaced the hypothesis. |
| `formats/music.md:18` | Track roles guessed from the title fields. | The same paragraph traces the use: track 3 is the boot / credit-roll module and the in-game list offers all four equally. The title wording itself decides no behaviour. |
| `formats/original-rng-callers.md:272` | Earlier reading that assumed event 1. | Resolved 2026-11-13 in the same bullet (boot caller). |
| `formats/sfx.md:119` | "Gun turret" naming of the id 2 caller. | building.md (observed laser turret, tile `$1F`) and the 2026-11-28 turret trace (`$11D34`-`$11E46`). |
| `formats/sfx.md:122` | "Missile launch" naming of the id 3 caller. | ship-control.md 5c/5d: `$49E8` creates the missile record (`$4A36`, `$382A`, row `$4BB6`). |
| `formats/ship-control.md:121` | Confidence limits about freed-record bytes. | The line itself cites the 2026-11-10 verification (enemies.md 3d/3e). |
| `formats/ship-control.md:134` | Missile start direction 0 used as a hypothesis. | The line records the trace to 8. |
| `formats/ship-control.md:177` | Sprite entry origin and frames-per-pass rate unverified. | Origin (left edge, bottom row): map-rendering.md 7.3. Rate: map-rendering.md "Main-loop timing": 4 or 5 VBL per pass observed in Copperline 1.0.1 (A1200, 68020) only; other machines are not measured. |
| `formats/sim-port.md:45` | Crime formula was H. | The row records it as read from code. |
| `formats/sim-port.md:116` | The warning-light blink is 25 Hz (one pass per PAL frame). | Contradicted for the observed setup (line 117 reworded 2026-11-28 with the derived 6.2 / 5.0 Hz figures, label kept). The half-pass-rate toggle is traced. map-rendering.md "Main-loop timing": 4 or 5 VBL per pass observed in Copperline 1.0.1 (A1200, 68020) only; other machines are not measured. |
| `formats/sim-port.md:283` | Same-cell draw order and artwork parity untraced. | Draw order: map-rendering.md 7.2b / 7.4 (wording corrected 2026-11-28). Artwork parity stays a capture item (map-rendering.md:165). |
| `formats/sim-port.md:303` | Sign mapping of the spawn jitter. | The line records it as verified; raster timing remains an approximation. |

## Class N

- **Legend / definition of the tag.** `EVIDENCE.md:24`, `formats/building-screens.md:8`, `formats/enemies.md:3,37`, `formats/game-proper.md:5`, `formats/game-state.md:9`, `formats/game-text.md:3`, `formats/map-rendering.md:5`, `formats/screens.md:8,164`, `formats/sfx.md:3,62`, `formats/ship-control.md:3`, `formats/sim-port.md:9`, `formats/units.md:5`, `HANDOFF-2026-11-10.md:47`
- **Heading or status qualifier; no separate claim on this line.** `formats/enemies.md:257`, `formats/game-state.md:305,332`, `formats/graphics-and-music-blocks.md:129`, `formats/map-rendering.md:159`, `formats/music.md:24`, `formats/screens.md:204`, `formats/ship-control.md:170`, `HANDOFF-2026-11-13-eclipse-swap.md:50`, `HANDOFF-2026-11-13-weekly-transition.md:79`, `HANDOFF-2026-11-13-save-audit.md:98`, `REVIEW-PLAN.md:17`
- **Statement about the remake (design, migration, test), not about the original.** `ARCHITECTURE.md:72,90`, `formats/enemies.md:247`, `formats/game-proper.md:274`, `formats/graphics-and-music-blocks.md:147`, `formats/runtime-checkpoints.md:127`, `formats/screens.md:195`, `formats/remake-save.md:18,41,54,67,227,265,277,289,290,291,293,307,310,314,318,320,325,334,337,351,363`, `formats/units.md:122`, `HANDOFF-2026-11-13-eclipse-parity.md:33,37,47,125,129,142,144,149,154`, `HANDOFF-2026-11-13-pass-message-timer.md:59`, `HANDOFF-2026-11-13-post-wait-message.md:61`, `HANDOFF-2026-11-13-restart-exit.md:45`, `HANDOFF-2026-11-13-save-audit.md:39,83`, `HANDOFF-2026-11-14-scenario-list-open.md:43`
- **Stated precondition of a derivation.** `formats/game-state.md:335`, `formats/map-rendering.md:71`, `formats/original-rng-callers.md:157`

## Settled by static trace in this audit

All entries are STATIC (read from the local Disk.1 / Disk.2 data, 2026-11-28). None was compared with a running original, so none
is VERIFIED-by-comparison. These items no longer match a hedge word, or sit beside a line that stays listed above. The owning
note holds the full wording.

| Item | Owning note | Trace |
|---|---|---|
| Portrait sheet plane layout and copy | screens.md section 9 | `$E28C`, `$2E5E` (source `$2954A`, `$2E6C`-`$2E7C`, copy `$2E80`-`$2E9A`) |
| Held button when a screen entry ends (original behaviour; the port differs) | screens.md | `$50DC`-`$50E4` |
| Warning-light icon order, flags and writers; blink caller; funds quirk; select-mode entry | sim-port.md | `$A19C`/`$A0D4`, `$1145A`/`$9A30`, `$9F0E`/`$9E9E`, `$9D9C`/`$9CE0`; `$5D44`-`$5D48`, `$157F8`; `$6C96`-`$6CCE`; `$15EF0`, `$15F16`-`$15F34` |
| Dialog-busy gate (bit 4 of `$156A8`): only the overview preview reaches `$318C` with it set (path-insensitive may-analysis) | HANDOFF-2026-11-13-key-pin-line.md 5.2 | set `$7E7E`, `$B680`, `$F1A4`, `$15D32`/`$15D98`/`$15DCE`, `$87BA`; cleared `$809E`, `$B676`, `$F3A8`, `$15EC0`; `$F3CE` -> `$311E` |
| Bit 5 of `$156A8` marks an open report screen | map-rendering.md | `$15D90`-`$15E52` (`$15DD6`, `$15DC0`, `$15E7C`) |
| View position is saved; block-flag bit 12 of a map word | map-rendering.md | `$866E`, `$8874`-`$887A`, `$144E4`; `$16408`, `$6A92`-`$6A9E`, `$6FC4`-`$6FD6` |
| Eclipse tile exchange: parity equals bit 6 outside the menu; new game needs no reload | HANDOFF weekly-transition 4.2 / 5, eclipse-parity, eclipse-swap (corrects its section 3) | `$7C4A` (`$1578E`), `$7CBC`, `$7ECA`-`$7ED4`, `$866E` (`$80F8`, `$88D8`, `$88FA`) -> `$87CA`, `$8038`-`$8046`, `$10FF0`-`$1107A` |
| "Solar" tiles `$0F`/`$1F` are the gun turrets; record +6 is the turn direction and is read | building.md, game-state.md, sim-port.md, remake-save.md, runtime-checkpoints.md, HANDOFF solar-phase | `$6E3A`-`$6E56`, `$70D8`-`$70F4`; `$11D34`-`$11E46` (arcs `$12A96`, rotate `$11E04`-`$11E42`, `$11E82`); click `$71C4`-`$7224` |
| Crusher sliding off the map (top edge), the diagonal difference from the port, and reachability | enemies.md 3a | `$12036`-`$12248`, `$4C3A`, `$11FE2`-`$12012`, `$12312` -> `$11C5C`, `$122B4`; placement bounds `$6D58` (callers `$6BFC`, `$7720`) |
| Title picture palette tail | picture-lz.md | `$785E4`-`$785F2`, `$78600`, `$78D54`-`$78D80` |
| Message strip source | game-text.md; HANDOFF row159-erase, line-expiry | `$157A8` -> `$4E28` (`$7D24`, `$2B1A`) -> `$4FFA` |
| Log-full path is a blocking dialog; the full-table message; strings with patched numbers | game-text.md | `$5B46` -> `$C4EC`; `$15C5A`; `$6C64`/`$6C66` |
| Initial music selection; frames 32-34 unused in found code; player commands 0 and 3; refresh byte | graphics-and-music-blocks.md | `$7898E`-`$7899C`, `$1088`; `$7D96`; `$7C96A`, `$7CA42`; `$910`, `$1182` |
| Boot and game copies of the player are byte-identical | graphics-and-music-blocks.md | `$7C940`-`$7DDEB` = `$15DE`-`$2A89` |
| Build menu: frame pieces, latch, demolish mode draws no frame, init-only copy path | building.md, building-screens.md | `$B680`, `$B37A`, `$15ECA`, `$15702`; blip loop `$4128`-`$414C` |
| Order byte `$F173`: power-on value and Disk.4 load (the port differs) | building-screens.md | writers listed there; saved ranges exclude `$F173` |
| Disk headers and save slots, record allocation, aircraft +$13 signedness, load re-marks nothing | game-proper.md | `$8A4C`, `$8A5A`, `$837E`-`$838C`, `$6FAC` (`$6C58`, `$773E`), `$11C7A`, `$11D1C`, `$88B0`-`$88EA` |
| Icon dispatch meanings table | game-proper.md | screen traces cited in the table |
| Variable-table rows (events counters, virus, click mode, market, goods, deaths, spawn groups, staff / intel cells, save slack and others), with several earlier rows corrected | game-state.md | addresses in each row |
| Orders without a selected pin; lost-units counter for type 17 | ship-control.md | `$DDC0`-`$DDCE`, `$4260`; `$46D2`-`$46F8`, `$4672` |
| Tank walk-off counters | units.md | `$3C72`, `$14274`/`$14278` |

## Added after the first audit (2026-11-28, later edits by other streams)

Class B (needs a capture or other hardware/memory maps):

| Location | Claim | Why B |
|---|---|---|
| `formats/audio-verification.md:108` | `$CCCC` at `$12` is WHDLoad's fill pattern | needs a memory map of that setup |
| `formats/audio-verification.md:112` | what other setups hold at `$12` and so play | needs a capture on other setups or hardware |
| `formats/audio-verification.md:152` | the 0.7 ms sub-frame write offsets also explain the unexamined correlation dips | needs per-window 10 ms analysis |
| `formats/music.md:43` | arpeggio output on other setups | same as `audio-verification.md:112` |
| `formats/game-text.md:91` | log-full dialog: dialog order when several wait; timers frozen during it; the bit-5 report-screen path `$2E48` | needs a capture of a full log (the static trace leaves the order and timer behaviour open) |
| `formats/game-text.md:136` | see the row above (same dialog; second mention) | as above |

Class N (not an open claim about the original):

- `REVIEW-FABLE.md:128,160,162` remarks about the audit and process in a review, not claims about the game.
- `REVIEW-PLAN.md:27,29` summaries of this audit; `formats/music.md:20` provenance sentence; `formats/music.md:26` heading qualifier.

## Added 2026-12-22

The line numbers in this file were moved to the notes as of 2026-12-22 (same claims; the class counts above are those of the first
audit and do not include the rows added since).

| Location | Claim | Class | Why |
|---|---|---|---|
| `formats/capture-harness.md:444` | A natural colony reaches the same states as the staged ones (the staged records follow the static creation traces). | B | needs captures of the running original reached by natural play |
| `formats/audio-verification.md:312` | A 7 MHz 68000 loses practically no notes to the short DMA gap (calculated from instruction timing). | B | needs a capture on a 68000 machine or profile |

Settled the same day and no longer extracted: the colour of the Earth dialogs' title and question (`game-text.md`, "Earth dialogs";
compared with the running original, capture-harness.md section 11).

## Findings that need an owner (not changed here)

- **Fixed 2026-11-28 (static trace, appearance not captured):** a full message log with a protected entry opens a blocking dialog in the original (`$5B46` -> `$C4EC`; `game-text.md` section 5 step 4); the remake now opens `LogFullScene` over the frozen map frame.
- **Fixed 2026-11-28:** the original draws no frame in demolish mode (`$15ECA`, `$6B10`, static trace); `controls.ts` no longer draws one.
- **Deviations recorded, behaviour unchanged:** the `$F173` order byte after power-on or a Disk.4 load; a button held when a screen
  entry ends; ship orders without a selected pin; a crusher sliding off the map diagonally (unreachable from a scenario start).
- **Code naming:** the "solar phase" names in `world.ts`, `construction.ts` and the save field mean the turret turn direction. The
  comment in `Sim.leaveDiskMenu` saying the reset zeroes `$144BB` on the Disk.4 path is wrong (the loaded record supplies it).
- **Checked and closed 2026-11-28:** HANDOFF-2026-11-14-load-return open point 5 (the `game_img` mapping at `$8828`) is the same
  +`$28800` mapping; the Disk.1 bytes and `tools/game_dis.py` agree, and the point is closed in the handoff.
- **Owner edits:** class A rows for `music.md` and `sfx.md` remain open (other streams). Done 2026-11-28: `ARCHITECTURE.md:94`, `EVIDENCE.md:173`,
  `sim-port.md:116` (25 Hz wording) and `:283`, and the stale freed-record wording of `game-proper.md:311`. `HANDOFF-2026-11-13-pass-message-timer.md`
  and `HANDOFF-2026-11-10.md` predate or omit the Copperline pass-length measurement.
