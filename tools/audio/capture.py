#!/usr/bin/env python3
"""Record what the original Utopia writes to Paula, per music track, from Copperline.

    python tools/audio/capture.py                      # boot tune + list tracks 0..3 + the button click, 60 s per tune
    python tools/audio/capture.py --targets 0 --full   # one whole song (to its first wrap plus a margin)
    python tools/audio/capture.py --wav                # also Copperline's per-channel Paula WAVs (about 1.4 MB per second)
    python tools/audio/capture.py --wav --targets sfx,mix0,toggle3,effects3   # effects, and effects / switches over music

For each target it subscribes to Copperline's `mmio` events for DMACON, ADKCON, AUD0..AUD3 and CIA-A PRA and writes every CPU
write with its colour-clock stamp. Boot and menu driving come from tools/copperline/boot.py (stream R4).

The targets sfx, mixN, toggleN and effectsN (N = track) call the original's own routines at the disk-menu loop top $7EF6: the
effect request $11B4 (with a descriptor of the table $1490, optionally its volume word written first, as $1237C does), the
music switch $1062, the effects switch $10BC and the track loader $110A. Only the program counter, a6 and one return address
are set from outside; everything that reaches Paula is the original's code. meta.json lists the calls with their time stamps.

Output (default captures/audio/streams/{boot,track0..3,click}/, git-ignored; holds game audio data, never commit it):
    writes.jsonl   one [cck, frame, vpos, offset, size, value, pc] per write; offset is the custom register offset,
                   0x1001 stands for CIA-A PRA ($BFE001)
    module.bin     chip RAM holding the module the original is playing (compared byte for byte by the comparator)
    meta.json      target, module address, selected track and flags words, drop counters, emulated start times
    paula-N.wav    with --wav: Paula channel N as Copperline rendered it (game audio: never commit, never share)

Compare with: UTOPIA_AUDIO_CAPTURE_DIR=captures/audio/streams node test/audio-register-compare.mjs
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(REPO / "tools" / "copperline"))
import boot  # noqa: E402

CUSTOM = 0xDFF000
CIAA_PRA = 0xBFE001
PRA_OFFSET = 0x1001
MMIO = [
    {"addr": CUSTOM + 0x096, "len": 2},  # DMACON
    {"addr": CUSTOM + 0x09E, "len": 2},  # ADKCON
    {"addr": CUSTOM + 0x0A0, "len": 0x40},  # AUD0..AUD3
    {"addr": CIAA_PRA, "len": 1},  # bit 1 = LED / low-pass filter
]

ADDR_BOOT_PLAY = 0x78654  # boot code: command 1 (start module), just before the tick is enabled
ADDR_LOADER = 0x110A  # game proper: track loader
ADDR_MUSIC_STATE = 0x1580  # byte track, byte bits, word flags
MUSIC_ICON = 7
LIST_X = 96
LIST_Y0 = 0x20
LIST_ROW = 9
SLICE = 1.0  # emulated seconds per run request: keeps the server's bounded event queue from overflowing
# first-wrap durations (notes/formats/music.md) plus a margin, used by --full
FULL_SECONDS = {"boot": 440, "0": 165, "1": 525, "2": 370, "3": 440}


SCRIPT_KINDS = ("mix", "toggle", "effects")
ADDR_MUSIC_SWITCH = 0x1062
ADDR_EFFECTS_SWITCH = 0x10BC
ADDR_REQUEST = 0x11B4
ADDR_ROW = 0x8CFE  # list row the loader reads
ADDR_DESCRIPTORS = 0x1490
# [seconds, operation, arguments]; the scripts over music count from the end of the track load
SCRIPTS = {
    # no music: every effect alone, the two explosions at half volume, a same-frame pair, five requests on four channels
    "sfx": [
        [0.2, "sfx", 0], [2.5, "sfx", 1], [4.2, "sfx", 2], [5.4, "sfx", 3], [6.7, "sfx", 4], [7.1, "sfx", 5],
        [7.7, "sfx", 0, 32], [10.0, "sfx", 1, 32], [11.7, "sfx", 5], [11.7, "sfx", 2], [13.0, "sfx", 0, 64],
        [13.1, "sfx", 1, 64], [13.2, "sfx", 2], [13.3, "sfx", 3], [13.4, "sfx", 5], [16.0, "end"],
    ],
    # every effect over the music, two at once, a third one refused
    "mix": [
        [4.0, "sfx", 0, 64], [7.0, "sfx", 1, 64], [9.5, "sfx", 2], [11.5, "sfx", 3], [13.5, "sfx", 4], [14.5, "sfx", 5],
        [16.0, "sfx", 0, 32], [16.3, "sfx", 3], [16.6, "sfx", 2], [19.0, "sfx", 1, 32], [21.0, "sfx", 2], [22.5, "sfx", 2],
        [27.0, "end"],
    ],
    # music off / on: plain; with an effect running at the switch-off; effects during the pause; a reload during an effect
    "toggle": [
        [7.0, "music"], [8.0, "music"], [11.0, "music"], [11.5, "music"], [14.0, "sfx", 2], [14.3, "music"], [16.0, "music"],
        [21.0, "sfx", 2], [25.0, "music"], [25.5, "sfx", 3], [25.6, "sfx", 2], [27.5, "music"], [30.0, "sfx", 0],
        [30.4, "load"], [40.0, "end"],
    ],
    # effects off / on over music: idle; with an effect running; a request while off
    "effects": [
        [7.0, "effects"], [8.0, "sfx", 1], [9.0, "effects"], [12.0, "sfx", 0, 64], [12.5, "effects"], [13.5, "effects"],
        [18.0, "sfx", 5], [22.0, "effects"], [22.4, "effects"], [27.0, "end"],
    ],
}


class Recorder:
    """Collect the mmio notifications of one target."""

    def __init__(self, m: boot.Machine):
        self.m = m
        self.writes: list[list[int]] = []
        self.dropped = {"dropped_events": 0, "dropped_notifications": 0}

    def start(self) -> None:
        self.m.client.events.clear()
        self.m.call("events.subscribe", {"events": ["mmio"], "mmio": MMIO})

    def drain(self) -> None:
        events, self.m.client.events = self.m.client.events, []
        for event in events:
            if event.get("method") != "event.mmio":
                continue
            p = event["params"]
            for key in self.dropped:
                self.dropped[key] = max(self.dropped[key], int(p.get(key, 0)))
            if p["access"] != "write":
                continue
            addr = p["addr"]
            offset = PRA_OFFSET if addr == CIAA_PRA else addr - CUSTOM
            pos = p["position"]
            self.writes.append([pos["cck"], pos["frame"], pos["vpos"], offset, p["size"], p["value"], p["pc"]])

    def run(self, seconds: float) -> None:
        target = self.m.seconds() + seconds
        while self.m.seconds() < target - 1e-6:
            self.m.run_until_seconds(min(target, self.m.seconds() + SLICE))
            self.drain()

    def stop(self) -> None:
        state = self.m.call("events.list")
        self.dropped["dropped_notifications"] = max(self.dropped["dropped_notifications"], int(state.get("dropped_notifications", 0)))
        self.m.call("events.unsubscribe")
        self.drain()


def find_module(m: boot.Machine, writes: list[list[int]]) -> tuple[int, bytes] | None:
    """The M.K. module in chip RAM that contains the sample pointers the player wrote (AUDxLC long writes)."""
    pointers = [w[5] for w in writes if w[4] == 4 and 0x0A0 <= w[3] < 0x0E0 and (w[3] & 0x0F) == 0]
    if not pointers:
        return None
    chip = b"".join(m.read(base, 0x100000) for base in (0, 0x100000))
    best = None
    at = chip.find(b"M.K.")
    while at >= 0:
        base = at - 1080
        if base >= 0:
            header = chip[base:base + 1084]
            patterns = max(header[952:1080]) + 1
            samples = sum(int.from_bytes(header[20 + i * 30 + 22:20 + i * 30 + 24], "big") * 2 for i in range(31))
            size = 1084 + patterns * 1024 + samples
            if patterns <= 64 and base + size <= len(chip):
                inside = sum(1 for p in pointers if base <= p < base + size)
                if inside and (best is None or inside > best[0]):
                    best = (inside, base, chip[base:base + size])
        at = chip.find(b"M.K.", at + 1)
    return (best[1], best[2]) if best else None


def save(out: Path, target: str, rec: Recorder, extra: dict) -> None:
    out.mkdir(parents=True, exist_ok=True)
    meta = {"format": "utopia-paula-writes-1", "target": target, "writes": len(rec.writes), **rec.dropped, **extra}
    module = find_module(rec.m, rec.writes) if target not in ("click", "sfx") else None
    if module:
        meta["moduleBase"] = module[0]
        (out / "module.bin").write_bytes(module[1])
    with (out / "writes.jsonl").open("w", encoding="ascii", newline="\n") as f:
        for w in rec.writes:
            f.write(json.dumps(w, separators=(",", ":")) + "\n")
    (out / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    boot.log(f"{target}: {len(rec.writes)} writes, dropped {rec.dropped}, module {'found' if module else 'not found'} -> {out}")


def stem_args(run_dir: Path, wav: bool) -> tuple[str, ...]:
    return ("--audio-stems", str(run_dir / "stems"), "--audio-stems-mode", "channel") if wav else ()


def keep_stems(run_dir: Path, out: Path, wav: bool) -> None:
    """Move the WAVs next to the register stream (after the emulator has shut down: it finalises them then)."""
    for channel in range(4):
        name = f"paula-{channel}.wav"
        (out / name).unlink(missing_ok=True)
        if wav:
            if not (run_dir / "stems" / name).is_file():
                raise boot.HarnessError(f"Copperline wrote no {name}")
            shutil.move(str(run_dir / "stems" / name), str(out / name))


def capture_boot(staged: dict, paths: boot.Paths, out: Path, seconds: float, wav: bool) -> None:
    """The boot stage's module (list track 3's sectors), from its start command at $78654 over the credit roll."""
    run_dir = boot.new_run_dir(paths, "audio-boot")
    with boot.launch(staged, paths, run_dir, extra_args=stem_args(run_dir, wav)) as m:
        m.run_to_pc(ADDR_BOOT_PLAY, 120, what="boot module start $78654")
        rec = Recorder(m)
        rec.start()
        started = m.status()
        rec.run(seconds)
        rec.stop()
        save(out, "boot", rec, {"seconds": seconds, "startCck": started.get("cck"), "tableTrack": 3, "wavStartSeconds": 0})
    keep_stems(run_dir, out, wav)


def open_menu(staged: dict, paths: boot.Paths, run_dir: Path, wav: bool) -> tuple[boot.Machine, float]:
    """A machine at the disk menu, restored from the cached state (booted and cached first if there is none)."""
    state = boot.state_path(staged)
    if not state.is_file():
        boot.disk_menu(staged, paths, boot.new_run_dir(paths, "audio-disk-menu")).close()
    m = boot.launch(staged, paths, run_dir, extra_args=stem_args(run_dir, wav))
    try:
        m.load_state(state)
        loaded = m.seconds()  # assumed emulated time of the first WAV sample (the comparator's lag search checks it)
        m.run_for(0.5)
    except BaseException:
        m.close()
        raise
    return m, loaded


def capture_track(staged: dict, paths: boot.Paths, out: Path, track: int, seconds: float, wav: bool) -> None:
    """Pick list row `track` in the disk menu and record from before the loader's DMACON write."""
    run_dir = boot.new_run_dir(paths, f"audio-track{track}")
    machine, loaded = open_menu(staged, paths, run_dir, wav)
    with machine as m:
        m.move_pointer(*boot.DISK_ICON_CENTRE[MUSIC_ICON])
        m.click(hold=0.3, settle=1.5)  # opens the list; the click effect has ended after 1.5 s
        m.move_pointer(LIST_X, LIST_Y0 + LIST_ROW * track + 3)
        m.run_for(0.3)
        rec = Recorder(m)
        rec.start()
        m.add_break(ADDR_LOADER)
        m.mouse(left=True)
        m.run_for(0.2)
        m.mouse(left=False)
        stop = m.run_for(2.0)
        if stop.get("reason") != "breakpoint":
            raise boot.HarnessError("the track loader $110A was not reached after the row click")
        m.remove_break(ADDR_LOADER)
        rec.drain()
        loader_cck = stop.get("cck")
        rec.run(seconds)
        rec.stop()
        state = m.read(ADDR_MUSIC_STATE, 4)
        if state[0] != track or not state[1] & 2:
            raise boot.HarnessError(f"track {track} is not playing: $1580={state[0]}, $1581=${state[1]:02X}")
        save(out, str(track), rec, {"seconds": seconds, "startCck": loader_cck, "tableTrack": track,
                                    "musicBits": state[1], "flags": int.from_bytes(state[2:], "big"), "wavStartSeconds": loaded})
    keep_stems(run_dir, out, wav)


