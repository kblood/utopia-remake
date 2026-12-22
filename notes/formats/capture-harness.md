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

   A scenario (disk-menu icon 2): `--from scenario --scenario 0..9`. Icon 2, click through the disk prompt, wait for
   `$938D` = 3, click the row (reaches `$88F0`), check `$135C2` against the requested index, click EXIT; the first `$157BC` is
   pass 0. Run for indices 1 and 6 only.

### Control protocol (observed with 1.0.1)

Newline-delimited JSON-RPC 2.0 over the loopback port. Used: `hello`, `status`, `run_until {seconds}`, `step`,
`break.add {kind:"pc", addr}` -> `{id}`, `break.remove`, `mem.read {addr,len}` -> `{data: hex}`, `mem.write {addr,data: hex}` (staging, section 9), `regs.get` ->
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
| `play:N[,EVERY[,ANSWER[,PICTURES]]]` | run N passes and close the dialogs of the daily work (announcement, invention, log full; offers with ANSWER `refuse`, `accept` or `alternate`); a snapshot `pNNNNNN` every EVERY passes, a native picture of the first PICTURES dialogs of each text. Ends at the colony's game over and skips the remaining steps. The tapes are also written during the run, so a long run can be compared while it goes on |
| `seconds:T`, `after:T` | emulated time (stops mid-pass; the file records `atPassTop: false`) |
| `pc:ADDR[#N]` | N-th arrival at a hexadecimal address (`--pc-limit` emulated seconds each) |
| `move:X,Y`, `click[:X,Y]`, `rclick[:X,Y]` | game pointer servo / left / right click (press, run, release, run) |
| `press:left\|right`, `release:left\|right` | change a button without running; use around `pass:+1` to click on the map |
| `cell:VX,VY` | servo the pointer to where `$5CDA` picks view cell (VX,VY) |
| `over:tank\|ship,SLOT` | servo the pointer over that unit's cell (the next cell for a moving unit, then wait for it) |
| `window:KIND` | fail unless that window is open (needs `--tape`): `tank`, `ship`, `staff`, `f1`..`f6`, `trade`, `market`, `intel`, `overview`, `council`, `announce`, `invention`, `offer`, `logfull`, or `building` for any other window that froze the game |
| `poke:ADDR=HEX@REASON`, `tank:`, `ship:`, `pin:`, `gun:`, `launcher:`, `building:TILE,TYPE,X,Y`, `spawn:`, `wave:`, `invention:` | **staged RAM writes**, section 9 |
| `type:TEXT`, `key:CODE` | keyboard; `\n` in TEXT is Return |
| `screenshot:NAME`, `native:NAME` | PNG in `screens/`; with `--tape` and a window open, `native:` first runs 0.6 s (the window is drawn into the hidden bitplanes) and adds a `picture` row, which the comparator compares |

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
  | `screen-open`, `screen`, `entry`, `screen-exit` | staffing `$BAAE`, `$BC14`, `$BD40`, `$BC5A`; tank orders `$C5BE`, `$C6F4`, `$C876`, `$C880`/`$C8DC`; ship orders `$DAB4`, `$DCE4`, -, `$DDB2` | `kind`; button state; `pool`, `value` = the level or tank count stored |
  | `day` | `$5654` (the date check `$564A` found the day bit) | the date steps in this pass |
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

**Not run or not working:** `audio=True`;
`--chip` / `--fast`; the TOD-gate and raster observers (no invasion occurred, so they recorded nothing and are
unverified); the production comparator; any other machine, release or Copperline version.

### Scripted input runs (2026-12-22, same machine and route)

Both runs select buildings in the build menu and place them on the map. Common start (`P` = press and release around pass
tops): open the menu at (280,71), pick an item, exit at (280,147), `cell:` + `P`.

| run | scripted | seen in the original (screenshots / records) |
|---|---|---|
| `…-build` | solar panel (cell 49,37), a refused second click on it, right click, tank yard (50,35), store (51,38); dates to 05/09/2090; demolish button (280,90), demolish the finished solar panel | refusal line; all three records reach `+3 = $FF`; used objects 23 -> 22 |
| `…-staff` | the same placements, demolishing the store site before it is built; 20/08: staffing button (272,120), row 4 (tank yard) `type:10\n`, row 9 (security) `type:5\n`, exit; dates to 02/10/2090; demolish the solar panel | both numbers in the window; 01/10 ore-shortage message for the tank yard; used objects 23 -> 22 -> 21 |

