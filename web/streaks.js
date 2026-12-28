// Copyright (C) 2026 Brian Murray
// SPDX-License-Identifier: GPL-3.0-or-later
// Finds connections in a viewing list. No DOM here, so node can test it.
//
// films:    [{title, year, series: [tag], credits: {cast: [[personId, character]]}}]
// viewings: [[filmIndex, "YYYY-MM-DD"]], oldest first. Positions below index this list.
// watchlist: [filmIndex], films not watched yet. Only nextFilms uses it.
// opts:     {gap: films allowed in between, hideSeries: bool, role: "cast"}

const sameSeries = (a, b) => a.series.some(tag => b.series.includes(tag));

// Films grouped so each group is one series. Only the films passed in are compared,
// so a crossover elsewhere in the diary cannot merge two unrelated runs.
function groupBySeries(films, ids) {
  let groups = [];
  for (const id of ids) {
    const hits = groups.filter(g => g.some(other => sameSeries(films[id], films[other])));
    groups = groups.filter(g => !hits.includes(g)).concat([[...hits.flat(), id]]);
  }
  return groups.map(g => g.sort((a, b) => ids.indexOf(a) - ids.indexOf(b)))
    .sort((a, b) => ids.indexOf(a[0]) - ids.indexOf(b[0]));
}

// Positions grouped by day. The export has dates but no times, so films watched on the
// same day are side by side, in either order. A date holding more than a real day's viewing
// is a bulk import: those films keep the order they were logged.
const MAX_PER_DAY = 6;
function byDay(viewings) {
  const days = [];
  viewings.forEach(([, date], at) => {
    if (at && viewings[at - 1][1] === date) days.at(-1).push(at);
    else days.push([at]);
  });
  return days.flatMap(day => day.length > MAX_PER_DAY ? day.map(at => [at]) : [day]);
}

// between(from, to): how many films were watched on the days strictly between two viewings
function spacing(viewings) {
  const day = [];
  for (const group of byDay(viewings)) for (const at of group) day[at] = group;
  return (from, to) => Math.max(0, day[to][0] - day[from].at(-1) - 1);
}

// One person recurring, never more than `gap` other films between appearances.
// With hideSeries, a whole series counts once. People with identical runs share a row.
function personStreaks({films, viewings}, {gap, hideSeries, role = "cast"}) {
  const seen = new Map(), between = spacing(viewings);
  viewings.forEach(([film], at) => {
    for (const [person] of films[film].credits[role] || []) {
      if (!seen.has(person)) seen.set(person, []);
      seen.get(person).push(at);
    }
  });
  const rows = new Map();
  for (const [person, spots] of seen) {
    let run = [];
    spots.forEach((at, i) => {
      run.push(at);
      if (i + 1 < spots.length && between(at, spots[i + 1]) <= gap) return;
      const ids = [...new Set(run.map(p => viewings[p][0]))];
      const groups = hideSeries ? groupBySeries(films, ids) : ids.map(id => [id]);
      if (groups.length > 1) {
        const key = run.join();
        if (rows.has(key)) rows.get(key).people.push(person);
        else rows.set(key, {people: [person], positions: run, groups, length: groups.length});
      }
      run = [];
    });
  }
  const span = r => r.positions.at(-1) - r.positions[0];
  return [...rows.values()].sort((a, b) =>
    b.length - a.length || span(a) - span(b) || b.positions[0] - a.positions[0]);
}

// Every pair of nearby viewings that shares somebody: [{from, to, people}]
function links(data, opts) {
  const between = spacing(data.viewings);
  return data.viewings.flatMap((_, to) => linksTo(data, opts, to, between));
}
function linksTo({films, viewings}, {gap, hideSeries, role = "cast"}, to, between) {
  const out = [], b = viewings[to][0], here = new Set((films[b].credits[role] || []).map(c => c[0]));
  for (let from = to - 1; from >= 0 && between(from, to) <= gap; from--) {
    const a = viewings[from][0];
    if (a === b || (hideSeries && sameSeries(films[a], films[b]))) continue;
    const people = (films[a].credits[role] || []).map(c => c[0]).filter(p => here.has(p));
    if (people.length) out.push({from, to, people});
  }
  return out;
}

// The search for a chain without repeats favours people who are no use anywhere else, which
// means bit parts. The films are settled by now, so credit each link to the best-billed person
// both films share, as long as every later link can still have somebody of its own.
function creditBestBilled({films, viewings}, positions, joins, role) {
  const billing = at => new Map((films[viewings[at][0]].credits[role] || []).map(([person], i) => [person, i]));
  const ranked = joins.map((people, i) => {
    const a = billing(positions[i]), b = billing(positions[i + 1]);
    return [...people].sort((x, y) => a.get(x) + b.get(x) - a.get(y) - b.get(y));
  });
  // Can links i onwards each get a different person? (bipartite matching)
  const canFill = (i, taken) => {
    const holder = new Map();
    const seat = (link, tried) => ranked[link].some(person => {
      if (taken.has(person) || tried.has(person)) return false;
      tried.add(person);
      if (holder.has(person) && !seat(holder.get(person), tried)) return false;
      holder.set(person, link);
      return true;
    });
    for (let link = i; link < ranked.length; link++) if (!seat(link, new Set())) return false;
    return true;
  };
  const taken = new Set();
  return ranked.map((people, i) => {
    const pick = people.find(person => !taken.has(person) && canFill(i + 1, new Set(taken).add(person)));
    taken.add(pick);
    return [pick, ...people.filter(person => person !== pick)];
  });
}

