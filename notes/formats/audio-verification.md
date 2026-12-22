# Audio verification: remake against the original (Paula writes and per-channel sound)

**Newest results: "Third pass, 2026-12-22" at the end.** It covers the full songs with sound, all effects, effects over music and the
browser output, and replaces the matching entries under "Limits" and "Still open" below.

First comparison of the remake's music and button click with the running original. Evidence labels as in the other notes. Everything
here holds for one environment: Copperline 1.0.1, the harness of `capture-harness.md` (the player's WHDLoad 1.2 files, Kickstart
40.68 A1200). Captures stay in the git-ignored `captures/` folder.

## What Copperline 1.0.1 offers for audio (VERIFIED by use unless noted)

- Control protocol (newline JSON-RPC, auth `hello {token}`): `events.subscribe {events:["mmio"], mmio:[{addr,len}]}` sends one
  `event.mmio` per CPU access with address, size, value, PC and position (colour clock, frame, line, horizontal position,
  seconds), plus drop counters. Limits reported by the server: 4096 MMIO events, 256 pending notifications; running in slices
  of 1 emulated second lost nothing. **This is what the register comparison uses.**
- WAV output: `--audio-wav PATH` (mixed stereo, 32-bit float) and `--audio-stems DIR --audio-stems-mode channel`
  (`paula-0.wav` .. `paula-3.wav`, 44100 Hz stereo float32, also with `--noaudio`). Stems are used for the sound comparison.
  `--audio-wav` was not tried.
- Also present, not used: `--waveform` VCD capture (signals include `audio`, `regs`), `break.add` with watch classes
  `aud0..aud3` / register watch / MMIO, `custom.read` and `custom.writer` (write-only registers read back as last written),
  `--audio-filter`, `--audio-stereo-separation` (default 100 %). `mem.read` of custom register addresses returns `$FF`, so
  polling Paula through memory reads is not possible.
- Emulation ran at roughly 0.5 to 0.7 times real time on this machine.

## Method

```
npm run build
python tools/audio/capture.py --wav            # boot tune, list tracks 0..3, click; 60 emulated s per tune
UTOPIA_AUDIO_CAPTURE_DIR=captures/audio/streams node test/audio-register-compare.mjs
python tools/audio/capture.py --targets 0 --full --out captures/audio/streams-full    # one whole song; same for 1, 2, 3
UTOPIA_AUDIO_CAPTURE_DIR=captures/audio/streams-full node test/audio-register-compare.mjs
```

`capture.py` takes the options of `tools/copperline/boot.py` (kickstart, support folder, captures folder). `--full` records each
tune past its first wrap (the four full runs were started side by side, one process per track). Without
`UTOPIA_AUDIO_CAPTURE_DIR` the test prints a skip line and exits 0; a missing capture folder or game file is an error. It is not
part of `npm test`. WAV stems take about 1.4 MB per emulated second.

- Capture: every CPU write to DMACON, ADKCON, AUD0..AUD3 and CIA-A PRA, plus the module as it sits in chip RAM. A list track is
  started the way a player does it (disk menu, music icon, row click); the recording starts before the loader `$110A` runs.
- Original side of one tick: all audio writes of one video frame. Per channel: trigger (DMA off to on, with the pointer and
  length latched there), AUDxPER, AUDxVOL, and the reload pointer/length; globally the LED filter bit. Pointers are compared as
  offsets inside the module.
- Remake side: `ModPlayer` advanced tick by tick in Node (run twice, results must be identical). Its Paula values are read from
  the player object's internal channel state; the trigger is observed by wrapping its `trigger` method. A change of those
  internals stops the test with a message.
  Periods are compared as the 16-bit register word.
- The two streams are aligned on the first tick that starts a note.
- Sound: each Paula channel's stem against the same channel rendered by `ModPlayer` (mono, no filter, the measured tick rate), in
  100 ms windows with a small lag search; normalised correlation and level ratio. Informative only, no pass threshold.

## Results