Each took about 315 s wall. No tank or ship appeared (the tutorial has no ore supply, [building.md](building.md) tank yard
trace) and no invasion: the tutorial's `$156AA` = `$84` has bit 2 (waves blocked)
and bit 7 (tutorial, daily events skipped) set ([sim-port.md](sim-port.md)). Unit orders, combat and an invasion need staged state: section 9.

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
- **A breakpoint can stop twice for one arrival.** When a VBL interrupt is taken at the breakpoint, its `rte` returns to the
  same PC and stops again (seen at `$1269A`, same A5 record, about 5850 colour clocks apart). The TOD-gate observer drops
  the repeat by its `record`. Since 2026-12-22 `boot.py` drops it for every address when the PC and all registers are unchanged
  within 8000 colour clocks (`repeatedStops` in `run.json`); the PC alone is not enough, because the raster read of each wave entry
  and the clock read of each enemy are as close together.
- **`run_until` can stand still.** A target less than one emulator step ahead never moves the machine; `boot.py` looped there
  (an idle run of scenario 1 hung twice at the same dialog) and now takes it as reached.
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
then advanced with ordinary `scene.update()` calls. It needs a pass-top seed with an empty effect list, select mode, no
pause and no dialog freeze, and a tape (`--tape`). Occupied tank, ship and enemy lists are decoded with the Disk.4 list decoders
and adopted through `MapScene.fromPrepared`; the seed read-back is printed and must be equal. `UTOPIA_DIST=<folder>` selects
another build than `dist/`. Taken from the capture, so **not evidence** when they agree: the seed,
each pass's video-frame count (`run.json` pass tops), the pointer and buttons, typed text, and each draw's caller D0 and
TOD byte (the result is recomputed by `original-rng.ts` and checked against the recorded seed and result; the pass,
calling method and range must match too). The one mid-pass stop used is `pc:1588E`, compared at the end of that pass.
`--each` re-seeds at every snapshot that can seed, so an early divergence does not carry into later intervals.

**Input replay** (needs `input-tape.jsonl`; without it a snapshot after a harness input step is skipped). Each pass's poll
is fed to `MapScene.update()`, so the remake decides itself what a click does. A pass that opened the build menu ends at
its poll frame and the recorded menu events follow, one update each. A pass that opened the staffing or an order window builds the
remake's own screen (`createScreen` / `createOrderScreen`) and gives it the recorded events and typed text; `game.ts` is not run.
Stops with a problem line when the remake opens or closes a menu or window differently, or the original stored a number
other than the one typed. The strings posted per pass are compared. Replayed windows: staffing, tank and ship orders,
F1..F6, trade and the market opened from it, intelligence with its pages, other building windows, the announcement and
invention dialogs, the overview, the council room with its reports, the Earth offers and the log-full dialog (section 11), several
dialogs in one pass included. `game.ts` itself is still not run. `--pictures DIR` writes the remake's frame for each `picture` row
(keep DIR outside the repository).

**Game over.** When the last pass raises the announcement at `$E770` and no pass top follows, that pass is replayed too and the
announcement number compared.

**Pixels.** Each `picture` row is compared with the remake's 320 x 200 frame at the same event. Left out: a box of 16 pixels
around the pointer. The log panel (x 8..311, y 171..194) is counted apart and does not decide the result: whether it still
shows the picture or the cleared fill is not in a snapshot. Any other differing pixel is a divergence. Idle frames in a window
are run from the capture's frame numbers.

**Freeze slack.** The original draws the closing menu or window for a while after `$B676` thaws the countdown, so it
counts some VBLs before the next pass top: 2 after a build-menu exit with an item pending, 1 with none
(map-rendering.md, "Build-menu exit"). After a build-menu session the comparator runs the remake's own `MENU_EXIT_VBLS`
delay and prints the remake and original numbers, so a wrong delay shows in `$14590`. For window sessions, and for the VBLs
from the poll to the freeze, it still takes the number from the `freeze` / `thaw` frames and calls `sim.countFrame`: a
measured pacing input, not remake behaviour.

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

