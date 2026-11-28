#!/usr/bin/env python3
"""Run the original Utopia to named checkpoints in headless Copperline and dump the RAM the comparators read.

    python tools/copperline/snapshot.py --name first-passes --tape  snap:map_entry  pass:1 snap:after_pass_1

Steps run in the order given, starting on the first map pass of the tutorial (pass 0, PC $157BC) unless --from says
otherwise. Output goes to captures/runs/<stamp>-<name>/ (git-ignored). Only scalars are printed; the files hold game
bytes and must never be committed. Full description: notes/formats/capture-harness.md.

Steps
    snap:LABEL            write cap_NNN_LABEL.json (seq, label, frame, pass, ..., segs) - the tank comparator's shape
    file:NAME             write NAME.json with the same content (e.g. file:state_pre_nov_x for the production comparator)
    invasion:LABEL        write LABEL.json with exactly the keys of utopia-invasion-capture/1 snapshots
    pass:N | pass:+N      run to map pass N (counted from map entry = 0), or N passes further
    date:DD/MM/YYYY       run to the first pass top whose date string ($14594) equals the argument
    seconds:T | after:T   run to emulated time T, or T emulated seconds further (stops mid-pass)
    pc:ADDR[#N]           run to the N-th arrival at hexadecimal address ADDR (e.g. pc:1588E)
    move:X,Y              move the game pointer to (X,Y) in game pixels
    click[:X,Y]           optionally move there, then click the left button
    type:TEXT | key:CODE  type text, or press a raw Amiga key code
    screenshot:NAME       write screens/NAME.png
    native:NAME           write screens/NAME.png from the emulator's unscaled frame
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import boot  # noqa: E402
from boot import HarnessError, Machine, StageTimeout, log  # noqa: E402

# ---- RAM regions: the union of what test/{tank,production,invasion}-original-compare.mjs read --------------------------
# Separate, non-overlapping segments (the tank comparator only compares segments starting inside the map/flag regions).
REGIONS = (
    ("rng_seed", 0x2EA0, 4),
    ("wave_cursor", 0x12A94, 2),
    ("state_image", 0x13034, 0x1600),  # $13034..$14633
    ("loop_flags", 0x156A8, 12),  # $156A8..$156B3 ($156AA system flags, $156B2 spawner group)
    ("pointer", 0x161A6, 4),
    ("entity_lists", 0x39D42, 0x3B466 - 0x39D42),  # includes the tank list at $3AB06
    ("object_records", 0x3B466, 8000),
    ("cell_flags", 0x3D3A6, 7650),  # 102-byte rows x 75
    ("map_words", 0x3F256, 15300),  # 102 words per row
)
INVASION_REGIONS = ("wave_cursor", "state_image", "loop_flags", "entity_lists", "object_records", "cell_flags", "map_words")

ADDR_DATE = 0x14594
ADDR_SUB = 0x144C9
ADDR_SPAWN_GROUP = 0x156B2
ADDR_WAVE_CURSOR = 0x12A94
ADDR_SEED = 0x2EA0

# Random-number and hardware-read observation points (static Disk.1 disassembly, notes/formats/runtime-checkpoints.md).
RNG_ENTRY = 0x2DCC  # also reached by falling through from $2DCA; D2 = range, (A7) = return address
RNG_TOD = 0x2DD6  # first instruction after move.b $BFE801,D0
RNG_EXIT = 0x2DFE  # rts: D2 = result, new seed stored at $2EA0
TOD_GATE = 0x1269A  # first instruction after the enemy-attack move.b $BFE801,D1
RASTER_WAVE = 0x11848  # return from the wave-entry jsr $2E00: D2 = beam parity

# Return address -> site label: taken from the invasion comparator's own binding table so the two cannot drift apart.
SITE_CONTRACT = boot.REPO / "test" / "invasion-capture-contract.mjs"


def invasion_sites() -> dict[int, str]:
    """{return address: site label} from RNG_SITES (needs node; an empty table only costs the labels)."""
    script = ("import(process.argv[1]).then(m => console.log(JSON.stringify("
              "Object.entries(m.RNG_SITES).map(([label, s]) => [s.ret, label]))))")
    try:
        done = subprocess.run(["node", "-e", script, SITE_CONTRACT.as_uri()], capture_output=True, text=True, timeout=60, check=True)
        return {ret: label for ret, label in json.loads(done.stdout)}
    except (OSError, ValueError, subprocess.SubprocessError) as e:
        log(f"site labels unavailable ({type(e).__name__}); tape-rng.jsonl will use unmapped- names")
        return {}


class Capture:
    """Pass counting, optional RNG/TOD/raster tapes and snapshot files for one running machine.

    Create it while the machine is paused: at the first pass top (pass 0) or at the disk menu before the tutorial click
    (then the first $157BC arrival is pass 0).
    """

    def __init__(self, machine: Machine, out: Path, tape: bool = False):
        self.m = machine
        self.out = out
        self.seq = 0
        self.passes: list[dict] = []  # {pass, frame, cck, sub, date}
        self.files: list[dict] = []
        self.tape = tape
        self.rng_rows: list[dict] = []
        self.tod_rows: list[dict] = []
        self.raster_rows: list[dict] = []
        self.events: list[dict] = []  # production-style stream in arrival order (rng, top, snap)
        self._pending: dict | None = None
        self.sites = invasion_sites() if tape else {}
        self.out.mkdir(parents=True, exist_ok=True)
        status = machine.status()
        if status["pc"] == boot.ADDR_PASS_TOP:
            self._pass_top(status)
        machine.observe(boot.ADDR_PASS_TOP, self._pass_top)
        if tape:
            machine.observe(RNG_ENTRY, self._rng_entry)
            machine.observe(RNG_TOD, self._rng_tod)
            machine.observe(RNG_EXIT, self._rng_exit)
            machine.observe(TOD_GATE, self._tod_gate)
            machine.observe(RASTER_WAVE, self._raster)

    # -- scalars
    @property
    def pass_index(self) -> int | None:
        return len(self.passes) - 1 if self.passes else None

    def date(self) -> str:
        text = self.m.read(ADDR_DATE, 10).decode("latin-1")
        return text if re.fullmatch(r"\d\d/\d\d/\d{4}", text) else ""

    def site_name(self, ret: int) -> str:
        """The comparator's label, else its generic name for a `jsr $2DCA/$2DCC`: unmapped-<address of the jsr>."""
        if ret in self.sites:
            return self.sites[ret]
        try:
            call = self.m.read(ret - 6, 6)
        except HarnessError:
            return "unlabelled"  # the connection is gone (a failed run being written out)
        if call in (bytes.fromhex("4eb900002dca"), bytes.fromhex("4eb900002dcc")):
            return f"unmapped-{ret - 6:06X}"
        return "unlabelled"

    # -- observers
    def _pass_top(self, stop: dict) -> None:
        if self.passes and stop["cck"] == self.passes[-1]["cck"]:
            raise HarnessError("the pass-top breakpoint re-fired without the machine advancing")
        entry = {"pass": len(self.passes), "frame": stop["frame"], "cck": stop["cck"]}
        if self.tape:
            entry.update(sub=self.m.byte(ADDR_SUB), date=self.date())
            self.events.append({"ev": "top", "frame": entry["frame"], "pass": entry["pass"], "sub": entry["sub"], "date": entry["date"]})
        self.passes.append(entry)

    def _rng_entry(self, stop: dict) -> None:
        if self._pending is not None:
            raise HarnessError(f"random routine re-entered before it returned (frame {stop['frame']})")
        regs = self.m.regs()
        d = [regs[f"d{i}"] for i in range(8)]
        # The range is the low word (`mulu.w`); callers can leave anything above it. The comparators' row check wants
        # d[2] == d2 <= $FFFF, so both hold the low word and the untouched register is kept in d2raw.
        d[2] &= 0xFFFF
        self._pending = {
            "frame": stop["frame"], "pass": self.pass_index, "date": self.date(), "d": d, "d2": d[2], "d2raw": regs["d2"],
            "ret": self.m.long(regs["a7"]), "seedBefore": self.m.long(ADDR_SEED),
        }

    def _rng_tod(self, stop: dict) -> None:
        if self._pending is None:
            raise HarnessError("TOD point of the random routine reached without its entry")
        d0 = self.m.regs()["d0"]
        self._pending.update(tod=d0 & 0xFF, d0AfterTod=d0)

    def _rng_exit(self, stop: dict) -> None:
        row, self._pending = self._pending, None
        if row is None or "tod" not in row:
            raise HarnessError("random routine returned without a recorded entry and TOD read")
        result = self.m.regs()["d2"]
        row = {"ev": "rng", "n": len(self.rng_rows) + 1, **row, "seedAfter": self.m.long(ADDR_SEED), "result": result, "d2out": result}
        self.rng_rows.append(row)
        self.events.append(row)

    def _tod_gate(self, stop: dict) -> None:
        self.tod_rows.append({"n": len(self.tod_rows) + 1, "pass": self.pass_index, "frame": stop["frame"],
                              "site": "enemy-attack-tod-gate", "ret": "$1269A", "value": self.m.regs()["d1"] & 0xFF})

    def _raster(self, stop: dict) -> None:
        self.raster_rows.append({"n": len(self.raster_rows) + 1, "pass": self.pass_index, "frame": stop["frame"],
                                 "site": "wave-entry-jitter-raster", "ret": "$11848", "value": self.m.regs()["d2"] & 1})

    # -- snapshots
    def segments(self, names: tuple[str, ...] | None = None, extra: tuple[tuple[int, int], ...] = ()) -> list[dict]:
        wanted = [(a, n) for name, a, n in REGIONS if names is None or name in names] + list(extra)
        return [{"addr": a, "len": n, "hex": self.m.read(a, n).hex()} for a, n in wanted]

    def _scalars(self, label: str) -> dict:
        status = self.m.status()
        at_top = status["pc"] == boot.ADDR_PASS_TOP
        return {
            "label": label, "frame": status["frame"], "pass": self.pass_index, "atPassTop": at_top, "pc": status["pc"],
            "cck": status["cck"], "seconds": status["seconds"], "sub": self.m.byte(ADDR_SUB),
            "date": self.date(), "countdown": self.m.byte(0x14590), "money": self.m.long(0x135BA),
            "objects": self.m.word(0x142C2), "population": self.m.long(0x1314A), "seed": self.m.long(ADDR_SEED),
            "loopFlags": self.m.read(0x156A8, 4).hex(),
        }

    @staticmethod
    def _describe(info: dict) -> str:
        where = "pass top" if info["atPassTop"] else f"pc ${info['pc']:X}"
        return (f"pass {info['pass']} {where} frame {info['frame']} t={info['seconds']:.2f}s date {info['date'] or '-'} "
                f"cd ${info['countdown']:02X} $144C9={info['sub']} money {info['money']} pop {info['population']} "
                f"objects {info['objects']} seed ${info['seed']:08X} $156A8={info['loopFlags']}")

    def snapshot(self, label: str, filename: str | None = None, extra: tuple[tuple[int, int], ...] = ()) -> Path:
        """Write one snapshot file; by default cap_NNN_<label>.json."""
        info = self._scalars(label)
        data = {"seq": self.seq, **info, "segs": self.segments(extra=extra)}
        path = self.out / (filename or f"cap_{self.seq:03d}_{label}.json")
        if path.exists():
            raise HarnessError(f"refusing to overwrite {path.name}")
        path.write_text(json.dumps(data), encoding="utf-8")
        self.seq += 1
        self.files.append({"file": path.name, **info, "bytes": sum(s["len"] for s in data["segs"])})
        if self.tape:
            self.events.append({"ev": "snap", "kind": "full", "label": label, "frame": info["frame"], "pc": info["pc"],
                                "segs": [[s["addr"], s["len"], s["hex"]] for s in data["segs"]]})
        log(f"snapshot {path.name}: {self._describe(info)}")
        return path

    def invasion_snapshot(self, label: str) -> Path:
        info = self._scalars(label)
        data = {"label": label, "pass": info["pass"], "frame": info["frame"],
                "spawner": {"groupIndex": self.m.byte(ADDR_SPAWN_GROUP), "cursor": self.m.word(ADDR_WAVE_CURSOR)},
                "segs": self.segments(INVASION_REGIONS)}
        path = self.out / f"{label}.json"
        if path.exists():
            raise HarnessError(f"refusing to overwrite {path.name}")
        path.write_text(json.dumps(data), encoding="utf-8")
        self.files.append({"file": path.name, **info, "bytes": sum(s["len"] for s in data["segs"])})
        log(f"snapshot {path.name} (invasion shape): {self._describe(info)}")
        return path

    # -- running
    def next_pass(self, steps: int = 1) -> int:
        """The pass `steps` further on; before the first pass top is seen (a menu), +1 is pass 0."""
        return (-1 if self.pass_index is None else self.pass_index) + steps

    def to_pass(self, target: int) -> None:
        current = self.next_pass(0)
        at_top = self.m.status()["pc"] == boot.ADDR_PASS_TOP
        if target < current or (target == current and not at_top):
            raise HarnessError(f"pass {target} is already past (now in pass {current})")
        self.m.add_break(boot.ADDR_PASS_TOP)
        try:
            while self.next_pass(0) < target:
                # A pass is 4-5 video frames; 30 s of emulated time without one means the loop is not running (a menu).
                self.m.continue_to_break(30, 120.0, what=f"pass {self.next_pass()}")
        finally:
            self.m.remove_break(boot.ADDR_PASS_TOP)

    def to_date(self, date: str, max_passes: int = 20000) -> None:
        for _ in range(max_passes):
            if self.m.status()["pc"] == boot.ADDR_PASS_TOP and self.date() == date:
                return
            self.to_pass(self.next_pass())
        raise StageTimeout(f"date {date} not reached within {max_passes} passes (now {self.date()})")

    # -- output
    def finish(self, info: dict) -> None:
        def jsonl(name: str, rows: list[dict]) -> None:
            (self.out / name).write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

        summary = {**info, "snapshots": self.files, "passTops": [{"pass": p["pass"], "frame": p["frame"]} for p in self.passes]}
        if self.tape:
            jsonl("rng-tape-seg2.jsonl", self.events)  # production comparator name: rng/top/snap rows
            hexed = lambda v: f"${v:08X}"
            calls = [{"n": r["n"], "date": r["date"], "reconstructed": False, "ret": f"${r['ret']:X}", "d2": r["d2"], "result": r["result"],
                      "seedBefore": hexed(r["seedBefore"]), "seedAfter": hexed(r["seedAfter"])} for r in self.rng_rows]
            (self.out / "rng-calls.json").write_text(json.dumps(calls), encoding="utf-8")
            invasion = [{"n": c["n"], "pass": r["pass"], "frame": r["frame"], "site": self.site_name(r["ret"]), "ret": c["ret"],
                         "range": c["d2"], "result": c["result"], "seedBefore": c["seedBefore"], "seedAfter": c["seedAfter"]}
                        for c, r in zip(calls, self.rng_rows)]
            jsonl("tape-rng.jsonl", invasion)
            jsonl("tape-tod.jsonl", self.tod_rows)
            jsonl("tape-raster.jsonl", self.raster_rows)
            self._export_model_check()
            self._export_tutorial_chain()
            summary["tape"] = {"rng": len(self.rng_rows), "tod": len(self.tod_rows), "raster": len(self.raster_rows),
                               "unfinishedDraw": self._pending is not None, "invasionSiteLabels": len(self.sites)}
            log(f"tapes: {len(self.rng_rows)} random draws, {len(self.tod_rows)} TOD gate reads, {len(self.raster_rows)} raster reads")
        (self.out / "run.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")

    def _export_tutorial_chain(self) -> None:
        """compat/tutorial-rng/route2-capture.json: the first 32 draws as test/original-rng-tutorial.mjs reads them."""
        rows = self.rng_rows[:32]
        if len(rows) < 32 or rows[0]["ret"] != 0x1148A:  # only a tape that starts at the tutorial click
            return
        folder = self.out / "compat" / "tutorial-rng"
        folder.mkdir(parents=True, exist_ok=True)
        hits = [{"d0": r["d"][0], "d2_entry": r["d2"], "frame": r["frame"], "return_addr": f"{r['ret']:X}",
                 "seed_before": f"{r['seedBefore']:08X}"} for r in rows]
        births = [{"d2_result": r["result"]} for r in rows if r["ret"] == 0x9BD2]
        (folder / "route2-capture.json").write_text(json.dumps({"rng_hits": hits, "births_hits": births}), encoding="utf-8")

    def _export_model_check(self) -> None:
        """compat/original-rng/: the first 50 draws in the two-file layout test/original-rng.mjs requires."""
        if len(self.rng_rows) < 50:
            return
        folder = self.out / "compat" / "original-rng"
        folder.mkdir(parents=True, exist_ok=True)
        for name, rows in (("rng-tape-seg1.jsonl", self.rng_rows[:25]), ("rng-tape-seg2.jsonl", self.rng_rows[25:50])):
            (folder / name).write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")


