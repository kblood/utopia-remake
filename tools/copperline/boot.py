#!/usr/bin/env python3
"""Boot the player's Amiga Utopia (WHDLoad 1.2) headless in Copperline and drive it to a known screen.

Standard library only. Import it (`import boot`) or run it:

    python tools/copperline/boot.py --stop-at disk-menu
    python tools/copperline/boot.py --stop-at tutorial

Everything it writes (staged Kickstart, boot tree, emulator log, save state, screenshots) goes below the git-ignored
`captures/` folder. Nothing from the game or the ROM may be committed. See notes/formats/capture-harness.md.

Public surface used by other tools, tools/audio among them (keep stable):
    Paths, HarnessError, ControlError, StageTimeout, ControlClient, Machine, DISK_ICON_CENTRE, log()
    resolve_paths(), prepare(), launch(), boot_to_disk_menu(), start_tutorial(), disk_menu(), open_session(), new_run_dir(),
    state_path(), check_captures_ignored(), add_common_arguments(), paths_from_args(), machine_from_args()
    Machine: call/status/seconds/frame, run_until_seconds/run_for/run_to_pc, add_break/remove_break/observe/unobserve,
             read/byte/word/long/regs, mouse/click/type_text/pointer/move_pointer, screenshot/save_state/load_state, close
    prepare(..., audio=True) stages a config with audio output enabled (a separate cache key and save state).

All game addresses are the original's (see notes/formats/*.md); file offset on Disk.1 = address + $28800.
"""

from __future__ import annotations

import argparse
import atexit
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import xpk_mash  # noqa: E402

REPO = Path(__file__).resolve().parents[2]

# ---- machine-local defaults; each can be overridden by an environment variable or a command-line option --------------
_AUDIT = Path(r"E:\Games\Emulator\Amiga\AmiHET\Copperline_Audit_20261021")
DEFAULTS = {
    # UTOPIA_COPPERLINE: path of copperline.exe
    "copperline": _AUDIT / "Copperline-1.0.1" / "Copperline-1.0.1-win-x64" / "copperline.exe",
    # UTOPIA_GAME_DIR: the player's WHDLoad game folder (read only)
    "game": REPO / "original" / "utopia-whdload",
    # UTOPIA_BOOT_SUPPORT: folder holding C/WHDLoad, C/Assign and Libs/xpkmaster.library (5.2)
    "support": _AUDIT / "Utopia_Record_20261110" / "boot",
    # UTOPIA_KICKSTART_DIR: the player's Amiga Forever "Shared/rom" folder (encrypted ROMs + rom.key)
    "kickstart_dir": Path(r"E:\Games\Emulator\Amiga\Amiga Forever\Shared\rom"),
    # UTOPIA_CAPTURE_DIR: output root (must stay out of git)
    "captures": REPO / "captures",
}
ENV = {
    "copperline": "UTOPIA_COPPERLINE",
    "game": "UTOPIA_GAME_DIR",
    "support": "UTOPIA_BOOT_SUPPORT",
    "kickstart": "UTOPIA_KICKSTART",  # a PLAIN (decrypted) 512 KiB Kickstart 3.1 A1200 image; skips staging
    "kickstart_dir": "UTOPIA_KICKSTART_DIR",
    "captures": "UTOPIA_CAPTURE_DIR",
}

GAME_FILES = ("Disk.1", "Disk.2", "Utopia.Slave")
GAME_FILES_OPTIONAL = ("disk.4",)
SUPPORT_FILES = ("C/WHDLoad", "C/Assign", "Libs/xpkmaster.library")
STARTUP_SEQUENCE = "Assign LIBS: UT:Libs ADD\nCD UT:Utopia\nUT:C/WHDLoad Utopia.Slave\n"
KICK_NAME = "kick40068.A1200"
KICK_SIZE = 512 * 1024

# The machine of the verified route (notes/formats/screens.md section 10): A1200, 68020, AGA PAL, 2 MiB chip, 4 MiB fast.
MACHINE_DEFAULT = {"profile": "A1200", "cpu": "68020", "chip": "2M", "fast": "4M", "revision": "AGA", "video": "PAL"}

# ---- original addresses used to recognise boot stages -----------------------------------------------------------------
RUN_SLICE = 10.0  # emulated seconds per run_until request
ADDR_ROLL_LOOP = 0x78662  # credit roll loop top: stops once per roll wrap
ADDR_KEY_LOOP = 0x78BFC  # code-check key loop
ADDR_DISK_MENU = 0x7E52  # disk menu set-up
ADDR_DISK_LOOP = 0x7EF6  # disk menu loop
ADDR_TUTORIAL = 0x80C8  # disk menu icon 6 handler
ADDR_DISK_MODE = 0x938D  # list mode of the disk menu: 3 = scenario list
ADDR_SCENARIO_LOAD = 0x88F0  # handler of a picked scenario row
ADDR_SCENARIO_INDEX = 0x135C2
ADDR_PASS_TOP = 0x157BC  # map main loop top, once per pass
ADDR_POINTER = 0x161A6  # game pointer, x word then y word ($CCCC fill before the game proper runs)
# Disk menu icon rectangles ($8CB4), centre points in game pixels, indexed by the $7FE4 dispatch value.
DISK_ICON_CENTRE = {
    0: (224, 39), 1: (272, 39), 2: (224, 85), 3: (272, 85), 4: (224, 131), 5: (272, 131),
    6: (176, 39), 7: (176, 85), 8: (176, 131),
}