**Day pacing.** The remake takes all VBLs of a pass before its pass body and date check; the original's date check comes late in
the pass, and under drawing load a VBL can fall between it and the next pass top. A countdown that ends in that VBL steps the
date one pass later (OBSERVED: 24 of the day ends of `20261222-102403-staged-combat`; none in the idle colony). The tape's
`day` rows say in which pass the original stepped the date; when the replay's countdown ends in a pass without such a row, that
pass is completed before the VBL. This is measured pacing input: the live remake does not model it. Tapes without `day` rows
(before 2026-12-22 10:24) are replayed the old way and show it as a one-pass date difference, after which the draws diverge.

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
bytes, entity lists and the wave cursor still did not change on either side. **Not covered by these two runs:** unit orders, combat,
invasion (section 9), trade, other windows and scenarios, window pixels (section 10), keys, right-click picks, pause.

**Unmapped changes seen:** `$156A8` bit 0 (game-state.md 3.9: set by each VBL) and `$156A9` bit 3 (the redraw gate in
`map.ts`). The comparator reads no remake counterpart for either.

**Not compared:** `…-tutorial-fresh` is refused (`tape`): its tape has the older row layout, with register bits above the
D2 range word in row 1, which `loadRawRngRows` rejects. The other run folders have no `run.json`, no tape, no comparable
second snapshot or no completed snapshot, and report that with exit 2. Mid-pass stops other than `$1588E` are skipped.

## 9. Staged runs: unit orders, combat, invasion (2026-12-22)

Ordinary play in the tutorial reaches none of these, so `tools/copperline/staging.py` writes the state into the running
original's RAM. Writes are allowed only at a pass top, are read back, and are logged with address, bytes before and after and a
reason in `run.json` (`stagingWrites`); the comparator prints them as `STAGED before the seed`. **A staged value is an input on
both sides, never evidence.** Stage before the seed snapshot: an interval with a staging write inside it is skipped.

| step | writes |
|---|---|
| `tank:X,Y[,TYPE]` | record as `$37CA` makes it (type 9 or 10, per-type bytes from the running `$4B76`), cell marks, `$1429C`, `$14254` |
| `ship:TYPE,X,Y[,FUEL]` | landed ship as `$387E` (types 11..16), cell marks, `$1429E`, type count, fuel `+$E` |
| `pin:N,X,Y` | marker pin at `$14540`, mask `$144B0` |
| `gun:A\|B,X,Y` | finished object record (tile `$1F` / `$0F`), `$142C2`, the type row's active and total counts, map word |
| `launcher:S\|L,X,Y` | finished missile launcher (tile `$30` / `$31`), as `gun:` |
| `invention:BIT` | bit in the queue `$14476`, `$144C7` = 0; the original's own daily event raises the dialog. Not in the tutorial, whose `$156AA` bit 7 skips the daily events |
| `spawn:X,Y,LEVEL,ENTRY,COUNT` | spawn cells and queue of the current group; the original's own `$1187C` then creates the enemies |
| `wave:LEVEL` | `$156AA` (tutorial and wave block off, attack announced), `$141B2` = 0, `$13467`; the original's event 9 launches the wave |

**Results** against a private build of commit `1b3b83f` ("HEAD"), and against the same build with the prototype fixes listed
below ("fixed"; not in `src/`). Scenario 0, one machine. "Equal" = every compared byte at every checkpoint, same messages.