// Runs where each film shares somebody with the next, not always the same person.
// Films watched on the same day may link in either order. Takes the longest, removes its viewings, repeats. Films never repeat in a chain.
//
// With opts.noRepeat, each link in a chain also needs a different person, listed first in its
// join. The longest chain to a film may then be a dead end, having used up somebody a later
// link needs, so a shorter or equal one is kept too if it has spent something less. A long
// marathon of one franchise can pile up millions of those, so only the most promising stay.
// Past that limit the chain found may fall short of the longest, usually by a film at most.
const MAX_RIVALS = 200;
function chains(data, opts, {min = 3, limit = 12} = {}) {
  const search = chainSearch(data, opts), used = new Set(), out = [];
  while (out.length < limit) {
    const {top} = search(used);
    if (!top || top.length < min) break;
    const chain = unwind(data, opts, top);
    chain.positions.forEach(at => used.add(at));
    out.push(chain);
  }
  return out;
}

// Follow a finished search back to its start: {positions, joins, length}
function unwind(data, {noRepeat, role = "cast"}, top) {
  const positions = [], joins = [];
  for (let n = top; n; n = n.prev) {
    positions.unshift(n.at);
    if (n.join) joins.unshift(n.join);
  }
  return {positions, joins: noRepeat ? creditBestBilled(data, positions, joins, role) : joins, length: top.length};
}

// Returns a function that searches the diary, leaving out the viewings already used. It gives
// {top: the longest chain, best: the best chains ending at each viewing}. People in `later`
// may still be wanted after the diary ends, so a chain always remembers having spent them.
function chainSearch(data, opts, later = []) {
  const {noRepeat = false} = opts;
  const into = new Map(), add = link => into.set(link.to, [...(into.get(link.to) || []), link]);
  const days = byDay(data.viewings), dayOf = [];
  days.forEach((group, i) => group.forEach(at => { dayOf[at] = i; }));
  for (const link of links(data, opts)) {
    add(link);
    if (dayOf[link.from] === dayOf[link.to]) add({from: link.to, to: link.from, people: link.people});
  }
  // The last day each person (by id) or film (by index) could be used. Once that has passed,
  // having spent them costs a chain nothing, and forgetting them keeps the search small.
  const last = new Map(), until = (key, day) => last.set(key, Math.max(day, last.get(key) ?? 0));
  if (noRepeat) {
    data.viewings.forEach(([film], at) => until(film, dayOf[at]));
    for (const [to, list] of into) for (const link of list) for (const person of link.people) until(person, dayOf[to]);
    for (const person of later) until(person, Infinity);
  }
  const spend = (keys, at) => new Set(keys.filter(key =>
    last.get(key) > dayOf[at] || (last.get(key) === dayOf[at] && days[dayOf[at]].length > 1)));
  const covers = (a, b) => (a.length > b.length || (a.length === b.length && a.start >= b.start)) &&
    [...a.spent].every(key => b.spent.has(key));
  return used => {
    // best.get(at): best chains ending there, a list per set of films already used that day,
    // so a chain can still run through a day against the logged order
    const best = new Map();
    let top = null;
    for (const group of days) for (const _pass of group) for (const at of group) {
      if (used.has(at)) continue;
      const film = data.viewings[at][0];
      if (!best.has(at)) best.set(at, new Map());
      const offer = node => {
        const key = node.today.join(), rivals = best.get(at).get(key) || [];
        if (!rivals.some(r => covers(r, node))) {
          const kept = [...rivals.filter(r => !covers(node, r)), node];
          if (kept.length > MAX_RIVALS) kept.sort((a, b) => b.length - a.length || a.spent.size - b.spent.size).pop();
          best.get(at).set(key, kept);
        } else if (noRepeat) return;
        if (!top || node.length > top.length ||
            (node.length === top.length && at - node.start <= top.at - top.start)) top = node;
      };
      offer({at, length: 1, start: at, films: new Set([film]), today: [at], spent: spend(noRepeat ? [film] : [], at), prev: null, join: null});
      for (const link of into.get(at) || []) {
        for (const prev of [...(best.get(link.from)?.values() || [])].flat()) {
          if (prev.films.has(film)) continue;
          const today = dayOf[link.from] === dayOf[at] ? [...prev.today, at].sort((a, b) => a - b) : [at];
          const step = {at, length: prev.length + 1, start: prev.start, films: new Set(prev.films).add(film), today, prev};
          if (!noRepeat) offer({...step, spent: prev.spent, join: link.people});
          else for (const person of link.people) {
            if (prev.spent.has(person)) continue;
            offer({...step, spent: spend([...prev.spent, film, person], at), join: [person, ...link.people.filter(p => p !== person)]});
          }
        }
      }
    }
    return {top, best};
  };
}