# ---- steps --------------------------------------------------------------------------------------------------------------------
_STEP = re.compile(r"^(snap|file|invasion|pass|date|seconds|after|pc|move|click|type|key|screenshot|native)(?::(.*))?$", re.S)
_LABEL = re.compile(r"^[A-Za-z0-9_.-]+$")


def parse_step(text: str):
    """Validate one step before the emulator starts; returns (kind, argument)."""
    match = _STEP.match(text)
    if not match:
        raise HarnessError(f"unknown step {text!r}")
    kind, arg = match.group(1), match.group(2)
    if arg is None and kind != "click":
        raise HarnessError(f"step {text!r} needs an argument")
    try:
        if kind in ("snap", "file", "invasion", "screenshot", "native"):
            if not _LABEL.match(arg):
                raise ValueError("use letters, digits, '_', '-' and '.'")
            return kind, arg
        if kind == "pass":
            return kind, (arg.startswith("+"), int(arg.lstrip("+")))
        if kind == "date":
            if not re.fullmatch(r"\d\d/\d\d/\d{4}", arg):
                raise ValueError("expected DD/MM/YYYY")
            return kind, arg
        if kind in ("seconds", "after"):
            return kind, float(arg)
        if kind == "pc":
            addr, _, count = arg.partition("#")
            return kind, (int(addr.lstrip("$"), 16), int(count) if count else 1)
        if kind in ("move", "click"):
            if arg is None:
                return kind, None
            x, y = arg.split(",")
            return kind, (int(x), int(y))
        if kind == "key":
            return kind, int(arg, 0)
        return kind, arg.replace("\\n", "\n")
    except ValueError as e:
        raise HarnessError(f"step {text!r}: {e}") from e


