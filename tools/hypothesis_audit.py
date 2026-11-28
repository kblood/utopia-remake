"""Extract every hedged claim from notes/**/*.md (read-only, stdlib only).

usage: python -I tools/hypothesis_audit.py [--format md|tsv|counts] [--root DIR] [--check AUDIT.md]

A "claim" is one sentence (or one table row cell run) that contains one of the hedge words:
  hypothes*        (HYPOTHESIS, Hypotheses, hypothesised, ...)
  unverified
  assum*           (assumed, assumption, assumes)
  plausib*         (plausible, plausibly)
  H-tag            the legend tag H: "[H]", "[V code, H intent]", "(H)", or a table row whose last cell holds H
The table has one row per sentence: id, file:line, the matched words, the nearest heading and a shortened
context. The audit document notes/HYPOTHESIS-AUDIT.md classifies the rows by hand; `--check` lists every
file:line found here that the audit document does not mention (exit status 1 if any).

The audit document itself is skipped. Nothing outside notes/ is read, and nothing is written.
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

WORDS = (
    ("hypothesis", re.compile(r"hypothes[a-z]*", re.I)),
    ("unverified", re.compile(r"unverified", re.I)),
    ("assumed", re.compile(r"\bassum(?:e|es|ed|ing|ption|ptions)\b", re.I)),
    ("plausible", re.compile(r"plausib[a-z]*", re.I)),
    # The short tag "H" of the notes' legends: [H], [V code, H intent], (H), and a table cell that holds it.
    ("H-tag", re.compile(r"\[[^][]{0,60}(?<![\w$])H(?![\w'])[^][]{0,40}\]"
                         r"|\(H\)"
                         r"|^\|.*\|(?:[^|]*[\s,(])?H(?:[\s,(][^|]*)?\|\s*$")),
)
SKIP = {"HYPOTHESIS-AUDIT.md"}
# A sentence ends at . ! ? followed by space and something that can open a new sentence.
SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z(*`\[$\"])")
WIDTH = 220


def sentences(line: str):
    start = 0
    for m in SENTENCE_END.finditer(line):
        yield line[start:m.start()]
        start = m.end()
    yield line[start:]


def shorten(text: str, hit: int) -> str:
    text = " ".join(text.split())
    if len(text) <= WIDTH:
        return text
    lo = max(0, min(hit - WIDTH // 2, len(text) - WIDTH))
    cut = text[lo:lo + WIDTH]
    return ("..." if lo else "") + cut + ("..." if lo + WIDTH < len(text) else "")


def claims(root: Path):
    notes = root / "notes"
    for path in sorted(notes.rglob("*.md"), key=lambda p: p.relative_to(root).as_posix().lower()):
        if path.name in SKIP:
            continue
        rel = path.relative_to(root).as_posix()
        heading = ""
        fenced = False
        for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if line.lstrip().startswith("```"):
                fenced = not fenced
            if not fenced and line.startswith("#"):
                heading = line.lstrip("#").strip()
            for sentence in sentences(line):
                flat = " ".join(sentence.split())
                found = [(name, m.end() if name == "H-tag" else m.start())
                         for name, rx in WORDS for m in [rx.search(flat)] if m]
                if found:
                    yield {
                        "file": rel,
                        "line": number,
                        "words": ",".join(name for name, _ in found),
                        "heading": heading,
                        "context": shorten(flat, min(at for _, at in found)),
                    }


def cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\t", " ")


def main() -> int:
    ap = argparse.ArgumentParser(description="Extract hedged claims from notes/**/*.md")
    ap.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    ap.add_argument("--format", choices=("md", "tsv", "counts"), default="md")
    ap.add_argument("--check", type=Path, help="audit document that must mention every file:line")
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    rows = list(claims(args.root))

    if args.check:
        # The audit lists lines as "name.md:12" or "name.md:12,40,41" (name relative to notes/).
        covered = set()
        for m in re.finditer(r"([A-Za-z0-9_./-]+\.md):(\d+(?:,\d+)*)", args.check.read_text(encoding="utf-8")):
            name = m.group(1).split("notes/")[-1]
            covered.update((name, int(n)) for n in m.group(2).split(","))
        missing = sorted({(r["file"], r["line"]) for r in rows
                          if (r["file"].split("notes/")[-1], r["line"]) not in covered})
        for name, line in missing:
            print(f"not in audit: {name}:{line}")
        print(f"claims: {len(rows)}, lines not covered: {len(missing)}")
        return 1 if missing else 0

    if args.format == "counts":
        per: dict[str, int] = {}
        for r in rows:
            per[r["file"]] = per.get(r["file"], 0) + 1
        for name, n in sorted(per.items()):
            print(f"{n:4d}  {name}")
        print(f"{len(rows):4d}  total claims on {len({(r['file'], r['line']) for r in rows})} lines")
    elif args.format == "tsv":
        print("id\tfile\tline\twords\theading\tcontext")
        for i, r in enumerate(rows, 1):
            print("\t".join([str(i), r["file"], str(r["line"]), r["words"], cell(r["heading"]), cell(r["context"])]))
    else:
        print("| id | file:line | words | heading | context |")
        print("|---|---|---|---|---|")
        for i, r in enumerate(rows, 1):
            print(f"| {i} | {r['file']}:{r['line']} | {r['words']} | {cell(r['heading'])} | {cell(r['context'])} |")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