// The chain still running at the end of the diary, and what watching each watchlist film next,
// on a later day, would do for it:
//   current: the longest chain whose last film is near enough for a new film to link to
//   longer:  films that make a chain longer than the current one, longest first, then by title
//   other:   films that link to something recent, but only make a chain as long or shorter
// Each film is {film, chain}. The last position in its chain is one past the end of the diary.
function nextFilms(data, opts) {
  const {films, viewings, watchlist = []} = data, {gap, noRepeat, role = "cast"} = opts, end = viewings.length;
  const after = film => ({films, viewings: [...viewings, [film, "next"]]});
  const between = spacing(after(0).viewings), cast = film => (films[film].credits[role] || []).map(c => c[0]);
  const near = viewings.map((_, at) => at).filter(at => between(at, end) <= gap);
  const wanted = new Set(watchlist.flatMap(cast));
  const {best} = chainSearch(data, opts, near.flatMap(at => cast(viewings[at][0])).filter(p => wanted.has(p)))(new Set());
  const endingAt = at => [...best.get(at).values()].flat();
  // Of two equally long chains, the one that ends later, then the one that starts later
  const tail = node => node.at === end ? node.prev.at : node.at;
  const longest = nodes => nodes.reduce((top, node) =>
    !top || (node.length - top.length || tail(node) - tail(top) || node.start - top.start) > 0 ? node : top, null);
  const current = longest(near.flatMap(endingAt));
  const picks = [...new Set(watchlist)].flatMap(film => {
    const data = after(film);
    const top = longest(linksTo(data, opts, end, between).flatMap(({from, people}) => endingAt(from).flatMap(prev => {
      const free = noRepeat ? people.filter(p => !prev.spent.has(p)) : people;
      if (!free.length || prev.films.has(film)) return [];
      return [{at: end, length: prev.length + 1, start: prev.start, prev, join: [...free, ...people.filter(p => !free.includes(p))]}];
    })));
    return top ? [{film, chain: unwind(data, opts, top)}] : [];
  });
  // By title, not by link: films side by side because of one actor would give the actor away
  const title = ({film}) => films[film].title.replace(/^(the|an?) /i, "");
  picks.sort((a, b) => b.chain.length - a.chain.length || title(a).localeCompare(title(b)));
  return {current: current && unwind(data, opts, current),
    longer: picks.filter(p => p.chain.length > current.length), other: picks.filter(p => p.chain.length <= current.length)};
}

// Somebody doing one job in one film and a different job in another nearby. Pairs where
// they repeat a job (a writer-director twice over) are left out. Closest pairs first.
function crossings({films, viewings}, {gap, hideSeries}) {
  const between = spacing(viewings), found = new Map();
  const jobs = films.map(f => {
    const byPerson = new Map();
    for (const [role, credits] of Object.entries(f.credits))
      for (const [person, character] of credits)
        byPerson.set(person, [...(byPerson.get(person) || []), {role, character}]);
    return byPerson;
  });
  viewings.forEach(([b], to) => {
    for (let from = to - 1; from >= 0 && between(from, to) <= gap; from--) {
      const a = viewings[from][0];
      if (a === b || (hideSeries && sameSeries(films[a], films[b]))) continue;
      for (const [person, before] of jobs[a]) {
        const after = jobs[b].get(person);
        if (!after || before.some(x => after.some(y => x.role === y.role))) continue;
        const key = [person, Math.min(a, b), Math.max(a, b)].join(), apart = between(from, to);
        if (!found.has(key) || apart < found.get(key).apart) found.set(key, {person, from, to, before, after, apart});
      }
    }
  });
  return [...found.values()].sort((x, y) => x.apart - y.apart || y.to - x.to);
}

// Case, accents, punctuation and a leading "the" are ignored when matching titles
const plain = s => s.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/&/g, " and ")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^(the|an?) (?=.)/, "");
// Films whose title starts with the typed text, in alphabetical order
function completions(films, text) {
  const q = plain(text);
  if (q.length < 2) return [];
  return films.map(f => [plain(f.title), f]).filter(([name]) => name.startsWith(q))
    .sort(([a, f], [b, g]) => (a < b ? -1 : a > b ? 1 : 0) || f.year - g.year).map(([, f]) => f);
}
// Films matching a typed title: exact matches if there are any, otherwise titles containing it.
// A year may follow the title.
function findFilms(films, text) {
  const q = plain(text);
  if (!q) return {exact: true, found: []};
  const names = films.map(f => [plain(f.title), plain((f.slug || "").replace(/-\d{4}(-\d)?$/, ""))]);
  const pick = test => films.map((_, i) => i).filter(i => names[i].some(name => name && test(name, i)));
  const exact = pick((name, i) => name === q || `${name} ${films[i].year}` === q);
  if (exact.length) return {exact: true, found: exact};
  return {exact: false, found: q.length < 3 ? [] : pick(name => ` ${name}`.includes(` ${q}`))};
}

if (typeof module !== "undefined") module.exports = {personStreaks, links, chains, nextFilms, findFilms, completions, crossings, byDay, spacing, groupBySeries};
