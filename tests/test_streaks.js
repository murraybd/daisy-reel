// Copyright (C) 2026 Brian Murray
// SPDX-License-Identifier: GPL-3.0-or-later
const test = require("node:test"), assert = require("node:assert");
const {personStreaks, links, chains, nextFilms, findFilms, completions, crossings} = require("../web/streaks.js");

// "A:x,y@s" is film A with actors x and y in series s; a repeated title is a rewatch
function diary(...specs) {
  const films = [], index = {};
  const viewings = specs.map((spec, i) => {
    const [, title, cast, series] = spec.match(/^(\w+)(?::([\w,]*))?(?:@(.+))?$/);
    if (!(title in index)) {
      index[title] = films.length;
      films.push({title, series: series ? series.split("+") : [], credits: {cast: (cast || "").split(",").filter(Boolean).map(p => [p, ""])}});
    }
    return [index[title], `2020-01-${i + 1}`];
  });
  return {films, viewings};
}
const run = (d, gap = 0, hideSeries = false) => personStreaks(d, {gap, hideSeries}).map(s => [s.people.join("+"), s.length]);

test("back-to-back streak", () => assert.deepEqual(run(diary("A:x", "B:x", "C:x", "D:y")), [["x", 3]]));
test("a film in between breaks a streak unless the gap allows it", () => {
  const d = diary("A:x", "B", "C:x");
  assert.deepEqual(run(d, 0), []);
  assert.deepEqual(run(d, 1), [["x", 2]]);
});
test("a rewatch is not a connection", () => {
  assert.deepEqual(run(diary("A:x", "A")), []);
  assert.equal(links(diary("A:x", "A"), {gap: 0}).length, 0);
});
test("a hidden series counts once, but still links to outside films", () => {
  const d = diary("A:x@m", "B:x@m", "C:x");
  assert.deepEqual(run(d, 0, false), [["x", 3]]);
  assert.deepEqual(run(d, 0, true), [["x", 2]]);
  assert.deepEqual(run(diary("A:x@m", "B:x@m"), 0, true), []);
});
test("series are only merged by films inside the streak", () => {
  assert.deepEqual(run(diary("A:x@m", "B:x@n"), 0, true), [["x", 2]]);
  assert.deepEqual(run(diary("A:x@m", "B:x@n", "C:x@m+n"), 0, true), []);
});
test("identical runs share a row", () => assert.deepEqual(run(diary("A:x,y", "B:x,y")), [["x+y", 2]]));
test("chain passes from actor to actor", () => {
  const [c] = chains(diary("A:x", "B:x,y", "C:y,z", "D:z", "E:q"), {gap: 0});
  assert.deepEqual(c.positions, [0, 1, 2, 3]);
  assert.deepEqual(c.joins, [["x"], ["y"], ["z"]]);
});
test("chains skip same-series links when hidden, and never overlap", () => {
  const d = diary("A:x@m", "B:x,y@m", "C:y", "D", "E:q", "F:q", "G:q");
  assert.deepEqual(chains(d, {gap: 0, hideSeries: true}, {min: 2}).map(c => c.positions), [[4, 5, 6], [1, 2]]);
});
test("a chain never revisits a film", () => {
  const [c] = chains(diary("A:x", "B:x", "A", "C:x"), {gap: 0}, {min: 2});
  assert.equal(new Set(c.positions.map(p => [0, 1, 0, 2][p])).size, c.length);
});

