// Copyright (C) 2026 Brian Murray
// SPDX-License-Identifier: GPL-3.0-or-later
{
const data = JSON.parse(document.getElementById("data").textContent);
const {films, people, viewings, watchlist = [], known = []} = data;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const day = d => new Date(d + "T12:00").toLocaleDateString(undefined, {year: "numeric", month: "short", day: "numeric"});
const filmAt = p => films[viewings[p][0]];
const between = ps => ps.length > 1 && viewings[ps[0]][1] !== viewings[ps.at(-1)][1]
  ? `${day(viewings[ps[0]][1])} to ${day(viewings[ps.at(-1)][1])}` : day(viewings[ps[0]][1]);
const named = (ids, max = 2) => ids.slice(0, max).map(p => people[p]).join(", ") + (ids.length > max ? ` and ${plural(ids.length - max, "more actor")}` : "");
const titled = film => film.slug
  ? `<a href="https://letterboxd.com/film/${encodeURIComponent(film.slug)}/" target="_blank" rel="noopener">${esc(film.title)}</a>`
  : esc(film.title);
// People are keyed by IMDb id, or by Wikidata id where IMDb has none
const who = id => `<a href="${/^nm\d+$/.test(id) ? "https://www.imdb.com/name/" : "https://www.wikidata.org/wiki/"}${
  encodeURIComponent(id)}" target="_blank" rel="noopener">${esc(people[id])}</a>`;
const linked = (ids, max) => ids.slice(0, max).map(who).join(", ") + (ids.length > max ? ` and ${plural(ids.length - max, "more actor")}` : "");
const inDiary = [...new Set(viewings.map(v => v[0]))];
const dayGroups = byDay(viewings);
const GAPS = [0, 1, 2, 3, 5, 10], NEXT_GAPS = GAPS.slice(0, 4), PAGE = 12, CROSS_GAP = 10;

let state = {series: "hide", gap: 1, nextGap: 1, spoilers: "hide", repeats: "never", sort: "long"};
try { state = {...state, ...JSON.parse(localStorage.getItem("daisy-reel") || "{}")}; } catch {}
if (!GAPS.includes(state.gap)) state.gap = 1;
if (!NEXT_GAPS.includes(state.nextGap)) state.nextGap = 1;
const onNext = () => watchlist.length > 0 && location.hash === "#next";
let streaks = [], arcs = [], showAll = false;

const drawGaps = (gaps, chosen, note = () => "") => {
  const focused = document.activeElement?.name === "gap";
  $("gaps").innerHTML = gaps.map(g => `<label><input type="radio" name="gap" id="g-${g}" value="${g}"${
    g === chosen ? " checked" : ""}><span>${g}${note(g)}</span></label>`).join("");
  if (focused) $("g-" + chosen).focus();
};
$(state.series === "show" ? "s-show" : "s-hide").checked = true;
$(state.repeats === "allow" ? "r-allow" : "r-never").checked = true;
$(state.spoilers === "show" ? "p-show" : "p-hide").checked = true;
$("sort").value = state.sort;

const chainHTML = c => c.positions.map((p, i) => `<li>${i ? `<div class="join">${who(c.joins[i - 1][0])}${
  c.joins[i - 1].length > 1 ? `<details><summary>and ${plural(c.joins[i - 1].length - 1, "more actor")}</summary>${
    c.joins[i - 1].slice(1).map(who).join("<br>")}</details>` : ""}</div>` : ""}<span class="film">${
  titled(filmAt(p))}<small>${day(viewings[p][1])}</small></span></li>`).join("");

function drawRows() {
  const q = $("find").value.trim().toLowerCase();
  let list = streaks.filter(s => !q || s.people.some(p => people[p].toLowerCase().includes(q)) ||
    s.groups.flat().some(f => films[f].title.toLowerCase().includes(q)));
  if (state.sort === "new") list = [...list].sort((a, b) => b.positions.at(-1) - a.positions.at(-1));
  const shown = showAll ? list : list.slice(0, PAGE);
  $("rows").innerHTML = shown.map(s => {
    const on = new Set(s.positions), first = s.positions[0], near = new Set(dayGroups.filter(g => g.some(p => on.has(p))).flat());
    const strip = Array.from({length: s.positions.at(-1) - first + 1}, (_, i) => first + i)
      .filter(p => on.has(p) || !near.has(p)) // same-day films are not "in between"
      .map(p => `<i class="${on.has(p) ? "" : "no"}" title="${esc(filmAt(p).title)}"></i>`).join("");
    const part = f => ((films[f].credits.cast || []).find(c => c[0] === s.people[0]) || [])[1];
    const units = s.groups.map(g => `<span class="unit">${g.map(f => titled(films[f])).join(" / ")}${
      s.people.length === 1 && g.length === 1 && part(g[0]) ? `<small>as ${esc(part(g[0]))}</small>` : ""}</span>`).join("");
    return `<li><span class="count">${s.length}</span><span class="who">${linked(s.people, 4)}<small>${
      between(s.positions)}</small></span><div><div class="strip" aria-hidden="true">${strip}</div><div class="units">${units}</div></div></li>`;
  }).join("");
  const hint = state.gap < GAPS.at(-1) ? " Try allowing more films in between." : "";
  $("none").hidden = list.length > 0;
  $("none").textContent = q ? `No streak matches “${$("find").value.trim()}” with these settings.${hint}`
    : "No streaks with these settings." + hint;
  $("all").hidden = list.length <= PAGE;
  $("all").textContent = showAll ? `Show the first ${PAGE}` : `Show all ${list.length}`;
}

const DID = {cast: "acted in", director: "directed", writer: "wrote", composer: "composed", cinematographer: "shot", editor: "edited"};
const did = jobs => {
  const words = jobs.map(j => j.role === "cast" && /^self\b/i.test(j.character) ? "appeared in" : DID[j.role]);
  return words.length > 1 ? words.slice(0, -1).join(", ") + " and " + words.at(-1) : words[0];
};
function drawCrossings() {
  const list = crossings(data, {gap: CROSS_GAP, hideSeries: state.series === "hide"});
  const card = (at, jobs) => `<span class="film"><em>${esc(did(jobs))}</em>${titled(filmAt(at))}<small>${day(viewings[at][1])}</small></span>`;
  $("crosswrap").hidden = !list.length;
  $("cross").innerHTML = list.map(c => `<li><b>${who(c.person)}</b><div>${card(c.from, c.before)}<span class="then">then</span>${card(c.to, c.after)}</div></li>`).join("");
}

function drawMap() {
  const svg = $("map"), W = svg.clientWidth;
  if (!W) return;
  const step = W < 600 ? 10 : 15, per = Math.floor((W - 8) / step), lift = d => 8 + Math.min(d, 11) * 3.4;
  const rowH = lift(state.gap + 1) + 34, rows = Math.ceil(viewings.length / per);
  const X = p => 8 + (p % per) * step, Y = p => Math.floor(p / per) * rowH + rowH - 22;
  const lit = new Set(arcs.flatMap(a => [a.from, a.to]));
  let html = "", year = "", lastLabel = -99;
  viewings.forEach(([, date], p) => {
    const y = date.slice(0, 4);
    if (y !== year) {
      year = y;
      if (p - lastLabel >= 5) { html += `<text x="${X(p) + (per - p % per > 4 ? -3 : 4)}" text-anchor="${per - p % per > 4 ? "start" : "end"}" y="${Y(p) + 18}">${y}</text>`; lastLabel = p; }
    }
    html += `<circle class="tick ${lit.has(p) ? "on" : ""}" cx="${X(p)}" cy="${Y(p)}" r="${W < 600 ? 2.5 : 3.5}"/>`;
  });
  arcs.forEach((a, i) => {
    const h = lift(a.to - a.from) * 1.9, wraps = Math.floor(a.from / per) !== Math.floor(a.to / per);
    // An arc that crosses a line break is drawn as an outgoing and an incoming half
    const d = wraps
      ? `M${X(a.from)} ${Y(a.from) - 6}q4 ${-h / 2} ${W - X(a.from)} ${-h / 2}M0 ${Y(a.to) - 6 - h / 2}q${X(a.to) - 4} 0 ${X(a.to)} ${h / 2}`
      : `M${X(a.from)} ${Y(a.from) - 6}Q${(X(a.from) + X(a.to)) / 2} ${Y(a.from) - 6 - h} ${X(a.to)} ${Y(a.to) - 6}`;
    html += `<path class="arc" id="a${i}" d="${d}"/><path class="hit" data-a="${i}" d="${d}"/>`;
  });
  viewings.forEach((_, p) => { html += `<circle data-p="${p}" cx="${X(p)}" cy="${Y(p) + 2}" r="${step / 2}" fill="transparent"/>`; });
  svg.setAttribute("height", rows * rowH);
  svg.setAttribute("viewBox", `0 0 ${W} ${rows * rowH}`);
  svg.innerHTML = html;
}

let hot = null;
function tip(e) {
  hot?.classList.remove("hot");
  const {a, p} = e.target.dataset || {}, box = $("tip");
  if (a === undefined && p === undefined) { box.hidden = true; return; }
  if (a !== undefined) {
    const arc = arcs[a];
    (hot = $("a" + a)).classList.add("hot");
    box.innerHTML = `<b>${esc(named(arc.people, 4))}</b>${esc(filmAt(arc.from).title)} and ${esc(filmAt(arc.to).title)}<br>${between([arc.from, arc.to])}`;
  } else box.innerHTML = `<b>${esc(filmAt(p).title)}</b>${day(viewings[p][1])}`;
  box.hidden = false;
  box.style.left = Math.max(8, Math.min(e.clientX + 14, innerWidth - box.offsetWidth - 8)) + "px";
  box.style.top = (e.clientY + box.offsetHeight + 24 > innerHeight ? e.clientY - box.offsetHeight - 12 : e.clientY + 16) + "px";
}

// The actor behind each suggestion starts blurred, so there is still a connection to find. Blurred
// text is inert: no clicking, searching or reading aloud until it is shown. Each film is revealed
// on its own, because showing an actor everywhere would give away the other films they are in.
const peeked = new Set();
function drawSpoilers() {
  for (const button of $("nextview").querySelectorAll(".peek")) {
    button.hidden = state.spoilers === "show" || peeked.has(+button.dataset.film);
    button.previousElementSibling.inert = !button.hidden;
  }
}

function pickRows(picks, current) {
  const key = c => JSON.stringify([c.positions, c.joins.map(j => j[0])]);
  return picks.map(({film, chain}) => {
    const [person, ...also] = chain.joins.at(-1), last = {positions: chain.positions.slice(0, -1), joins: chain.joins.slice(0, -1)};
    const part = (films[film].credits.cast.find(c => c[0] === person) || [])[1];
    const notes = [part && `as ${esc(part)}`, also.length && `also with ${linked(also, 2)}`].filter(Boolean).join(", ");
    const before = last.positions.length > 1 && key(last) !== key(current)
      ? `<details><summary>The chain this continues</summary><ol class="chain">${chainHTML(last)}</ol></details>` : "";
    return `<li><span class="count">${chain.length}</span><span class="who">${titled(films[film])}<small>${films[film].year || ""}</small></span>
      <div class="link"><span class="spoil"><span class="veil" inert>${who(person)}${notes && `<small>${notes}</small>`}</span><button type="button" class="peek" data-film="${
      film}" aria-label="Show who links ${esc(films[film].title)}" title="Show who makes the link"></button></span><small>links from ${
      titled(filmAt(last.positions.at(-1)))}</small>${before}</div></li>`;
  }).join("");
}

// Well-known films that share nobody with the latest ones. Titles only, to answer a check.
const strangers = known.map(([title, year, slug]) => ({title, year,
  slug: slug || title.toLowerCase().replace(/['.]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}));

const all = [...films, ...strangers];

// Titles offered while typing. A little-known film that is only here because it shares an actor
// is left out: seeing it listed would give the connection away.
const mine = new Set([...inDiary, ...watchlist]), offered = [...films.filter((f, i) => mine.has(i) || f.famous), ...strangers];
const OFFER_MAX = 200;
let offers = [], active = -1;
function drawOffers(list) {
  offers = list.slice(0, OFFER_MAX);
  active = -1;
  $("titles").innerHTML = offers.map((f, i) => `<li role="option" id="t-${i}" aria-selected="false">${esc(f.title)}${f.year ? ` (${f.year})` : ""}</li>`).join("") +
    (list.length > OFFER_MAX ? `<li role="presentation">Keep typing to see more</li>` : "");
  $("titles").hidden = !offers.length;
  $("titles").scrollTop = 0;
  $("check").setAttribute("aria-expanded", offers.length > 0);
  $("check").removeAttribute("aria-activedescendant");
}
function moveOffer(to) {
  $("t-" + active)?.setAttribute("aria-selected", "false");
  active = (to + offers.length) % offers.length;
  const item = $("t-" + active);
  item.setAttribute("aria-selected", "true");
  item.scrollIntoView({block: "nearest"});
  $("check").setAttribute("aria-activedescendant", item.id);
}
function takeOffer(i) {
  $("check").value = offers[i].title + (offers[i].year ? ` (${offers[i].year})` : "");
  runCheck();
}
function runCheck() {
  drawOffers([]);
  checking = $("check").value.trim();
  update();
}

// Why a film does not link with these settings, or what would make it link
function whyNot(film, opts) {
  const widest = NEXT_GAPS.at(-1), stranger = film >= films.length;
  const links = change => {
    const r = nextFilms({...data, watchlist: [film]}, {...opts, ...change});
    return r.longer.length + r.other.length > 0;
  };
  const end = viewings.length, between = spacing([...viewings, [0, "next"]]);
  const near = [...new Set(viewings.map((_, at) => at).filter(at => between(at, end) <= widest).map(at => viewings[at][0]))];
  if (near.includes(film)) return "You have only just watched this one.";
  const wider = !stranger && NEXT_GAPS.find(g => g > opts.gap && links({gap: g}));
  if (wider) return `Not with these settings, but it links if you allow ${plural(wider, "film")} in between.`;
  if (!stranger && opts.hideSeries && links({gap: widest, hideSeries: false})) return "It only links to films in its own series, which are hidden.";
  return `No shared actor found with ${near.map(f => films[f].title).join(", ")}.`;
}

let checking = "";
const CHECK_MAX = 8;
function drawCheck(opts, current) {
  const {exact, found} = findFilms(all, checking), shown = found.slice(0, CHECK_MAX);
  $("checknote").textContent = !checking ? "" : !found.length
    ? `No film found called “${checking}”, so check the spelling. If it’s right, this is a less famous film, and it probably doesn’t connect: every film found that shares an actor with your latest ones is included here.`
    : exact ? (found.length > shown.length ? `The first ${shown.length} of ${found.length} films with this title:` : "") : `No exact match for “${checking}”. ${found.length > shown.length ? `The first ${shown.length} of ${found.length} similar titles:` : "Similar titles:"}`;
  $("checked").innerHTML = shown.map(film => {
    const r = film < films.length ? nextFilms({...data, watchlist: [film]}, opts) : {longer: [], other: []}, picks = [...r.longer, ...r.other];
    return picks.length ? pickRows(picks, current) : `<li><span class="count">No</span><span class="who">${titled(all[film])}<small>${
      all[film].year || ""}</small></span><div class="link">${esc(whyNot(film, opts))}</div></li>`;
  }).join("");
}

function updateNext(opts) {
  const noRepeat = state.repeats !== "allow", gap = state.nextGap;
  const byGap = new Map(NEXT_GAPS.map(g => [g, nextFilms(data, {...opts, gap: g, noRepeat})]));
  drawGaps(NEXT_GAPS, gap, g => `<small>${plural(byGap.get(g).longer.length, "film")}</small>`);
  const {current, longer, other} = byGap.get(gap), n = current.length, last = filmAt(current.positions.at(-1)).title;
  $("title").textContent = !longer.length ? "Nothing on your watchlist makes this chain longer"
    : n > 1 ? `${longer.length > 1 ? "Any of " : ""}${plural(longer.length, "film")} on your watchlist would make your chain ${n + 1} films long`
    : `${longer.length > 1 ? "Any of " : ""}${plural(longer.length, "film")} on your watchlist would start a new chain`;
  $("lede").textContent = (n > 1 ? `Your current chain is ${n} films long and ends with ${last}.` : `No chain is running. The last film you watched is ${last}.`) +
    ` The number under each choice below is how many of the ${watchlist.length} films on your watchlist would make the chain longer.${
    noRepeat ? " Each link in a chain is a different actor." : ""}`;
  $("top").innerHTML = chainHTML(current);
  $("nextrule").textContent = (gap ? `Each one links to a film you watched with no more than ${plural(gap, "other film")} in between.`
    : "Each one links to a film from the last day in your diary.") +
    (state.spoilers === "show" ? "" : " The actor is blurred so you can still spot the connection yourself. Click or tap the blur to see who it is.");
  $("longer").innerHTML = pickRows(longer, current);
  $("other").innerHTML = pickRows(other, current);
  $("longerwrap").hidden = !longer.length;
  $("otherwrap").hidden = !other.length;
  drawCheck({...opts, gap, noRepeat}, current);
  drawSpoilers();
}

function update() {
  const next = onNext(), opts = {gap: state.gap, hideSeries: state.series === "hide", role: "cast"};
  try { localStorage.setItem("daisy-reel", JSON.stringify(state)); } catch {}
  $("nextview").hidden = !next;
  $("diaryview").hidden = next;
  $("spoilwrap").hidden = !next;
  $("tip").hidden = true;
  for (const [id, on] of [["n-next", next], ["n-diary", !next]]) on ? $(id).setAttribute("aria-current", "page") : $(id).removeAttribute("aria-current");
  drawFoot(next ? watchlist : inDiary);
  if (next) return updateNext(opts);
  drawGaps(GAPS, state.gap);
  streaks = personStreaks(data, opts);
  arcs = links(data, opts);
  const noRepeat = state.repeats !== "allow";
  const [best, ...rest] = chains(data, {...opts, noRepeat}, {min: 2});
  const others = rest.filter(c => c.length > 2);
  $("title").textContent = best ? `${best.length} films in a chain, each sharing an actor with the next` : "No links with these settings";
  $("lede").textContent = `The longest run in ${viewings.length} viewings of ${inDiary.length} films, ${
    day(viewings[0][1])} to ${day(viewings.at(-1)[1])}. Films link in the order they were watched, however many days apart. Films watched on the same day count as side by side.${
    noRepeat ? " Each link in a chain is a different actor." : ""}`;
  $("top").innerHTML = best ? chainHTML(best) : "";
  $("rule").textContent = (state.gap ? `The same actor returns with no more than ${plural(state.gap, "other film")} in between.`
    : "The same actor in back-to-back films.") + (opts.hideSeries ? " A whole series counts as one film." : "") +
    (state.gap ? " Outlined squares are the films in between." : "");
  $("mapnote").textContent = `Each dot is a viewing. ${plural(arcs.length, "arc")} ${arcs.length === 1 ? "joins" : "join"} films that share an actor. Point at or tap one to see who.`;
  $("morewrap").hidden = !others.length;
  $("more").innerHTML = others.map(c => `<div><p>${c.length} films, ${between(c.positions)}</p><ol class="chain">${chainHTML(c)}</ol></div>`).join("");
  showAll = false;
  drawRows();
  drawCrossings();
  drawMap();
}

$("series").addEventListener("change", e => { state.series = e.target.value; update(); });
$("gaps").addEventListener("change", e => { state[onNext() ? "nextGap" : "gap"] = +e.target.value; update(); });
$("repeat").addEventListener("change", e => { state.repeats = e.target.value; update(); });
$("spoil").addEventListener("change", e => { state.spoilers = e.target.value; peeked.clear(); update(); });
$("nextview").addEventListener("click", e => {
  const button = e.target.closest(".peek");
  if (!button) return;
  peeked.add(+button.dataset.film);
  drawSpoilers();
  button.previousElementSibling.querySelector("a")?.focus();
});
$("checkform").addEventListener("submit", e => {
  e.preventDefault();
  active < 0 ? runCheck() : takeOffer(active);
});
$("check").addEventListener("input", () => drawOffers(completions(offered, $("check").value)));
$("check").addEventListener("keydown", e => {
  if (!offers.length || e.isComposing) return;
  if (e.key === "ArrowDown") moveOffer(active + 1);
  else if (e.key === "ArrowUp") moveOffer(active < 0 ? -1 : active - 1);
  else if (e.key === "Escape") drawOffers([]);
  else return;
  e.preventDefault();
});
$("check").addEventListener("blur", () => drawOffers([]));
$("titles").addEventListener("mousedown", e => e.preventDefault()); // keep the box focused
$("titles").addEventListener("click", e => {
  const item = e.target.closest("[role=option]");
  if (item) takeOffer(+item.id.slice(2));
});
$("sort").addEventListener("change", e => { state.sort = e.target.value; update(); });
$("find").addEventListener("input", () => { showAll = false; drawRows(); });
$("all").addEventListener("click", () => { showAll = !showAll; drawRows(); });
for (const type of ["pointermove", "pointerdown", "pointerleave"]) $("map").addEventListener(type, tip);
addEventListener("scroll", () => { $("tip").hidden = true; }, {passive: true});
function drawFoot(shown) {
  const blank = shown.filter(f => !films[f].known).length;
  $("foot").textContent = `Cast from IMDb and Wikidata; series from Wikidata.${blank ? ` ${plural(blank, "film")} had no cast listed, so ${blank === 1 ? "it" : "they"} can’t link to anything.` : ""} Information courtesy of IMDb (https://www.imdb.com). Used with permission.`;
}
$("nav").hidden = !watchlist.length;
addEventListener("hashchange", () => { update(); scrollTo(0, 0); });
update();
const resize = new ResizeObserver(drawMap);
resize.observe($("map").parentElement);
}