def capture_click(staged: dict, paths: boot.Paths, out: Path) -> None:
    """The button click effect (id 4) with no music loaded: press and release the music-select icon."""
    machine, _ = open_menu(staged, paths, boot.new_run_dir(paths, "audio-click"), False)
    with machine as m:
        m.move_pointer(*boot.DISK_ICON_CENTRE[MUSIC_ICON])
        m.run_for(0.5)
        rec = Recorder(m)
        rec.start()
        pressed = m.status().get("cck")
        m.mouse(left=True)
        rec.run(0.3)
        m.mouse(left=False)
        rec.run(1.5)
        rec.stop()
        state = m.read(ADDR_MUSIC_STATE, 4)
        save(out, "click", rec, {"seconds": 1.8, "startCck": pressed, "musicBits": state[1], "flags": int.from_bytes(state[2:], "big")})


def call_at_loop(m: boot.Machine, rec: Recorder, op: str, args: list, track: int | None) -> dict:
    """Enter one of the original's routines from the disk-menu loop top, with the state its own caller would set up."""
    stop = m.run_to_pc(boot.ADDR_DISK_LOOP, 30, what="disk menu loop top")
    rec.drain()
    if op == "sfx":
        descriptor = ADDR_DESCRIPTORS + 12 * args[0]
        if len(args) > 1:
            m.call("mem.write", {"addr": descriptor + 8, "data": f"{args[1]:04x}"})
        sp = m.regs()["a7"] - 4
        m.call("mem.write", {"addr": sp, "data": f"{boot.ADDR_DISK_LOOP:08x}"})
        m.call("regs.set", {"reg": "a7", "value": sp})
        m.call("regs.set", {"reg": "a6", "value": descriptor})
        target = ADDR_REQUEST
    elif op == "load":  # $110A leaves through $82B8 / rts to its caller, like the dispatch at $8A42
        m.call("mem.write", {"addr": ADDR_ROW, "data": f"{track:04x}"})
        sp = m.regs()["a7"] - 4
        m.call("mem.write", {"addr": sp, "data": f"{boot.ADDR_DISK_LOOP:08x}"})
        m.call("regs.set", {"reg": "a7", "value": sp})
        target = ADDR_LOADER
    else:  # both switches end with a branch to the loop top
        target = {"music": ADDR_MUSIC_SWITCH, "effects": ADDR_EFFECTS_SWITCH}[op]
    m.call("regs.set", {"reg": "pc", "value": target})
    return {"op": op, "args": args, "cck": stop["cck"], "frame": stop["frame"], "vpos": stop["vpos"]}