| run (`captures/runs/20261222-…`) | staged | passes, snapshots | draws | HEAD | fixed |
|---|---|---|---|---|---|
| `100444-staged-tank-orders` | 4 tanks, 4 pins, enemy city known; 5 order windows (single, near-tank and near-pin counts, stop, front) | 990, 15 | 21/21 | equal | equal |
| `100735-staged-ship-orders` | 6 ships, 4 pins; hover, go-hover, land, go-land, refused pad, fuel run-out and crash, no fuel, front | 1670, 23 | 29/29 | D2, D3 | equal |
| `101242-staged-two-landings` | 2 ships ordered to land a few passes apart | 183, 6 | none | D3 | equal |
| `102403-staged-combat` | 4 tanks, 3 ships, 10 queued enemies (types 22, 23, 25, 26) | 1541, 14 | 126/126 | D1, then 36/126 | equal |
| `102920-staged-guns` | 2 guns A, 1 gun B, 1 tank, 8 queued enemies (types 23, 25, and two wave entries rewritten to types 24 and 27) | 797, 22 | 207/207 | D1, D4, D5 | D4 (24, 27), D5. The capture ends at pass 800: from pass 841 no pass top came for 30 emulated s (pc $50BC): game over, see below |
| `104129-staged-invasion` | 3 tanks, 2 ships, `wave:5`; the original's event 9 launched its own waves from pass 177 on (4 entries queued) and `$1187C` spawned them | 2397, 25 | 2281/2281, also all 1448 TOD-gate and 4 raster reads | D1, D4 | equal |

Divergences (original first):

- **D1, own tank killed by an explosion (gameplay).** Combat run (`101851-staged-combat-dense`, a snapshot per pass), pass 58,
  `$40F68` = map word of cell 49,36: `$60`, remake `$20`. `$4692` -> `$4732` -> `$1237C`: the visible blast clobbers A6, so the
  `bclr #6,(a6)` at `$46B8` misses the map and the cell keeps its occupied bit, as already ported for enemies and ships.
  `enemies.ts` `destroyTank()` ignores the result of `explode()`. The stuck bit then redirects a walker (pass 78) and the runs part.
- **D2, go-hover arrival.** `$3A764` ship +6/+7: `$00 00`, remake `$FE 01`. `$42FE`-`$4308` branches to `$42EA`, which also clears
  +3, +4 and +6/+7; `shipStep()` case 3 only sets mode 1. No later effect was seen.
- **D3, overlapping landings (gameplay).** `$41DA` stores the cell pointers of every landing attempt in the one global pair
  `$1424C`/`$14250`; the touchdown `$43BC` uses whatever is there. With two landings under way the first ship down marks the
  other ship's cell: `$40DD0` = map word of cell 49,34: `$20A1`, remake `$40A1`; `$40F6C` = cell 51,36: `$409E`, remake `$209E`; flags
  `$3E163`, `$3E231` and the ship's `+$14` follow. `land()` derives the ship's own cell.
- **D4, scratch cell `$142BA`/`$142BC`.** The original also stores it for bombers (`$11CE2`), kamikazes (`$11A46`) and crushers
  (`$122A2`); the remake only in `attack()`. No reader of the stale value was found or looked for.
- **D5, `$142A0` draw-list count.** Guns run pass 40: 4, remake 3. `$333A` lists a unit when it is stepped, so one killed later in
  the same pass still has an entry; `objects.ts` `preparePassGate()` counts after the pass. What the original draws for the cleared
  record was not examined.

The prototype fixes cover D1, D2, D3 and D4 for bombers only.

**Status 2026-12-22, later the same day.** D1 to D5 are fixed in `src/` (D5: map-rendering.md 7.2; the cleared record paints
nothing). Replays of the current tree: the six runs of the table and the hover-hop, build
and staff runs are equal at every checkpoint. `102738-staged-invasion` and `103751-staged-invasion-short` are equal in every compared
byte and draw, but their TOD tape has one row more in pass 858 than the recapture `104129` made with the final harness, so the read
comparison slips from there. `101851-staged-combat-dense` parts at pass 170: the original's day step is late under the load of a
snapshot per pass; that lateness depends on the machine and is deliberately not modelled.

**Limits.** One machine; these runs hold one scenario and no missiles (section 10 adds both), no crusher or type 27 from a natural wave.
HYPOTHESIS: that a natural colony reaches the same states as the staged ones; the staged records follow the
static creation traces.

**The guns run after pass 840 (OBSERVED).** Not a harness fault: the colony is devastated on 18/08/2090. The date check of pass 840
steps the day, `$B086` -> `$B0B0` -> `$E770` shows the GAME OVER dialog, and its input wait (`$58F8` / `$50B2`, pc `$50BC`) leads by
`jmp $157AE` to the disk menu, so no further pass top can come. `20261222-121906-guns2` repeats the run to that dialog: 838 passes,
22 snapshots, 211/211 draws equal, and the remake raises the same announcement (1) in the same pass.

