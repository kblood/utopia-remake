# Whole-project review (Fable, 2026-12-22)

Read-only review of the tree at `81a0177` (the merge landed while the review ran). No tracked file was changed.

## Dansk resumé

- **Motoren er reelt genimplementeret.** Jeg sammenlignede to rutiner instruktion for instruktion med originalens disassembly (kriminalitet `$10BC8`, bølgekø `$117EE`): begge er trofaste. `tools/routine_coverage.py` finder 409 rutiner i spillet, hvoraf 351 er citeret i `src/` eller `notes/`.
- **Testene består.** De 103 kommandoer i `npm test` gav exit 0 med 6.777 `ok` og 0 `FAIL` på 311 sekunder. Fire Copperline-sammenligninger, som jeg kørte igen, var byte-ens.
- **Beviset er smalt.** Sammenligningerne dækker korte, ofte iscenesatte forløb på én emulator. Ingen har spillet remaken i timevis ved siden af originalen, og det er det vigtigste hul.
- **Spilhastigheden er sandsynligvis forkert.** I optagelserne kører originalen mest 5 billeder pr. gennemløb, mens remaken kører fast 4. Enheder og fjender bevæger sig derfor ca. 25 % hurtigere i forhold til spillets dage.
- **Det offentlige repo:** jeg fandt ingen spildata i historikken. Men der mangler en licensfil, og `package.json` kalder projektet "clean-room", hvilket det ikke er.
- **Processen:** der blev brugt uger på billed-nøjagtig statisk sporing og Disk.4-lag, før spillet kunne startes (25/11) og før optageværktøjet fandtes (28/11). Værktøjet fandt ni reelle fejl på én dag.
- **Næste skridt, i rækkefølge:** beslut spilhastighed, spil selv et par timer, tilføj licens og ret ordlyden, sæt de eksisterende sammenligninger i en fast regressionskørsel.

## What I checked, and what I did not

Checked by running or reading:

- `npx tsc --noEmit`: exit 0.
- Every command of the `npm test` chain, one by one, on the `dist/` present at the time: 103 scripts, all exit 0, 6,777 `ok` lines, 0 `FAIL`, 311 s. Two scripts (`ship-lifecycle`, `playthrough`) took 178 s of that.
- `tools/compare_snapshots.mjs` on four local captures (`121906-scen1`, `121907-scen6`, `121906-guns2`, `121906-trade2`): all exit 0, every compared byte and every recorded draw equal.
- Two ported routines against my own disassembly of the local `Disk.1`: `Sim.crimeMonthly` (`$10BC8`) and `Aliens.launchWave` (`$117EE`).
- `tools/routine_coverage.py` on the local `Disk.1`.
- Tracked files and all paths ever committed (including local `refs/t3` checkpoints) for game data.
- Structure of `game.ts`, `map.ts`, `sim.ts`, `enemies.ts`, the test files, the comparator library and the notes named in the brief.

Not checked:

- The game in a real browser. I did not play it, look at it or listen to it.
- `test/soak.mjs`, `test/autoplay.mjs`, `tools/browser-smoke.mjs` and the audio comparisons.
- The capture harness itself (I replayed existing captures; I made none). The other 63 capture runs.
- Disk.4 code paths beyond their tests passing.
- More than two routines by hand. Two faithful samples are a spot check, not a measure.
- Who holds the rights to Utopia today, and the GitHub repository settings.

## Verdict on the main question

The engine is a real reimplementation, not a wrapper or an emulator. The code transliterates the original's routines into TypeScript over a byte image of the original's state block, with 68000 arithmetic helpers (`sim-math.ts`) where truncation matters. In the two routines I traced, branch conditions, signed-byte comparisons and operand widths all match. The one difference I found is unreachable in practice (`launchWave` with alien level 0: the original wraps `subq.b` to `$FF`, the port computes `-1 << 6`).

The evidence is honest but thin. `notes/EVIDENCE.md` describes the tiers accurately, and my re-runs agree with it. Most behaviour is still "ported from static reading and tested against that same reading".

## Findings, ranked

Sizes: S = under a day, M = one to three days, L = a week or more, in agent-session terms.

### 1. Game speed likely differs from the original (fidelity, user-visible)

`DEFAULT_VBL_PER_PASS = 4` in `src/game/main-loop.ts`. The 2026-12-22 captures show the original mostly at 5:

| Capture | Original pass lengths |
|---|---|
| `121906-scen1` | 5 VBL × 1999, 6 × 1 |
| `121907-scen6` | 5 × 1298, 4 × 1, 7 × 1 |
| `104129-staged-invasion` | 5 × 2253, 6 × 134, 4 × 5 |
| `121906-guns2` | 5 × 681, 4 × 153 |
| `021557-staff` | 4 × 1042, 5 × 742 |

The day countdown runs on video frames, while units, enemies and animation step once per pass. So the remake moves units about 25 % faster per game day than the original did in these runs. The comparator hides this because it feeds the captured pass lengths to the remake. The captures are from an A1200 profile; the game was written for a 68000 machine, where passes are probably longer still.