Run of 2026-11-28. First set: boot tune and list tracks 0..3 for 60 emulated s each (with stems), plus the button click. No
capture dropped an event. Comparator result on this set **before the fixes**: exit 1, 8 checks differ, from divergences 1 and 2
below. The tables and the divergence texts below describe that first run; **divergences 2, 3, 4 and 5 are fixed since, see
"After the fixes". Divergence 1 (arpeggio) is left as it was, a deliberate deviation (see "Second pass").**

### After the fixes (2026-11-28)

`modplayer.ts` was changed for divergences 2 to 5 (and nothing else: the arpeggio and the stereo separation are untouched).
The same captures, run again (`UTOPIA_AUDIO_CAPTURE_DIR=captures/audio/streams` and `.../streams-full`, `npm run build` first):

| Divergence | Fix | Result in the rerun |
|---|---|---|
| 2 sample starts | 4 bytes cleared (`SAMPLE_CLEAR_BYTES`) | "module in RAM" and "sample data as played": equal for all five tunes, no differing byte left |
| 3 tempo | `TICK_RATE` = 3,546,895 / (313 * 227) = 49.9204 Hz; the player's tick length is `1 / TICK_RATE` | now a check (within 0.01 % of the measured rate): ok on all streams (0.000 to 0.002 % off) |
| 4 lead-in | the tick counter starts at 0 (`LEAD_IN_TICKS` = 5) | now a check: first note on tick 5 on both sides, ok on all streams |
| 5 note delay | `EDx` with an instrument loads the reload pointer/length at once; playing buffer and reload registers are kept apart | the track 3 reload line is gone (full songs: 0 differing reload ticks) |

Rerun result: **60 s set: exit 1, 3 checks differ; full songs: exit 1, 7 checks differ. Every one of them is a period line
caused by divergence 1** (60 s set: boot channel 1, track 0 channel 3, track 3 channel 1; full songs: track 0 channels 1 and 3,
track 2 channels 1 and 3, track 3 channels 1, 2 and 3), with the original value 0 on every differing tick and the remake's
textbook arpeggio period on the remake side. Triggers, volume, reload pointers and lengths, the LED bit, tick rate and lead-in
match; 125 checks ok in the 60 s run. The sound comparison is not materially different: median correlation per channel 0.968 to
0.999 as before (lowest: track 2 channel 3), level ratio original/remake 1.233 to 1.266.

Not verified by the rerun: the delayed-note fix is checked on the register stream (loop pointer/length) and by a synthetic
test (`test/music.mjs`, ED3 case); its sound was not compared with Copperline's stems because the one occurrence lies outside
the 60 s the stems cover.

### Matches (VERIFIED by the comparison, first 60 s of each tune)

| Item | boot | track 0 | track 1 | track 2 | track 3 |
|---|---|---|---|---|---|
| Compared ticks | 2990 | 2944 | 2961 | 2946 | 2946 |
| Note triggers (start pointer, length): differing | 0 of 557 | 0 of 135 | 0 of 182 | 0 of 664 | 0 of 550 |
| Volume, reload pointer, reload length: differing | 0 | 0 | 0 | 0 | 0 |
| Period: differing ticks | 20 (ch 1) | 30 (ch 3) | 0 | 0 | 20 (ch 1) |
| LED filter bit: differing (original never engaged it) | 0 | 0 | 0 | 0 | 0 |

(The trigger counts are the sum over the four channels of ticks on which either side started or stopped a channel.)

- The module in RAM equals the unpacked sectors of the expected track for all five tunes (apart from the cleared sample
  starts); the boot tune is track 3's data. The flags words read back (`$103`, `$203`, `$102`, `$103`) match `TRACKS`.
- One player tick per video frame, no gaps; no byte writes, no AUDxDAT writes, no ADKCON modulation.
- The boot-stage player and the game-proper player give the same differences on the same module (tick 175, 20 ticks).
- Button click (effect 4, no music): one DMA start; channel 0, address `$14E0`, 4 words, period 630, volume 32, DMA on for
  one frame: all equal to `SfxScheduler`.

### Divergences

