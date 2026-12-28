# Copyright (C) 2026 Brian Murray
# SPDX-License-Identifier: GPL-3.0-or-later
"""Match Letterboxd films to Wikidata; fetch credits and series membership."""
import http.client
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

UA = "daisy-reel/1.0"
ENTITY = "http://www.wikidata.org/entity/"
BATCH = 60

ROLES = {
    "P161": "cast", "P725": "cast",  # on-screen, voice
    "P57": "director", "P58": "writer", "P86": "composer",
    "P344": "cinematographer", "P1040": "editor",
}

# "part of the series" also holds studio catalogues and best-of lists. Two Pixar
# films are not a series, so these are dropped.
NOT_A_SERIES = re.compile(
    r"\blist of\b|greatest|feature films?$|animated features|animated original movies", re.I)


def resolve_slug(link):
    """boxd.it/abcd -> the film's Letterboxd slug. Reads the redirect only."""
    path = urllib.parse.urlparse(link).path
    for attempt in range(4):
        try:
            conn = http.client.HTTPSConnection("boxd.it", timeout=20)
            conn.request("HEAD", path, headers={"User-Agent": UA})
            found = re.search(r"/film/([^/]+)", conn.getresponse().getheader("location") or "")
            conn.close()
            if found:
                return found.group(1)
        except OSError:
            pass
        time.sleep(2 * (attempt + 1))
    return None


