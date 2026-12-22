"""Inventory of the original game program's subroutines and which of them src/ or notes/ cite (read-only).

usage: python tools/routine_coverage.py [Disk.1] [--slices N] [--list]
Needs capstone (plain `python`, not `python -I`). Prints addresses and counts only, never game bytes.

Scope: the game proper, Disk.1 sectors $14C-$208 loaded at $1000 (notes/formats/game-proper.md). The boot stage,
the WHDLoad slave and code in other blocks are NOT inventoried.

Entry points: the roots $1000/$156B6, `move.l #addr,vector.w` writes, static bsr/jsr targets reached by recursive
descent from those (including a handler loaded by `lea` and then written to a vector), `jmp abs.l` tables whose base is loaded by `lea`, the word-offset dispatcher shape
(`lea tbl(pc),a6 / cmp.w (a6)+,d0`), and three hand-listed computed targets: the blitter rows at $6754 (`jsr (a2)`), the
music player tick at $1A7C (`jsr (a0)` through $1586) and its effect tables at $1DEA/$2146.

A routine's extent is its entry up to the last reached instruction before the next entry. It is "cited" when a
`$XXXX` address (or a `$A-$B` range of at most $400 bytes) in src/ or notes/ falls inside that extent.

Over-counts coverage: a citation is not a port (it may be a passing mention, a "not traced" remark, a call chain,
or an unrelated number that happens to fall in code: a file offset, an amount). One cited address covers a whole
routine, however long. Because extents run to the next entry, tails reached by branches are charged to the
routine before them.
Under-counts coverage: behaviour ported without citing an address, or cited only in tools/ or test/, or written
as `0x...` (reported separately, not counted), or only through a range longer than $400 (endpoints count).
Entry-count errors: code reached only through an unrecognised pointer is missing (see the raw-scan line);
bra/jmp tail targets are not separate routines; shared tails and fall-through entries are split arbitrarily.
"""
import re
import sys
from bisect import bisect_right
from pathlib import Path

import capstone

ROOT = Path(__file__).resolve().parent.parent
BASE = 0x1000
FIRST, LAST = 0x14C, 0x208
ROOTS = (0x1000, 0x156B6)
PLAYER_TICK = 0x1A7C  # returned in a0 by $15DE init, stored at $1586 and called by `jsr (a0)` at $128E
BLIT_ROWS = 0x6754
# Music player effect tables: 16 word offsets from the table base, dispatched by `jsr (a1)` at $1DD0 and $2142.
EFFECT_TABLES = (0x1DEA, 0x2146)
MAX_RANGE = 0x400
STOP = ("rts", "rte", "rtr", "bra", "jmp", "illegal")
NOT_BRANCH = ("btst", "bset", "bclr", "bchg", "bkpt")
ABS = re.compile(r"^\$([0-9a-f]+)(?:\.[wl])?(?:\(pc\))?$")


class Image:
    def __init__(self, path):
        data = Path(path).read_bytes()
        self.g = data[FIRST * 512 : (LAST + 1) * 512]
        self.end = BASE + len(self.g)
        self.md = capstone.Cs(capstone.CS_ARCH_M68K, capstone.CS_MODE_M68K_020)

    def inside(self, a):
        return BASE <= a < self.end

    def word(self, a):
        return int.from_bytes(self.g[a - BASE : a - BASE + 2], "big")

    def long(self, a):
        return int.from_bytes(self.g[a - BASE : a - BASE + 4], "big")

    def one(self, a):
        off = a - BASE
        for i in self.md.disasm(self.g[off : off + 12], a, 1):
            return i
        return None


def walk(img):
    """Recursive descent. Returns (instructions, entries -> kind, unresolved indirects, external targets)."""
    ins, entries, indirect, external = {}, {}, [], set()
    work = []

    def entry(a, kind):
        if img.inside(a):
            entries.setdefault(a, kind)
            work.append(a)
        else:
            external.add(a)

    for r in ROOTS:
        entry(r, "root")
    while work:
        a = work.pop()
        previous = None
        while img.inside(a) and a not in ins:
            i = img.one(a)
            if i is None:
                break
            ins[a] = i
            m, ops = i.mnemonic.split(".")[0], i.op_str
            last = ops.split(",")[-1].strip()
            static = ABS.match(last)
            branch = m in ("bsr", "bra", "jsr", "jmp") or (
                m.startswith("b") and not m.startswith("bf") and m not in NOT_BRANCH
            ) or m.startswith("db")
            if branch:
                if not static:
                    indirect.append(a)
                else:
                    t = int(static[1], 16)
                    if m in ("bsr", "jsr"):
                        entry(t, "call")
                    elif img.inside(t):
                        work.append(t)
                    else:
                        external.add(t)
            vector = re.match(r"^#\$([0-9a-f]+), \$([0-9a-f]+)\.w$", ops)
            if m == "move" and vector and 0x60 <= int(vector[2], 16) < 0x100:
                entry(int(vector[1], 16), "vector")
            lea = re.match(r"^\$([0-9a-f]+)(?:\.l|\(pc\)), a[0-7]$", ops)
            if m == "lea" and lea:
                t = int(lea[1], 16)
                # table of `jmp abs.l` slots
                if img.inside(t) and img.word(t) == 0x4EF9 and img.word(t + 6) == 0x4EF9:
                    while img.inside(t) and img.word(t) == 0x4EF9:
                        entry(img.long(t + 2), "table")
                        t += 6
            installed = m == "move" and re.match(r"^a([0-7]), \$([0-9a-f]+)\.w$", ops)
            if installed and previous and 0x60 <= int(installed[2], 16) < 0x100:
                source = re.match(rf"^\$([0-9a-f]+)(?:\.l|\(pc\)), a{installed[1]}$", previous.op_str)
                if previous.mnemonic.startswith("lea") and source:
                    entry(int(source[1], 16), "vector")
            if previous and m == "cmp" and ops == "(a6)+, d0":
                word_table = re.match(r"^\$([0-9a-f]+)\(pc\), a6$", previous.op_str)
                if previous.mnemonic.startswith("lea") and word_table:
                    t = int(word_table[1], 16)
                    for k in range(img.word(t)):
                        entry(t + 2 + img.word(t + 2 + 2 * k) - 2, "table")
            if m in STOP:
                break
            previous = i
            a += i.size
        if not work:  # computed targets, added once the static graph is exhausted
            for a in [PLAYER_TICK, BLIT_ROWS] + [t + img.word(t + 2 * k) for t in EFFECT_TABLES for k in range(16)]:
                if a not in entries:
                    entry(a, "computed")
    return ins, entries, indirect, external


