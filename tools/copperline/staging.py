"""Staged preconditions: labelled RAM writes into the running original (used by the staging steps of snapshot.py).

Ordinary tutorial play cannot reach own units, combat or an invasion (no ore, waves blocked), so these steps write the
state such a colony would have. Every write is logged with its address, the bytes before and after and a reason, goes to
run.json (`stagingWrites`), and is printed by tools/compare_snapshots.mjs. A staged value is an INPUT: that both sides agree
on it is never evidence. Writes are only allowed while the machine is paused at a pass top ($157BC).

Record layouts and flag bits: static Disk.1 traces of the creation routines (addresses in each function). Per-type
constants are read from the running program ($4B76), so nothing of the game is stored here.
"""

from __future__ import annotations

import boot
from boot import HarnessError, Machine, log

MAP_W, MAP_H = 100, 75
OBJECTS, FLAGS, MAP = 0x3B466, 0x3D3A6, 0x3F256
TANKS, TANK_SLOTS, SHIPS, SHIP_SLOTS, RECORD = 0x3AB1E, 99, 0x3A75E, 40, 0x18
GROUPS, GROUP_SIZE, WAVES = 0x135C6, 0x92, 0x13476


class Stager:
    def __init__(self, machine: Machine):
        self.m = machine
        self.writes: list[dict] = []

    def write(self, addr: int, data: bytes, why: str) -> None:
        if self.m.status()["pc"] != boot.ADDR_PASS_TOP:
            raise HarnessError("staging writes are only allowed at a pass top (add pass:+1 before the step)")
        before = self.m.read(addr, len(data))
        self.m.call("mem.write", {"addr": addr, "data": data.hex()})
        if self.m.read(addr, len(data)) != data:
            raise HarnessError(f"write to ${addr:X} did not read back")
        self.writes.append({"addr": addr, "before": before.hex(), "after": data.hex(), "reason": why, "frame": self.m.frame()})
        log(f"STAGED ${addr:X}: {before.hex()} -> {data.hex()} ({why})")

    def _or(self, addr: int, bits: int, size: int, why: str) -> None:
        self.write(addr, (int.from_bytes(self.m.read(addr, size), "big") | bits).to_bytes(size, "big"), why)

    def _add(self, addr: int, amount: int, size: int, why: str) -> None:
        self.write(addr, (int.from_bytes(self.m.read(addr, size), "big") + amount).to_bytes(size, "big"), why)

    @staticmethod
    def cell(x: int, y: int) -> tuple[int, int]:
        if not (0 <= x < MAP_W and 0 <= y < MAP_H):
            raise HarnessError(f"cell {x},{y} is off the map")
        return MAP + 2 * (y * 102 + x), FLAGS + y * 102 + x

    def _unit(self, first: int, slots: int, count_addr: int, kind: int, x: int, y: int, direction: int, what: str) -> int:
        """The common part of $37CA (tank) and $387E (landed ship) with $381E: record, counts, ground marks."""
        word, flag = self.cell(x, y)
        if self.m.word(word) & 0x5000:
            raise HarnessError(f"cell {x},{y} is occupied (map word ${self.m.word(word):04X})")
        for slot in range(slots):
            at = first + slot * RECORD
            if self.m.byte(at) == 0:
                break
        else:
            raise HarnessError(f"no free {what} slot")
        tech = self.m.byte(0x14592)
        tail = bytearray(self.m.read(0x4B76 + 8 * (kind - 9), 8))  # +8..+$F of a new record
        tail[2] = tech
        extra = bytearray([0xFF, 0xFF, 0xFF, self.m.byte(at + 0x13)])
        if first == TANKS:
            tail[0] = (tail[0] + 2 * tech) & 0xFF
        else:
            cls = kind - 11
            tail[5] = cls
            extra[0] = 0
            if cls != 4:
                tail[6] = tail[7] = 0  # $38DC: a new ship has no fuel; stage it separately
        self.write(at, bytes([kind, x, y, 0, 0, direction, 0, 0]) + bytes(tail) + bytes(extra) + flag.to_bytes(4, "big"), f"{what} slot {slot}, type {kind} on {x},{y}")
        self._or(word, 0x4000, 2, f"occupied mark of the {what}")
        self._or(flag, 0x04, 1, f"own-ground mark of the {what}")
        self._add(count_addr, 1, 2, f"{what} count")
        self._add(0x14254 + 4 * (kind - 9), 1, 4, f"unit count of type {kind}")
        return at

    def tank(self, x: int, y: int, kind: int = 9, direction: int = 4) -> None:
        if kind not in (9, 10):
            raise HarnessError("tank types are 9 and 10")
        self._unit(TANKS, TANK_SLOTS, 0x1429C, kind, x, y, direction, "own tank")

    def ship(self, kind: int, x: int, y: int, fuel: int = 400) -> None:
        if not 11 <= kind <= 16:
            raise HarnessError("ship types are 11..16")
        at = self._unit(SHIPS, SHIP_SLOTS, 0x1429E, kind, x, y, 8, "own ship")
        if kind != 15:
            self.write(at + 0xE, fuel.to_bytes(2, "big"), "ship fuel")

    def pin(self, n: int, x: int, y: int) -> None:
        """What placing a marker leaves for the order windows: its x, y and the mask bit ($14540 + 10n, $144B0)."""
        self.cell(x, y)
        if not 1 <= n <= 8:
            raise HarnessError("pins are 1..8")
        self.write(0x14540 + 10 * (n - 1) + 1, bytes([x, y]), f"marker pin {n} on {x},{y}")
        self._or(0x144B0, 1 << (n - 1), 1, f"marker pin {n} in use")

    def gun(self, which: str, x: int, y: int) -> None:
        """A finished gun: object record, object count, active and total count of its type row, map word."""
        self._building({"A": (0x1F, 0x1323C), "B": (0x0F, 0x1324E)}[which], x, y, f"gun {which}")

    def launcher(self, which: str, x: int, y: int) -> None:
        """A finished missile launcher, the same way ($E086 reads the tile, $49E8 clears the record and both counts)."""
        self._building({"S": (0x30, 0x13272), "L": (0x31, 0x13284)}[which], x, y, f"missile launcher {which}")

    def invention(self, bit: int) -> None:
        """What a finished research project leaves for $1135A: its queue bit and no delay."""
        if not 0 <= bit <= 17:
            raise HarnessError("invention bits are 0..17")
        self._or(0x14476, 1 << bit, 4, f"invention {bit} queued")
        self.write(0x144C7, b"\0", "invention delay over")

    def _building(self, kind: tuple[int, int], x: int, y: int, what: str) -> None:
        tile, row = kind
        word, _ = self.cell(x, y)
        if self.m.word(word) & 0x5400:
            raise HarnessError(f"cell {x},{y} is occupied (map word ${self.m.word(word):04X})")
        at = next((a for a in range(OBJECTS, FLAGS, 8) if self.m.word(a) == 0), None)
        if at is None:
            raise HarnessError("no free object record")
        self.write(at, bytes([0, tile, 0, 0xFF, x, y, 0, 0]), f"finished {what} on {x},{y}")
        self._add(0x142C2, 1, 2, "object count")
        self._add(row + 0xA, 1, 2, f"active count of {what}")
        self._add(row + 0xC, 1, 2, f"finished count of {what}")
        self.write(word, (0x1400 | tile).to_bytes(2, "big"), f"map word of {what}")

    def building(self, tile: int, type_index: int, x: int, y: int) -> None:
        """Any finished building, 1x1 or 2x2 (tiles $48..$5F come in fours), as `gun:`. A tank may stand on its cell (teleporter)."""
        row, parts = 0x131E2 + 18 * type_index, ((0, 0), (1, 0), (0, 1), (1, 1)) if 0x48 <= tile <= 0x5F else ((0, 0),)
        flags = self.m.read(0x16408 + tile, len(parts))  # the running program's own flag byte per tile ($6A8C)
        cells = [self.cell(x + dx, y + dy)[0] for dx, dy in parts]
        for word in cells:
            if self.m.word(word) & 0x1400:
                raise HarnessError(f"building {tile:#x}: cell {x},{y} is taken (map word ${self.m.word(word):04X})")
        at = next((a for a in range(OBJECTS, FLAGS, 8) if self.m.word(a) == 0), None)
        if at is None:
            raise HarnessError("no free object record")
        self.write(at, bytes([0, tile, 0, 0xFF, x, y, 0, 0]), f"finished building ${tile:02X} on {x},{y}")
        self._add(0x142C2, 1, 2, "object count")
        self._add(row + 0xA, 1, 2, f"active count of type {type_index}")
        self._add(row + 0xC, 1, 2, f"finished count of type {type_index}")
        for n, word in enumerate(cells):
            keep = self.m.word(word) & 0xE800
            self.write(word, (keep | flags[n] << 8 | tile + n).to_bytes(2, "big"), f"map word of building ${tile:02X}")

    def spawn(self, x: int, y: int, level: int, entry: int, count: int) -> None:
        """Queue `count` copies of a wave entry in the group the spawner $1187C handles next; its cells are x..x+7,y."""
        self.cell(x + 7, y)
        group = GROUPS + self.m.byte(0x156B2) * GROUP_SIZE
        at = WAVES + 64 * (level - 1) + 8 * entry
        if not (1 <= level <= 5 and 0 <= entry < 8) or self.m.byte(at) == 0:
            raise HarnessError(f"level {level} has no wave entry {entry}")
        have = self.m.byte(group + 0x90)
        if not 1 <= count <= 32 - have:
            raise HarnessError("the group's queue holds 32 entries")
        self.write(group, b"".join(bytes([x + i, y]) for i in range(8)), f"spawn cells of the current group from {x},{y}")
        for i in range(32):
            if count and self.m.long(group + 0x10 + 4 * i) == 0:
                self.write(group + 0x10 + 4 * i, at.to_bytes(4, "big"), f"queued wave entry level {level} index {entry} (type {self.m.byte(at)})")
                self._add(group + 0x90, 1, 1, "queued entries of the group")
                count -= 1

    def wave(self, level: int) -> None:
        """Let the next daily event be an announced attack ($11724 event 9 -> $117EE): nothing is queued here."""
        self.write(0x156AA, bytes([(self.m.byte(0x156AA) & ~0x84) | 0x02]), "system flags: tutorial and wave block off, attack announced")
        self.write(0x141B2, b"\0", "attack countdown over")
        self.write(0x13467, bytes([level]), "alien level")