1. **Arpeggio (effect 0): the original writes period 0 on the two upper ticks** (not changed; deliberate deviation). All differing period ticks (70 in the 60 s
   set, 399 in the full songs) are this; the original value was 0 on every one. Cause (VERIFIED): the handler reads the finetune with an absolute address,
   `move.w $12.l,d1` (bytes `3239 0000 0012`; boot `$7D1BA`, game `$1E58`, confirmed in the running game's RAM) where the rest of
   the player reads `$12(a1)`, a channel field. That word selects the period table the upper notes are looked up in. In this
   environment low memory holds `$CCCC` there (a fill pattern; that it is WHDLoad's is a HYPOTHESIS), which puts the table
   pointer outside the 2 MB of chip RAM (boot copy `$4172CA`, game copy `$39BF68` by the same arithmetic), and the lookup yields
   0. Tick 0 of the three uses the stored base period and is correct.
   - The remake plays a textbook arpeggio. What the original's ears get depends on the machine: **what other setups (real
     hardware, other memory maps, the unpatched floppy boot) hold at `$12`, and so what they play, is a HYPOTHESIS / not
     measured.** How Paula renders period 0 is Copperline's model here (in the stem the channel all but stalls); not compared
     with hardware.
   - Reach over one pass of each song, counted in the remake: upper arpeggio ticks / of those with volume > 0:
     track 0: 35 / 5, track 1: 0 / 0, track 2: 50 / 30, track 3: 300 / 296. So it is audible mainly in track 3 (and the boot
     tune), for a few seconds in total. (The full captures run past the wrap, hence 45, 0, 50 and 304 differing ticks.)
2. **Sample starts: the original clears 4 bytes, the remake 2.** (Fixed; this is the first-run description.) `clr.l (a2)` in the sample table builder (boot `$7CDB4`, game
   `$1A52`, opcode `4292` confirmed in RAM); `src/audio/modplayer.ts:88-89` zeroes `data[0]` and `data[1]` only. The captured
   RAM differs from the remake's sample data only in bytes 2 and 3 of samples (tracks 0..3: 6, 5, 11 and 12 bytes, the number
   of non-zero bytes the files hold there). `music.md` ("the first word
   (2 bytes)") is wrong on this point. Bytes 0..1 are zero in all four files, so today the remake's clearing changes nothing.
3. **Tempo** (fixed): original 49.919 to 49.920 Hz (one call per PAL frame), remake `TICK_RATE` 50: the remake is 0.16 % fast (about
   0.3 s after 3 minutes). `music.md` says the tempo "stays 50 Hz"; on PAL it is the frame rate.
4. **Lead-in** (fixed): the original's first note is on its tick 5 (after about 100 ms of silent ticks), the remake's on tick 0
   (`this.counter = this.speed - 1`).

5. **Note delay (`EDx`) with a new instrument: the original switches the reload pointer at once** (fixed). Track 3, channel 2, 6 ticks
   from tick 16272 (song position 48, row 12, effect `ED6`): while the delayed note waits, the original already writes the new
   sample's reload pointer and length (a one-word loop), the remake keeps the old sample's loop (2539 words) until the note
   starts. By Paula's reload rule the original's old note ends at its buffer end during the delay while the remake's keeps
   looping, with the new instrument's volume applied to it in both (from register values; this spot lies outside the 60 s stems,
   so its sound was not compared). The only occurrence in the four songs.

As first written, the test reported 1, 2 and 5 as failures (60 s set: 8 = three streams with a period difference + five with
sample data; full songs: 12 = seven period lines + one reload line + four sample data lines) and printed 3 and 4 as `info`.
Since the fixes, 3 (tick rate) and 4 (lead-in) are checks too; only 1 still fails.

Not a difference: track 1, channel 0 writes period 65535 for two ticks (vibrato below zero on a channel that has not played a
note, volume 0, DMA never on); the remake holds -1, the same 16-bit word, and its mixer skips such a channel.

### Sound comparison (per channel, informative)

`ModPlayer` with `interpolation: "nearest"` against Copperline's stems, 100 ms windows, silent windows left out:

