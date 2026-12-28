# Copyright (C) 2026 Brian Murray
# SPDX-License-Identifier: GPL-3.0-or-later
"""Read a Letterboxd export (.zip or unpacked folder) into an ordered viewing list."""
import csv
import io
import zipfile
from pathlib import Path


def _rows(source, name):
    source = Path(source)
    if source.is_dir():
        text = (source / name).read_text(encoding="utf-8-sig")
    else:
        with zipfile.ZipFile(source) as z:
            text = z.read(name).decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text)))


def load(source):
    """Return (films, viewings).

    films:    {(name, year): letterboxd short link, or None}
    viewings: [((name, year), "YYYY-MM-DD")], oldest first

    Only diary entries count, because only they carry a watch date. Films watched
    on the same day keep the order of the export. The same film logged twice on
    one date is one viewing.
    """
    links = {(r["Name"], r["Year"]): r["Letterboxd URI"] for r in _rows(source, "watched.csv")}
    seen, viewings = set(), []
    for row in _rows(source, "diary.csv"):
        key, date = (row["Name"], row["Year"]), row["Watched Date"] or row["Date"]
        if (key, date) not in seen:
            seen.add((key, date))
            viewings.append((key, date))
    viewings.sort(key=lambda v: v[1])  # stable: ties keep export order
    return {key: links.get(key) for key, _ in viewings}, viewings


def watchlist(source):
    """{(name, year): letterboxd short link} for the films waiting to be watched."""
    return {(r["Name"], r["Year"]): r["Letterboxd URI"] for r in _rows(source, "watchlist.csv")}
