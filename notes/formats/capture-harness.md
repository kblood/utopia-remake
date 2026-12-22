# Capture harness: original RAM snapshots from headless Copperline

`tools/copperline/` boots the player's own WHDLoad copy of Utopia in a headless Copperline, drives it to a named
checkpoint and writes the RAM the comparators read into the git-ignored `captures/` folder. Standard-library Python
(node only for the invasion site labels). It never writes to `original/`.

Everything below `captures/` (decrypted Kickstart, copies of the game files, save states, RAM dumps, screenshots) holds
game or ROM bytes. **Never commit it or copy it into the repository.** The tools print compared scalars only. They refuse
a capture folder inside the repository that git does not ignore.

## 1. Re-create a capture (one command)

From the repository root:

    python tools/copperline/snapshot.py --tape --name tutorial snap:map_entry pc:1588E snap:after_first_99c4 pass:10 snap:pass_010

The first run on a machine boots from power-on (several minutes, mostly the slide show) and caches a save state at the
disk menu. Later runs restore that state and start the tutorial. `--fresh-boot` ignores the cache.
Output: `captures/runs/<stamp>-tutorial/`.

Boot only:

    python tools/copperline/boot.py --stop-at disk-menu
    python tools/copperline/boot.py --stop-at tutorial --screenshots

A command may exceed a shell tool's time limit; run it in the background.

## 2. Requirements