def capture_script(staged: dict, paths: boot.Paths, out: Path, kind: str, track: int | None, wav: bool) -> None:
    """Run one of SCRIPTS over no music or over `track`."""
    name = kind if track is None else f"{kind}{track}"
    run_dir = boot.new_run_dir(paths, f"audio-{name}")
    machine, loaded = open_menu(staged, paths, run_dir, wav)
    calls = []
    with machine as m:
        rec = Recorder(m)
        rec.start()
        started = m.status()["cck"]
        if track is not None:
            calls.append(call_at_loop(m, rec, "load", [], track))
            while not m.byte(ADDR_MUSIC_STATE + 1) & 2:
                rec.run(0.1)
        begin = m.seconds()
        for at, op, *args in SCRIPTS[kind]:
            wait = begin + at - m.seconds()
            if wait > 0:
                rec.run(wait)
            if op != "end":
                calls.append(call_at_loop(m, rec, op, args, track))
        rec.stop()
        state = m.read(ADDR_MUSIC_STATE, 4)
        save(out, name, rec, {"seconds": m.seconds() - begin, "startCck": started, "tableTrack": track, "calls": calls,
                              "musicBits": state[1], "flags": int.from_bytes(state[2:], "big"), "wavStartSeconds": loaded})
    keep_stems(run_dir, out, wav)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture the original's Paula register writes.")
    boot.add_common_arguments(parser)
    parser.add_argument("--targets", default="boot,0,1,2,3,click", help="comma list of boot,0,1,2,3,click,sfx,mixN,toggleN,effectsN (N = track)")
    parser.add_argument("--seconds", type=float, default=60.0, help="emulated seconds per tune (default 60)")
    parser.add_argument("--full", action="store_true", help="record each tune to past its first wrap")
    parser.add_argument("--wav", action="store_true", help="also keep per-channel Paula WAVs for the tunes")
    parser.add_argument("--out", help="stream folder (default <captures>/audio/streams)")
    args = parser.parse_args(argv)
    targets = [t.strip() for t in args.targets.split(",") if t.strip()]
    known = {"boot", "0", "1", "2", "3", "click", "sfx"} | {f"{kind}{n}" for kind in SCRIPT_KINDS for n in range(4)}
    if not set(targets) <= known:
        parser.error("targets are boot, 0, 1, 2, 3, click, sfx, mixN, toggleN and effectsN")
    try:
        paths = boot.paths_from_args(args)
        streams = Path(args.out).resolve() if args.out else paths.captures / "audio" / "streams"
        boot.check_captures_ignored(streams)
        staged = boot.prepare(paths, boot.machine_from_args(args))
        for target in targets:
            seconds = FULL_SECONDS.get(target, args.seconds) if args.full else args.seconds
            if target == "boot":
                capture_boot(staged, paths, streams / "boot", seconds, args.wav)
            elif target == "click":
                capture_click(staged, paths, streams / "click")
            elif target == "sfx":
                capture_script(staged, paths, streams / "sfx", "sfx", None, args.wav)
            elif target not in ("0", "1", "2", "3"):
                capture_script(staged, paths, streams / target, target[:-1], int(target[-1]), args.wav)
            else:
                capture_track(staged, paths, streams / f"track{target}", int(target), seconds, args.wav)
    except boot.HarnessError as e:
        print(f"capture.py: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