## 10. Missiles, scenarios, trade and window pixels (2026-12-22)

Private build of the working tree of that day. "Equal" as in section 9. One run each, one machine.

| run (`captures/runs/20261222-...`) | content | draws | result |
|---|---|---|---|
| `121345-launcher` | tutorial; staged launchers of both sizes, a launch from each window's button | 58/58 | M1 only |
| `121906-scen1` | scenario 1, no input, 2000 passes, 12 snapshots | 102/102 | equal |
| `121907-scen6` | scenario 6, tax 20 typed in the trade window, 1300 passes, 9 snapshots | 81/81 | equal. At pass 1529 the original raised a colonist offer, which the run does not answer; the offer was not compared |
| `121906-trade2` | tutorial; tax, retain level and both grants typed, one sale and one purchase of weapons, 708 passes, 4 snapshots | 12/12 | state equal; pixels M4 |
| `121345-reports`, `121906-reports2` | tutorial; F1..F6, intelligence (grant 900 typed), staffing | none | M2, M3 |
| `122141-buildings` | command centre window | none | equal |
| `121929-inv0`, `121929-inv12` | scenario 1, staged invention bits 0 and 12, dialog closed | 10/10, 3/3 | equal |

Window pixels equal outside the log panel and the pointer box: F1..F6, staffing, trade (before and after the entries), market
(before, with an item selected, after the result has gone), both launchers, command centre, invention (two texts).
The pictures were taken with one state each; other contents of the same windows are not covered.

Divergences (original first):

- **M1, launched missile record.** `$3A76F`/`$3A770` ship `+$11`/`+$12`: `$FF $FF`, remake `$00 $02`. `$381E` (called at `$49E8`) sets
  both; `enemies.ts` `launchMissile()` starts with `next: 0, turn: 2`. Gone when the missile is; no later effect seen.
- **M2, intelligence grant in the tutorial (gameplay).** `$144CA`: 0, remake 1. `$AD70` changes nothing while `$156AA` bit 2 is set;
  `screens/intel.ts` `fundIntelligence()` has no such gate (`sim-aliens.ts` `updateIntelLevel()` has).
- **M3, intelligence window drawing.** 514 pixels in x 89..311, y 30..78 without reports: `$E3A2` draws the buttons, then `$E3A8` the picture
  window `$F100` over them; the remake draws the buttons last. After a page change (`reports`) 837 pixels differ, x 89..311, y 20..78;
  the extra ones were not traced.
- **M4, market result hold.** During the 76 VBL hold the original still shows the old stock, supply and money (386 pixels after the
  sale, 372 after the purchase); it redraws them at `$D182` when the hold is over. `screens/trade.ts` `MarketScreen` shows the new
  values at once. Equal again after the hold.

**Status 2026-12-22, later the same day.** M1 to M4 are fixed in `src/` after checking each against the disassembly. On the
fixed tree `121345-launcher` and `121906-reports2` are equal (pictures included), and the runs named equal above stay equal.
Two runs still exited 1 with equal state:

- `121906-trade2`: `market-sold` (386 pixels) and `market-bought` (372). Cause in the comparator, not the engine:
  `groupInput()` replayed typed text at the `typed` row's frame, but the original stores it 5 to 15 frames later (the `entry`
  row), so the remake's 76-VBL hold was over when the picture was compared.
- `121345-reports`: the picture `intel` was taken 10 frames after the window call and still shows the map.

`groupInput()` now replays typed text at the `entry` row's frame. After that change `121906-trade2` exits 0 with its pictures
equal (log panel and pointer box not counted), and `021557-staff` and `121907-scen6` still exit 0.

Log panel (OBSERVED): in the tutorial it shows the picture at pass 0, part of it is still there at pass 1 (661 pixels changed), and
it is the cleared fill from pass 2 on. The replayed scene starts with the picture, hence the 2394 uncounted pixels. The
live remake was not checked for this.

`121345-trade` is kept as a harness lesson: 50 typed for an item without demand opens no number entry in the original, and
the replay stops there.