| what | default on the owner's machine | override |
|---|---|---|
| Copperline 1.0.1 `copperline.exe` | the audit folder under `E:\Games\Emulator\Amiga\AmiHET\` (see `DEFAULTS` in `boot.py`) | `--copperline`, `UTOPIA_COPPERLINE` |
| game files `Disk.1`, `Disk.2`, `Utopia.Slave` (+ `disk.4`) | `original/utopia-whdload` | `--game`, `UTOPIA_GAME_DIR` |
| `C/WHDLoad` (18.2), `C/Assign`, `Libs/xpkmaster.library` (5.2) | the recorded boot folder in the same audit folder | `--support`, `UTOPIA_BOOT_SUPPORT` |
| Kickstart 3.1 (40.68, A1200) | Amiga Forever `Shared/rom` (encrypted ROM + `rom.key`) | `--kickstart-dir`, `UTOPIA_KICKSTART_DIR`; or a plain 512 KiB image with `--kickstart`, `UTOPIA_KICKSTART` |
| output root | `captures/` | `--captures`, `UTOPIA_CAPTURE_DIR` |

Machine: A1200 profile, 68020, AGA PAL, 2 MiB chip, 4 MiB fast (`--chip`, `--fast`).

## 3. What the tools do

1. **Kickstart.** Copperline rejects Amiga Forever's encrypted ROMs. The harness starts Copperline once with a
   `[whdload]` config, and Copperline's own booter writes the decrypted `kick40068.A1200` below `captures/cache/`.
2. **Boot tree.** A read-only host directory mounted by `[[filesys]]` (volume `UT`, `bootpri = 6`) with copies of the game
   and support files and the Startup-Sequence `Assign LIBS: UT:Libs ADD` / `CD UT:Utopia` / `UT:C/WHDLoad Utopia.Slave`.
   The cache folder name hashes the inputs, machine settings and emulator file, so a save state is only reused for them.
3. **Launch** `copperline.exe --factory --noaudio --config ... --control 127.0.0.1:0 --control-info <run>/control.json`,
   read the port and token from that file, authenticate with the `hello` method.
4. **Route** (`boot_to_disk_menu`, `start_tutorial`):

   | step | stop used to recognise it | input |
   |---|---|---|
   | credit roll | `$78662` (roll loop) | wait 2 s, left click |
   | language screen | 5 s after the click | pointer up (`dy -1500`), left press/release |
   | code check | `$78BFC` (key loop) | Return |
   | slide show | `$7E52`, then `$7EF6` (disk menu loop) | none |
   | tutorial | `$80C8` | game pointer `$161A6` to (176,39) (icon 6), click |
   | map | `$157BC` (pass top): **pass 0** | |

   A scenario disk (disk-menu icon 2) is **not automated**: no verified route exists.

### Control protocol (observed with 1.0.1)

Newline-delimited JSON-RPC 2.0 over the loopback port. Used: `hello`, `status`, `run_until {seconds}`, `step`,
`break.add {kind:"pc", addr}` -> `{id}`, `break.remove`, `mem.read {addr,len}` -> `{data: hex}`, `regs.get` ->
`{d: [8], a: [8], pc, sr, stopped}`, `input.mouse {dx,dy,left}`, `input.type {text}`, `input.key`,
`capture.screenshot {path, native}`, `state.save`, `state.load`, `shutdown`.

## 4. `snapshot.py` steps and output

Steps run in order. `--from tutorial` (default) starts at pass 0; `--from disk-menu` starts at the disk menu (the first
`$157BC` seen is then pass 0); `--from state --state FILE` resumes a state written with `--save-state` (pass numbers then
count from the first pass top of the new run, and `--tape` starts there).

| step | effect |
|---|---|
| `snap:LABEL` | `cap_NNN_LABEL.json` |
| `file:NAME` | `NAME.json`, same content (for names like `state_pre_nov_x`) |
| `invasion:LABEL` | `LABEL.json` with exactly the `utopia-invasion-capture/1` snapshot keys |
| `pass:N`, `pass:+N` | run to pass top N |
| `date:DD/MM/YYYY` | run to the first pass top with that date at `$14594` |
| `seconds:T`, `after:T` | emulated time (stops mid-pass; the file records `atPassTop: false`) |
| `pc:ADDR[#N]` | N-th arrival at a hexadecimal address (`--pc-limit` emulated seconds each) |
| `move:X,Y`, `click[:X,Y]`, `rclick[:X,Y]` | game pointer servo / left / right click (press, run, release, run) |
| `press:left\|right`, `release:left\|right` | change a button without running; use around `pass:+1` to click on the map |
| `cell:VX,VY` | servo the pointer to where `$5CDA` picks view cell (VX,VY) |
| `type:TEXT`, `key:CODE` | keyboard; `\n` in TEXT is Return |
| `screenshot:NAME`, `native:NAME` | PNG in `screens/` |

A snapshot is `{seq, label, frame, pass, atPassTop, pc, cck, seconds, sub, date, countdown, money, objects, population,
seed, loopFlags, segs: [{addr, len, hex}]}` (big-endian bytes). Segments, disjoint and in this order:

| address | length | content |
|---|---|---|
| `$2EA0` | 4 | random seed |
| `$12A94` | 2 | wave cursor |
| `$13034` | `$1600` | state image to `$14633` |
| `$156A8` | 12 | loop and system flags to `$156B3` |
| `$161A6` | 4 | pointer x, y |
| `$39D42` | to `$3B466` | entity lists (tank list `$3AB06`) |
| `$3B466` | 8000 | object records |
| `$3D3A6` | 7650 | cell flags |
| `$3F256` | 15300 | map words |

With `--tape` (each draw stops the machine three times, at `$2DCC`, `$2DD6`, `$2DFE`):

- `rng-tape-seg2.jsonl`: rows `ev:"rng"` (`n, frame, pass, date, d[8], ret, d2, tod, d0AfterTod, seedBefore, seedAfter,
  result, d2out`), `ev:"top"` (`frame, pass, sub, date`) and `ev:"snap"` (`kind:"full"`, `segs` as `[addr,len,hex]`).
- `rng-calls.json`, and `tape-rng.jsonl` / `tape-tod.jsonl` (`$1269A`) / `tape-raster.jsonl` (`$11848`) in the invasion
  row shapes. Unlabelled `jsr $2DCx` sites are named `unmapped-<jsr address>`.
- `compat/original-rng/` (first 50 draws in the two files `test/original-rng.mjs` needs) and
  `compat/tutorial-rng/route2-capture.json` (first 32 draws for `test/original-rng-tutorial.mjs`).
- `run.json`: steps, machine, snapshot scalars, pass tops (pass, frame).
- `input-tape.jsonl`: what the game read, one row per observation with `ev`, `pass`, `frame`:

  | `ev` | stop | fields |
  |---|---|---|
  | `poll` | `$15894`, after the main loop's `jsr $50B2` | `event` (D0 = 0), `x`, `y`, `left`, `right` (commanded), `flags` = `$156A8` |
  | `key` | `$15B4A` | `code` = key cell `$161A0`, only when nonzero |
  | `menu-open`, `menu`, `menu-exit` | `$B36C`, `$B3E8` (events only), `$B40C` | button state at each event |
  | `screen-open`, `screen`, `entry`, `screen-exit` | `$BAAE`, `$BC14`, `$BD40`, `$BC5A` (staffing window only) | `kind`; button state; `pool`, `value` = the level stored |
  | `typed` | written by the `type:` step | `text` |
  | `freeze`, `thaw` | `$B680`, `$B67E` | the VBL handler skips the countdown between them (`$156A8` bit 4) |
  | `message` | `$551A`, `$5A8C` | `to`, `index` |

### Which comparators can use the output

A tutorial capture does not contain another comparator's scenario. Matching the file format is not enough.

| comparator | format | scenario |
|---|---|---|
| `test/original-rng.mjs` | produced (`compat/original-rng`) | any 50 draws |
| `test/original-rng-tutorial.mjs` | produced (`compat/tutorial-rng`) | tutorial; some checks are fixtures of one 2026-11-12 run |
| `test/tank-original-compare.mjs` | `cap_*.json` shape | needs a built tank yard and an order; not scripted |
| `test/production-original-compare.mjs` | state and tape shapes | needs the mine + yard colony around 01/11/2090 and its draw numbering; not scripted |
| `test/invasion-original-compare.mjs` | snapshot and tape shapes | needs a staged invasion, seven labelled checkpoints and a hand-written `manifest.json` |
| pixel comparators (`*-capture-compare.mjs`, `pixel-compare.mjs`) | `screenshot:` gives a 716 x 285 grab, `native:` 320 x 200 | per comparator; only the map one was run (section 6) |

Pixel comparators refuse a capture inside the repository: copy the PNG out, or use `--captures` with an outside folder.
`map-capture-compare.mjs` accepts the 716 x 285 grab but rejects a native 320 x 200 PNG, although its header lists both.
`pixel-compare.mjs` documents the native size only.

## 5. Using it from Python

    import sys; sys.path.insert(0, "tools/copperline")
    import boot
    machine, run_dir, staged = boot.open_session("tutorial", name="mine")
    with machine as m:
        m.run_to_pc(0x1588E, 30)
        print(m.long(0x135BA), m.regs()["d2"])
        m.observe(0x2DCC, lambda stop: None)  # called on every arrival; the run continues

`prepare(paths, audio=True)` / `open_session(..., audio=True)` stage a separate config with audio output enabled and
`launch(..., extra_args=(...))` passes further Copperline options. The audio variants have **not been run**.
`snapshot.Capture(machine, folder, tape=...)` is the importable form of the step runner.

## 6. Verification runs (2026-11-28, one machine, Copperline 1.0.1)

**Fresh boot, run once to completion:**

    python tools/copperline/snapshot.py --fresh-boot --screenshots --tape --save-state --name tutorial-fresh \
        snap:map_entry pc:1588E snap:after_first_99c4 pass:1 snap:pass_001 invasion:invasion_shape_probe pass:10 snap:pass_010 \
        date:01/08/2090 file:state_post_aug_probe screenshot:aug click:303,70 after:1.5 screenshot:overview

439 s wall. Emulated: credit roll 11.8 s, code check 24.5 s, disk menu 265.1 s (frame 13231), first map pass 266.54 s
(frame 13305), 01/08/2090 at pass 560 (frame 15827). Pass tops are 4 or 5 frames apart (the first one 6). The clicked
overview opened.

**Same route from the cached state** (126 s wall), `... pass:10 snap:pass_010 invasion:baseline pass:+1 invasion:queued
... invasion:after-kill date:01/08/2090 file:state_post_aug_probe date:01/09/2090 snap:sep`: 1121 pass tops, 51 draws.

**Repeatability (observed on these runs):** the five snapshot files both runs wrote have identical segments; the 43
common draws (compared with D2 as its range word; the tape layout changed between the runs) and pass tops 0..560 are
identical. They diverge after 560, where the first run moved the pointer. A run resumed with `--from state` from the
second run's `end.clstate` read back identical segments.

**Against the documented tutorial values** ([game-proper.md](game-proper.md), earlier independent Copperline runs):

- Same at both stops: date and day fields `$14594..$145A2`, countdown `$5A 01` / `$54 01`, `$144C1`, `$142A6`,
  `$145A3..$145A9`, `$156A8..$156AB` (`85 02 84 01` / `05 0A 84 01`), 20 objects, `$142C8` 0 / 44, money 500000, population
  100, tax 10, grant 5000, deaths 1; first seed `$BFE0450D`, first draw `$1148A` with range 10, one births draw of range 30.
- Different, as expected from different input timing: pointer (176,39), not (175,39); alien marker position; births draw
  4 instead of 26, so births 3, population 102, money 506020 (the documented formulas hold:
  `floor((4 + 35) / 10) = 3`, `500000 + 102 x 10 + 5000 = 506020`); 31 draws through the first `$99C4`, not 32 (one more
  market-walk first draw returned 0).

**Comparators run on harness output** (against the `dist/` build present that day; no source file was newer):

| command input | result |
|---|---|
| `test/original-rng.mjs`, `compat/original-rng` | 65 checks passed: 50 draws, 6 call sites, TOD bytes read at `$2DD6` |
| same model over all 51 and 43 draws (scratch script) | 0 mismatches of seed, result, D0, chain |
| `test/original-rng-tutorial.mjs`, `compat/tutorial-rng` (`-cached` run, 2026-11-28) | before the split: **exit 1**, 15 of 21 pass. After the split: exit 0, 16 of 16 chain checks (see the paragraph below). The 31 seed links resolve to one TOD byte each and the inferred `$A4` / `$AA` equal the bytes the tape read |
| `test/map-capture-compare.mjs`, `screenshot:` PNG (716 x 285), pointer parked at (260,100) | passed: map layer 34816/34816, mode icon 736/736, log panel fill 7296/7296 |
| `loadRawRngRows` (the production comparator's row reader), main tape | 51 rows accepted |
| `test/invasion-original-compare.mjs`, seven `invasion:` files in a scratch folder with a hand-made manifest and empty tapes | stops at `unsupported-capture [stage]` (no queued wave): manifest and snapshot shape accepted, nothing compared |
| `test/tank-original-compare.mjs`, tutorial data copied under its labels | reads the files, stops at pass alignment: nothing compared |

The map result is evidence for that one frame and those regions only. The last two rows are format probes, not
comparisons.

**Tutorial RNG test, the 6 failures (2026-11-28, `-cached` run).** The failures were run-specific constants, not a model
mismatch: the new run's births call is hit 30 (not 31) with seed before `$0E50D21E`, and its D2 result is 4 (not 26). The
walk split is 2 zero and 10 nonzero first draws (the old run: 1 and 11, the same 12 calls). The model reproduces this run's
births result of 4 from the chain-inferred TOD `$AA`, all 31 links resolve to one TOD byte, and the 22 walk calls agree
with the traced branch, so the `$2DCC` model was not changed. The test now splits into controls (always), run-independent
chain checks (only with a capture) and a reference-run section (asserted only when the births seed is the 2026-11-12 one).
The newest folder `20261128-095935-tutorial` has no `route2-capture.json`, so with `UTOPIA_TUTORIAL_CAPTURE_DIR` set to it
the test fails as "unusable" by design; point it at the `compat/tutorial-rng` folder of a run that has one.

**Also run:** `boot.py --stop-at disk-menu|tutorial`; `--from disk-menu` with `move`, `click`, `pass`, `date`, `after`,
`seconds`; `--kickstart` with a plain image; error exits for an unreachable address (`run.json` records
`completed: false`), an unknown step, a missing game folder, a bad Kickstart and a non-ignored output folder.

**Not run or not working:** loading a scenario disk (not automated); the `type:` and `key:` steps in game; `audio=True`;
`--chip` / `--fast`; the TOD-gate and raster observers (no invasion occurred, so they recorded nothing and are
unverified); the production comparator; any other machine, release or Copperline version.

### Scripted input runs (2026-12-22, same machine and route)

Both runs select buildings in the build menu and place them on the map. Common start (`P` = press and release around pass
tops): open the menu at (280,71), pick an item, exit at (280,147), `cell:` + `P`.

| run | scripted | seen in the original (screenshots / records) |
|---|---|---|
| `…-build` | solar panel (cell 49,37), a refused second click on it, right click, tank yard (50,35), store (51,38); dates to 05/09/2090; demolish button (280,90), demolish the finished solar panel | refusal line; all three records reach `+3 = $FF`; used objects 23 -> 22 |
| `…-staff` | the same placements, demolishing the store site before it is built; 20/08: staffing button (272,120), row 4 (tank yard) `type:10\n`, row 9 (security) `type:5\n`, exit; dates to 02/10/2090; demolish the solar panel | both numbers in the window; 01/10 ore-shortage message for the tank yard; used objects 23 -> 22 -> 21 |

Each took about 315 s wall. No tank or ship appeared, so **no unit order was scripted** (the tutorial has no ore supply,
[building.md](building.md) tank yard trace). **No invasion**: the tutorial's `$156AA` = `$84` has bit 2 (waves blocked)
and bit 7 (tutorial, daily events skipped) set ([sim-port.md](sim-port.md)).

## 7. Pitfalls

- **`run_until` answers only when the machine stops.** Sent with a distant target it outlasts any reply timeout
  (`wait_ms` did not bound it); the first full boot failed that way in the slide show. `boot.py` runs in 10 s slices.
  A `seconds` target in the past does nothing.
- **Speed.** With the control server attached the first 30 emulated seconds took 47 s (about 0.64x real time; 1.5x in
  `--benchmark-until` without it). The cause was not found (`status` shows time travel armed; no setting to disable it
  was found). Restore the cached disk-menu state instead of booting again.
- **One control client.** Breakpoints vanish with the connection. The socket needs `shutdown()` before `close()`.
- **Inputs are polled.** A press and release need emulated time between them (`click()` does that). The language poll
  ignores input given before its fade-in has finished. `input.mouse_to` does not work in the boot or disk menus; the
  harness steps relative counts and reads `$161A6` back (they are not 1:1).
- **`$161A6` is `$CCCC` fill** until the game proper has initialised it.
- **Relative screenshot or state paths** resolve against the emulator's working directory; the harness sends absolute ones.
- **Timing is part of the input.** The random routine mixes in the CIA TOD byte, so changing when a click happens changes
  every draw after it (population, money, the alien marker). Compare runs only with identical steps.
- **D2 can carry rubbish above the range word** (first tutorial draw, `$1148A`). Tape rows hold the low word in `d2` and
  `d[2]`, and the full register in `d2raw`.
- **Tapes are slow:** three stops per draw, one per pass.
- **A changed boot route does not change the cache key.** Use `--fresh-boot` after editing the route.
- Steps run during a modal screen (overview, menus) see no pass tops: use `after:` there, not `pass:`.
- The map polls once per pass, so a map click is `pass:+1 press:left pass:+1 release:left pass:+2`. A plain `click` can
  fall between two polls. Menus and windows poll in a tight loop, so `click:` works there.
- `date:` with a date already past fails at once (before 2026-12-22 it ran 20000 passes first).

## 8. Generic comparator

`tools/compare_snapshots.mjs` (pure parts in `tools/snapshot_compare_lib.mjs`) replays a harness run in the remake and
compares it with every later snapshot.

    npm run build
    node tools/compare_snapshots.mjs captures/runs/<stamp>-tutorial [--seed LABEL] [--until LABEL] [--each] [--list N]
    node test/compare-snapshots.mjs        # self-test; with UTOPIA_SNAPSHOT_CAPTURE_DIR=<run dir> also compares that run

Exit codes: 0 equal, 1 divergence, 2 cannot compare. The test also, after a clean comparison, alters the loaded capture
in memory (one byte in each of seven regions, one TOD byte of the tape, and, when the input tape has them, moved menu
clicks and a changed typed number) and requires every alteration to be reported.

**Method.** A `MapScene` is seeded from the first snapshot (or `--seed`) as in the production and invasion comparators,
then advanced with ordinary `scene.update()` calls. It needs a pass-top seed with empty entity lists, select mode, no
pause and no dialog freeze, and a tape (`--tape`). Taken from the capture, so **not evidence** when they agree: the seed,
each pass's video-frame count (`run.json` pass tops), the pointer and buttons, typed text, and each draw's caller D0 and
TOD byte (the result is recomputed by `original-rng.ts` and checked against the recorded seed and result; the pass,
calling method and range must match too). The one mid-pass stop used is `pc:1588E`, compared at the end of that pass.
`--each` re-seeds at every snapshot that can seed, so an early divergence does not carry into later intervals.

**Input replay** (needs `input-tape.jsonl`; without it a snapshot after a harness input step is skipped). Each pass's poll
is fed to `MapScene.update()`, so the remake decides itself what a click does. A pass that opened the build menu ends at
its poll frame and the recorded menu events follow, one update each. A pass that opened the staffing window builds the
remake's own `StaffingScreen` (`createScreen`) and gives it the recorded events and typed text; `game.ts` is not run.
Stops with a problem line when the remake opens or closes a menu or window differently, or the original stored a number
other than the one typed. The strings posted per pass are compared. Only the staffing window is hooked.

**Freeze slack.** The original draws the closing menu or window for a while after `$B676` thaws the countdown, so it
counts some VBLs before the next pass top (2 per session in these runs). The comparator takes that number from the
`freeze` / `thaw` frames and calls `sim.countFrame` for it: a measured pacing input, not remake behaviour. The live
remake runs the next pass in the first update after the build menu, so its countdown runs about 2 frames behind the
original's per session on that machine. A taped capture without these rows shows exactly that difference in `$14590`.

**What is compared.** State image `$13034..$14633`, object records, cell flag bytes, playable map words, the entity
lists (occupancy, enemy raw `+$16`, and the fields of slots both sides occupy), nine mapped loop/system fields, the wave
cursor and the random seed. Not counted as matches:

| bytes | treatment |
|---|---|
| `$14590` | excluded (follows from the pacing input); equality is checked and printed as a premise |
| `$161A6` | excluded (input) |
| `$142AA..$142B9` | counted; derived from `Controls` (pending menu item and selection: tile and type-entry address) |
| `$142BA..$142BD` | unmodelled once the tape holds a click (scratch: the last clicked cell) |
| `$144C9`, `$144E4..$144E7`, marker `+1`/`+2` at `$14540`, `$14591`, date text `$14594..$1459D` | counted, but the remake value is built from state it holds outside the original layout (unit clock, scroll position, pins, mode, `dateText()`) |
| map padding columns, effect list header `$39D42..$39D49`, entity bytes with no remake field, free slots | unmodelled; original changes there are listed |
| `$156A8` except bit 7, `$156A9` bits 0, 1, 3, 4, the other unmapped bytes to `$156B3` | not compared; changed bits are listed |
| a slot only one side occupies | only the occupancy byte is compared |

Pacing limit: the remake takes all VBLs of a pass before its pass body, the original during it, so a day or the `$2D`
special bit falling due inside a pass could be consumed one pass apart. No such case showed in these runs.

**Results (2026-11-28, `dist/` built that day, scenario 0).** No divergence in any run that could be compared; every
region had `first divergence: none`, the seed read-back was equal, and `$14590` was equal at every checkpoint.

| run | passes, snapshots compared | draws | state image bytes matched (of those changed since the seed) | other compared bytes |
|---|---|---|---|---|
| `…-tutorial` (the command in section 1) | 10, 2 | 30/30 | 11262/11262 (165/165) | objects 16000, flags 15300, map 30000, lists 1238, loop fields 18, cursor 4, seed 8: all equal |
| `…-tutorial-cached` (section 6, cached route) | 1120, 12 | 50/50 | 67572/67572 (1034/1034) | objects 96000, flags 91800, map 180000, lists 7428, loop fields 108, cursor 24, seed 20: all equal |
| `…-from-menu` (`--from disk-menu`, click at another time) | 2, 2 (same stop twice) | 27/27 | 11262/11262 (152/152) | as the first row, all equal |

Counts are byte-checkpoints. `--each` on the cached run: all 10 runnable intervals equal. In each of the three runs the
test reported all 8 sensitivity alterations. The first two runs share an identical early route (section 6), so they are
not independent evidence for their common passes; the third made different draws.

**What this shows, and what it does not.** In an idle tutorial colony the original and the remake agreed on every
compared byte across the first `$99C4` and, in the long run, the 01/08 and 01/09/2090 monthly boundaries. The state
fields that changed (and therefore carry the evidence) include population and births/deaths, money, grant, goods stock
and weight, market table/supply/demand, building type counts, production and consumption statistics, quality of life,
crime, morale, trade bits, the alien record and frame index, pass sub-tick and date. Object records, cell flags, map
words, entity lists and the wave cursor **did not change on either side**: their equality says only that the remake did
not alter them either. Nothing here covers input, construction, units, enemies, events that did not fire, or other
scenarios. The `invasion:` snapshots of the cached run are plain idle snapshots (no invasion happened).

**Results with input (2026-12-22, `dist/` built that day from the working tree, scenario 0).** Both runs: every
compared byte equal at every checkpoint, `$14590` equal at all of them, same message strings in the same passes.

| run | passes, snapshots | draws | state image (changed since seed) | object records (changed) | map words (changed) | other |
|---|---|---|---|---|---|---|
| `20261222-020538-build` | 1128, 14 | 50/50 | 78778/78778 (1447/1447) | 112000/112000 (143/143) | 210000/210000 (58/58) | flags 107100, lists 8666, loop 126, cursor 28, seed 56 |
| `20261222-021557-staff` | 1786, 15 | 59/59 | 84405/84405 (1547/1547) | 120000/120000 (154/154) | 225000/225000 (64/64) | flags 114750, lists 9285, loop 135, cursor 30, seed 60 |

This covers build-menu selection (two pages), placement, a refused placement, construction to completion of three
buildings, demolishing a finished building and a site, two staffing entries, and the monthly boundaries after them. On
`…-staff` the test also reported 10 alterations (the 8 above, moved menu clicks, a changed typed number). Cell flag
bytes, entity lists and the wave cursor still did not change on either side. **Not covered:** unit orders, combat,
invasion, events, trade and other windows, keys, right-click picks, pause, other scenarios, anything drawn.

**Unmapped changes seen:** `$156A8` bit 0 (game-state.md 3.9: set by each VBL) and `$156A9` bit 3 (the redraw gate in
`map.ts`). The comparator reads no remake counterpart for either.

**Not compared:** `…-tutorial-fresh` is refused (`tape`): its tape has the older row layout, with register bits above the
D2 range word in row 1, which `loadRawRngRows` rejects. The other run folders have no `run.json`, no tape, no comparable
second snapshot or no completed snapshot, and report that with exit 2. Mid-pass stops other than `$1588E` are skipped.
