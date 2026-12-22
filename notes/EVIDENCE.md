# Evidence tiers by subsystem

How far each part of the remake has been checked against the original game. Started 2026-11-28 (stream R2 in
[REVIEW-PLAN.md](REVIEW-PLAN.md)); rows updated 2026-12-22 for the captures of section 2.

Summary: most behaviour is ported from static analysis of the player's files and checked only against the remake itself. The
comparisons with a running original are narrow. A repeatable capture harness appeared on 2026-11-28
([formats/capture-harness.md](formats/capture-harness.md), stream R4); on 2026-12-22 it covered the tutorial and scenarios 1
and 6, scripted input, staged units and some window pictures. It does not re-create the older one-off captures.

## 1. Tiers

| Tier | Meaning in this file |
|---|---|
| VERIFIED-AGAINST-ORIGINAL | Output of code in this repository was compared with data from the original program running in an emulator, and a match is recorded. It covers only the scope in the row. |
| STATIC-TRACE | Ported from disassembly or data of the user's files. No comparison with a running original for this scope. Tests may exist; they check the code against our reading. |
| SELF-CONSISTENT-TESTS | Checked only against the remake itself: synthetic input, round trips, no-crash runs. Includes remake-only features, which have no original counterpart. |
| UNTESTED | No test and no comparison recorded, or not implemented. |

A row's tier is the highest evidence for exactly that scope. It does not carry over to neighbouring behaviour.

The `VERIFIED` / `[V]` labels in `formats/*.md` are a different scale: they usually mean "read directly from the disassembly or
data, sometimes also rendered or tested". That is STATIC-TRACE here, unless the note records a comparison with a running
original. `HYPOTHESIS` / `[H]` keeps its meaning.

## 2. What the recorded comparisons are worth today

- The capture comparisons below rest on results **recorded in the notes**, on the code as it was on the date given. Later code
  changes were not compared again, except where a later date is given.
- Three comparisons were re-run for this page on new captures (below). The older captures named in the notes were not found
  by a search of `%TEMP%` and the local project folders on 2026-11-28, so the tank, production, invasion, title/language,
  build-menu, side-preview and construction-site comparisons were not re-run.
- A few observed original values are written into tests that run in `npm test` (when the local game files are present):
  `test/tutorial-route.mjs` (selected fields of one run), `test/original-rng-tutorial.mjs` (one births draw),
  `test/enemies.mjs` ("live Gun A cycle"), `test/goods-capacity.mjs` (two production endpoints) and the 53-VBL countdown
  constant in `test/disk-menu.mjs`.
- `npm test` includes the tank, production and pixel comparison scripts, but without their `UTOPIA_*` capture variables they
  skip and exit 0. A passing `npm test` therefore does not show that any capture comparison ran. The invasion comparator
  (`npm run compare:invasion`) is not in the chain.

### Run for this page (2026-11-28)

- Every script in the `npm test` chain, run one by one on the existing `dist/` (newer than `src/`, not rebuilt): all exit 0, no
  `FAIL` line. It was not run as a single `npm test` command.
- Skipped inside those scripts: the raw capture checks of `original-rng` and `original-rng-tutorial`, the tank and production
  comparisons, the observed-capture check of `disk4-scenario`, the pixel, map, build-menu, side-preview and construction-site
  comparisons (their synthetic self-tests ran), and the ADF check of `locate`.
- `test/soak.mjs`, default settings: 11 runs passed.
- `tools/browser-smoke.mjs` (headless Chrome), default settings: passed, 51 `ok` lines, no `FAIL`, no console errors,
  failed requests or page exceptions. It played scenario 1 only; the all-scenarios step needs `UTOPIA_SMOKE_ALL=1` and was
  skipped.
- Not run: `test/autoplay.mjs` (the figures below are from a log of 2026-11-25) and `compare:invasion`.

Later the same day, with captures that the harness of `formats/capture-harness.md` had written to the git-ignored
`captures/` folder (tutorial route, Copperline 1.0.1):