class HarnessError(RuntimeError):
    """Any failure the harness can explain."""


class ControlError(HarnessError):
    """The control server refused a request or the connection broke."""


class StageTimeout(HarnessError):
    """A boot stage or checkpoint was not reached in the allowed emulated or wall-clock time."""


def log(msg: str) -> None:
    print(f"[harness] {msg}", flush=True)


@dataclass
class Paths:
    copperline: Path
    game: Path
    support: Path
    kickstart_dir: Path
    captures: Path
    kickstart: Path | None = None


def resolve_paths(**overrides) -> Paths:
    """Defaults, then environment variables, then explicit keyword overrides (None is ignored)."""
    values = {}
    for key in ("copperline", "game", "support", "kickstart_dir", "captures", "kickstart"):
        value = overrides.get(key) or os.environ.get(ENV[key]) or DEFAULTS.get(key)
        values[key] = Path(value).resolve() if value else None
    return Paths(**values)


def _need_file(path: Path, what: str, env: str) -> Path:
    if not path.is_file():
        raise HarnessError(f"{what} not found: {path} (set {env} or pass the matching option)")
    return path


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_captures_ignored(captures: Path) -> None:
    """Refuse an output folder inside the repository that git would not ignore (captures hold game and ROM bytes)."""
    try:
        relative = captures.resolve().relative_to(REPO)
    except ValueError:
        return  # outside the repository
    if not relative.parts:
        raise HarnessError("the capture folder must not be the repository root")
    probe = relative.as_posix() + "/probe.bin"
    try:
        result = subprocess.run(["git", "-C", str(REPO), "check-ignore", "-q", "--no-index", probe], timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise HarnessError(f"cannot verify that {relative} is git-ignored: {e}") from e
    if result.returncode != 0:
        raise HarnessError(f"refusing to write captures into {relative}: git does not ignore it (add it to .gitignore)")


# ---- control protocol ---------------------------------------------------------------------------------------------------
class ControlClient:
    """One persistent JSON-RPC connection (newline-delimited). Breakpoints live only as long as this connection."""

    def __init__(self, listen: str, token: str, timeout: float = 30.0):
        host, port = listen.rsplit(":", 1)
        try:
            self.sock = socket.create_connection((host, int(port)), timeout=timeout)
        except OSError as e:
            raise ControlError(f"cannot connect to the control server at {listen}: {e}") from e
        self.buffer = b""
        self.next_id = 0
        self.events: list[dict] = []
        self.default_timeout = timeout
        try:
            self.call("hello", {"token": token})
        except ControlError as e:
            self.close()
            raise ControlError(f"authentication failed: {e}") from e

    def _readline(self, deadline: float) -> bytes:
        while b"\n" not in self.buffer:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ControlError("timed out waiting for the control server")
            self.sock.settimeout(remaining)
            try:
                chunk = self.sock.recv(1 << 20)
            except socket.timeout as e:
                raise ControlError("timed out waiting for the control server") from e
            except OSError as e:
                raise ControlError(f"control connection failed: {e}") from e
            if not chunk:
                raise ControlError("the control server closed the connection (did the emulator exit?)")
            self.buffer += chunk
        line, self.buffer = self.buffer.split(b"\n", 1)
        return line

    def call(self, method: str, params: dict | None = None, timeout: float | None = None):
        self.next_id += 1
        ident = self.next_id
        request = {"jsonrpc": "2.0", "id": ident, "method": method, "params": params or {}}
        try:
            self.sock.settimeout(self.default_timeout)
            self.sock.sendall((json.dumps(request) + "\n").encode("utf-8"))
        except OSError as e:
            raise ControlError(f"{method}: cannot send: {e}") from e
        deadline = time.monotonic() + (timeout or self.default_timeout)
        while True:
            line = self._readline(deadline)
            try:
                reply = json.loads(line)
            except ValueError as e:
                raise ControlError(f"{method}: reply is not JSON: {line[:200]!r}") from e
            if reply.get("id") != ident:
                self.events.append(reply)  # notification
                continue
            if "error" in reply:
                raise ControlError(f"{method} {json.dumps(params or {})}: {reply['error']}")
            return reply.get("result")

    def close(self) -> None:
        # shutdown() first: the one-client server must see EOF, otherwise the next connection hangs.
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.sock.close()


# ---- staging --------------------------------------------------------------------------------------------------------------
def _is_plain_kickstart(path: Path) -> bool:
    if not path.is_file() or path.stat().st_size != KICK_SIZE:
        return False
    with path.open("rb") as f:
        head = f.read(4)
    return head[:2] in (b"\x11\x11", b"\x11\x14") and head[2:4] == b"\x4e\xf9"


def stage_kickstart(paths: Paths, cache: Path, wall_timeout: float = 90.0) -> Path:
    """Return a plain Kickstart 3.1 (A1200) image below the capture cache.

    Order: the given plain image (UTOPIA_KICKSTART), a previously staged copy, otherwise let Copperline's own WHDLoad
    booter decrypt the player's Amiga Forever ROM: a `[whdload]` config writes Devs/Kickstarts/kick40068.A1200 into its
    library folder a few seconds after launch. The harness never implements or bypasses ROM decryption itself.
    """
    target = cache / "kickstart" / KICK_NAME
    if paths.kickstart:
        _need_file(paths.kickstart, "plain Kickstart", ENV["kickstart"])
        if not _is_plain_kickstart(paths.kickstart):
            raise HarnessError(f"{paths.kickstart} is not a plain 512 KiB Kickstart image (encrypted AMIROMTYPE1 ROMs are rejected by Copperline)")
        target.parent.mkdir(parents=True, exist_ok=True)
        if not (target.is_file() and target.samefile(paths.kickstart)):
            shutil.copyfile(paths.kickstart, target)
        return target
    if _is_plain_kickstart(target):
        return target
    if not paths.kickstart_dir.is_dir():
        raise HarnessError(f"Kickstart folder not found: {paths.kickstart_dir} (set {ENV['kickstart_dir']} or {ENV['kickstart']})")
    work = cache / "kickstart" / "stage"
    shutil.rmtree(work, ignore_errors=True)
    game = work / "game" / "Utopia"
    game.mkdir(parents=True)
    for name in GAME_FILES:
        shutil.copyfile(_need_file(paths.game / name, "game file", ENV["game"]), game / name)
    library = work / "library"
    config = work / "stage.toml"
    config.write_text(
        "[whdload]\n"
        f"game = '{game}'\n"
        f"library = '{library}'\n"
        f"kickstarts = '{paths.kickstart_dir}'\n"
        "[audio]\noutput_enabled = false\n",
        encoding="utf-8",
    )
    log("staging the decrypted Kickstart through Copperline's WHDLoad booter (first run only)")
    logfile = work / "stage.log"
    with logfile.open("wb") as out:
        proc = subprocess.Popen(
            [str(paths.copperline), "--factory", "--noaudio", "--config", str(config), "--control", "127.0.0.1:0", "--control-info", str(work / "control.json")],
            stdout=out, stderr=subprocess.STDOUT, cwd=str(work),
        )
        try:
            deadline = time.monotonic() + wall_timeout
            while time.monotonic() < deadline:
                found = [p for p in library.rglob(KICK_NAME) if _is_plain_kickstart(p)]
                if found:
                    shutil.copyfile(found[0], target)
                    break
                if proc.poll() is not None:
                    break
                time.sleep(0.5)
        finally:
            _stop_process(proc)
    if not _is_plain_kickstart(target):
        raise StageTimeout(f"Copperline did not stage {KICK_NAME}; see {logfile}")
    return target


def prepare(paths: Paths, machine: dict | None = None, audio: bool = False, save_disk: bool = False) -> dict:
    """Stage ROM, boot tree and config. Returns a dict with 'config', 'boot', 'rom', 'key', 'cache' and 'machine'.

    The staged tree lives in captures/cache/<key>/, where key covers the emulator, ROM, game files, boot support files and
    machine settings, so a cached save state is only reused for identical inputs.

    save_disk: stage Disk.4 expanded. WHDLoad stops at the first use of a compressed save file; it reads the file at start-up, so
    this needs its own boot (and cached state).
    """
    machine = {**MACHINE_DEFAULT, **(machine or {})}
    _need_file(paths.copperline, "copperline.exe", ENV["copperline"])
    for name in GAME_FILES:
        _need_file(paths.game / name, "game file", ENV["game"])
    for name in SUPPORT_FILES:
        _need_file(paths.support / name, f"boot support file {name}", ENV["support"])
    check_captures_ignored(paths.captures)
    cache_root = paths.captures / "cache"
    rom = stage_kickstart(paths, cache_root)

    names = list(GAME_FILES) + [n for n in GAME_FILES_OPTIONAL if (paths.game / n).is_file()]
    inputs = {f"game/{n}": _sha256(paths.game / n) for n in names}
    inputs.update({f"support/{n}": _sha256(paths.support / n) for n in SUPPORT_FILES})
    inputs["rom"] = _sha256(rom)
    stat = paths.copperline.stat()
    identity = {"inputs": inputs, "machine": machine, "audio": audio, "startup": STARTUP_SEQUENCE,
                "emulator": [stat.st_size, int(stat.st_mtime)]}
    startup = STARTUP_SEQUENCE
    if save_disk:
        if "disk.4" not in names:
            raise HarnessError("a save disk needs the game's disk.4")
        # Without its write cache WHDLoad writes a save to the file at once; it would else do so when the player quits (the slave has no quit key).
        startup = identity["startup"] = STARTUP_SEQUENCE.replace("Utopia.Slave", "Utopia.Slave NoWriteCache")
        identity["saveDisk"] = "expanded"
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:16]
    cache = cache_root / key
    boot_dir = cache / "boot"
    (boot_dir / "S").mkdir(parents=True, exist_ok=True)
    (boot_dir / "S" / "Startup-Sequence").write_bytes(startup.encode("ascii"))
    copies = [(paths.support / n, boot_dir / n, inputs[f"support/{n}"]) for n in SUPPORT_FILES]
    copies += [(paths.game / n, boot_dir / "Utopia" / n, inputs[f"game/{n}"]) for n in names if not (save_disk and n == "disk.4")]
    for source, dest, digest in copies:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.is_file() or _sha256(dest) != digest:
            shutil.copyfile(source, dest)
    if save_disk:
        raw, dest = (paths.game / "disk.4").read_bytes(), boot_dir / "Utopia" / "disk.4"
        disk = xpk_mash.unpack_xpk(raw) if raw[:4] == b"XPKF" else raw
        if not dest.is_file() or dest.read_bytes() != disk:
            dest.write_bytes(disk)
    config = cache / "copperline.toml"
    config.write_text(
        f"rom = '{rom}'\n"
        "identify = false\n\n"
        f"[machine]\nprofile = \"{machine['profile']}\"\n\n"
        f"[cpu]\nmodel = \"{machine['cpu']}\"\nfpu = false\n\n"
        f"[memory]\nchip = \"{machine['chip']}\"\nfast = \"{machine['fast']}\"\nslow = \"0\"\n\n"
        f"[chipset]\nrevision = \"{machine['revision']}\"\nvideo = \"{machine['video']}\"\n\n"
        f"[audio]\noutput_enabled = {'true' if audio else 'false'}\n\n"
        f"[[filesys]]\npath = '{boot_dir}'\nvolume = \"UT\"\nbootpri = 6\nreadonly = true\n",
        encoding="utf-8",
    )
    (cache / "inputs.json").write_text(json.dumps(identity, indent=1), encoding="utf-8")
    return {"config": config, "boot": boot_dir, "rom": rom, "key": key, "cache": cache, "machine": machine, "audio": audio}