const onDays = (d, ...days) => ({...d, viewings: d.viewings.map(([f], i) => [f, `2020-01-0${days[i]}`])});
test("a film from the same day is not in between", () => {
  assert.deepEqual(run(onDays(diary("A:x", "B", "C:x"), 1, 2, 2), 0), [["x", 2]]);
  assert.deepEqual(run(onDays(diary("A:x", "B", "C:x"), 1, 1, 2), 0), [["x", 2]]);
  assert.deepEqual(run(onDays(diary("A:x", "B", "C:x"), 1, 2, 3), 0), []);
});
test("same-day films can chain in either order", () => {
  const [c] = chains(onDays(diary("A:x", "B:y,z", "C:x,y", "D:z"), 1, 2, 2, 3), {gap: 0});
  assert.deepEqual(c.positions, [0, 2, 1, 3]);
});
const unique = (d, gap = 0) => chains(d, {gap, noRepeat: true}, {min: 2})[0];
test("without repeats, one actor makes only one link", () => {
  const d = diary("A:x", "B:x", "C:x");
  assert.equal(chains(d, {gap: 0})[0].length, 3);
  assert.equal(unique(d).length, 2);
});
test("without repeats, an actor is saved for the link only they can make", () => {
  const c = unique(diary("A:x,y", "B:x,y", "C:x"));
  assert.deepEqual(c.positions, [0, 1, 2]);
  assert.deepEqual(c.joins, [["y", "x"], ["x"]]); // whoever makes the link comes first
});
test("without repeats, the best-billed actor gets the credit unless a later link needs them", () => {
  // big is billed first in both films and nobody needs them later, so not the bit part
  assert.deepEqual(unique(diary("A:big,bit", "B:big,bit,w", "C:w")).joins, [["big", "bit"], ["w"]]);
  // Here only big can make the second link, so the first goes to the next in line
  assert.deepEqual(unique(diary("A:big,mid,bit", "B:big,mid,bit", "C:big")).joins, [["mid", "big", "bit"], ["big"]]);
});
test("without repeats, a shorter start wins if it leaves an actor free", () => {
  // Getting to C through B spends x, the only way on to D; starting nearer keeps x
  assert.deepEqual(unique(diary("A:x", "B:x,z", "C:z,x", "D:x,w", "E:w")).positions, [1, 2, 3, 4]);
});
test("without repeats, same-day films can still chain in either order", () => {
  assert.deepEqual(unique(onDays(diary("A:x", "B:y,z", "C:x,y", "D:z"), 1, 2, 2, 3)).positions, [0, 2, 1, 3]);
});
test("without repeats, a long marathon stays fast", () => {
  // 12 different actors a film from a pool of 40, enough overlap to hit the MAX_RIVALS limit
  let seed = 5;
  const random = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const cast = () => {
    const picked = new Set();
    while (picked.size < 12) picked.add("p" + random(40));
    return [...picked].join();
  };
  const d = diary(...Array.from({length: 35}, (_, i) => `F${i}:${cast()}`));
  assert.ok(d.films.every(f => new Set(f.credits.cast.map(c => c[0])).size === 12));
  const start = Date.now(), c = unique(d, 3);
  assert.ok(c.length > 25);
  assert.equal(new Set(c.joins.map(j => j[0])).size, c.length - 1);
  assert.ok(Date.now() - start < 5000);
});
// Films after the "|" are the watchlist
const next = (d, seen, opts) => {
  const r = nextFilms({films: d.films, viewings: d.viewings.slice(0, seen), watchlist: d.viewings.slice(seen).map(v => v[0])}, {gap: 0, ...opts});
  const show = list => list.map(p => d.films[p.film].title + p.chain.length);
  return {current: r.current.positions, longer: show(r.longer), other: show(r.other), picks: r.longer};
};
test("next film must link to the end of the current chain", () => {
  const r = next(diary("A:x", "B:x,y", "C:y,z", "N:z", "O:x", "P"), 3);
  assert.deepEqual(r.current, [0, 1, 2]);
  assert.deepEqual([r.longer, r.other], [["N4"], []]);
  assert.deepEqual(r.picks[0].chain.joins, [["x"], ["y"], ["z"]]);
});
test("next film can reach back over films in between, up to the gap", () => {
  const d = diary("A:x", "B:x,y", "C", "N:y");
  assert.deepEqual(next(d, 3).longer, []);
  assert.deepEqual(next(d, 3, {gap: 1}).longer, ["N3"]);
  assert.deepEqual(next(d, 3, {gap: 1}).current, [0, 1]);
});
test("next film that only continues a shorter chain is kept apart", () => {
  const r = next(diary("A:x", "B:x,y", "C:w", "N:w", "O:y"), 3, {gap: 1});
  assert.deepEqual([r.longer, r.other], [["O3"], ["N2"]]);
});
test("next film: a wider gap never shortens the current chain", () => {
  const d = diary("A:x", "B:x,y", "C:y,z", "D:z,x", "N:q");
  assert.deepEqual([0, 1, 2, 3].map(gap => next(d, 4, {gap}).current.length), [4, 4, 4, 4]);
});
test("next film respects hidden series, spent actors and rewatches", () => {
  const d = diary("A:x@m", "B:x,y@n", "N:y@n", "O:x");
  assert.deepEqual(next(d, 2).longer, ["N3", "O3"]);
  assert.deepEqual(next(d, 2, {hideSeries: true}).longer, ["O3"]);
  assert.deepEqual(next(d, 2, {noRepeat: true}).longer, ["N3"]); // x already links A to B
  assert.deepEqual(next(diary("A:x", "B:x", "A"), 2).longer, []);
});
test("next film: an actor is freed by crediting an earlier link to somebody else", () => {
  const r = next(diary("A:x,y", "B:x,y", "N:x"), 2, {noRepeat: true});
  assert.deepEqual(r.picks[0].chain.joins.map(j => j[0]), ["y", "x"]);
});
test("next film counts same-day films as side by side", () => {
  const d = onDays(diary("A:x", "B", "N:x"), 1, 1, 2);
  assert.deepEqual(next(d, 2).longer, ["N2"]);
});
test("finding a typed film", () => {
  const films = [["The Rock", 1996, "the-rock"], ["Amélie", 2001, "amelie"], ["Frankenstein", 1931, "frankenstein-1931"],
    ["Frankenstein", 2025, "frankenstein-2025"], ["Rocky", 1976, "rocky"], ["Se7en", 1995, "seven-1995"], ["It", 2017, "it-2017"]]
    .map(([title, year, slug]) => ({title, year, slug}));
  const find = text => { const r = findFilms(films, text); return [r.exact, r.found]; };
  assert.deepEqual(find("rock"), [true, [0]]);
  assert.deepEqual(find("AMELIE"), [true, [1]]);
  assert.deepEqual(find("Frankenstein"), [true, [2, 3]]);
  assert.deepEqual(find("frankenstein (2025)"), [true, [3]]);
  assert.deepEqual(find("seven"), [true, [5]]);
  assert.deepEqual(find("it"), [true, [6]]);
  assert.deepEqual(find("franken"), [false, [2, 3]]);
  assert.deepEqual(find("zzz"), [false, []]);
  assert.deepEqual(find("  "), [true, []]);
});
test("completing a typed title, in alphabetical order", () => {
  const films = [["Alita: Battle Angel", 2019], ["The Alibi", 2006], ["Aliens", 1986], ["Alien", 1979], ["Ali", 2001], ["Dalí", 1991], ["Alien", 1978]]
    .map(([title, year]) => ({title, year}));
  const list = text => completions(films, text).map(f => `${f.title} ${f.year}`);
  assert.deepEqual(list("ali"), ["Ali 2001", "The Alibi 2006", "Alien 1978", "Alien 1979", "Aliens 1986", "Alita: Battle Angel 2019"]);
  assert.deepEqual(list("the ali"), list("ALI"));
  assert.deepEqual(list("alita b"), ["Alita: Battle Angel 2019"]);
  assert.deepEqual(list("a"), []);
});
test("crossing needs a different job, and respects gap and series", () => {
  const d = diary("A:x@m", "B", "C@m");
  d.films[2].credits.director = [["x", ""]];
  assert.equal(crossings(d, {gap: 0}).length, 0);
  assert.equal(crossings(d, {gap: 1}).length, 1);
  assert.equal(crossings(d, {gap: 1, hideSeries: true}).length, 0);
  d.films[2].credits.cast = [["x", ""]];
  assert.equal(crossings(d, {gap: 1}).length, 0);
});
test("a bulk-logged date is read in logged order, and stays fast", () => {
  const d = diary("A:x", ...Array.from({length: 8}, (_, i) => `F${i}`), "Z:x");
  assert.deepEqual(run(onDays(d, ...Array(10).fill(1)), 1), []);
  const big = {films: [], viewings: []};
  for (let i = 0; i < 1500; i++) {
    big.films.push({title: "" + i, series: [], credits: {cast: [["p" + i % 7, ""], ["q" + i % 5, ""]]}});
    big.viewings.push([i, "2020-01-01"]);
  }
  const start = Date.now();
  links(big, {gap: 10}); personStreaks(big, {gap: 10});
  assert.ok(Date.now() - start < 1000);
});