| Comparison | Result |
|---|---|
| `test/original-rng.mjs`, 50 captured draws with their TOD bytes, 6 call sites | passed, 65 checks |
| `test/map-capture-compare.mjs`, one tutorial-start window grab (copied outside the repository) | passed: map layer 34,816 of 34,816, mode icon 736 of 736, log panel fill 7,296 of 7,296. Top bar (87 pixels differ) and part of the right panel (29) are not compared |
| `test/original-rng-tutorial.mjs`, new tutorial capture | **failed**, 6 of 21 checks. They expect the draw values and counts of an earlier run (`capture-harness.md` section 6 reads them as fixtures of that run; not re-examined here) |

The audio comparison of stream R6 (`formats/audio-verification.md`) had an empty "Results" section when this was written.

### Run with scripted input (2026-12-22)

Two captures of the running original with real player input, replayed with `tools/compare_snapshots.mjs` through
`MapScene` and `StaffingScreen` (`capture-harness.md` sections 6 and 8, scenario 0, Copperline 1.0.1, `dist/` built that
day from the working tree). 1128 and 1786 passes: every compared byte equal at 14 and 15 checkpoints, 50/50 and 59/59
draws, same message strings in the same passes. Countdown `$14590` then needed the original's post-window VBLs as measured
pacing input (2 per build-menu session with an item pending). The remake now runs that delay itself after a build-menu exit;
window sessions are still measured. The captures are in the git-ignored `captures/` folder.

### Staged runs and section 10 (2026-12-22)

One machine (Copperline 1.0.1, A1200 profile); details in `capture-harness.md` sections 9 and 10. "Equal" means every compared
byte, draw and message at the checkpoints; unmodelled and excluded bytes are listed in section 8.

