#!/usr/bin/env python3
"""Pull the MFG training deck and print what changed since the last pull.

The deck is the QR-code target on the training packet. It changes during
rollout, so this script keeps a local snapshot and reports line-level changes.
The snapshot holds menu text, so it is gitignored and never committed.

Usage:
    python3 scripts/mfg_deck_sync.py            # fetch, diff, save snapshot
    python3 scripts/mfg_deck_sync.py --check    # fetch and diff, keep old snapshot
"""

from __future__ import annotations

import difflib
import os
import pathlib
import sys
import urllib.request

# The deck id is read from the environment so it never lands in the repository.
# Usage: MFG_DECK_ID=<id> python3 scripts/mfg_deck_sync.py
DECK_ID = os.environ.get("MFG_DECK_ID", "").strip()

HERE = pathlib.Path(__file__).resolve().parent.parent
SNAPSHOT = HERE / ".mfg-deck-snapshot.txt"


def fetch() -> str:
    if not DECK_ID:
        raise SystemExit(
            "MFG_DECK_ID is not set.\n"
            "Run: MFG_DECK_ID=<deck id> python3 scripts/mfg_deck_sync.py\n"
            "The id is the long string between /d/ and /edit in the deck URL."
        )
    export_url = f"https://docs.google.com/presentation/d/{DECK_ID}/export/txt"
    request = urllib.request.Request(export_url, headers={"User-Agent": "mfg-deck-sync/1"})
    with urllib.request.urlopen(request, timeout=60) as response:
        content_type = response.headers.get_content_type()
        text = response.read().decode("utf-8", "replace")
    # A sign-in page, an error page or a redirect target is HTML. Writing that over
    # the snapshot would destroy the baseline the next diff depends on.
    if content_type == "text/html" or text.lstrip().startswith("<"):
        raise SystemExit(
            "Deck export returned HTML, not text (sign-in page, error page or bad id). "
            "Snapshot left unchanged."
        )
    return text


def main() -> int:
    check_only = "--check" in sys.argv
    fresh = fetch()
    if not fresh.strip():
        print("Empty export; nothing to do.")
        return 1

    if not SNAPSHOT.exists():
        if not check_only:
            SNAPSHOT.write_text(fresh, encoding="utf-8")
        print(f"No previous snapshot. Saved {len(fresh)} characters to {SNAPSHOT.name}.")
        print("Next run will show what changed.")
        return 0

    previous = SNAPSHOT.read_text(encoding="utf-8")
    if previous == fresh:
        print("No changes since the last snapshot.")
        return 0

    old = [line.rstrip() for line in previous.splitlines() if line.strip()]
    new = [line.rstrip() for line in fresh.splitlines() if line.strip()]
    diff = list(difflib.unified_diff(old, new, fromfile="previous", tofile="current", n=2))
    print(f"Deck changed. {len(diff)} diff lines:\n")
    for line in diff:
        if line.startswith(("+++", "---", "@@")):
            print(line)
        elif line.startswith(("+", "-")):
            print(line[:220])

    if not check_only:
        SNAPSHOT.write_text(fresh, encoding="utf-8")
        print(f"\nSnapshot updated: {SNAPSHOT.name}")
    else:
        print("\nSnapshot left unchanged (--check).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