## 11. Whole games without play, and the remaining windows (2026-12-22)

"Equal" = exit 0: every compared byte at every checkpoint, every draw (pass, caller, range, seed, result), every clock and raster read,
every message string and pass, and every compared pixel of the pictures. `scenario N` is row 0..9 of the original's list (`--scenario N`).

**Idle games** (`--from scenario --scenario N play:130000,1000,alternate`): no input except closing dialogs, offers refused and accepted
in turn. In all ten scenarios the ORIGINAL colony falls (announcement 1), and the remake falls in the same pass.

| scenario | passes to the fall | game date | draws | result |
|---|---|---|---|---|
| 0 | 19033 | 02/08/2093 | 1517 | equal |
| 1 | 16303 | 22/02/2093 | 1013 | equal, in two parts (0..12000, then from the saved state at 12000) |
| 2 | 27861 | 10/02/2095 | 1570 | equal |
| 3 | 11214 | 08/05/2092 | 673 | equal |
| 4 | 14492 | 02/09/2092 | 3898 | equal |
| 5 | 10067 | 02/03/2092 | 896 | equal |
| 6 | 14114 | 02/11/2092 | 743 | equal after fix K |
| 7 | 16232 | 02/03/2093 | 895 | equal after fixes A and S |
| 8 | 10569 | 02/04/2092 | 3359 | equal |
| 9 | 8541 | 01/12/2091 | 825 | equal |

Scenario 7 was also compared every fourth pass through an invasion (40 checkpoints): equal.

**Player-built colonies** (ten buildings, staffing entries, then `play:`): scenario 2 with offers accepted, 13711 passes to the fall, equal;
scenario 7: 13320 passes, 1010 draws, equal (it had not fallen by then).

**Windows**

| window | content compared | result |
|---|---|---|
| overview | all layers, map click, preview click with a pin, corner, reopening; early and late colony | equal after fix L; the pin dots can be in the other blink phase |
| council | room and six reports; early and late colony; refusal without a command centre | equal |
| Earth offer | colonists (idle runs), scientists and tanks (staged chances), accepted and refused | equal after fixes O and M |
| log full | natural, in the idle games | equal |
| invention | all 18 texts and pictures (staged) | equal |
| F1..F6, trade, market, staffing | late colony (scenarios 2 and 9) | equal |
| intelligence | staged reports of several ages, pages | equal |
| building windows | storage, fuel tanks, hospital, sports complex, ship yard, teleporter; refusals | equal |

Faults found in the remake and fixed (each checked against the disassembly):

- **K, kamikaze after a drift** (gameplay): the bomb hit a building the original spares (enemies.md).
- **A, attack call of a unit that has just left the map**: the clock byte was not read. It moves only the replayed clock stream.
- **S, `$142BA/$142BC`** not stored for arson, mine collapse and meteor. No visible effect known.
- **O, offer window**: two invented text boxes that answered on the press; now buttons 8 and 9 on release (screens-misc.md).
- **M, scientist requisition**: strings `$E5`/`$E6` were also posted to the message line; `$111CC` only patches the numbers into them.
- **L, overview legend**: `$F560` wipes both legend panels first; the port wrote over the picture.
- **P, side preview**: `$6ACE` restores x 256..319 from row 7; the port restored too small an area, so the roof and left edge of a
  2 x 2 building's preview stayed on the panel after build mode. The port still leaves out row 7 (its own text is there).

Artefacts, not faults: a picture taken before the window is swapped in (add `after:1`); the repeated breakpoint stop and the standing
`run_until` (section 7); the first turn direction of a new gun, a raster read that older captures do not hold (`tape-turn.jsonl` now does);
the build menu's leftover item `$142AA`, now seeded; a press in the first pass after a seed with units on the map (leave a few passes).

**Not covered:** scientist and tank offers and the inventions other than by staging; own ships and tanks against a
natural wave; a colony that survives; other seeds or timings (one per scenario); `game.ts` (order of dialogs after a pass; its disk menu is in section 12) and sound.

## 12. The disk menu, game over, save and load, and the last building windows (2026-12-22)

New in the tools:

