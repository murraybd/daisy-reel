#!/usr/bin/env python3
# Copyright (C) 2026 Brian Murray
# SPDX-License-Identifier: GPL-3.0-or-later
"""Turn a Letterboxd export into a page of actor connections.

    python3 build.py letterboxd-you-2026-01-01.zip
"""
import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from daisy_reel import imdb, letterboxd, wikidata

ROOT = Path(__file__).resolve().parent

CREDITS_VERSION = 3  # raise when the fetching rules change, so cached credits are rebuilt
ROLES = ["cast", "director", "writer", "composer", "cinematographer", "editor"]


def match(films, cache, overrides):
    """{film key: {"slug", "qid", "imdb"}}, remembering earlier answers in the cache."""
    store = cache / "matches.json"
    known = json.loads(store.read_text()) if store.exists() else {}
    todo = {key: link for key, link in films.items() if link and not known.get(link, {}).get("qid")}
    with ThreadPoolExecutor(4) as pool:
        slugs = dict(zip(todo, pool.map(wikidata.resolve_slug, todo.values())))
    by_slug = wikidata.match_films({s for s in slugs.values() if s}) if slugs else {}
    for key, link in todo.items():
        hit = by_slug.get(slugs[key]) or wikidata.match_by_title(*key) or {}
        known[link] = {"slug": slugs[key], **hit}
    store.write_text(json.dumps(known, indent=1))
    result = {}
    for key, link in films.items():
        info = dict(known.get(link, {}))
        info.update(overrides.get(info.get("slug"), {}))
        result[key] = info
    return result


def credits_and_series(matches, cache, use_imdb, refresh):
    """Fetch both sources side by side; reuse the last answer if the film list is unchanged."""
    qids = sorted({m["qid"] for m in matches.values() if m.get("qid")})
    tconsts = sorted({m["imdb"] for m in matches.values() if m.get("imdb")})
    store = cache / "credits.json"
    signature = [CREDITS_VERSION, qids, tconsts, use_imdb]
    if store.exists() and not refresh:
        saved = json.loads(store.read_text())
        if saved["signature"] == signature:
            return saved["wikidata"], saved["series"], saved["imdb"]
    with ThreadPoolExecutor(3) as pool:
        wd = pool.submit(wikidata.fetch_credits, qids)
        series = pool.submit(wikidata.fetch_series, qids)
        billed = pool.submit(imdb.fetch_credits, cache, tconsts, refresh) if use_imdb else None
        out = wd.result(), series.result(), billed.result() if billed else []
    store.write_text(json.dumps(dict(zip(("signature", "wikidata", "series", "imdb"), (signature, *out)))))
    return out


def title_stem(title):
    """'Spider-Man 2' and 'Spider-Man: Homecoming' -> 'spider-man', to catch untagged sequels and remakes."""
    stem = re.sub(r"^the ", "", title.lower()).split(":")[0]
    return re.sub(r"[\s,]+(part|vol\.?|chapter)?\s*(\d{1,2}|[ivx]+)$", "", stem).strip()


def assemble(films, viewings, matches, wd, series, billed, watchlist=()):
    """The page's data: films with credits by role, people, series tags, viewing order, watchlist."""
    credits = defaultdict(lambda: defaultdict(dict))  # source id -> role -> person -> character
    names = {}
    for tconst, role, person, name, character in billed:
        names[person] = name
        credits[tconst][role].setdefault(person, character)
    for qid, role, person, name in wd:
        names.setdefault(person, name)
        credits[qid][role].setdefault(person, "")

    def tagged(key):
        return {*series.get(matches[key].get("qid"), []), *matches[key].get("series", [])}

    # Matching titles only fill gaps. Where Wikidata has filed every film under a stem, it
    # already knows a reboot from a sequel, so its answer stands.
    by_stem = defaultdict(list)
    for key in films:
        by_stem[title_stem(key[0])].append(key)
    guess = {stem for stem, keys in by_stem.items() if len(keys) > 1 and not all(map(tagged, keys))}
    out, index, people = [], {}, {}
    for key in films:
        info, roles = matches[key], {}
        for source in (info.get("imdb"), info.get("qid")):  # IMDb first: it has billing order
            for role, cast in credits.get(source, {}).items():
                for person, character in cast.items():
                    if names[person] in info.get("remove", []):
                        continue
                    roles.setdefault(role, {}).setdefault(person, character)
        tags = tagged(key)
        if title_stem(key[0]) in guess:
            tags.add("title:" + title_stem(key[0]))
        index[key] = len(out)
        for cast in roles.values():
            people.update((p, names[p]) for p in cast)
        out.append({"title": key[0], "year": int(key[1]) if key[1] else None,
                    "slug": info.get("slug"), "series": sorted(tags),
                    "credits": {r: [[p, c] for p, c in cast.items()] for r, cast in roles.items()}})
    return {"films": out, "people": people,
            "viewings": [[index[key], date] for key, date in viewings],
            "watchlist": [index[key] for key in watchlist]}


def recent(viewings, gap=3):
    """The films a new one could link to with up to `gap` films in between, as web/streaks.js counts them."""
    dates = [date for _, date in viewings]
    size = Counter(dates)
    return {film for at, (film, date) in enumerate(viewings)
            if at >= len(dates) - gap - 1 or (size[date] <= 6 and sum(d > date for d in dates) <= gap)}