def raw_calls(img, entries, ins):
    """Word-aligned `jsr abs.l` encodings in unreached bytes whose target is not a known entry."""
    top = max(ins)
    out = set()
    for a in range(BASE, top, 2):
        if a not in ins and img.word(a) == 0x4EB9:
            t = img.long(a + 2)
            if BASE <= t <= top and t not in entries and not t & 1:
                out.add(t)
    return sorted(out)


def extents(ins, entries):
    starts = sorted(entries)
    ends = {s: s for s in starts}
    for a, i in ins.items():
        k = bisect_right(starts, a) - 1
        if k >= 0:
            ends[starts[k]] = max(ends[starts[k]], a + i.size)
    return [(s, max(ends[s], s + 2)) for s in starts]


def citations(folder, pattern):
    """(low, high) spans cited in the text files under `folder`."""
    spans = []
    for path in (ROOT / folder).rglob("*"):
        if not path.is_file():
            continue
        for m in pattern.finditer(path.read_text(encoding="utf-8", errors="ignore")):
            lo = int(m[1], 16)
            hi = int(m[2], 16) if m.lastindex and m.lastindex > 1 and m[2] else lo
            if lo <= hi <= lo + MAX_RANGE:
                spans.append((lo, hi))
            else:
                spans += [(lo, lo), (hi, hi)]
    return spans


DOLLAR = re.compile(r"\$([0-9A-Fa-f]{4,6})\b(?:\s*(?:-|\u2013|\.\.)\s*\$?([0-9A-Fa-f]{4,6})\b)?")
HEX0X = re.compile(r"\b0x([0-9A-Fa-f]{4,6})\b")


def hit(spans, start, end):
    return any(lo < end and hi >= start for lo, hi in spans)


def split(routines, n):
    """Contiguous address-ordered groups with near-equal byte totals."""
    total = sum(e - s for s, e in routines)
    groups, done = [[] for _ in range(n)], 0
    for s, e in routines:
        groups[min(n - 1, int((done + (e - s) / 2) * n / total))].append((s, e))
        done += e - s
    return [g for g in groups if g]


def fmt(routines):
    return " ".join(f"${s:04X}" for s, _ in routines)


def main():
    args = sys.argv[1:]
    n = 3
    if "--slices" in args:
        at = args.index("--slices")
        n = int(args[at + 1])
        del args[at : at + 2]
    show_all = "--list" in args
    args = [a for a in args if a != "--list"]
    img = Image(args[0] if args else ROOT / "original" / "utopia-whdload" / "Disk.1")

    ins, entries, indirect, external = walk(img)
    routines = extents(ins, entries)
    src, notes, hex0x = citations("src", DOLLAR), citations("notes", DOLLAR), citations("src", HEX0X) + citations("notes", HEX0X)

    covered = [r for r in routines if hit(src, *r) or hit(notes, *r)]
    uncovered = [r for r in routines if r not in covered]
    size = lambda rs: sum(e - s for s, e in rs)
    kinds = {}
    for k in entries.values():
        kinds[k] = kinds.get(k, 0) + 1

    print(f"routines: {len(routines)} ({', '.join(f'{k} {v}' for k, v in sorted(kinds.items()))}), {size(routines)} bytes")
    print(f"cited: {len(covered)} ({size(covered)} bytes); uncited: {len(uncovered)} ({size(uncovered)} bytes)")
    print(f"  cited in src/: {sum(hit(src, *r) for r in routines)}; only in notes/: {sum(not hit(src, *r) for r in covered)}")
    print(f"  entry address itself cited: {sum(hit(src + notes, s, s + 1) for s, _ in routines)}")
    print(f"  uncited but matching a 0x constant: {sum(hit(hex0x, *r) for r in uncovered)}")
    print("indirect transfer sites: " + " ".join(f"${a:04X}" for a in sorted(indirect)))
    print("call/jump targets outside the image: " + (" ".join(f"${a:X}" for a in sorted(external)) or "none"))
    extra = raw_calls(img, entries, ins)
    print(f"raw-scan jsr targets in unreached bytes (not counted): {len(extra)} " + " ".join(f"${a:04X}" for a in extra))
    if show_all:
        for s, e in routines:
            where = "src" if hit(src, s, e) else "notes" if hit(notes, s, e) else "-"
            print(f"${s:04X}-${e - 1:04X} {entries[s]} {where}")
    for k, group in enumerate(split(uncovered, n) if uncovered else [], 1):
        print(f"slice {k}: {len(group)} routines, {size(group)} bytes, ${group[0][0]:04X}-${group[-1][1] - 1:04X}")
        print("  " + fmt(group))


if __name__ == "__main__":
    main()