- Median correlation per channel and tune: 0.968 to 0.999 (19 channel streams; track 1 channel 0 is silent in the first 60 s).
- Level ratio original/remake: median 1.233 to 1.266, i.e. one constant scale factor; the one outlier is track 2 channel 3.
- Windows below 0.8 exist (most in boot and track 3 channel 2: 22 and 18). Three spots were examined in 10 ms steps:
  the boot/track 3 channel 1 dip at 53.4 s is the arpeggio bug; the channel 2 dip near 17 s (a fast portamento) and the track 2
  channel 3 dip at 41.5 s (a new note) show good 10 ms correlation with a lag that moves inside the window (steps of 0.04 to
  0.6 ms): the original's period writes and DMA restarts fall up to about 0.7 ms after the frame's first audio write, the remake
  changes everything on the tick boundary. That this also explains the dips not examined is a HYPOTHESIS.
- With `"linear"` interpolation (the default until 2026-12-22) the level ratio rises, i.e. linear output is weaker than sample-and-hold:
  up to 13 % (about 1.2 dB) on track 2 channel 3, 5 % on track 2 channel 0, 0 to 2 % elsewhere.

### About the report that the music sounds wrong

Over one whole pass of all four songs, notes, instruments, volumes and filter state are those of the original, reload loops
too except for the one note-delay spot, and periods except for the arpeggio ticks. In the first 60 s each channel's waveform is
close to Copperline's rendering. Differences that remain, from what a listener could notice most to least
(ranking is judgement, not measured):

- Stereo: the remake mixes at `separation` 0.5 by default (`modplayer.ts`, `sfx.ts`); Paula pans hard (Copperline's default is
  100 %). The comparison removes panning, so the mixed stereo output is **not** verified.
- Arpeggios (divergence 1): the remake is "more musical" than the original under WHDLoad. The owner decided to
  keep the normal arpeggio. Reproducing the original's period 0 here would copy a quirk of the WHDLoad
  environment's memory, not necessarily what other setups play.
- `"linear"` interpolation dulls high-pitched samples compared with sample-and-hold (fixed 2026-12-22).
- Not covered by this run: the browser output path (`webaudio.ts`; checked and fixed 2026-12-22, see "Second pass"), the LED filter model (never engaged in these captures), the A1200's
  fixed output filtering.

None of this explains a grossly wrong tune. If the report was about wrong notes or timing, it needs the place it was heard
(which track, which screen); music choice by game state is outside this check.

## Limits

- One environment (above); an emulator, not hardware. Copperline's Paula model is trusted for the stems; no hardware
  recording exists.
- The sound comparison covers the first 60 s of each tune only (song positions up to 7); the full songs were compared as
  register writes, without stems. The boot tune was not captured in full (same module and same results as track 3 over 60 s).
- Only the button click among the effects; no effects while music plays (channel ownership, commands 7/8), no pause, track
  change, volume fade (player command 4) or in-game trigger was captured. `sfx.md` behaviour beyond the click stays as
  audited elsewhere.
- Tracks were started from the boot disk menu only; the game's own choice of track during play was not observed.
- The comparison works per frame: the order and sub-frame time of writes are recorded in `writes.jsonl` but not compared.
- The remake side reads `ModPlayer` internals (`channels`, `trigger`, and `bpm` for the waveform render; the channel's `data`,
  `loopStart` and `loopLength` are the reload registers); it tests the player object, not the WebAudio wrapper.
- Level of idle channels: Copperline's stems keep a constant offset on a channel whose DMA stopped (seen even after a volume 0
  write); the sound comparison removes the mean of each window. Whether hardware does the same was not checked.

## Full songs

Run of 2026-11-28, register writes only, each track from its start to past its first wrap. No capture dropped an event.
Comparator result of the first run: **exit 1, 12 checks differ** (listed above); after the fixes: exit 1, 7 checks differ, all
period lines of divergence 1 (see "After the fixes"). The table is the first run; its tick-rate row (49.920 Hz) is the original's
and is now matched by the remake, and the reload cell of track 3 is now 0.