def sparql(query):
    request = urllib.request.Request(
        "https://query.wikidata.org/sparql",
        urllib.parse.urlencode({"query": query}).encode(),
        {"User-Agent": UA, "Accept": "application/sparql-results+json"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=90) as response:
                rows = json.load(response)["results"]["bindings"]
            return [{k: v["value"].replace(ENTITY, "") for k, v in r.items()} for r in rows]
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt == 3:
                raise
            retry = getattr(error, "headers", None) and error.headers.get("Retry-After")
            time.sleep(int(retry) if retry and retry.isdigit() else 5 * (attempt + 1))


def batched(query, values):
    """Run query once per batch of values, three at a time (Wikidata allows five)."""
    chunks = [values[i:i + BATCH] for i in range(0, len(values), BATCH)]
    with ThreadPoolExecutor(3) as pool:
        return [row for rows in pool.map(lambda c: sparql(query(" ".join(c))), chunks) for row in rows]


def _label(var):
    return (f'OPTIONAL{{?{var} rdfs:label ?en FILTER(lang(?en)="en")}} '
            f'OPTIONAL{{?{var} rdfs:label ?mul FILTER(lang(?mul)="mul")}}')


def match_films(slugs):
    """{slug: {"qid", "imdb"}} using Wikidata's Letterboxd film ID property."""
    rows = batched(lambda v: f"SELECT ?slug ?f ?imdb {{VALUES ?slug {{{v}}} "
                             "?f wdt:P6127 ?slug. OPTIONAL{?f wdt:P345 ?imdb}}",
                   [json.dumps(s) for s in sorted(slugs)])
    return {r["slug"]: {"qid": r["f"], "imdb": r.get("imdb")} for r in rows}


def match_by_title(title, year):
    """Fallback: exact English title or alias, released within a year. Unique matches only."""
    rows = sparql(
        f"SELECT DISTINCT ?f ?imdb {{VALUES ?t {{{json.dumps(title)}@en {json.dumps(title)}@mul}} "
        "?f rdfs:label|skos:altLabel ?t; wdt:P345 ?imdb; wdt:P577 ?d. "
        f'FILTER(STRSTARTS(?imdb,"tt") && ABS(YEAR(?d)-{int(year)})<=1)}}')
    found = {(r["f"], r["imdb"]) for r in rows}
    if len(found) == 1:
        qid, imdb = found.pop()
        return {"qid": qid, "imdb": imdb}
    return None


def fetch_credits(qids):
    """[(film qid, role, person id, name)]; person id is the IMDb nm id when known."""
    props = " ".join(f"wdt:{p}" for p in ROLES)
    rows = batched(lambda v: f"SELECT ?f ?r ?p ?en ?mul ?nm {{VALUES ?f {{{v}}} VALUES ?r {{{props}}} "
                             f"?f ?r ?p. {_label('p')} OPTIONAL{{?p wdt:P345 ?nm}}}}",
                   [f"wd:{q}" for q in qids])
    # Wikidata's order varies between calls; sorting keeps rebuilds identical
    return sorted((r["f"], ROLES[r["r"].rsplit("/", 1)[-1]], r.get("nm") or r["p"],
                   r.get("en") or r.get("mul") or r["p"]) for r in rows)


def fetch_films_with(people):
    """{film qid: {"title", "year", "slug", "people"}}: every film on Letterboxd with any of these people in it."""
    films = {}
    for var, ids in (("nm", [json.dumps(p) for p in people if p.startswith("nm")]),
                     ("p", [f"wd:{p}" for p in people if p.startswith("Q")])):
        for r in batched(lambda v: f"SELECT DISTINCT ?f ?{var} ?slug ?en ?mul (YEAR(?d) AS ?y) {{VALUES ?{var} {{{v}}} "
                                   f"{'?p wdt:P345 ?nm. ' if var == 'nm' else ''}?f wdt:P161|wdt:P725 ?p; wdt:P6127 ?slug. "
                                   f"OPTIONAL{{?f wdt:P577 ?d}} {_label('f')}}}", ids):
            film = films.setdefault(r["f"], {"title": r.get("en") or r.get("mul") or r["slug"].replace("-", " ").title(),
                                             "year": None, "slug": r["slug"], "people": set()})
            film["people"].add(r[var])
            if r.get("y"):
                film["year"] = min(film["year"] or 9999, int(r["y"]))  # later dates are other countries
    return {qid: {**films[qid], "people": sorted(films[qid]["people"])} for qid in sorted(films)}


# How many Wikipedias and sister sites cover a film, in bands small enough to query. 12 or more
# is about 22,000 films, which takes in most that people have heard of.
FAME = [(12, 13), (14, 16), (17, 23), (24, 999)]


def fetch_known_films():
    """[[title, year, slug]] of well-known films, best known first."""
    def band(limits):
        return sparql(
            "SELECT ?slug ?n (SAMPLE(?e) AS ?en) (SAMPLE(?m) AS ?mul) (MIN(YEAR(?d)) AS ?y) "
            f"{{?f wdt:P6127 ?slug; wikibase:sitelinks ?n. FILTER(?n>={limits[0]} && ?n<={limits[1]}) "
            'OPTIONAL{?f wdt:P577 ?d} OPTIONAL{?f rdfs:label ?e FILTER(lang(?e)="en")} '
            'OPTIONAL{?f rdfs:label ?m FILTER(lang(?m)="mul")}} GROUP BY ?f ?slug ?n')
    with ThreadPoolExecutor(3) as pool:
        rows = [row for rows in pool.map(band, FAME) for row in rows]
    rows.sort(key=lambda r: (-int(r["n"]), r["slug"]))
    return [[r.get("en") or r.get("mul"), int(r["y"]) if r.get("y") else None, r["slug"]]
            for r in rows if r.get("en") or r.get("mul")]


def fetch_series(qids):
    """{film qid: [series tag]}. Two films with a tag in common are the same series.

    Covers film series, media franchises and shared fictional universes, plus
    direct "follows" links for sequels nobody has filed under a series.
    """
    rows = batched(lambda v: f"SELECT ?f ?r ?s ?en ?mul {{VALUES ?f {{{v}}} "
                             "VALUES ?r {wdt:P179 wdt:P8345 wdt:P1434 wdt:P155 wdt:P156} "
                             f"?f ?r ?s. {_label('s')}}}",
                   [f"wd:{q}" for q in qids])
    series, known = defaultdict(set), set(qids)
    for r in rows:
        name = r.get("en") or r.get("mul") or r["s"]
        if r["r"].endswith(("P155", "P156")):
            if r["s"] in known:
                pair = "+".join(sorted((r["f"], r["s"])))
                series[r["f"]].add(pair)
                series[r["s"]].add(pair)
        elif not NOT_A_SERIES.search(name):
            series[r["f"]].add(re.sub(r" (universe|franchise)$", "", name))
    return {film: sorted(tags) for film, tags in series.items()}
