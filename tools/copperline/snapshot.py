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
    play:N[,EVERY[,ANSWER[,PICTURES]]]  run N passes and close the dialogs of the daily work on the way (announcement, invention,
                          log full: exit button; Earth offer: ANSWER = refuse, accept or alternate). A snapshot
                          pNNNNNN every EVERY passes; the first PICTURES (2) dialogs of each text get a native picture.
                          Ends early at the colony's game over. After it only pointer, button, key, after: and picture
                          steps run (the dialog's button, the disk menu), and pass:+1 after a click, until a new game reaches a pass top
    seconds:T | after:T   run to emulated time T, or T emulated seconds further (stops mid-pass)
    pc:ADDR[#N]           run to the N-th arrival at hexadecimal address ADDR (e.g. pc:1588E)
    move:X,Y              move the game pointer to (X,Y) in game pixels
    click[:X,Y]           optionally move there, then click the left button (held 0.2 emulated s)
    rclick[:X,Y]          the same with the right button
    press:left|right      hold a button down from where the machine is paused (no emulated time passes)
    release:left|right    let it go again. `press:left pass:+1 release:left pass:+1` is a one-pass click
    cell:X,Y              move the game pointer over map cell (X,Y) of the current view
    over:tank|ship,SLOT   move the game pointer over the cell that unit stands on now
    window:KIND           fail unless that window is open (needs --tape): tank, ship, staff, building (any window a click on a
                          building opens), trade, market, f1..f6, intel, announce, invention, offer, logfull
    type:TEXT | key:CODE  type text, or press a raw Amiga key code
    poke:ADDR=HEX@REASON  staged write (hexadecimal address and bytes) at a pass top; recorded in run.json, see staging.py
    tank:X,Y[,TYPE]       staged own tank (type 9 or 10)
    ship:TYPE,X,Y[,FUEL]  staged own ship, landed (types 11..16)
    pin:N,X,Y             staged marker pin 1..8
    gun:A|B,X,Y           staged finished one-cell gun (A = tile $1F, B = tile $0F)
    launcher:S|L,X,Y      staged finished missile launcher (S = tile $30, L = tile $31)
    building:TILE,TYPE,X,Y  staged finished building of any kind (1x1 or 2x2), type = row of the type table
    invention:BIT         staged finished invention: the next check of the original announces it ($1135A -> $DF5A)
    spawn:X,Y,LEVEL,ENTRY,COUNT   staged queue of alien wave entries that the original's spawner then creates near X,Y
    wave:LEVEL            staged attack: the next event 9 of the original launches a wave of that level
    screenshot:NAME       write screens/NAME.png
    native:NAME           write screens/NAME.png from the emulator's unscaled 320x200 frame; with --tape the comparator compares
                          it pixel by pixel when a window is open at that moment (then 0.6 emulated s pass first)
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
import staging  # noqa: E402
from staging import Stager  # noqa: E402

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
RASTER_TURN = (0x6E4E, 0x70F0)  # returns from bsr $2E00 when a gun is placed / completed: 1 or 0 = the turret turns by +1 or -1

# Input observation points (static Disk.1 disassembly of the main loop $157BC-$158C6, the menu loop $B3D8 and $B36C):
INPUT_POLL = 0x15894  # after `jsr $50B2` of the main loop: D0 = event / none, $156A8 bits 3/6 = the button latches
INPUT_KEYS = 0x15B4A  # keyboard dispatcher, once per pass: $161A0 = the key byte, 0 = none
MENU_OPEN = 0xB36C  # build menu set-up, once per opening
MENU_EVENT = 0xB3E8  # build menu loop, reached only when its `jsr $50B2` reported an event
MENU_EXIT = 0xB40C  # build menu exit, before it returns the pending item
FREEZE = 0xB680  # entry of the routine that sets $156A8 bit 4 (the VBL handler then skips the countdown)
THAW = 0xB67E  # the rts after $B628 cleared that bit again
DAY_STEP = 0x5654  # date check $564A with the day bit set (it was just cleared): the date steps in this pass
STAFF_OPEN = 0xBAAE  # staffing window, once per opening
STAFF_EVENT = 0xBC14  # its loop, reached only when `jsr $50B2` reported an event
STAFF_VALUE = 0xBD40  # the typed level is stored: D1 = level, D2 = pool * 4
STAFF_EXIT = 0xBC5A
# The two order windows of a right click on a unit. Their loops $C6EC / $DCDC repeat `jsr $50B2` until it reports an event.
TANK_OPEN, TANK_EVENT, TANK_VALUE = 0xC5BE, 0xC6F4, 0xC876  # $C876: the typed count D1 is stored at $F174
TANK_EXITS = (0xC880, 0xC8DC)  # exit button, stop button
SHIP_OPEN, SHIP_EVENT, SHIP_EXIT = 0xDAB4, 0xDCE4, 0xDDB2  # $DAB4: after the refusal of a ship that builds a pad
# Every other window. Entry address -> kind; all of them open through FREEZE and poll through $50B2.
WINDOW_ENTRIES = {
    0xB81C: "f1", 0xBA1E: "f2", 0xBD9E: "f3", 0xC516: "f4", 0xD6BA: "f5", 0xE1AA: "f6", 0xCC8E: "trade", 0xD106: "market",
    0xE2D2: "intel", 0xF176: "overview", 0x15CFE: "council", 0xE770: "announce", 0xDF5A: "invention", 0xDED0: "offer", 0xC4EC: "logfull",
}
WINDOW_KINDS = ("tank", "ship", "staff", "building", *WINDOW_ENTRIES.values())
OWN_HOOKS = ("tank", "ship", "staff")  # these have their own event, entry and exit points above
POLL_EVENT = 0x50DA  # the rts of $50B2 taken when it reports an event (D0 = 0)
NUMBER_PARSED = 0x15CFC  # rts of $15CD0: D1 = the number typed at $5110
WINDOW_RETURNS = {"intel": 0xE36E, "overview": 0x15AA4, "council": 0x15EC8}  # not left at their (first) THAW, unlike the others
# The overview and the council room set and clear $156A8 bit 4 themselves instead of calling FREEZE / $B628.
OWN_FREEZE = (0xF1A4, 0x15D32, 0x15D98)  # $15D98: again after each report, whose $B628 cleared the bit
OWN_THAW = (0xF3B0, 0x15EC8)
CLICK_WAITED = 0x2E5C  # rts of $2E48 (wait for a left press, then its release), which the council uses instead of $50B2
CLICK_CALLERS = (0x15DA6, 0xB9F2)  # its return addresses in the room and in a report opened from it ($2E52 alone: no click)
MESSAGE_LINE = 0x551A  # post string D0 on the message line
MESSAGE_LOG = 0x5A8C  # post string D0 in the log panel

# The disk menu (its loop is $7EF6): its prints and erases, seen with --tape and written to menu-tape.jsonl.
MENU_PROMPT = 0x8462  # prints string D0 and D1 (0 = none) on the two prompt lines
MENU_RESULT = 0x83A2  # the same on the two result lines
MENU_PROMPT_GONE = 0x84F4  # erases the prompt lines
MENU_RESULT_GONE = 0x7F0C  # the result lines' countdown is over
MENU_LIST = 0x938D  # 0 = no list, 1 save, 2 load, 3 scenario, 4 music

DIALOG_ENTRIES = {pc: kind for pc, kind in WINDOW_ENTRIES.items() if kind in ("announce", "invention", "offer", "logfull")}
EXIT_BUTTON, ACCEPT_BUTTON = (280, 147), (304, 147)  # rectangles 9 and 8 of $5E06; the offer: 8 = accept ($11192), 9 = refuse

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
        self.turn_rows: list[dict] = []
        self.events: list[dict] = []  # production-style stream in arrival order (rng, top, snap)
        self.input_rows: list[dict] = []  # what the original's input poll saw, pass by pass (recorded with --tape)
        self.menu_rows: list[dict] = []  # every button change, key and picture, and what the disk menu prints
        self._pending: dict | None = None
        self._window: str | None = None  # kind of the open window
        self._menu = False
        self.over = False  # the game over dialog came up: no pass top can follow
        self.ended = False  # the same, and it stays set when a new game is started from the disk menu
        self.on_progress = None
        self._dialogs: dict[str, int] = {}  # dialogs answered by `play:`, per kind and number
        self.stager = Stager(machine)
        self.sites = invasion_sites() if tape else {}
        self.out.mkdir(parents=True, exist_ok=True)
        status = machine.status()
        if status["pc"] == boot.ADDR_PASS_TOP:
            self._pass_top(status)
        machine.observe(boot.ADDR_PASS_TOP, self._pass_top)
        if tape:
            machine.on_button = lambda: self._menu_row(machine.frame(), "button")
            for pc, ev in ((MENU_PROMPT, "prompt"), (MENU_RESULT, "result")):
                machine.observe(pc, lambda stop, ev=ev: self._menu_print(stop, ev))
            for pc, ev in ((MENU_PROMPT_GONE, "prompt-gone"), (MENU_RESULT_GONE, "result-gone")):
                machine.observe(pc, lambda stop, ev=ev: self._menu_row(stop["frame"], ev))
            machine.observe(RNG_ENTRY, self._rng_entry)
            machine.observe(RNG_TOD, self._rng_tod)
            machine.observe(RNG_EXIT, self._rng_exit)
            machine.observe(TOD_GATE, self._tod_gate)
            machine.observe(RASTER_WAVE, self._raster)
            for pc in RASTER_TURN:
                machine.observe(pc, self._turn)
            machine.observe(INPUT_POLL, self._input_poll)
            machine.observe(INPUT_KEYS, self._input_keys)
            machine.observe(MENU_OPEN, self._menu_open)
            machine.observe(MENU_EVENT, lambda stop: self._input_row(stop, "menu", **self._input_state()))
            machine.observe(MENU_EXIT, self._menu_exit)
            machine.observe(FREEZE, self._freeze)
            machine.observe(DAY_STEP, lambda stop: self._input_row(stop, "day"))
            machine.observe(THAW, self._thaw)
            machine.observe(STAFF_OPEN, lambda stop: self._open(stop, "staff"))
            machine.observe(STAFF_EVENT, lambda stop: self._input_row(stop, "screen", **self._input_state()))
            machine.observe(STAFF_VALUE, self._staff_value)
            machine.observe(STAFF_EXIT, self._close)
            machine.observe(TANK_OPEN, lambda stop: self._open(stop, "tank"))
            machine.observe(TANK_EVENT, lambda stop: self._input_row(stop, "screen", **self._input_state()))
            machine.observe(TANK_VALUE, lambda stop: self._input_row(stop, "entry", pool=0, value=self.m.regs()["d1"] & 0xFF))
            for pc in TANK_EXITS:
                machine.observe(pc, self._close)
            machine.observe(SHIP_OPEN, lambda stop: self._open(stop, "ship"))
            machine.observe(SHIP_EVENT, lambda stop: self._input_row(stop, "screen", **self._input_state()))
            machine.observe(SHIP_EXIT, self._close)  # also reached by the refusal, which opened no window
            for pc, kind in WINDOW_ENTRIES.items():
                machine.observe(pc, lambda stop, kind=kind: self._open(stop, kind))
            machine.observe(POLL_EVENT, self._window_event)
            machine.observe(NUMBER_PARSED, self._number)
            for pc in OWN_FREEZE:
                machine.observe(pc, lambda stop: self._input_row(stop, "freeze"))
            for pc in OWN_THAW:  # before WINDOW_RETURNS: the council's rts is both
                machine.observe(pc, self._own_thaw)
            machine.observe(CLICK_WAITED, self._clicked)
            for kind, pc in WINDOW_RETURNS.items():
                if pc in OWN_THAW:
                    continue
                machine.observe(pc, lambda stop, kind=kind: self._close(stop) if self._window == kind else None)
            machine.observe(MESSAGE_LINE, lambda stop: self._input_row(stop, "message", to="line", index=self.m.regs()["d0"] & 0xFFFF))
            machine.observe(MESSAGE_LOG, lambda stop: self._input_row(stop, "message", to="log", index=self.m.regs()["d0"] & 0xFFFF))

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
        self.over = False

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
        regs = self.m.regs()
        # A VBL interrupt taken at the breakpoint returns to the same PC and stops there again. An enemy attacks at most
        # once per pass, so a second stop for the same record in the same pass is that repeat, not a second read.
        last = self.tod_rows[-1] if self.tod_rows else None
        if last and last["pass"] == self.pass_index and last["record"] == f"${regs['a5']:X}":
            return
        self.tod_rows.append({"n": len(self.tod_rows) + 1, "pass": self.pass_index, "frame": stop["frame"], "cck": stop.get("cck"),
                              "site": "enemy-attack-tod-gate", "ret": "$1269A", "record": f"${regs['a5']:X}", "value": regs["d1"] & 0xFF})

    def _raster(self, stop: dict) -> None:
        self.raster_rows.append({"n": len(self.raster_rows) + 1, "pass": self.pass_index, "frame": stop["frame"],
                                 "site": "wave-entry-jitter-raster", "ret": "$11848", "value": self.m.regs()["d2"] & 1})

    def _turn(self, stop: dict) -> None:
        self.turn_rows.append({"n": len(self.turn_rows) + 1, "pass": self.pass_index, "frame": stop["frame"],
                               "site": "gun-turn-raster", "ret": f"${stop['pc']:X}", "value": self.m.regs()["d2"] & 1})

    def _input_row(self, stop: dict, ev: str, **fields) -> None:
        self.input_rows.append({"ev": ev, "pass": self.pass_index, "frame": stop["frame"], **fields})

    def _menu_open(self, stop: dict) -> None:
        self._menu = True
        self._input_row(stop, "menu-open")

    def _menu_exit(self, stop: dict) -> None:
        self._menu = False
        self._input_row(stop, "menu-exit")

    def _open(self, stop: dict, kind: str) -> None:
        if self._window is None:  # the council room calls the report routines: they stay part of its session
            self._window = kind
            fields = {"id": self.m.regs()["d1"] & 0xFF} if kind in ("announce", "invention") else {}
            self._input_row(stop, "screen-open", kind=kind, **fields)

    def _close(self, stop: dict) -> None:
        if self._window is not None:
            self._input_row(stop, "screen-exit")
        self._window = None

    def _freeze(self, stop: dict) -> None:
        if self._window is None and not self._menu:  # every other way to $B680 has its entry in WINDOW_ENTRIES
            self._open(stop, "building")
        self._input_row(stop, "freeze")

    def _thaw(self, stop: dict) -> None:
        if self._window is not None and self._window not in OWN_HOOKS and self._window not in WINDOW_RETURNS:
            self._close(stop)
        self._input_row(stop, "thaw")

    def _own_thaw(self, stop: dict) -> None:
        self._input_row(stop, "thaw")
        if WINDOW_RETURNS.get(self._window or "") == stop["pc"]:
            self._close(stop)

    def _clicked(self, stop: dict) -> None:
        """One press and release seen by $2E48: the press is dated one frame earlier (its loop is not observed)."""
        if self._window != "council" or self.m.long(self.m.regs()["a7"]) not in CLICK_CALLERS:
            return
        state = self._input_state()
        self.input_rows.append({"ev": "screen", "pass": self.pass_index, "frame": stop["frame"] - 1, **state, "left": True})
        self._input_row(stop, "screen", **{**state, "left": False})

    def _window_event(self, stop: dict) -> None:
        if self._window is None or self._window in OWN_HOOKS:
            return
        state = self._input_state()
        last = self.input_rows[-1]
        # An interrupt taken at the breakpoint returns to it and stops there again: the same event, not a second one.
        if last["ev"] == "screen" and stop["frame"] - last["frame"] <= 1 and all(last[k] == state[k] for k in ("x", "y", "left", "right")):
            return
        self._input_row(stop, "screen", **state)

    def _number(self, stop: dict) -> None:
        if self._window is not None and self._window not in OWN_HOOKS:
            self._input_row(stop, "entry", value=self.m.regs()["d1"])

    def _menu_row(self, frame: int, ev: str, **fields) -> None:
        x, y = self.m.pointer()
        self.menu_rows.append({"ev": ev, "pass": self.pass_index, "frame": frame, "x": x, "y": y, "left": self.m.buttons["left"],
                               "right": self.m.buttons["right"], "list": self.m.byte(MENU_LIST), **fields})

    def _menu_print(self, stop: dict, ev: str) -> None:
        regs = self.m.regs()
        self._menu_row(stop["frame"], ev, strings=[regs["d0"] & 0xFFFF, regs["d1"] & 0xFFFF])

    def picture(self, name: str) -> None:
        """Marks where in the input a native frame was saved, for the comparator's pixel comparison."""
        if self.tape:
            self._menu_row(self.m.frame(), "picture", name=name)
        if self.tape and self.pass_index is not None:
            x, y = self.m.pointer()
            self.input_rows.append({"ev": "picture", "pass": self.pass_index, "frame": self.m.frame(), "name": name, "x": x, "y": y})

    def _staff_value(self, stop: dict) -> None:
        regs = self.m.regs()
        self._input_row(stop, "entry", pool=(regs["d2"] & 0xFFFF) // 4, value=regs["d1"])

    def typed(self, text: str) -> None:
        """Records what a `type:` step is about to send, for the comparator to send to the remake."""
        if self.tape:
            self._menu_row(self.m.frame(), "typed", text=text)
        if self.tape and self.pass_index is not None:
            self.input_rows.append({"ev": "typed", "pass": self.pass_index, "frame": self.m.frame(), "text": text})

    def _input_state(self) -> dict:
        x, y = self.m.pointer()
        return {"x": x, "y": y, "left": self.m.buttons["left"], "right": self.m.buttons["right"], "flags": self.m.byte(0x156A8)}

    def _input_poll(self, stop: dict) -> None:
        if self.pass_index is not None:
            self._input_row(stop, "poll", event=(self.m.regs()["d0"] & 0xFF) == 0, **self._input_state())

    def _input_keys(self, stop: dict) -> None:
        code = self.m.byte(0x161A0)
        if code and self.pass_index is not None:
            self._input_row(stop, "key", code=code)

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
        self.files.append({"file": path.name, **info, "staged": len(self.stager.writes), "bytes": sum(s["len"] for s in data["segs"])})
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
        def key(text: str) -> tuple[int, int, int]:
            day, month, year = (int(part) for part in text.split("/"))
            return year, month, day

        if key(self.date()) > key(date):
            raise HarnessError(f"date {date} is already past (now {self.date()})")
        for _ in range(max_passes):
            if self.m.status()["pc"] == boot.ADDR_PASS_TOP and self.date() == date:
                return
            self.to_pass(self.next_pass())
        raise StageTimeout(f"date {date} not reached within {max_passes} passes (now {self.date()})")

    def play(self, passes: int, every: int, answer: str, pictures: int) -> None:
        """Run `passes` passes; dialogs that stop the map loop are closed with the button a player uses."""
        if not self.tape:
            raise HarnessError("play: needs --tape")
        target = self.next_pass(passes)
        stops = (boot.ADDR_PASS_TOP, *DIALOG_ENTRIES)
        for pc in stops:
            self.m.add_break(pc)
        try:
            stop = None
            while not self.over:
                if stop is None:
                    at_top = self.m.status()["pc"] == boot.ADDR_PASS_TOP
                    label = f"p{self.pass_index or 0:06d}"
                    if at_top and self.pass_index % every == 0 and not any(f["label"] == label for f in self.files):
                        self.snapshot(label)
                        if self.on_progress and self.pass_index % (6 * every) == 0:
                            self.on_progress(label)  # the tapes so far, so that a long run can be compared while it goes on
                    if at_top and self.pass_index >= target:
                        return
                    stop = self.m.continue_to_break(30, 300.0, what=f"pass {self.next_pass()}")
                stop = self._answer(DIALOG_ENTRIES[stop["pc"]], answer, pictures) if stop["pc"] in DIALOG_ENTRIES else None
        finally:
            for pc in stops:
                self.m.remove_break(pc)

    def _answer(self, kind: str, answer: str, pictures: int) -> dict | None:
        """Closes the dialog that has just opened; returns the stop that ended the last run if it was a breakpoint."""
        row = next(r for r in reversed(self.input_rows) if r["ev"] == "screen-open")
        key = f"{kind}{row.get('id', '')}"
        count = self._dialogs[key] = self._dialogs.get(key, 0) + 1
        offers = sum(n for k, n in self._dialogs.items() if k == "offer")
        accept = kind == "offer" and (answer == "accept" or (answer == "alternate" and offers % 2 == 0))
        log(f"pass {self.pass_index} {self.date()}: {key} dialog{f' ({'accept' if accept else 'refuse'})' if kind == 'offer' else ''}")
        self.m.run_for(1.0)  # drawn into the hidden bitplanes and swapped in some frames after the entry
        self.m.move_pointer(*(ACCEPT_BUTTON if accept else EXIT_BUTTON), tolerance=4)
        if count <= pictures:
            name = f"{key}-p{self.pass_index}"
            self.picture(name)
            self.m.screenshot(self.out / "screens" / f"{name}.png", native=True)
        if kind == "announce" and row["id"] < 2:
            self.over = self.ended = True
            log(f"game over (announcement {row['id']}) in pass {self.pass_index}, {self.date()}")
            return None
        self.m.mouse(left=True)
        self.m.run_for(0.2)
        self.m.mouse(left=False)
        stop = self.m.run_for(0.4)
        return stop if stop.get("reason") == "breakpoint" else None

    # -- output
    def finish(self, info: dict) -> None:
        def write(name: str, text: str) -> None:
            part = self.out / f"{name}.part"
            part.write_text(text, encoding="utf-8")
            part.replace(self.out / name)  # a reader of a run in progress never sees half a file

        def jsonl(name: str, rows: list[dict]) -> None:
            write(name, "".join(json.dumps(r) + "\n" for r in rows))

        summary = {**info, "snapshots": self.files, "stagingWrites": self.stager.writes, "passTops": [{"pass": p["pass"], "frame": p["frame"]} for p in self.passes]}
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
            jsonl("tape-turn.jsonl", self.turn_rows)  # apart: the invasion contract knows no such site
            jsonl("input-tape.jsonl", self.input_rows)
            jsonl("menu-tape.jsonl", self.menu_rows)
            self._export_model_check()
            self._export_tutorial_chain()
            summary["tape"] = {"rng": len(self.rng_rows), "tod": len(self.tod_rows), "raster": len(self.raster_rows),
                               "repeatedStops": self.m.repeated_stops, "unfinishedDraw": self._pending is not None, "invasionSiteLabels": len(self.sites)}
            log(f"tapes: {len(self.rng_rows)} random draws, {len(self.tod_rows)} TOD gate reads, {len(self.raster_rows)} raster reads")
        write("run.json", json.dumps(summary, indent=1))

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
_STEP = re.compile(r"^(play|snap|file|invasion|pass|date|seconds|after|pc|move|click|rclick|press|release|cell|type|key|screenshot|native|poke|tank|ship|pin|gun|spawn|wave|over|window|launcher|building|invention)(?::(.*))?$", re.S)
# What still works after the game over dialog: its button and the disk menu behind it. A new game's first pass top clears `over`.
MENU_STEPS = ("after", "move", "click", "rclick", "press", "release", "key", "type", "screenshot", "native")
_LABEL = re.compile(r"^[A-Za-z0-9_.-]+$")


def parse_step(text: str):
    """Validate one step before the emulator starts; returns (kind, argument)."""
    match = _STEP.match(text)
    if not match:
        raise HarnessError(f"unknown step {text!r}")
    kind, arg = match.group(1), match.group(2)
    if arg is None and kind not in ("click", "rclick"):
        raise HarnessError(f"step {text!r} needs an argument")
    try:
        if kind in ("snap", "file", "invasion", "screenshot", "native"):
            if not _LABEL.match(arg):
                raise ValueError("use letters, digits, '_', '-' and '.'")
            return kind, arg
        if kind == "pass":
            return kind, (arg.startswith("+"), int(arg.lstrip("+")))
        if kind == "play":
            n, every, answer, pictures = (*arg.split(","), *("1000000", "refuse", "2")[arg.count(","):])
            if int(n) < 1 or int(every) < 1 or answer not in ("refuse", "accept", "alternate"):
                raise ValueError("expected N[,EVERY[,refuse|accept|alternate[,PICTURES]]]")
            return kind, (int(n), int(every), answer, int(pictures))
        if kind == "date":
            if not re.fullmatch(r"\d\d/\d\d/\d{4}", arg):
                raise ValueError("expected DD/MM/YYYY")
            return kind, arg
        if kind in ("seconds", "after"):
            return kind, float(arg)
        if kind == "pc":
            addr, _, count = arg.partition("#")
            return kind, (int(addr.lstrip("$"), 16), int(count) if count else 1)
        if kind in ("press", "release"):
            if arg not in ("left", "right"):
                raise ValueError("expected left or right")
            return kind, arg
        if kind == "poke":
            where, _, reason = arg.partition("@")
            addr, _, data = where.partition("=")
            if not reason.strip() or not data:
                raise ValueError("expected ADDR=HEX@REASON")
            return kind, (int(addr.lstrip("$"), 16), bytes.fromhex(data), reason.strip())
        if kind == "window":
            if arg not in WINDOW_KINDS:
                raise ValueError(f"expected one of {', '.join(WINDOW_KINDS)}")
            return kind, arg
        if kind == "over":
            what, _, slot = arg.partition(",")
            if what not in ("tank", "ship"):
                raise ValueError("expected tank,SLOT or ship,SLOT")
            return kind, (what, int(slot))
        if kind in ("tank", "ship", "pin", "gun", "launcher", "building", "invention", "spawn", "wave"):
            letters = {"gun": ("A", "B"), "launcher": ("S", "L")}.get(kind, ())
            values = tuple(v if v in letters else int(v, 0) for v in arg.split(","))
            low, high = {"tank": (2, 3), "ship": (3, 4), "pin": (3, 3), "gun": (3, 3), "launcher": (3, 3), "building": (4, 4), "invention": (1, 1), "spawn": (5, 5), "wave": (1, 1)}[kind]
            if not low <= len(values) <= high:
                raise ValueError(f"expected {low} to {high} numbers")
            return kind, values
        if kind in ("move", "click", "rclick", "cell"):
            if arg is None:
                return kind, None
            x, y = arg.split(",")
            return kind, (int(x), int(y))
        if kind == "key":
            return kind, int(arg, 0)
        return kind, arg.replace("\\n", "\n")
    except ValueError as e:
        raise HarnessError(f"step {text!r}: {e}") from e


DIRECTIONS = ((0, -1), (1, -1), (1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1))  # unit record +5


def pick_cell(px: int, py: int) -> tuple[int, int] | None:
    """The view cell $5CDA picks for a pointer position: the first of the 8 x 8 overlapping rectangles that holds it."""
    for vy in range(8):
        for vx in range(8):
            x0, y0 = 112 + 16 * (vx - vy), 24 + 8 * (vx + vy)
            if x0 <= px <= x0 + 31 and y0 <= py <= y0 + 14:
                return vx, vy
    return None


def cell_point(vx: int, vy: int, margin: int = 2) -> tuple[int, int]:
    """A pointer position that still picks view cell (vx, vy) when the servo stops up to `margin` pixels off."""
    x0, y0 = 112 + 16 * (vx - vy), 24 + 8 * (vx + vy)
    around = range(-margin, margin + 1)
    good = [(x, y) for y in range(y0, y0 + 15) for x in range(x0, x0 + 32)
            if all(pick_cell(x + dx, y + dy) == (vx, vy) for dx in around for dy in around)]
    if not good:
        raise HarnessError(f"no safe pointer position for view cell ({vx}, {vy})")
    return min(good, key=lambda p: (p[0] - x0 - 16) ** 2 + (p[1] - y0 - 7) ** 2)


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
    elif kind == "play":
        capture.play(*arg)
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
    elif kind == "rclick":
        if arg:
            m.move_pointer(*arg)
        m.mouse(right=True)
        m.run_for(0.2)
        m.mouse(right=False)
        m.run_for(0.2)
    elif kind in ("press", "release"):
        m.mouse(**{arg: kind == "press"})
    elif kind == "cell":
        vx, vy = arg[0] - m.word(0x144E4), arg[1] - m.word(0x144E6)
        if not (0 <= vx < 8 and 0 <= vy < 8):
            raise HarnessError(f"cell {arg} is outside the view at ({m.word(0x144E4)}, {m.word(0x144E6)})")
        m.move_pointer(*cell_point(vx, vy), tolerance=2)
    elif kind == "over":
        what, slot = arg
        at = (staging.TANKS if what == "tank" else staging.SHIPS) + slot * staging.RECORD
        for _ in range(6):
            if m.byte(at) == 0:
                raise HarnessError(f"{what} slot {slot} is empty")
            aim = (m.byte(at + 1), m.byte(at + 2))
            if m.word(at + 6):  # moving: aim at the next cell and wait for the unit to enter it
                dx, dy = DIRECTIONS[m.byte(at + 5) & 7]
                aim = (aim[0] + dx, aim[1] + dy)
            run_step(capture, ("cell", aim), pc_limit)
            for _ in range(24):
                if (m.byte(at + 1), m.byte(at + 2)) == aim or not m.word(at + 6):
                    break
                capture.to_pass(capture.next_pass())
            if (m.byte(at + 1), m.byte(at + 2)) == aim:
                break
        else:
            raise HarnessError(f"{what} slot {slot} kept moving away from the pointer")
        log(f"pointer over {what} slot {slot} at {aim}")
    elif kind == "window":
        opened = next((r for r in reversed(capture.input_rows) if r["ev"] in ("screen-open", "screen-exit")), None)
        if opened is None or opened["ev"] != "screen-open" or opened["kind"] != arg:
            raise HarnessError(f"the {arg} window is not open")
    elif kind == "type":
        capture.typed(arg)
        m.type_text(arg)
    elif kind == "key":
        m.call("input.key", {"rawkey": arg, "action": "press", "hold_ms": 100})
        m.run_for(0.5)
    elif kind == "poke":
        capture.stager.write(*arg)
    elif kind in ("tank", "ship", "pin", "gun", "launcher", "building", "invention", "spawn", "wave"):
        getattr(capture.stager, kind)(*arg)
    elif kind in ("screenshot", "native"):
        if kind == "native":
            if capture._window is not None:
                m.run_for(0.6)  # the window is drawn into the hidden bitmap and swapped in some frames after the click
            capture.picture(arg)
        log(f"screenshot: {m.screenshot(capture.out / 'screens' / f'{arg}.png', native=kind == 'native')}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture original RAM snapshots at named checkpoints.",
                                     epilog=__doc__.split("\n\n", 2)[2], formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("steps", nargs="+", help="steps, run in order (see below)")
    parser.add_argument("--name", default="capture", help="run folder suffix")
    parser.add_argument("--from", dest="start", choices=("tutorial", "scenario", "disk-menu", "state"), default="tutorial",
                        help="where the steps begin (default: first map pass of the tutorial)")
    parser.add_argument("--scenario", type=int, help="with --from scenario: row of the original's scenario list, 0..9")
    parser.add_argument("--state", help="with --from state: a Copperline save state made by this harness (same machine and inputs)")
    parser.add_argument("--save-state", action="store_true", help="also save the machine state after the last step (end.clstate)")
    parser.add_argument("--tape", action="store_true", help="record random draws, TOD gate reads and raster reads")
    parser.add_argument("--pc-limit", type=float, default=60.0, help="emulated seconds allowed per pc: arrival (default 60)")
    parser.add_argument("--save-disk", action="store_true",
                        help="give the original an expanded Disk.4 in a folder of this run that it can write (saving and loading games)")
    boot.add_common_arguments(parser)
    args = parser.parse_args(argv)
    try:
        steps = [parse_step(s) for s in args.steps]
        if (args.start == "state") != bool(args.state):
            raise HarnessError("--from state and --state go together")
        if (args.start == "scenario") != (args.scenario is not None) or args.scenario not in (None, *range(10)):
            raise HarnessError("--from scenario needs --scenario 0..9")
        started = time.monotonic()
        paths = boot.paths_from_args(args)
        staged = boot.prepare(paths, boot.machine_from_args(args), save_disk=args.save_disk)
        run_dir = boot.new_run_dir(paths, args.name)
        if args.save_disk:
            staged = boot.writable_copy(staged, run_dir)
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
            info = {"tool": "tools/copperline/snapshot.py", "from": args.start, "scenario": args.scenario, "steps": args.steps, "machine": staged["machine"],
                    "cacheKey": staged["key"], "freshBoot": bool(args.fresh_boot)}
            try:
                if args.start == "tutorial":
                    # Armed before the click, so draws made while the map is set up are on the tape too.
                    capture = Capture(m, run_dir, tape=args.tape)
                    boot.start_tutorial(m, shots)
                elif args.start == "scenario":
                    capture = Capture(m, run_dir, tape=args.tape)
                    boot.start_scenario(m, args.scenario, shots)
                else:
                    capture = Capture(m, run_dir, tape=args.tape)

                def progress(label: str) -> None:
                    capture.finish({**info, "completed": False})
                    if args.save_state:  # `--from state --state progress.clstate` goes on from here (pass numbers restart at 0)
                        m.save_state(run_dir / "progress.part.clstate")
                        (run_dir / "progress.part.clstate").replace(run_dir / "progress.clstate")
                        (run_dir / "progress.txt").write_text(label, encoding="utf-8")

                capture.on_progress = progress
                menu_input = False
                for text, step in zip(args.steps, steps):
                    if capture.over and step[0] in ("click", "release"):
                        menu_input = True  # the dialog or the disk menu got a click: a new game may have begun, so pass: may wait for it
                    if capture.over and step[0] not in MENU_STEPS and not (step[0] == "pass" and menu_input):
                        log(f"step {text!r} skipped: the game is over")
                        continue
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
                info["gameOver"] = capture.ended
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