- **Staged** (state written into the original's RAM, so an input on both sides and not evidence in itself): tank orders, ship
  orders, landings, hover, combat, guns, invasion (waves launched by the original's own event), missile launches, invention
  dialogs. D1-D5 and M1-M4 were found this way or by section 10, and fixed.
- **Unstaged:** scenario 1 idle for 2000 passes, scenario 6 for 1300 passes with one tax entry, tutorial trade entries.
- **Pixels:** F1-F6, staffing, trade, market (before, item selected, after the result), both launchers, command centre and two
  invention texts were equal outside the log panel and a box at the pointer, one state each. The intelligence window was equal
  after the fix (`121906-reports2`).
- **Still not equal:** two market pictures of `121906-trade2` (the comparator replays typed text early; a private fixed copy was
  equal, the tree is not changed) and one `intel` picture of `121345-reports` (taken before the window was drawn). Runs
  `101509`, `101851`, `102738`, `103751` and `121345-trade` diverge for capture reasons.
- **Not compared:** overview, council, offer and log-full windows; the log panel; other scenarios and building windows.

## 3. Subsystems

Paths are relative to the repository root; note names without a path are in `notes/formats/`.

### Loaders and decoders

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Title picture unpacking and title text | VERIFIED-AGAINST-ORIGINAL | `picture-lz.md` (emulator chip RAM: bit for bit except rows 180-186, where the game draws text); `text.md` (title plus 12 credit characters: all 64,000 pixels equal the screen in emulator RAM); `graphics-and-music-blocks.md` "Pixel comparison" (rows 0..179, 57,600 pixels, 2026-11-10, `test/pixel-compare.mjs`) | A repeatable capture and a re-run on current code |
| Language picture | VERIFIED-AGAINST-ORIGINAL | Same note and script: 63,988 non-pointer pixels, 2026-11-10 | Same |
| Tiles, fonts and panel art visible in the compared frames (section "Screens and pixels") | VERIFIED-AGAINST-ORIGINAL (only what those frames show) | `map-rendering.md` section 11; `building.md` panel, side-preview and construction-site comparisons | Captures that show other tiles, sprites and screens |
| Scenario map loading, covered cells of one scenario | VERIFIED-AGAINST-ORIGINAL (limited) | `sim-port.md` "Monthly RNG tape": in the pre-transition snapshot the covered map equals the `Disk.2` start map except at the two player-built cells (`test/production-original-compare.mjs`) | RAM snapshot at map entry for all ten scenarios |
| Other asset and table decoders: other pictures, sprites, the other scenario records, strings, combat tables | STATIC-TRACE | `formats/*.md`; local-data tests such as `test/units.mjs`, `test/boot-stages.mjs` (against an independent planar decode), `test/screens.mjs` | Compare decoded buffers with emulator RAM per asset |
| XPK/MASH expansion of `disk.4` | SELF-CONSISTENT-TESTS | `test/xpk-mash.mjs`: synthetic streams, plus a byte-for-byte check against the output of our own Python port (needs local files). Not compared with the original | Compare with the RAM the original holds after loading `disk.4` |
| Recognition and validation of the WHDLoad 1.2 (0757) folder (remake-only) | SELF-CONSISTENT-TESTS | `test/profile-input.mjs`, `test/browser-shell.mjs`, `test/robustness.mjs` | No original counterpart |
| ADF, HDF, IPF input and other releases | UNTESTED (not implemented) | `utopia-disks.md` (file comparisons only) | Implement, then verify per release |

### Simulation: economy, population, buildings

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| One monthly pass, 28/10 to 01/11/2090, scenario 0: RNG call order and ranges, stocks, jobs, population and economy fields, object records, yard output of one tank, counters, covered map and flag cells, four special-sprite checkpoints. State staged from the snapshot; draws supplied through the isolated RNG model from captured TOD values | VERIFIED-AGAINST-ORIGINAL (one pass; last recorded run 2026-11-07) | `test/production-original-compare.mjs`; `sim-port.md` | Repeatable capture and comparator; more months, a year boundary, other scenarios |
| Tutorial start and first pass: selected stable fields (date, difficulty, flags, object count, quality of life, alien type). Money differs (506050 captured, 506030 in the remake); the note explains it by a different RNG draw | VERIFIED-AGAINST-ORIGINAL (one run, those fields only) | `test/tutorial-route.mjs`, `test/tutorial-money.mjs`; `game-proper.md` "Live run of the route" | Second run, full state comparison |
| One tank-yard placement: price 6000, money and expenditure change, construction weeks and builder count | VERIFIED-AGAINST-ORIGINAL (checked by hand, those values only) | `building.md` "Observed gameplay trace: tank yard" and the price measurement | Comparator that places the building in the remake and compares state |
| Tutorial colony with player input: build-menu selection (pages 1 to 3), placement, a refused placement, construction of a solar panel, tank yard and store to completion, demolishing a finished building and a site, staffing caps for two pools, and the monthly boundaries 01/08 to 01/10/2090 (state image, object records, map words) | VERIFIED-AGAINST-ORIGINAL (two scripted runs, 2026-12-22; compared at chosen passes, not every pass) | `capture-harness.md` section 6 "Scripted input runs"; `tools/compare_snapshots.mjs` | Other buildings and scenarios, power and resource shortages, unit production |
| Idle runs of scenarios 1 (2000 passes) and 6 (1300 passes, one tax entry); one sale, one purchase, tax, retain level and grant entries in the tutorial | VERIFIED-AGAINST-ORIGINAL (those runs only, 2026-12-22) | `capture-harness.md` section 10 | Longer runs, other scenarios, offers |
| Warehouse goods capacity and overflow | STATIC-TRACE | `game-state.md` 5.17; `test/goods-capacity.mjs` reproduces two captured endpoints, with a call order the capture does not record | Per-call capture |
| All other simulation: other periods, daily events, crime, research, trade, council, ship yard, construction, power, quality of life | STATIC-TRACE | `sim-port.md`, `game-state.md`; `test/sim.mjs`, `test/construction.mjs`, `test/build.mjs`, `test/buildings.mjs`, `test/screens.mjs` | RAM snapshots at date boundaries over a long run |
| Long runs without crashes or broken invariants | SELF-CONSISTENT-TESTS | `test/playthrough.mjs` (about 20,000 updates per scenario, less than one game year), `test/soak.mjs`, `test/autoplay.mjs` (not in `npm test`) | This is stability, not fidelity |

### Tanks and own ground units

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| One tank, one order to a pin, directions 3 and 2, arrival: baseline and passes 6/14/22/30/38. The original ran 5-VBL passes, the remake 4; passes are compared, not time. Found and fixed one divergence | VERIFIED-AGAINST-ORIGINAL (one route; last recorded run 2026-11-07) | `test/tank-original-compare.mjs`; `runtime-checkpoints.md` section 6 | More directions, blocked cells, groups |
| Tank orders (single, near-tank, near-pin, stop, front) and combat and gun fire, with staged tanks, guns and enemies | VERIFIED-AGAINST-ORIGINAL (those staged runs, state only) | `capture-harness.md` section 9 | Natural play, other cases |
| Other movement, blocking, requisition, teleport, pause, drawing | STATIC-TRACE | `units.md`, `ship-control.md` section 4; `test/units.mjs`, `test/orders.mjs`, `test/order-input.mjs`, `test/tank-lifecycle.mjs` (synthetic) | Captures of those cases |

### Aliens, enemy units, own ships, missiles

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| One ground invasion: queued, spawned, moving, demolition, gun kill, after kill. RAM-staged; the baseline object count is inconsistent with its records; RNG, TOD and raster values injected | VERIFIED-AGAINST-ORIGINAL (that staged sequence only; last recorded run 2026-11-10) | `test/invasion-original-compare.mjs`; `runtime-checkpoints.md` section 7 | Capture of an invasion in ordinary play (the one recorded search found none) |
| One Gun A cycle against a stationary crusher: timer, hit points, tile flash, kill and flag clear. RAM-staged | VERIFIED-AGAINST-ORIGINAL (one gun, one target) | `enemies.md` "Live-original Gun A observation"; `test/enemies.mjs` | Other guns, moving targets |
| Special-sprite state, including the alien apparition's phase and frame, at four frames of the monthly transition | VERIFIED-AGAINST-ORIGINAL (four frames, state only) | `sim-port.md` "Monthly RNG tape"; `test/production-original-compare.mjs` | Longer sequence, drawn pixels |
| Enemy types 22-27 and waves in staged runs (24 and 27 only as rewritten queue entries), one invasion launched by the original's event from staged conditions | VERIFIED-AGAINST-ORIGINAL (those runs, state and draws) | `capture-harness.md` section 9 | Natural waves, other scenarios |
| Other enemy behaviour, defection, meteor | STATIC-TRACE | `enemies.md`; `test/enemies.mjs`, `test/aliens.mjs`, `test/invasion-lifecycle.mjs` (synthetic), `test/invasion-contract.mjs` (contract only), `test/area-blast.mjs` | Per-type captures |
| Own ships: hover, go-hover, land, go-land, refused pad, fuel run-out, front, overlapping landings; missile launches from both launcher sizes (all staged) | VERIFIED-AGAINST-ORIGINAL (those staged runs, state only) | `capture-harness.md` sections 9 and 10 | Ships built in play, restored ships |
| Own ships otherwise: destruction cases, refuelling | STATIC-TRACE | `ship-control.md`; `test/orders.mjs`, `test/ship-lifecycle.mjs` (uses declared state pokes) | Capture a ship from yard to landing |
| Missile flight, hits and daily refresh beyond the captured launch runs | STATIC-TRACE | `ship-control.md` 5c-5e; `test/missile-runtime.mjs`, `test/blast-mark.mjs`, `test/freed-records.mjs` | Capture a launch and a hit |

### Weekly battle and late game

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Weekly battle, casualties, alien defeat | STATIC-TRACE | `sim-port.md` "Alien events and intelligence"; `test/aliens.mjs`; `test/playthrough.mjs` (victory forced by state writes); `test/ship-lifecycle.mjs` (reached through weekly battles, with declared pokes) | Capture a battle with a known front |
| Colony fall and game-over route | STATIC-TRACE | `game-proper.md` "Game over"; `test/game-over.mjs` | Capture a fall |
| Years of connected play | SELF-CONSISTENT-TESTS | `test/autoplay.mjs`, log of 2026-11-25: the ten normal runs ended in colony fall after 1.6 to 14.8 game years despite money top-ups; keep-alive runs reached 100 years only with heavy state pokes. No late game compared with the original | Long original runs with periodic snapshots |

### Random numbers

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Arithmetic of `$2DCC` / `$2DCA`, isolated model `src/game/original-rng.ts` | VERIFIED-AGAINST-ORIGINAL (50 calls of a 2026-11-06 capture from 7 of 62 call sites; 50 calls of a 2026-11-28 capture from 6 sites with captured TOD bytes; an earlier tutorial births draw with an inferred TOD byte. The tutorial check fails on the new tutorial capture, section 2) | `sim-port.md` "Original RNG routine model"; `capture-harness.md` section 6; `test/original-rng.mjs` (raw check optional), `test/original-rng-tutorial.mjs` | More call sites, nonzero D0 byte 1; tutorial checks that do not depend on one run's draws |
| Generator used by the running game | SELF-CONSISTENT-TESTS | The game uses its own injected generator; the model above is not wired in. The same game does not draw the original's numbers | Supply D0, TOD and seed handling per call site |
| Seed initialiser `$2DA0`, hardware inputs (TOD, raster), caller contexts | STATIC-TRACE (partly unresolved; approximated in the remake) | `original-rng-callers.md`; header of `src/game/original-rng.ts` | Live traces of the initialiser and callers |

### Screens and pixels

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Map layer of one scenario-0 frame (34,816 of 34,816 pixels), mode icon (736), log panel fill (7,296) | VERIFIED-AGAINST-ORIGINAL (one start frame; 2026-11-10, and again 2026-11-28 on a new capture) | `map-rendering.md` section 11; `capture-harness.md` section 6; `test/map-capture-compare.mjs` | Frames with units, effects, other scroll positions |
| Build menu panel, page 2: 41,635 of 41,664 pixels; the other 29 are the pointer | VERIFIED-AGAINST-ORIGINAL (one frame, 2026-11-10) | `building.md` "Panel pixel comparison"; `test/build-menu-capture-compare.mjs` | Other pages and states |
| Side preview of one 1 x 1 building: 0 mismatches of 1,156 pixels in two captures | VERIFIED-AGAINST-ORIGINAL (2026-11-10) | `building.md` "Side preview comparison"; `test/build-side-preview-capture-compare.mjs` | 2 x 2 buildings, other tiles |
| Full frame after one tank-yard placement, two captures: 0 mismatches of 64,000, with the state (money, date, pointer, blink phase, site record) staged from values read in the original | VERIFIED-AGAINST-ORIGINAL (two frames, last recorded run 2026-11-12) | `building.md`; `test/construction-site-capture-compare.mjs` | Frames produced by running the remake, not staging |
| Title and language screens | VERIFIED-AGAINST-ORIGINAL | See "Loaders and decoders" | |
| F1-F6, staffing, trade, market, intelligence, both launcher windows, command centre, two invention dialogs | VERIFIED-AGAINST-ORIGINAL (one state each, 2026-12-22, log panel and pointer box excluded) | `capture-harness.md` section 10 | Other contents and states |
| All other screens (overview, council, offer, log-full, other building windows, disk menu, announcements, boot stages, fades), sprites in motion, draw order, background restore | STATIC-TRACE | `screens.md`, `screens-misc.md`, `building-screens.md`, `map-rendering.md`; `test/screens.mjs`, `test/draw-list.mjs`, `test/boot-stages.mjs`, `test/palette-fade.mjs`, `test/overview.mjs`, `test/map-background.mjs` | Window grabs per screen and a comparator |

### Input and timing

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| A few constants observed on Copperline: main-loop pass of 4 VBLs (5 at some pointer positions), one animation step per pass, one scroll step per poll, disk-menu message countdown of 53 VBLs, overview blink of 10 VBLs on an A1200 profile (14 on an A600) | VERIFIED-AGAINST-ORIGINAL (observed values only, one emulator). The remake uses a fixed 4 and does not model the pointer or machine dependence | `map-rendering.md` section 6; `screens.md` "Blink cadence" and countdown; `capture-harness.md` section 6 (pass tops 4 or 5 frames apart, the first 6); `test/disk-menu.mjs` | WinUAE or hardware runs; a decision on the target machine |
| Left presses and releases on the map, build menu and staffing window, the typed number entry, and their exits (state effects only) | VERIFIED-AGAINST-ORIGINAL (2026-12-22, the clicks and keys of the two scripted runs) | `capture-harness.md` sections 6 and 8 | Right-click picks, keys, pause, other windows |
| Clicks and typed entries in the tank, ship, staffing, trade, market, intelligence and launcher windows of the 2026-12-22 runs (state effects) | VERIFIED-AGAINST-ORIGINAL (those inputs only) | `capture-harness.md` sections 9 and 10 | Other inputs |
| Other press and release handling, key latches, modal windows, pause, window exits, frame timing of draws, messages and fades | STATIC-TRACE (interaction and timing never compared) | `screens.md`, `game-text.md`, `text.md`; `test/window-input.mjs`, `test/order-input.mjs`, `test/map-loop.mjs`, `test/command-buttons.mjs`, `test/disk-menu-keys.mjs`, `test/intro.mjs` | Scripted input in the original with frame-by-frame comparison |

### Music

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Track locations, selection, start/stop and lifecycle | STATIC-TRACE | `music.md`; `test/music-select.mjs`, `test/game-music.mjs`, `test/boot-music.mjs`, `test/music-pause.mjs` | Capture of the player state in the original |
| Module replay and mixing | STATIC-TRACE (rules traced in the boot-stage player; the game's own copy is byte-identical on `Disk.1`, boot `$7C940`-`$7DDEB` = game `$15DE`-`$2A89`, rechecked 2026-11-28; so both copies run the same code, while each copy's callers and data still differ (`graphics-and-music-blocks.md`). `music.md:33` still carries the HYPOTHESIS label, a wording change owned by the music stream and not made here). No output comparison result recorded yet | `music.md`, `graphics-and-music-blocks.md`; `test/music.mjs` (synthetic modules, no-NaN rendering) | A recorded result of the register comparison (`audio-verification.md`, stream R6) |
| Audible output in a browser | UNTESTED | No listening test recorded; the browser smoke test only reads the `AudioContext` state | Listening test, recording comparison |

### Sound effects

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Descriptors, samples, play routine, channel ownership, call sites | STATIC-TRACE (no comparison result recorded yet; known approximations in `sfx.md`) | `sfx.md`; `test/sfx.mjs`, `test/audio-ownership.mjs` (synthetic audio context), `test/button-sound.mjs` | A recorded result of the register comparison (`audio-verification.md`, stream R6) |

### Saves

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| The remake's own save and load (`localStorage`, remake format) | SELF-CONSISTENT-TESTS (round trips in our own format; never compared with the original) | `remake-save.md`; `test/save.mjs`, `test/save-name.mjs`, `test/save-page.mjs`, `test/load-page.mjs`, `test/playthrough.mjs` | No original counterpart for the format; behaviour after load could be compared via Disk.4 |
| Writing or exporting the original's `Disk.4` | UNTESTED (not implemented) | `game-proper.md` "Save handler" (static trace of the original) | Implement, then load the result in the original |

### Disk.4 continuation (experimental)

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Parsing the header, slots and areas | STATIC-TRACE. One image rebuilt from emulator memory after an original save was accepted by the parser; that is a structure check, and it is optional and skipped without the file | `game-proper.md` "Observed populated save capture"; `test/disk4.mjs`, `test/disk4-state.mjs`, `test/disk4-entities.mjs`, `test/disk4-scenario.mjs` | A save written to disk by the original |
| Restore, post-load reset, live activation, continuation of units, ships and missiles | STATIC-TRACE with synthetic tests; never compared with the original loading a save; post-load work is incomplete | `game-proper.md`, `enemies.md` 3a/3b, `ship-control.md` 5c; `test/disk4-load.mjs`, `test/disk4-enemies.mjs`, `test/disk4-crusher.mjs`, `test/disk4-ships.mjs`, `test/disk4-fleet.mjs`, `test/disk4-scene.mjs` | Load one original save in both, compare after load and after N passes |

### Browser shell (remake-only)

| Scope | Tier | Backing | What would upgrade it |
|---|---|---|---|
| Local server and its Host-header guard | SELF-CONSISTENT-TESTS | `test/serve.mjs` | No original counterpart |
| Folder pick, canvas, mouse and key mapping, frame catch-up, error display | SELF-CONSISTENT-TESTS | `test/browser-shell.mjs` (no DOM); `tools/browser-smoke.mjs` (headless browser, not in `npm test`) | Manual play in several browsers |