def writable_copy(staged: dict, run_dir: Path) -> dict:
    """The staged boot tree copied into the run folder and mounted writable, so that a save changes only that run's Disk.4."""
    tree = run_dir / "boot"
    shutil.copytree(staged["boot"], tree)
    config = run_dir / "copperline.toml"
    text = staged["config"].read_text(encoding="utf-8")
    config.write_text(text.replace(f"path = '{staged['boot']}'", f"path = '{tree}'").replace("readonly = true", "readonly = false"), encoding="utf-8")
    return {**staged, "boot": tree, "config": config}


# ---- the running emulator -------------------------------------------------------------------------------------------------
def _stop_process(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(10)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(10)


REPEAT_CCK = 8000


class Machine:
    """A headless Copperline process plus its single control connection. Use as a context manager."""

    def __init__(self, proc: subprocess.Popen, client: ControlClient, run_dir: Path, logfile):
        self.proc = proc
        self._last_stop: tuple | None = None
        self.repeated_stops = 0
        self.client = client
        self.run_dir = run_dir
        self._logfile = logfile
        self._installed: dict[int, int] = {}  # pc -> breakpoint id on the server
        self.breaks: set[int] = set()  # addresses a caller is waiting for: reaching one ends a run
        self.observers: dict = {}  # pc -> handler(stop): called on every arrival, the run then continues
        self.on_button = None  # called after every button change
        self.buttons = {"left": False, "right": False}  # what this client last told the emulator to hold down

    # -- life cycle
    def close(self) -> None:
        if self.proc is None:
            return
        proc, self.proc = self.proc, None
        try:
            self.client.call("shutdown", timeout=10)
        except HarnessError:
            pass
        self.client.close()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            _stop_process(proc)
        self._logfile.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
        return False

    def call(self, method: str, params: dict | None = None, timeout: float | None = None):
        if self.proc is None:
            raise ControlError("the emulator has been closed")
        try:
            return self.client.call(method, params, timeout)
        except ControlError as e:
            if self.proc.poll() is not None:
                raise ControlError(f"{e}; the emulator exited with code {self.proc.returncode}, see {self.run_dir / 'emulator.log'}") from e
            raise

    # -- time
    def status(self) -> dict:
        return self.call("status")

    def seconds(self) -> float:
        return float(self.status()["seconds"])

    def frame(self) -> int:
        return int(self.status()["frame"])

    def run_until_seconds(self, target: float, wall_timeout: float = 600.0) -> dict:
        """Run to an absolute emulated time.

        Returns early (reason 'breakpoint') when an awaited breakpoint is hit. Observed addresses call their handler and
        the run goes on.
        """
        deadline = time.monotonic() + wall_timeout
        while True:
            now = self.status()
            if now["seconds"] >= target:
                return {**now, "reason": "time"}
            # run_until with a target in the past does nothing, hence the check above. The server answers only when the
            # machine stops (wait_ms did not bound a long run), so long runs are sent in slices to keep replies coming.
            slice_end = min(target, now["seconds"] + RUN_SLICE)
            stop = self.call("run_until", {"seconds": slice_end}, timeout=180)
            if stop.get("reason") in ("breakpoint", "watchpoint"):
                pc = stop.get("pc")
                # A VBL interrupt taken at a breakpoint returns to the same PC and stops there again, some 5850 colour clocks
                # later, with every register as it was. A loop also reaches an address twice that fast (the raster read of each
                # wave entry, the clock read of each enemy): there the registers differ, and the stop counts.
                regs = {k: v for k, v in self.regs().items() if k not in ("sr", "pc")}
                last, self._last_stop = self._last_stop, (pc, stop.get("cck"), regs)
                if last and last[0] == pc and last[2] == regs and None not in (last[1], stop.get("cck")) and 0 < stop["cck"] - last[1] < REPEAT_CCK:
                    self.repeated_stops += 1
                    if time.monotonic() > deadline:
                        raise StageTimeout(f"wall-clock limit {wall_timeout:.0f} s reached at pc ${pc:X}")
                    continue
                handler = self.observers.get(pc)
                if handler is not None:
                    handler(stop)
                if handler is None or pc in self.breaks:
                    return stop
            elif stop.get("seconds", 0) >= target or stop.get("seconds", 0) <= now["seconds"]:
                # the second case: the target lies less than one emulator step ahead, so the machine did not move and never will
                return {**stop, "reason": "time"}
            if time.monotonic() > deadline:
                raise StageTimeout(f"wall-clock limit {wall_timeout:.0f} s reached at emulated {stop.get('seconds')} s (target {target:.1f} s)")

    def run_for(self, emulated_seconds: float) -> dict:
        return self.run_until_seconds(self.seconds() + emulated_seconds)

    # -- breakpoints
    def _sync_break(self, pc: int) -> None:
        """Keep exactly one server breakpoint per address that is awaited or observed."""
        wanted = pc in self.breaks or pc in self.observers
        if wanted and pc not in self._installed:
            self._installed[pc] = self.call("break.add", {"kind": "pc", "addr": pc})["id"]
        elif not wanted and pc in self._installed:
            self.call("break.remove", {"id": self._installed.pop(pc)})

    def add_break(self, pc: int) -> None:
        self.breaks.add(pc)
        self._sync_break(pc)

    def remove_break(self, pc: int) -> None:
        self.breaks.discard(pc)
        self._sync_break(pc)

    def observe(self, pc: int, handler) -> None:
        """Call handler(stop_event) at every arrival at `pc` during any later run (the machine is paused meanwhile)."""
        self.observers[pc] = handler
        self._sync_break(pc)

    def unobserve(self, pc: int) -> None:
        self.observers.pop(pc, None)
        self._sync_break(pc)

    def clear_breaks(self) -> None:
        self.call("break.clear")
        self._installed.clear()
        self.breaks.clear()
        self.observers.clear()

    def continue_to_break(self, emulated_limit: float, wall_timeout: float = 600.0, what: str = "breakpoint") -> dict:
        """Continue until an armed breakpoint stops the machine, bounded by emulated and wall-clock time."""
        if not self.breaks:
            raise HarnessError("continue_to_break without a breakpoint")
        start = self.seconds()
        stop = self.run_until_seconds(start + emulated_limit, wall_timeout)
        if stop.get("reason") != "breakpoint":
            pcs = ", ".join(f"${pc:X}" for pc in self.breaks)
            raise StageTimeout(f"{what}: no stop at {pcs} within {emulated_limit:.0f} emulated s (from {start:.1f} s to {stop.get('seconds')} s, pc ${stop.get('pc', 0):X})")
        return stop

    def run_to_pc(self, pc: int, emulated_limit: float, wall_timeout: float = 600.0, what: str | None = None) -> dict:
        """Run to the next arrival at `pc`; the temporary breakpoint is removed afterwards."""
        had = pc in self.breaks
        self.add_break(pc)
        try:
            while True:
                stop = self.continue_to_break(emulated_limit, wall_timeout, what or f"run to ${pc:X}")
                if stop.get("pc") == pc:
                    return stop
        finally:
            if not had:
                self.remove_break(pc)

    # -- memory and registers
    def read(self, addr: int, length: int) -> bytes:
        result = self.call("mem.read", {"addr": addr, "len": length})
        data = bytes.fromhex(result["data"])
        if len(data) != length:
            raise ControlError(f"mem.read ${addr:X}+{length}: got {len(data)} bytes")
        return data

    def byte(self, addr: int) -> int:
        return self.read(addr, 1)[0]

    def word(self, addr: int) -> int:
        return int.from_bytes(self.read(addr, 2), "big")

    def long(self, addr: int) -> int:
        return int.from_bytes(self.read(addr, 4), "big")

    def regs(self) -> dict:
        """CPU registers as {'d0': int .. 'a7': int, 'pc': int, 'sr': int}, whatever shape the server replies in."""
        raw = self.call("regs.get")
        number = lambda v: int(v.replace("$", "0x"), 0) if isinstance(v, str) else v
        out = {}
        for key, value in raw.items():
            if key.lower() in ("d", "a") and isinstance(value, list):
                out.update({f"{key.lower()}{i}": number(v) for i, v in enumerate(value)})
            elif isinstance(value, (int, str)) and not isinstance(value, bool):
                out[key.lower()] = number(value)
        missing = [f"{b}{i}" for b in "da" for i in range(8) if f"{b}{i}" not in out]
        if missing:
            raise ControlError(f"regs.get: no value for {', '.join(missing)} (reply keys: {', '.join(raw)})")
        return out

    # -- input (relative mouse counts; mouse buttons; keyboard)
    def mouse(self, dx: int = 0, dy: int = 0, left: bool | None = None, right: bool | None = None) -> None:
        params: dict = {}
        if dx or dy:
            params.update(dx=int(dx), dy=int(dy))
        if left is not None:
            params["left"] = left
            self.buttons["left"] = left
        if right is not None:
            params["right"] = right
            self.buttons["right"] = right
        self.call("input.mouse", params)
        if self.on_button and (left is not None or right is not None):
            self.on_button()

    def click(self, hold: float = 0.2, settle: float = 0.2) -> None:
        """Press and release the left button with emulated time between, so a once-per-pass poll sees both."""
        self.mouse(left=True)
        self.run_for(hold)
        self.mouse(left=False)
        self.run_for(settle)

    def type_text(self, text: str, settle: float = 1.0) -> None:
        self.call("input.type", {"text": text})
        self.run_for(settle)

    def pointer(self) -> tuple[int, int]:
        raw = self.read(ADDR_POINTER, 4)
        return int.from_bytes(raw[:2], "big"), int.from_bytes(raw[2:], "big")

    def move_pointer(self, x: int, y: int, tolerance: int = 2, tries: int = 40) -> tuple[int, int]:
        """Servo the game pointer ($161A6) to (x, y). Counts are not 1:1, so step and read back."""
        for _ in range(tries):
            px, py = self.pointer()
            if px > 1024 or py > 1024:
                raise HarnessError(f"the game pointer at ${ADDR_POINTER:X} is not valid yet ({px}, {py}); the game proper is not running")
            if abs(px - x) <= tolerance and abs(py - y) <= tolerance:
                return px, py
            step = lambda d: max(-40, min(40, d))
            self.mouse(dx=step(x - px), dy=step(y - py))
            self.run_for(0.1)
        raise StageTimeout(f"pointer did not reach ({x}, {y}); it is at {self.pointer()}")

    def click_at(self, x: int, y: int, **kwargs) -> tuple[int, int]:
        where = self.move_pointer(x, y)
        self.click(**kwargs)
        return where

    # -- capture
    def screenshot(self, path: Path, native: bool = False) -> Path:
        """PNG of the current frame; `native` asks for the emulator's unscaled frame (its capture.screenshot option)."""
        path = Path(path).resolve()  # relative paths would resolve against the emulator's working directory
        path.parent.mkdir(parents=True, exist_ok=True)
        params = {"path": str(path)}
        if native:
            params["native"] = True
        self.call("capture.screenshot", params)
        return path

    def save_state(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.call("state.save", {"path": str(path.resolve())}, timeout=120)

    def load_state(self, path: Path) -> None:
        self.call("state.load", {"path": str(path.resolve())}, timeout=120)


def launch(staged: dict, paths: Paths, run_dir: Path, extra_args: tuple[str, ...] = (), startup_timeout: float = 60.0) -> Machine:
    """Start Copperline paused at power-on with a control server on a free loopback port and authenticate."""
    run_dir.mkdir(parents=True, exist_ok=True)
    info = run_dir / "control.json"
    info.unlink(missing_ok=True)
    args = [str(paths.copperline), "--factory"]
    if not staged["audio"]:
        args.append("--noaudio")
    args += ["--config", str(staged["config"]), "--control", "127.0.0.1:0", "--control-info", str(info), *extra_args]
    logfile = (run_dir / "emulator.log").open("wb")
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=logfile, stderr=subprocess.STDOUT, cwd=str(run_dir))
    atexit.register(_stop_process, proc)
    deadline = time.monotonic() + startup_timeout
    data = None
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            logfile.close()
            raise HarnessError(f"Copperline exited with code {proc.returncode} during start-up; see {run_dir / 'emulator.log'}")
        try:
            data = json.loads(info.read_text(encoding="utf-8"))
            if data.get("listen") and data.get("token"):
                break
        except (OSError, ValueError):
            pass
        time.sleep(0.2)
    else:
        _stop_process(proc)
        logfile.close()
        raise StageTimeout(f"Copperline wrote no control info within {startup_timeout:.0f} s; see {run_dir / 'emulator.log'}")
    try:
        client = ControlClient(data["listen"], data["token"])
    except HarnessError:
        _stop_process(proc)
        logfile.close()
        raise
    return Machine(proc, client, run_dir, logfile)


# ---- the verified boot route ----------------------------------------------------------------------------------------------
def _stage(m: Machine, name: str, action, shots: Path | None):
    """Run one boot step; on failure take a screenshot and say which step failed."""
    try:
        result = action()
    except HarnessError as e:
        picture = ""
        try:
            picture = f"; screen saved to {m.screenshot((shots or m.run_dir / 'screens') / f'failed-{name}.png')}"
        except HarnessError:
            pass
        raise type(e)(f"boot step '{name}' failed: {e}{picture}") from e
    log(f"{name}: emulated {m.seconds():.1f} s, frame {m.frame()}")
    if shots:
        m.screenshot(shots / f"{name}.png")
    return result


def boot_to_disk_menu(m: Machine, shots: Path | None = None) -> None:
    """From power-on to the boot disk menu loop ($7EF6), paused there.

    Steps (notes/formats/capture-harness.md): credit roll -> left click -> pointer to the top band and left click
    (English) -> Return at the code check -> unattended slide show -> disk menu.
    """

    def roll():
        m.run_to_pc(ADDR_ROLL_LOOP, 120, what="credit roll")

    def title_click():
        m.run_for(2.0)
        m.click(hold=0.3, settle=0.3)

    def language():
        m.run_for(5.0)  # title fade-out and language fade-in; the poll reads no earlier input
        m.mouse(dy=-1500)  # top band = English
        m.run_for(0.5)
        if shots:
            m.screenshot(shots / "language-poll.png")
        m.add_break(ADDR_KEY_LOOP)
        m.mouse(left=True)
        stop = m.run_for(0.5)
        m.mouse(left=False)
        if not (stop.get("reason") == "breakpoint"):
            m.continue_to_break(120, what="code check key loop")
        m.remove_break(ADDR_KEY_LOOP)

    def code_check():
        m.run_for(0.5)
        m.type_text("\n", settle=1.0)

    def disk_menu_open():
        m.run_to_pc(ADDR_DISK_MENU, 450, wall_timeout=1500, what="disk menu after the slide show")
        m.run_to_pc(ADDR_DISK_LOOP, 30, what="disk menu loop")

    _stage(m, "credit-roll", roll, shots)
    _stage(m, "title-click", title_click, shots)
    _stage(m, "code-check", language, shots)
    _stage(m, "code-entered", code_check, shots)
    _stage(m, "disk-menu", disk_menu_open, shots)


def state_path(staged: dict) -> Path:
    return staged["cache"] / "disk-menu.clstate"


def disk_menu(staged: dict, paths: Paths, run_dir: Path, fresh: bool = False, shots: Path | None = None) -> Machine:
    """A launched machine paused at the disk menu: restored from the cached save state, or booted (and then cached).

    The save state (captures/cache/<key>/disk-menu.clstate) holds RAM and ROM-derived data: it never leaves captures/.
    """
    state = state_path(staged)
    if not fresh and state.is_file():
        m = launch(staged, paths, run_dir)
        try:
            m.load_state(state)
            pc = m.status()["pc"]
            log(f"disk menu restored from the cached state: emulated {m.seconds():.1f} s, frame {m.frame()}, pc ${pc:X}")
            return m
        except BaseException:
            m.close()
            raise
    m = launch(staged, paths, run_dir)
    try:
        boot_to_disk_menu(m, shots)
        m.save_state(state)
        log(f"disk menu state cached: {state}")
        return m
    except BaseException:
        m.close()
        raise


def start_tutorial(m: Machine, shots: Path | None = None) -> dict:
    """From the disk menu: click icon 6 (graduation cap) and stop at the first map pass top ($157BC)."""

    def icon():
        m.run_for(0.5)
        where = m.move_pointer(*DISK_ICON_CENTRE[6])
        log(f"pointer on the tutorial icon at {where}")
        m.add_break(ADDR_TUTORIAL)
        m.mouse(left=True)
        stop = m.run_for(0.3)
        m.mouse(left=False)  # the handler runs on the release
        if stop.get("reason") != "breakpoint":
            m.continue_to_break(20, what="tutorial handler $80C8")
        m.remove_break(ADDR_TUTORIAL)

    def first_pass():
        return m.run_to_pc(ADDR_PASS_TOP, 90, what="first map pass top $157BC")

    _stage(m, "tutorial-click", icon, None)
    return _stage(m, "tutorial-map", first_pass, shots)


def start_scenario(m: Machine, index: int, shots: Path | None = None) -> dict:
    """From the disk menu: scenario icon 2, the scenario disk prompt, list row `index`, EXIT; stop at the first map pass top.

    Static trace: icon 2 -> $8632 -> $855A (prompt, click wait $2E48, header read) -> $938D = 3; a release over a list row
    (x $38-$88, y $20 + 9 per row) -> $8CFE -> $88F0; icon 5 -> $802C leaves the menu.
    """

    def press(x: int, y: int) -> None:
        m.move_pointer(x, y)
        m.click(hold=0.3, settle=0.5)

    def wait_byte(addr: int, value: int, what: str, limit: float = 60.0) -> None:
        end = m.seconds() + limit
        while m.byte(addr) != value:
            if m.seconds() > end:
                raise StageTimeout(f"{what}: ${addr:X} is ${m.byte(addr):02X}, expected ${value:02X}")
            m.run_for(0.5)

    def open_list():
        m.run_for(0.5)
        press(*DISK_ICON_CENTRE[2])
        m.run_for(1.0)
        m.click(hold=0.3, settle=1.0)  # the prompt's click wait
        wait_byte(ADDR_DISK_MODE, 3, "scenario list")
        m.run_for(1.0)

    def pick_row():
        m.add_break(ADDR_SCENARIO_LOAD)
        m.move_pointer(0x60, 0x20 + 9 * index + 4, tolerance=2)
        m.mouse(left=True)
        m.run_for(0.3)
        m.mouse(left=False)
        m.continue_to_break(30, what="scenario load $88F0")
        m.remove_break(ADDR_SCENARIO_LOAD)
        m.run_to_pc(ADDR_DISK_LOOP, 60, what="disk menu loop after the scenario load")
        m.run_for(1.0)
        if m.word(ADDR_SCENARIO_INDEX) != index:
            raise HarnessError(f"scenario word is {m.word(ADDR_SCENARIO_INDEX)}, expected {index}")

    def leave():
        m.move_pointer(*DISK_ICON_CENTRE[5])
        m.add_break(ADDR_PASS_TOP)
        m.mouse(left=True)
        stop = m.run_for(0.3)
        m.mouse(left=False)
        if stop.get("reason") != "breakpoint":
            m.continue_to_break(60, what="first map pass top $157BC")
        m.remove_break(ADDR_PASS_TOP)
        return m.status()

    _stage(m, "scenario-list", open_list, shots)
    _stage(m, "scenario-pick", pick_row, shots)
    return _stage(m, "scenario-map", leave, shots)


def open_session(target: str = "tutorial", paths: Paths | None = None, name: str | None = None, fresh: bool = False,
                 screenshots: bool = False, machine: dict | None = None, audio: bool = False):
    """Stage, launch and drive to `target` ('disk-menu' or 'tutorial'). Returns (Machine, run_dir, staged)."""
    if target not in ("disk-menu", "tutorial"):
        raise HarnessError(f"unknown target {target!r}")
    paths = paths or resolve_paths()
    staged = prepare(paths, machine, audio)
    run_dir = new_run_dir(paths, name or target)
    shots = run_dir / "screens" if screenshots else None
    m = disk_menu(staged, paths, run_dir, fresh=fresh, shots=shots)
    try:
        if target == "tutorial":
            start_tutorial(m, shots)
    except BaseException:
        m.close()
        raise
    return m, run_dir, staged


def new_run_dir(paths: Paths, name: str) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    base = paths.captures / "runs" / f"{stamp}-{name}"
    run_dir, n = base, 1
    while run_dir.exists():
        n += 1
        run_dir = base.with_name(f"{base.name}-{n}")
    run_dir.mkdir(parents=True)
    return run_dir


# ---- command line -----------------------------------------------------------------------------------------------------------
def add_common_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--copperline", help=f"copperline.exe (env {ENV['copperline']})")
    parser.add_argument("--game", help=f"WHDLoad game folder (env {ENV['game']})")
    parser.add_argument("--support", help=f"folder with C/WHDLoad, C/Assign, Libs/xpkmaster.library (env {ENV['support']})")
    parser.add_argument("--kickstart", help=f"plain Kickstart 3.1 A1200 image (env {ENV['kickstart']})")
    parser.add_argument("--kickstart-dir", help=f"Amiga Forever Shared/rom folder (env {ENV['kickstart_dir']})")
    parser.add_argument("--captures", help=f"output root, git-ignored (env {ENV['captures']})")
    parser.add_argument("--chip", help="chip RAM (default 2M)")
    parser.add_argument("--fast", help="fast RAM (default 4M)")
    parser.add_argument("--fresh-boot", action="store_true", help="ignore the cached disk-menu state and boot from power-on")
    parser.add_argument("--screenshots", action="store_true", help="save a PNG per boot step into the run folder")


def paths_from_args(args: argparse.Namespace) -> Paths:
    return resolve_paths(copperline=args.copperline, game=args.game, support=args.support, kickstart=args.kickstart,
                         kickstart_dir=args.kickstart_dir, captures=args.captures)


def machine_from_args(args: argparse.Namespace) -> dict:
    return {k: v for k, v in (("chip", args.chip), ("fast", args.fast)) if v}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Boot Utopia headless in Copperline.")
    parser.add_argument("--stop-at", choices=("disk-menu", "tutorial"), default="tutorial")
    add_common_arguments(parser)
    args = parser.parse_args(argv)
    try:
        m, run_dir, _ = open_session(args.stop_at, paths_from_args(args), fresh=args.fresh_boot,
                                     screenshots=args.screenshots, machine=machine_from_args(args))
        with m:
            status = m.status()
            m.screenshot(run_dir / "screens" / f"final-{args.stop_at}.png")
            log(f"reached {args.stop_at}: emulated {status['seconds']:.2f} s, frame {status['frame']}, pc ${status['pc']:X}")
            log(f"output: {run_dir}")
    except HarnessError as e:
        print(f"boot.py: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
