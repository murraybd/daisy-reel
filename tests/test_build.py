# Copyright (C) 2026 Brian Murray
# SPDX-License-Identifier: GPL-3.0-or-later
import gzip
import json
import tempfile
import unittest
from pathlib import Path

import build
from daisy_reel import imdb, letterboxd


class Letterboxd(unittest.TestCase):
    def test_order_ties_and_duplicates(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "watched.csv").write_text("Date,Name,Year,Letterboxd URI\n2020-01-01,A,2000,https://boxd.it/a\n")
            Path(d, "diary.csv").write_text(
                "Date,Name,Year,Letterboxd URI,Rating,Rewatch,Tags,Watched Date\n"
                "x,B,2001,u,,,,2020-02-02\nx,C,2002,u,,,,2020-02-02\n"
                "x,A,2000,u,,,,2020-01-01\nx,C,2002,u,,Yes,,2020-02-02\n")
            films, viewings = letterboxd.load(d)
        self.assertEqual([k[0] for k, _ in viewings], ["A", "B", "C"])
        self.assertEqual(films[("A", "2000")], "https://boxd.it/a")
        self.assertIsNone(films[("B", "2001")])


    def test_watchlist(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "watchlist.csv").write_text("Date,Name,Year,Letterboxd URI\n2020-01-01,A,2000,https://boxd.it/a\n")
            self.assertEqual(letterboxd.watchlist(d), {("A", "2000"): "https://boxd.it/a"})


class Imdb(unittest.TestCase):
    def scan(self, ids, wanted):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "t.gz")
            with gzip.open(path, "wt") as f:
                f.write("tconst\tx\n" + "".join(f"tt{i:07}\t{'v' * 40}{i}\n" for i in ids))
            return [r[0] for r in imdb.scan(path, wanted)]

    def test_finds_every_row_across_blocks(self):
        wanted = {"tt0000000", "tt0011111", "tt0039999"}
        self.assertEqual(self.scan(range(40000), wanted), sorted(wanted))

    def test_survives_an_unsorted_file(self):
        self.assertEqual(self.scan(reversed(range(40000)), {"tt0011111"}), ["tt0011111"])

    def test_only_script_writers_count(self):
        for job in ("\\N", "written by", "screenplay", "story by", "screen story by"):
            self.assertTrue(imdb.WROTE.match(job), job)
        for job in ("based on characters created by", "Batman created by", "novel", "story planner", "characters"):
            self.assertFalse(imdb.WROTE.match(job), job)


class Build(unittest.TestCase):
    def test_title_stem(self):
        for title in ("Spider-Man 2", "Spider-Man: Homecoming", "Spider-Man"):
            self.assertEqual(build.title_stem(title), "spider-man")
        self.assertEqual(build.title_stem("Blade Runner 2049"), "blade runner 2049")

    def test_sources_merge_with_imdb_billing_first(self):
        films = {("A", "2000"): None}
        data = build.assemble(films, [(("A", "2000"), "2020-01-01")], {("A", "2000"): {"qid": "Q1", "imdb": "tt1"}},
                              [("Q1", "cast", "nm2", "Two"), ("Q1", "cast", "nm1", "One")], {"Q1": ["S"]},
                              [("tt1", "cast", "nm1", "One", "Hero")])
        self.assertEqual(data["films"][0]["credits"]["cast"], [["nm1", "Hero"], ["nm2", ""]])
        self.assertEqual(data["films"][0]["series"], ["S"])

    def test_overrides_add_series_and_remove_credits(self):
        key = ("A", "2000")
        data = build.assemble({key: None}, [], {key: {"qid": "Q1", "series": ["S"], "remove": ["Clip"]}},
                              [("Q1", "cast", "nm1", "One"), ("Q1", "cast", "nm2", "Clip")], {}, [])
        self.assertEqual(data["films"][0]["credits"]["cast"], [["nm1", ""]])
        self.assertEqual(data["films"][0]["series"], ["S"])

    def test_title_matching_only_fills_gaps(self):
        old, new = ("Hero 2", "2004"), ("Hero", "2025")
        matches = {old: {"qid": "Q1"}, new: {"qid": "Q2"}}
        def tags(series):
            return [f["series"] for f in build.assemble({old: None, new: None}, [], matches, [], series, [])["films"]]
        self.assertEqual(tags({"Q1": ["Old"], "Q2": ["New"]}), [["Old"], ["New"]])  # reboot
        self.assertEqual(tags({"Q1": ["Old"]}), [["Old", "title:hero"], ["title:hero"]])

    def test_watchlist_films_keep_only_cast_who_link_to_the_diary(self):
        seen, one, two = ("A", "2000"), ("B", "2001"), ("C", "2002")
        rows = [("Q1", "cast", "x", "X"), ("Q2", "cast", "x", "X"), ("Q2", "cast", "y", "Y"), ("Q3", "cast", "y", "Y"),
                ("Q2", "director", "x", "X")]
        matches = {seen: {"qid": "Q1"}, one: {"qid": "Q2"}, two: {"qid": "Q3"}}
        data = build.trim(build.assemble(dict.fromkeys([seen, one, two]), [(seen, "2020-01-01")], matches, rows, {}, [],
                                         [one, two]), build.ROLES)
        self.assertEqual(data["watchlist"], [1, 2])
        self.assertEqual(data["people"], {"x": "X"})
        self.assertEqual([f["credits"] for f in data["films"]], [{"cast": [["x", ""]]}, {"cast": [["x", ""]]}, {"cast": []}])
        self.assertTrue(data["films"][2]["known"])

    def test_titles_cannot_break_out_of_the_page(self):
        page = build.render({"films": [{"title": "</script><b>"}], "people": {}, "viewings": []})
        self.assertNotIn("</script><b>", page)


if __name__ == "__main__":
    unittest.main()
