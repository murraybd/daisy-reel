# Daisy Reel

A daisy chain of film reels: how the movies you watched connect.

You watch *Ocean's Twelve*, then *Harry Potter and the Goblet of Fire*, and never notice that
Hagrid was in both. (Robbie Coltrane plays one of the crew's underworld contacts.) This finds those links across your whole [Letterboxd](https://letterboxd.com) diary, in
the order you watched, and draws them on one web page.

> *Spartan* → **William H. Macy** → *The Lincoln Lawyer* → **Shea Whigham** →
> *Kong: Skull Island* → **Tom Hiddleston** → *Thor: Ragnarok*

## What you get

- **Chains.** Each film shares an actor with the next. The actor can change at every step.
- **Actor streaks.** One actor who kept turning up, searchable by actor or film.
- **Same person, different job.** Acted in one film, directed the next.
- **Diary map.** Every viewing as a dot, with arcs joining connected films.
- **What to watch next** (optional). Films from your watchlist that would make your current chain
  longer. The actor who makes each link starts blurred, so you can still spot the
  connection yourself. You can also type in any film to see if it
  connects, with titles completed as you type.

Three controls change the results as you click:

- **Hide series / Show series.** Of course the Avengers films share actors. Hiding series
  leaves the links you might not have spotted.
- **Other films allowed in between.** 0 means back to back. Higher numbers find looser links.
- **No repeats / Allow repeats.** With no repeats, which is the default, every link in a chain is a different actor, so
  one busy actor can't carry the whole chain.

Film titles link to Letterboxd. Not sure who somebody is? Every name links to their IMDb page, or
to Wikidata if IMDb has none.

Days between viewings never matter, only the films in between.

## Quick start

You need Python 3.9 or later and an internet connection. There is nothing to install and no
account or API key to set up.

1. On Letterboxd, go to Settings → Data → Export your data. You get a `.zip`.
2. Put it in this folder and run:

   ```
   python3 build.py letterboxd-yourname-2026-01-01.zip
   ```

3. Open `site/index.html` in a browser.

Only films in your **diary** count, because they have a watch date. Films just marked as
watched are left out.

| Option | What it does |
|---|---|
| `--watchlist` | Adds the "What to watch next" view, with suggestions from the watchlist in your export and a box to check any other film |
| `--no-imdb` | Skips IMDb's 1.1 GB download. Faster, but casts are thinner, so you get fewer links |
| `--refresh` | Downloads and fetches credits again. Otherwise they are reused from `cache/` |
| `-o FILE` | Writes the page somewhere else |

### Your privacy

Your export, the cache and the finished page are git-ignored. The build sends Letterboxd's
and Wikidata's servers the films it needs to look up, but not your name, ratings or dates.
With `--watchlist` that includes the films on your watchlist.
The finished page does contain your film titles and watch dates, and your watchlist if you asked for it, so keep that in mind before
sharing it.

## How it works

```
Letterboxd export ──> viewing order ──> match films ──> cast, crew, series ──> one HTML page
   diary.csv           by date           Wikidata        IMDb + Wikidata        finds the links
```

**1. Put the diary in order** (`daisy_reel/letterboxd.py`). Entries are sorted by watched
date. The export has no times, so films from the same day count as side by side, in either
order. More than six on one date looks like a bulk import, so those keep the order they were
logged.

**2. Match each film** (`daisy_reel/wikidata.py`). Each Letterboxd short link redirects
to the film's page address, and Wikidata stores that address as an ID. That gives an exact
match, so remakes don't get mixed up. If the ID is missing, it looks for a single film with the
same title and year.

**3. Collect the credits** (`daisy_reel/imdb.py`, `wikidata.py`). IMDb's public files
supply the main billed cast and crew. Wikidata adds smaller parts. People are merged by IMDb ID.

**4. Work out the series.** Wikidata records film series, franchises, shared universes and
sequels. If it has nothing for a film, matching titles are used instead, which is how *Ultimate
Avengers 2* gets grouped with the first. A reboot with its own series stays separate. Two films are in the same series only if they share a label, so one crossover
doesn't merge two franchises.

**5. Build the page** (`build.py`, `web/`). Everything goes into one HTML file. The links are
found in the browser by `web/streaks.js`, which is why the controls respond instantly.

### The rules for a link

- Watching the same film again is not a link.
- With series hidden, films in the same series never link to each other. They can still link to
  films outside it, and a whole series counts as one film in a streak.
- A chain never uses the same film twice. The page finds the longest chain, sets its films
  aside, then looks for the next longest.
- With no repeats, the page picks who makes each link so that the chain runs as long as possible,
  saving an actor for later if only they can make a later link. Otherwise the best-billed actor gets
  the credit. The other actors two films share are
  still listed, and may show up more than once. In a long marathon of one franchise there are too many
  combinations to try them all, so the chain may not be the very longest: usually it is or is one film short, occasionally more.
- The current chain, in "What to watch next", is the longest one a new film could still link to. It
  is worked out separately for 0, 1, 2 and 3 films in between, as if you watched the new film on a
  later day than everything in your diary. Films that would only continue a shorter chain are listed
  below the rest.
- "Check any film" knows your own films plus every film Wikidata lists for the actors in your last few
  diary films, though Wikidata can miss small parts. It also has the titles of about 22,000 well-known
  films, so it can tell a film that doesn't connect from a title it doesn't recognise.
- Switched-job links look up to 10 films apart, because they are rare. They leave out pairs where
  the person repeats a job, and credits such as "characters created by" or "based on the novel by".

## Fixing mistakes

The build lists any film it found no cast for. You may also spot a wrong link: Wikidata doesn't
separate old clips from real roles, so *Gremlins 2* lists Sylvester Stallone for a moment of Rambo
footage.

Fix either in `overrides.json`, then build again. The key is the last part of the film's
Letterboxd address:

```json
{
  "gremlins-2-the-new-batch": {"remove": ["Sylvester Stallone"]},
  "fast-furious-presents-hobbs-shaw": {"series": ["Fast & Furious"]},
  "some-unmatched-film": {"imdb": "tt1234567"}
}
```

## Ideas for later

**Streaks for crew**, such as three films in a row by one composer. The page already carries the
credits, and the functions in `web/streaks.js` take a `role`, so what's missing is a control to
pick one. Keep crew separate from actors and allow a wider gap by default: crew links are much
rarer, and most long ones are just sequels.

## Tests

```
python3 -m unittest discover -s tests
node --test tests/test_streaks.js
```

The second needs Node.js. Nothing else does.

## Data sources

Information courtesy of [IMDb](https://www.imdb.com). Used with permission. IMDb's
[datasets](https://developer.imdb.com/non-commercial-datasets/) are for personal, non-commercial
use. [Wikidata](https://www.wikidata.org) is public domain (CC0). This project is not affiliated
with Letterboxd, IMDb or Wikidata.

## Licence

Copyright (C) 2026 Brian Murray. Daisy Reel is free software: you can redistribute it and/or
modify it under the terms of the [GNU General Public License](LICENSE), version 3 or, at your
option, any later version. It comes with no warranty.

The licence covers the code, not the film data, which keeps the terms above.