def run_step(capture: Capture, step, pc_limit: float) -> None:
    kind, arg = step
    m = capture.m
    if kind == "snap":
        capture.snapshot(arg)
    elif kind == "file":
        capture.snapshot(arg, filename=f"{arg}.json")
    elif kind == "invasion":
        capture.invasion_snapshot(arg)
    elif kind == "pass":
        relative, n = arg
        capture.to_pass(capture.next_pass(n) if relative else n)
    elif kind == "date":
        capture.to_date(arg)
    elif kind in ("seconds", "after"):
        target = arg if kind == "seconds" else m.seconds() + arg
        if target < m.seconds():
            raise HarnessError(f"emulated time {target:.2f} s is already past")
        m.run_until_seconds(target, wall_timeout=120 + 10 * (target - m.seconds()))
    elif kind == "pc":
        addr, count = arg
        for i in range(count):
            m.run_to_pc(addr, pc_limit, wall_timeout=120 + 10 * pc_limit, what=f"pc ${addr:X} arrival {i + 1}")
    elif kind == "move":
        m.move_pointer(*arg)
    elif kind == "click":
        if arg:
            m.move_pointer(*arg)
        m.click()
    elif kind == "type":
        m.type_text(arg)
    elif kind == "key":
        m.call("input.key", {"rawkey": arg, "action": "press", "hold_ms": 100})
        m.run_for(0.5)
    elif kind in ("screenshot", "native"):
        log(f"screenshot: {m.screenshot(capture.out / 'screens' / f'{arg}.png', native=kind == 'native')}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture original RAM snapshots at named checkpoints.",
                                     epilog=__doc__.split("\n\n", 2)[2], formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("steps", nargs="+", help="steps, run in order (see below)")
    parser.add_argument("--name", default="capture", help="run folder suffix")
    parser.add_argument("--from", dest="start", choices=("tutorial", "disk-menu", "state"), default="tutorial",
                        help="where the steps begin (default: first map pass of the tutorial)")
    parser.add_argument("--state", help="with --from state: a Copperline save state made by this harness (same machine and inputs)")
    parser.add_argument("--save-state", action="store_true", help="also save the machine state after the last step (end.clstate)")
    parser.add_argument("--tape", action="store_true", help="record random draws, TOD gate reads and raster reads")
    parser.add_argument("--pc-limit", type=float, default=60.0, help="emulated seconds allowed per pc: arrival (default 60)")
    boot.add_common_arguments(parser)
    args = parser.parse_args(argv)
    try:
        steps = [parse_step(s) for s in args.steps]
        if (args.start == "state") != bool(args.state):
            raise HarnessError("--from state and --state go together")
        started = time.monotonic()
        paths = boot.paths_from_args(args)
        staged = boot.prepare(paths, boot.machine_from_args(args))
        run_dir = boot.new_run_dir(paths, args.name)
        shots = run_dir / "screens" if args.screenshots else None
        if args.start == "state":
            state = Path(args.state).resolve()
            if not state.is_file():
                raise HarnessError(f"save state not found: {state}")
            machine = boot.launch(staged, paths, run_dir)
        else:
            machine = boot.disk_menu(staged, paths, run_dir, fresh=args.fresh_boot, shots=shots)
        with machine as m:
            if args.start == "state":
                m.load_state(state)
            capture = None
            info = {"tool": "tools/copperline/snapshot.py", "from": args.start, "steps": args.steps, "machine": staged["machine"],
                    "cacheKey": staged["key"], "freshBoot": bool(args.fresh_boot)}
            try:
                if args.start == "tutorial":
                    # Armed before the click, so draws made while the map is set up are on the tape too.
                    capture = Capture(m, run_dir, tape=args.tape)
                    boot.start_tutorial(m, shots)
                else:
                    capture = Capture(m, run_dir, tape=args.tape)
                for text, step in zip(args.steps, steps):
                    try:
                        run_step(capture, step, args.pc_limit)
                    except HarnessError as e:
                        try:
                            m.screenshot(run_dir / "screens" / "failed-step.png")
                        except HarnessError:
                            pass
                        raise type(e)(f"step {text!r} failed: {e}") from e
                if args.save_state:
                    m.save_state(run_dir / "end.clstate")
                info["completed"] = True
            finally:
                if capture is not None:
                    info.setdefault("completed", False)
                    capture.finish(info)
        log(f"done in {time.monotonic() - started:.0f} s wall; output: {run_dir}")
    except HarnessError as e:
        print(f"snapshot.py: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