- `snapshot.py --tape` also writes `menu-tape.jsonl`: every button change, typed text and picture in the disk menu, and every print and
  erase of its prompt lines (`$8462`, `$84F4`) and result lines (`$83A2`, `$7F0C`), with video frame, pointer and list mode (`$938D`).
- After a game over dialog the pointer, button, key, `after:` and picture steps go on, and `pass:+1` after a click waits for the new game.
- `--save-disk`: the original gets an expanded `disk.4` in a folder of the run (with the compressed file WHDLoad stops at the first use).
  WHDLoad runs with `NoWriteCache`, so each write switches to the OS and the screen is black for some seconds: `after:25` after a save.
  **The file is written only with `--fresh-boot` (about 8 minutes).** In a machine restored from the cached state the save works and can be
  loaded again in that run, but it does not reach the file.
- `node tools/compare_disk_menu.mjs RUN [--from-map | --game-over] [--entry LABEL [--load SLOT] [--ended FILE]]` replays the clicks in the
  real `Game`, frame by frame, and compares the pictures and the order of the printed strings. `--entry` also compares the state the remake
  itself has built at EXIT with a snapshot at the original's first pass top; `compare_snapshots.mjs` cannot see that, because it seeds from
  the snapshot. Left out of `--entry`: the graphics addresses at `$13034` and the header pointer `$1453A` (written before every read).

| compared | result |
|---|---|
| disk menu: landing, pressed icon, music list and pick, music and effects on/off, no game to save, EXIT refused, scenario list, picks, right click | equal after fixes W, E |
| scenario pick + EXIT, from the boot menu and from the map's disk icon (no apparition): start state and the passes after it | equal after fix T |
| disk icon in the map, music list, EXIT back | equal |
| game over: the menu behind the dialog, EXIT and SAVE refused (SAVE closes an open list), list, pick, restart as scenario 3 and as the tutorial | equal after fix C |
| announcements 0, 2 and 3 (staged causes) | equal |
| save list, name prompt, typed name, save, load list, empty slot, load, format | flow and strings read from the original; the remake has its own pages here (below) |
| a game saved by the original, loaded from that `disk.4` by the remake: state at the first pass | equal |
| the original after its own load, 80 passes | equal |
| building windows: both launchers, ship yard states, teleporter (no pins, eight pins, several picks), power refusals, command centres on/off, and the click-only names of laboratory, radars, living quarters, generators, armament lab, chemical plant, moss converter, power station, mines, hydroponics, HQ, store, tank yard, workshop, launch pad, life support, construction site | equal after fix D |

Faults found in the remake and fixed (each checked against the disassembly):

- **W, scenario icon:** the remake asked for the scenario disk (`$13B`) and waited for a second click. That is Disk.1's code, but the slave
  overwrites the call at `$8632` (also `$8314`, `$857E`, `$85FE`) with its own check, which asks nothing. The list opens on the release.
- **E, erased strips of the disk menu:** the pattern is the MAIN picture's, sampled once at start-up (`$4F92`), not the disk picture's; the ten
  list rows are erased when the menu opens (`$82B8`); a 37-byte print leaves the menu's 38-byte prompt erase in place.
- **T, F3 tax copy `$144FC`:** the reset `$866E` does not touch it. The image holds 10, the remake showed 0 until the first month ended.
- **C, wave cursor `$12A94`:** only the spawner writes it (`$1190E`), so it carries over into the next game or load of a session (as `$144FC`
  does into the next new game). The remake started every game at `$80`.
- **D, teleporter:** a pick erases x 64..207 (`$CC7C`), and the number reaches x 209, so the end of an earlier number stays.
- A Disk.4 continuation now runs its first pass right after EXIT, as every other entry does (one frame after the release in the original).

By design not the original's: the save and load pages (slots of the browser), the format icon (a remark instead of the `$130` prompt), and the
right click on the name prompt. Under the slave (`$8966`) the RIGHT button accepts the default name; in the remake the left one does and the
right one cancels.

Artefacts, not faults: storage windows on staged records with tile 2 or 3 differ (natural records hold tile 1); a script that continues at the
name prompt with a left click never leaves it.

**Not covered:** an own colony saved late, with units, by the original; saves of the remake's own pages (no counterpart); timing of the load
prompts; sound.