| Item | track 0 | track 1 | track 2 | track 3 |
|---|---|---|---|---|
| Compared ticks (seconds) | 8186 (163.7) | 26174 (523.5) | 18421 (368.4) | 21916 (438.3) |
| Note triggers: differing | 0 of 865 | 0 of 3261 | 0 of 4552 | 0 of 4250 |
| Volume: differing ticks | 0 | 0 | 0 | 0 |
| Reload pointer / length: differing ticks | 0 | 0 | 0 | 6 (divergence 5) |
| Period: differing ticks | 45 | 0 | 50 | 304 |
| LED filter bit: differing | 0 | 0 | 0 | 0 |
| Original tick rate (Hz) | 49.920 | 49.920 | 49.920 | 49.920 |

The wrap back to the start of the order list is included in each span.

## Second pass, 2026-12-22: the output path

The register comparison ends at the player object. This pass checked what lies behind it. The register results are unchanged by
it (same ok / FAIL lines as before, 60 s set and full songs).

### Deliberate deviations (owner decisions)

- **Arpeggio.** The remake plays the normal arpeggio. It does not copy the period 0 that the original gets from the fill bytes at
  `$12` under WHDLoad (divergence 1). The comparator therefore still exits 1 with only these period lines: 3 in the 60 s set, 7 in
  the full songs. Any other FAIL line is a regression.
- **Stereo.** Separation stays 0.5. Paula pans hard (1.0).

### Found and fixed

1. **Browser output on the main thread (measured in headless Chrome, 48 kHz).** The destination signal was recorded in the page
   while the game loop ran and compared with an offline `ModPlayer` render, 2048 samples at a time. The old
   `ScriptProcessorNode` path inserted silent gaps of 128 samples (2.7 ms, a click and a shift) every few seconds even with frames
   costing about 1 ms, and with the page slowed 20 times it replayed old blocks out of order (jumps of 4096 and 8192 samples, 26 in
   8 s). Music is now mixed in an `AudioWorklet` (`src/audio/player-worklet.ts`): 0 differing blocks in four runs of 8 to 12 s, one
   per track, two of them slowed 8 and 20 times. `ScriptProcessorNode` remains as the fallback (no worklet support, or the module
   fails to load).
2. **Interpolation.** `"linear"` lost treble against Copperline's stems. Level relative to the 100-1000 Hz band, first 48 s, four
   channels summed (range over tracks 0..3):

   | Band (kHz) | linear | nearest | paula (new default) |
   |---|---|---|---|
   | 4-8 | -4.9 to -2.1 dB | +0.1 to +1.0 | -0.4 to +0.3 |
   | 8-12 | -14.4 to -9.1 dB | +0.7 to +1.1 | -0.9 to -0.7 |
   | 12-16 | -16.7 to -13.5 dB | +1.2 to +1.7 | -1.3 to -0.9 |
   | 16-20 | -18.5 to -13.3 dB | +2.4 to +3.6 | -1.1 to -0.5 |

   `"paula"` averages the held sample value over each output sample. Its median correlation per channel is equal or better than
   `"linear"` everywhere (0.972 to 1.000) and the level ratio is 1.266 to 1.280 on every channel (linear: up to 1.417).
3. **Voice hand-back after a sound effect (static trace, no capture).** The remake froze the module voice while an effect held its
   channel and then let it run on, so the old note, or a note that had fallen due meanwhile, sounded late (by 1.9 s after a long
   explosion). The original switches the DMA off, drops the DMA bit (`$1780`-`$178E`) and skips triggers (`$1D0C`), so the note is
   gone; only the reload registers live on. `ModPlayer.setChannelMuted` now does that (`sfx.md`, Ownership).

### Checked, no fault found

- Period table: all 16 x 36 values equal the table at `$2608` on the user's Disk.1; the vibrato table equals `$25E8`.
- Effects that the played patterns use, each read against the player disassembly (`$1A7C`-`$22FE`) and covered by the full-song
  register comparison: track 0: 0, 3, A, C, F; track 1: 1, 2, 3, 4, 5, 6, A, C, E0, F; track 2: 0, 1, 2, 4, A, C, D, E9, F;
  track 3: 0, 1, 2, 4, 6, A, C, D, E0, E9, ED, F.