def add_reachable(data, matches, cache, refresh):
    """Add every other film that shares an actor with a recent one, so the page can check any title."""
    near = sorted(recent(data["viewings"]))
    people = sorted({p for i in near for p, _ in data["films"][i]["credits"].get("cast", [])})
    qids = {m["slug"]: m["qid"] for m in matches.values() if m.get("slug") and m.get("qid")}
    near_qids = {i: qids.get(data["films"][i]["slug"]) for i in near}
    store = cache / "reachable.json"
    signature = [CREDITS_VERSION, people, sorted(filter(None, near_qids.values()))]
    saved = json.loads(store.read_text()) if store.exists() and not refresh else {}
    if saved.get("signature") != signature:
        found = wikidata.fetch_films_with(people)
        series = wikidata.fetch_series(sorted({*found, *signature[2]}))
        saved = {"signature": signature, "films": found, "series": series}
        store.write_text(json.dumps(saved))
    films, have = list(data["films"]), {f["slug"] for f in data["films"]}
    for i, qid in near_qids.items():  # adds direct sequels that are not in the diary
        films[i] = {**films[i], "series": sorted({*films[i]["series"], *saved["series"].get(qid, [])})}
    for qid, film in saved["films"].items():
        if film["slug"] in have:
            continue
        tags = set(saved["series"].get(qid, []))
        for i in near:  # as in assemble, matching titles only fill gaps
            if title_stem(films[i]["title"]) == title_stem(film["title"]) and not (tags and films[i]["series"]):
                stem = "title:" + title_stem(film["title"])
                tags.add(stem)
                films[i] = {**films[i], "series": sorted({*films[i]["series"], stem})}
        films.append({"title": film["title"], "year": film["year"], "slug": film["slug"], "series": sorted(tags),
                      "credits": {"cast": [[p, ""] for p in film["people"]]}})
    return {**data, "films": films}


def add_known(data, cache, refresh):
    """Add titles of well-known films, so the page can tell "does not connect" from "never heard of it".

    [title, year], plus the Letterboxd slug where web/app.js could not work it out from the title.
    """
    store = cache / "known.json"
    if refresh or not store.exists():
        store.write_text(json.dumps(wikidata.fetch_known_films()))
    known = json.loads(store.read_text())
    have, famous = {f["slug"] for f in data["films"]}, {slug for _, _, slug in known}
    return {**data, "films": [{**f, "famous": f["slug"] in famous} for f in data["films"]],
            "known": [[title, year] if slug == plain_slug(title) else [title, year, slug]
                      for title, year, slug in known if slug not in have]}


def plain_slug(title):
    return re.sub(r"[^a-z0-9]+", "-", re.sub(r"['.]", "", title.lower())).strip("-") if title.isascii() else None


def trim(data, roles):
    """Keep only what the page draws: chosen roles, and people who can link two films.

    Films outside the diary need just their cast, and never link to each other.
    """
    seen_films = {film for film, _ in data["viewings"]}
    data = {**data, "films": [f if i in seen_films else {**f, "credits": {"cast": f["credits"].get("cast", [])}}
                              for i, f in enumerate(data["films"])]}
    count = defaultdict(set)
    for i, film in enumerate(data["films"]):
        for role in roles:
            for person, _ in film["credits"].get(role, []):
                count[person].add(i)
    keep = {p for p, seen in count.items() if len(seen) > 1 and seen & seen_films}
    films = [{**f, "credits": {r: [c for c in f["credits"].get(r, []) if c[0] in keep] for r in roles if f["credits"].get(r)},
              "known": bool(f["credits"].get("cast"))} for f in data["films"]]
    return {**data, "films": films, "people": {p: data["people"][p] for p in keep}}


def render(data):
    page = (ROOT / "web/template.html").read_text()
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    for marker, text in (("/*STREAKS*/", (ROOT / "web/streaks.js").read_text()),
                         ("/*APP*/", (ROOT / "web/app.js").read_text()),
                         ('"DATA"', payload)):
        assert page.count(marker) == 1, marker
        page = page.replace(marker, text)
    return page


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("export", help="Letterboxd export: the .zip, or its unpacked folder")
    ap.add_argument("-o", "--out", default=ROOT / "site/index.html", type=Path)
    ap.add_argument("--watchlist", action="store_true",
                    help="add a view of what to watch next to extend your current chain, from your watchlist or any film")
    ap.add_argument("--no-imdb", action="store_true", help="skip IMDb's 1.1 GB download; casts will be thinner")
    ap.add_argument("--refresh", action="store_true", help="fetch credits again even if cached")
    args = ap.parse_args()

    cache = ROOT / "cache"
    cache.mkdir(exist_ok=True)
    films, viewings = letterboxd.load(args.export)
    waiting = letterboxd.watchlist(args.export) if args.watchlist else {}
    print(f"{len(viewings)} viewings of {len(films)} films"
          + (f", {len(waiting)} on the watchlist" if args.watchlist else "") + ". Matching films...")
    for key, link in waiting.items():  # diary films stay first
        films[key] = films.get(key) or link
    overrides = json.loads((ROOT / "overrides.json").read_text())
    matches = match(films, cache, overrides)
    print("Fetching credits (first run downloads about 1.1 GB from IMDb)..." if not args.no_imdb
          else "Fetching credits...")
    data = assemble(films, viewings, matches, *credits_and_series(matches, cache, not args.no_imdb, args.refresh), waiting)
    if args.watchlist:
        data = add_known(add_reachable(data, matches, cache, args.refresh), cache, args.refresh)
    (cache / "data.json").write_text(json.dumps(data, ensure_ascii=False))
    for film in data["films"][:len(films)]:
        if not film["credits"].get("cast"):
            print(f"  no cast found: {film['title']} ({film['year']}), slug {film['slug']}", file=sys.stderr)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(render(trim(data, ROLES)), encoding="utf-8")
    print(f"Wrote {args.out}")


if __name__ == "__main__":
    main()