Next step: capture pass lengths on an A500 or A600 profile in three situations (idle, busy map, combat). Then decide the target machine and either change the constant or model pass length from load. Size: S for the measurement and decision, M if a load model is wanted.

### 2. Nobody has played it against the original (verification gap)

All comparisons are short (at most 2,400 passes), many are staged by writing RAM, and every one replays the original's random draws and pass timing as input. That method cannot see:

- anything between the chosen checkpoints;
- long-horizon behaviour: a colony that survives, research across levels, shortages, a natural invasion, ships built in play, the weekly battle, the late game;
- the bytes the comparator marks as unmodelled (114,121 entity-list bytes in `guns2`, 25 of which the original changed);
- anything drawn outside the compared windows, sprites in motion and draw order;
- emulator error: one emulator, one version, one machine profile, one patched release.

The disassembly review by agents shares one blind spot: the agents that read the code also wrote the port and the tests, so a consistent misreading passes all three. The harness found nine real divergences (D1-D5, M1-M4) in code that had passed thousands of self-consistency checks, which shows how much the static tier leaves open.

Next steps:

1. The user plays one scenario for two hours in the remake and notes anything that feels wrong. Size: S, and no agent can do it.
2. One long unstaged original run with scripted input and a snapshot every game month for several years, replayed in the remake. Size: M.
3. A second emulator (WinUAE) for one existing capture recipe, to test the emulator premise. Size: M.

### 3. Public repository: no licence, and "clean-room" is inaccurate

- There is no `LICENSE` file. The public code is therefore all rights reserved, and nobody can legally reuse or contribute.
- `package.json` says "Clean-room browser recreation of Utopia, based on behavioural analysis". `notes/README.md` and `notes/ARCHITECTURE.md` say "clean-room" too. The project decompiles the program and ports routines one by one; the notes contain disassembly excerpts. That is not clean-room, and the claim is the kind that gets quoted back in a dispute.
- `README.md` line 162 still advises against full decompilation, which contradicts the stated goal at the top.
- `src/game/sim-tables.ts` holds small numeric tables "copied from the game image". They are a few hundred balance numbers, low risk, but they contradict "contains no game data".
- The code check accepts any number because the WHDLoad slave patches it. That is defensible, but worth one README sentence saying the remake does not ship or derive manual answers.

Game data: I found none. Tracked files are source, notes and one BSD licence text. All paths ever committed, including the 1,221 local `refs/t3` checkpoint refs, hold no binaries; they do hold `test-output.txt` logs, so do not push those refs.

Next step: add a licence, replace "clean-room" with an accurate description in three files, delete the stale strategy section of the README, and either read the tables from `Disk.1` at run time or reword the claim. Size: S. Whether publishing a decompilation-derived port is acceptable at all is the user's decision; I did not research the rights holder.

### 4. No continuous check; the public clone tests almost nothing

- There is no CI. `npm test` is one 100-command `&&` string in `package.json`.
- At least 77 of 110 test files read `original/` and skip when it is missing. On a clean clone the suite passes while checking very little.
- The capture comparisons, the strongest evidence in the project, are outside `npm test`. They ran by hand on one day. Nothing stops a later change from breaking a comparison that now passes.
- The captures (3.7 GB) exist only on this machine.

Next steps:

1. `npm run compare:all`: loop over `captures/runs`, compare the exit code of each with a tracked manifest of expected results (run name, expected exit, checkpoint count; no game bytes). Run it before every commit that touches `src/game`. Size: S.
2. A test runner script that reads a list, runs files in parallel and prints one summary, with a fast tier and a slow tier. Size: S.
3. A GitHub Action for build plus the asset-free tests, so the public repo shows a real status. Size: S.

### 5. The live game does not use the original's random generator

`src/game/original-rng.ts` matches the original on 100 captured draws, but the game runs on its own injected generator. The reason given is that caller D0, CIA TOD and the seed initialiser are not fully traced. A remake session therefore never reproduces an original session, and event frequencies are equal only if both generators are uniform enough, which nobody has measured.

Next step: wire the model in with a synthetic TOD clock derived from the frame counter, then compare the distribution of 10,000 draws per call-site range with the current generator. Size: M.

### 6. User experience

In rough order of value to a player:

- **Four-minute boot on every start.** PLAN lists this as an open decision. Recommendation: a remake-only skip (a key, or automatic after the first completed run), clearly marked. Size: S.
- **Saves live only in `localStorage`.** They are tied to the origin, so starting with another `PORT` hides them, and clearing browser data deletes them. There is no export or import. Add both as files. Size: S.
- **Only the unpacked WHDLoad 1.2 (0757) set is accepted.** Most owners have ADF images. This limits the audience more than any fidelity gap. Size: L, and it needs a clean, identified ADF.
- **Running needs Node and a terminal.** The page reads files locally, so a static host would let people open a URL and pick a folder. Decide this together with finding 3. Size: S.
- **The folder is picked again on every start** (except through `tools/Utopia.cmd`). A stored directory handle would remove that in Chromium. Size: S.
- **No fullscreen, no key help, page text in Danish only.** Size: S each.
- The Escape cancel in number entries is a sensible deviation and is marked as one.