- One `Music` and one sink exist per page and a sink renders one player, so two tunes cannot sound at once.
- `ModPlayer` is built with the AudioContext's own sample rate.

### Still open after this pass

- (Closed by the third pass) the hand-back and the effect tail had no capture with an effect during music; the live recording
  covered music without effects.
- The live recording is Chrome only, without a real sound device.

## Third pass, 2026-12-22: full songs with sound, all effects, music with effects, browser output

Same environment as above. "Remake" is the code after the fixes listed below.

### Method

```
npm run build
python tools/audio/capture.py --targets 0 --full --wav --out captures/audio/streams-full-wav       # also 1, 2, 3, boot
UTOPIA_AUDIO_CAPTURE_DIR=captures/audio/streams-full-wav node test/audio-register-compare.mjs track0
python tools/audio/capture.py --wav --targets sfx,mix0,mix1,mix2,mix3,toggle1,toggle3,effects1,effects3 --out captures/audio/streams-mix
UTOPIA_AUDIO_MIX_DIR=captures/audio/streams-mix node test/audio-mix-compare.mjs [stream ...]
node tools/audio/browser-output.mjs 40
```

- `sfx` plays all six effects without music (two also at half volume, two requests in one frame, five requests on four channels).
  `mixN` plays them over track N. `toggleN` switches the music off and on, with and without a running effect, and reloads the track
  during one. `effectsN` does the same with the effects switch. The requests call the original's own routines (`$11B4`, `$1062`,
  `$10BC`, `$110A`) from outside; no game event triggered them.
- `audio-mix-compare.mjs` runs the real `createMusic` / `createSfx` on a simulated AudioContext and compares effect starts exactly
  and the sound of each Paula channel in 100 ms windows. It passes a channel with up to max(5, 3 %) different windows. That limit
  was set after seeing the results; the counts are in the table.
- Full songs: a 100 ms window below correlation 0.8 is looked at again in 20 ms pieces, each with its own lag. Windows that stay
  different are sorted by what the original wrote to the registers before them.

### Full songs

| | track 0 | track 1 | track 2 | track 3 | boot tune |
|---|---|---|---|---|---|
| Ticks compared (all past the first wrap) | 8186 | 26174 | 18421 | 21916 | 21960 |
| Triggers, volume, reload registers, LED: differing | 0 | 0 | 0 | 0 | 0 |
| Period: differing ticks (all arpeggio, original 0) | 45 | 0 | 50 | 304 | 304 |
| Median correlation per channel | 0.996-1.000 | 0.996-0.999 | 0.991-1.000 | 0.998-1.000 | 0.999-1.000 |
| Windows below 0.8 / of | 30 / 5640 | 365 / 14193 | 185 / 10413 | 300 / 14525 | 327 / 14531 |
| ... still different in 20 ms pieces | 4 | 283 | 43 | 150 | 143 |
| ... notes behind them: period 0 / short DMA gap / unexplained | 1 / 0 / 0 | 0 / 100 / 8 windows | 12 / 10 / 0 | 108 / 0 / 0 | 104 / 2 / 0 |

**New finding: this original loses notes, the remake does not (not changed).** The player switches a channel's DMA off, waits, and
switches it on (`$1D12`, `$1B12`-`$1B22`). Paula looks at the DMA bit only between two words, so if the gap is shorter than one
word of the old note (two samples: 2 * period clocks) the old sample can play on and the new note is never heard. The registers look
the same either way.
- VERIFIED in Copperline: gaps of 794 to 2675 colour clocks on the A1200 (measured on tracks 0 and 2), one word at period 856 is 1712. Example:
  track 2, channel 3, 270.29 s; the old sample runs to its end and then the channel is silent.
- Track 1 loses most: about 100 notes on channel 3 in one pass, a quarter of whose restarts (384 of 1445) have too short a gap. Its
  registers are identical to the remake's in every tick.
