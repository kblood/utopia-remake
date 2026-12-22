# Review plan: from "traced" to "verified"

Started 2026-11-28, after an Opus review of the whole repository. Findings that drive this plan:

- The engine is reimplemented end to end, but most behaviour is checked only against our own reading of the original (static traces and self-consistency tests), not against the running original.
- Original-vs-remake comparisons exist for five narrow slices only (tank route, one monthly production pass, one RAM-staged invasion, four still screens). Each used a one-off capture made outside the repository.
- Music, sound and save behaviour have never been compared with the original.
- `notes/PLAN.md` marked criteria "done" in a way that reads as stronger than the evidence.
- `tools/serve.mjs` served `/local/*` without checking the Host header (DNS rebinding).

## Streams

| id | Stream | What "done" means | Owner | Status |
|---|---|---|---|---|
| R1 | Host-header guard on the local server | Only loopback Host names are served; `test/serve.mjs` covers `/`, `/dist` and `/local` with a rebinding Host | coordinator | done 2026-11-28 |
| R2 | Evidence tiers: correct overstated status claims | `notes/EVIDENCE.md` lists each subsystem with its real tier (VERIFIED against original / STATIC TRACE / SELF-CONSISTENT / UNTESTED); `notes/PLAN.md`, `README.md` and `notes/ARCHITECTURE.md` no longer say "done" where the tier is lower | Sonnet | done 2026-11-28 (`notes/EVIDENCE.md`) |
| R3 | HYPOTHESIS audit | `tools/hypothesis_audit.py` extracts every HYPOTHESIS/hypothesis-labelled claim from `notes/`; `notes/HYPOTHESIS-AUDIT.md` classifies each as settleable by static trace, settleable only by capture, or already contradicted/settled; the statically settleable ones are settled or re-labelled | Sonnet | done 2026-11-28 (150 claims: 6 A, 44 B, 22 C, 78 N; `notes/HYPOTHESIS-AUDIT.md`) |
| R4 | Repeatable RAM-snapshot capture | `tools/copperline/` boots Utopia headless in Copperline, runs to named checkpoints, writes snapshots to a git-ignored directory in the format the existing comparators already read; one documented command re-creates a capture | Sonnet | done 2026-11-28 (`notes/formats/capture-harness.md`; tutorial route only) |
| R5 | Generic snapshot comparator | `tools/compare_snapshots.mjs` compares a capture with the remake at the same checkpoint over the full state image, object records, map and flags, and reports the FIRST divergence per region; existing comparators are not weakened | Sonnet | done 2026-11-28 (3 tutorial captures match; idle colony only) |
| R6 | Audio verification | Paula register-write stream (AUDxLC/LEN/PER/VOL, DMACON) is captured from the original for chosen tracks and compared with what `src/audio` programs; waveform capture only if Copperline offers it | Sonnet | done 2026-11-28 (`notes/formats/audio-verification.md`; first 60 s of 4 tracks + boot tune, register writes for full songs; effects: button click only) |
| R7 | Test wiring and full run | New tests are in `npm test`; `npm run build` and `npm test` pass; results reported without rounding | coordinator | done 2026-11-28: `npm run build` ok, `npm test` exit 0, 6,325 ok lines (captures absent, so optional comparators skip) |

## Results (2026-11-28)

- **Snapshot comparison:** three tutorial captures from the running original (Copperline 1.0.1) match the remake on every compared byte, including 1,034 changed bytes over 1,120 passes. The colony was idle: object records, flags, map and entity lists never changed, so construction, units, enemies and player input are NOT covered. Next capture needs real activity (a building, a moved tank, an invasion); the harness cannot script those yet.
- **Audio:** the first Paula-level comparison found five divergences. Four were fixed in `src/audio/modplayer.ts` (4-byte sample-start clear, 49.92 Hz tempo, 5-tick lead-in, note-delay reload). Open decisions: the arpeggio (the original reads an absolute address `$12`, which holds fill bytes under WHDLoad, so it plays period 0 on upper ticks; the remake plays a textbook arpeggio) and stereo separation (remake 0.5, Paula hard-pans). Browser output path, LED filter and effects beyond the button click are uncompared.
- **Hypothesis audit:** only 6 of 150 claims were settleable statically; 44 need a capture. See `notes/HYPOTHESIS-AUDIT.md`.
- **Tutorial random-number test:** the 6 failures were run-specific constants from the 2026-11-12 run, not a model bug; the test is split into run-independent checks and an optional reference-run section (16 of 16 pass on the new capture).
- **Fixed after the audit (2026-11-28):** the demolish-mode button frame is gone (static trace); the log-full blocking dialog is implemented and wired (static trace; appearance and the timer/ordering gaps are HYPOTHESIS); turret-direction names and the wrong `$144BB` comments corrected; stale notes reconciled.
- **2026-12-22:** scripted input now works in the capture harness; construction, demolition and staffing match the original on all compared bytes (`capture-harness.md`). Number entries cancel on Escape or right press (remake deviation). Audio: AudioWorklet playback, voice hand-back after effects, Paula-style resampling; normal arpeggio and 0.5 stereo separation are deliberate deviations (`audio-verification.md`).
- **Still open at that point:** captures with units, combat, an invasion, trade and tax input; the day countdown difference per build-menu session; the user has not re-listened to the music; Disk.4 save-while-pending was not separately tested. The first two were done later on 2026-12-22, below.

## Results (2026-12-22, later)

- **Day countdown:** fixed. The original counts `$14590` while it draws after a build-menu exit (about 2 frames with an item pending, 1 with none, measured on the harness machine); the remake now does the same (`MENU_EXIT_VBLS`), and the comparator replays that delay.
- **Units, combat, invasion:** staged runs (state written into the original's RAM, an input on both sides) found D1-D5; all fixed. **Trade, tax, grants, missiles, inventions, scenarios 1 and 6, window pixels:** section 10 of `formats/capture-harness.md`; it found M1-M4, all fixed in `src/`.
- **Replays after the fixes:** the runs named equal there stay equal, and `121345-launcher` and `121906-reports2` are now equal. `121345-reports` (one picture taken before the window was drawn) and `121906-trade2` (comparator types too early) still exit 1 on pictures with equal state. `101509`, `101851`, `102738`, `103751` and `121345-trade` diverge for reasons in the captures; the `20261128-*` runs were not replayed.
- **Static audits:** a routine inventory (`tools/routine_coverage.py`; citation counts, not proof of porting) and a gap check found the invention window, F5 invention name, market refusal line, trade prompt colour, intelligence paging, a high-crime message and two missing prompts; all fixed.
- **Still open:** comparator timing for typed text; overview, council, offer and log-full replay; scenarios other than 0, 1 and 6; 28 `autoplay` failures at the log-full dialog; the user has not re-listened to the music; Disk.4 save-while-pending was not separately tested.

## Decisions

- Number-entry window (digits then Return only; Escape and right mouse do nothing) matches the traced original. Not changed here. If wanted, it would be a deliberate, documented deviation behind a clear marker.
- Captures from the original are never committed. Harness output goes to a git-ignored folder and only compared scalars are printed.
- Claims are upgraded to VERIFIED only by a comparison that ran; a failed or skipped comparison is reported as such.

## Rules for every task

- No `git checkout`, `reset`, `restore`, `stash`, `clean`, commit or push by children. The coordinator commits.
- Edit only the files the stream owns. Report anything else.
- No game bytes, text, graphics or audio in the repo.
- A task is done only when its check was run and the output reported.