### 7. Documentation outweighs the code and hides the status

- `notes/formats` is 1.07 MB, the 63 `HANDOFF-*` notes 0.54 MB, the source 1.27 MB.
- `README.md` is 36 KB with paragraphs of up to 4,600 characters. `ARCHITECTURE.md` repeats much of it. Both mix Danish and English.
- `AGENTS.md` is one 6 KB paragraph, mostly Disk.4 slot details. As standing instructions for an agent it is noise; the three workflow rules that matter are buried under it.
- `HYPOTHESIS-AUDIT.md` tracks claims by word match and line number, so any note edit breaks it.
- "VERIFIED" means "read from the disassembly" in `formats/*.md` and "compared with the running original" in `EVIDENCE.md`. The caveat exists, but two scales under one word will mislead readers.

Next step: cut the README to goal, how to run, status in ten lines and links. Move subsystem detail to the format notes. Move handoffs to `notes/archive/`. Reduce `AGENTS.md` to rules plus pointers. Rename the static label to `TRACED`. Size: M.

### 8. Test volume versus value

Tests are 2.5 MB against 1.27 MB of source. They are deterministic, readable and cite addresses, and they caught nothing false in my run. Their limits:

- They encode the port author's reading, so they protect against regressions, not against misreadings.
- Much of `map-loop.mjs` (2,209 lines) and its relatives pins frame-exact UI timing that has never been compared with the original. If a capture later contradicts it, those tests become a cost.
- Each file has its own `check()` helper and setup; there is no shared harness.
- 57 % of the run time is two scripts.

Next step: stop adding frame-timing tests for behaviour with no capture. Spend the effort on capture replays (finding 4). Extract one shared helper module. Size: S for the helper; the rest is policy.

### 9. Code structure

Good: strict TypeScript, three `any` in the whole of `src/`, clear layering of data, game, graphics and audio, typed errors instead of exceptions, remake-only behaviour labelled in 44 places.

Weak:

- `Game` (`game.ts`, 1,464 lines, 98 methods, 17 stages in one string union) mixes scene flow, the disk menu, remake save pages and Disk.4 activation. `update()` is 222 lines.
- `Sim` and `EnemySystem` are about 1,800 lines each. For a transliteration that is acceptable, since the shape follows the original.
- Raw addresses (`0x1448e`, `0x133f8`) sit beside named ones (`V.crime`). Naming them all would make review against the disassembly faster.
- Comments carry history and evidence ("since 2026-11-13", "static trace only"). That belongs in the notes.

Next step: split `Game` into a stage controller plus one module per stage family (boot, disk menu, remake pages, Disk.4). Size: M. Do it only when the next feature touches that file.

### 10. Process: where effort was wasted

- **Order of work.** Until 2026-11-25 there was no way to start the app, and the repeatable capture harness arrived on 11-28. Before that, 34 handoff notes on 11-13 alone (2,550 lines) dealt with frame-exact message-line and menu timing from static reading. One day with the harness found more real faults than that fortnight.
- **Disk.4.** Six restore layers, eleven test files and most of `AGENTS.md` serve a continuation that is experimental, unverified, and, per `PLAN.md`, untestable with the user's own `disk.4`, which holds only empty slots. This was a large investment for no player value so far.
- **Commit hygiene.** Three weeks of work sat uncommitted (11-07 to 11-27), then landed as one commit. Recent commits touch 30 to 70 files each. The rule "no git commands, the tree holds uncommitted work" was a symptom of that.
- **Review rounds produce notes about notes.** Evidence tiers, a hypothesis audit, a review plan and a plan each restate status. The honest tone is valuable; the fourfold bookkeeping is not.

What worked and should be kept: file ownership per task, the rule that a claim is upgraded only by a comparison that ran, typed skip messages, and the comparator's "active bytes" count, which stops static bytes from inflating a match.

Next step for future rounds: no static-trace polish of timing without a capture recipe first; commit per stream; one status file. Size: policy only.

### 11. Small items

- `launchWave` level-0 edge (see Verdict): mask the level byte before the shift. Size: S.
- `grep.exe.stackdump` and `test-output.txt` are untracked in the root; add them to `.gitignore`. Size: S.
- `tools/__pycache__` exists locally and is ignored; fine.

## Suggested order for the next round

1. Finding 1 (measure and decide speed).
2. Finding 2, step 1 (the user plays).
3. Finding 3 (licence and wording).
4. Finding 4, step 1 (comparison regression run).
5. Finding 6 (boot skip, save export).
6. Finding 2, step 2 (long unstaged run), then findings 5 and 7.

Park Disk.4 until an original save with content exists.