- After an arpeggio it is worse: a word begun at period 0 lasts 131072 clocks, so the following note is often lost too. The period 0
  quirk therefore damages about 100 notes in track 3, not just the arpeggio ticks.
- The wait is a CPU loop (301 x `dbra`), so its length depends on the processor. On a 7 MHz 68000 the loop alone takes about 1505
  clocks by instruction timing, plus the code around it, which is about one word at the lowest note: such a machine should lose
  practically none. HYPOTHESIS: calculated, not measured. The boot tune and track 3 (same module) lose different notes.
- For these reasons the remake keeps playing every note. That is what the music data says and what a 7 MHz Amiga should do.

The 8 unexplained windows are track 1, channel 1, 217 to 237 s. Three of them were examined: the starts of a very high note (period 143). The levels agree
and the correlation is 0.99 again after 40 ms; a phase shift of 0.6 ms inside the attack is what lowers it.

### Effects, and music with effects

| | Result over the 9 streams |
|---|---|
| Effect starts: frame, channel, sample, length, period, volume | all equal; replaced and refused requests too |
| Windows of 100 ms compared | 5630, of which 32 different (at most 6 on one channel); 62 more left out, see the last point |
| Median correlation per channel | 0.954-1.000 |
| Level original / remake | 0.633-0.654, effects and music alike |

The different windows are isolated, at cuts and note edges. Most are stem offsets of a silent channel or the first tick after a
resume, whose phase is right only to within one frame.

Established from these captures, and fixed in `src/audio/`:
1. **End of an effect during music.** The rest of the effect's sample plays on, first at the effect's own pitch, from the next tick at
   the module's, then the module's loop follows. The remake cut the effect at its end.
2. **Hand-back timing.** It is now scheduled on the audio clock. A blocked main thread no longer leaves a gap.
3. **Music off and on.** Looped voices restart at their loop, one-shots stay silent until the next note. The remake used to continue
   every voice where it was.
4. **Effects off** silences the module's voices in the same way (DMACON `$F`). The remake left them running.
5. **Effects played while the music is off** leave their registers behind, and one still running at the resume is taken over by the
   module.

Established and already right: **a channel whose effect ends while the music is off stays silent** after the resume, until a later
effect on it ends under music. That is the original's behaviour (it writes DMACON `$820D`, without the bit).

### Browser output

`browser-output.mjs` records what reaches the AudioContext destination in headless Chrome while the main thread is blocked 47 % of
the time, 40 s per track, four tracks at once, 48 kHz.
- Music: all four tracks are bit-identical to the offline render (0 of 1,872,000 frames differ each). So no dropout, and pitch, tempo
  and left/right balance are those of `ModPlayer`.
- Effects: all six equal `renderEffect` to 1e-6 and start 8 to 20 ms after the call. Effect 1 over track 3 joins the module without a gap.
- Output device: Chrome reported 0 underruns, also with three copies running at once. In one earlier run with the CPU at 100 %
  it reported 50 on one of the pages, and the audio clock lost 0.7 s of 40 s. That is audible crackle and slowing on an overloaded
  machine. A larger buffer (`latencyHint` 0.05 / 0.1) was tried: output latency rises from 58 ms to 138 / 236 ms. It is not used,
  because every click would come later and no underrun occurred without overload.

### Left as it is

- The arpeggio and the stereo separation (owner decisions), and the lost notes above.
- An effect on a channel whose module period is still 0 (track 0 channel 1 early on, track 1 channel 2) starts 167 to 350 ms late in
  Copperline, from the second effect on: the same DMA-gap mechanism. Not reproduced; these 62 windows are left out of the comparison.
- The last 260 bytes of the launch sample (effect 3) lie beyond the loaded Disk.1 region. The original plays what the RAM holds for
  about 14 ms, the remake zeros.
- About 0.9 s of silence while the original loads a track.
- Effect frames are counted at 50 Hz instead of 49.92 (at most 3 ms on the longest effect).
- Not covered: real hardware, a real sound device, browsers other than Chrome, the A1200's fixed output filter, the mixed stereo
  signal against the original's, effects triggered by game events, the volume fade.
- Nobody has listened to the result yet.
