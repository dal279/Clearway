import { DEFAULT_SERVER, DEFAULT_MAP_SOURCE, DEFAULT_STYLE } from './config.js';
import { STATES, stateTiles, stateBytes } from './states.js';
import { lanesForSteps, laneSvg, laneWords } from './lanes.js';
import { trafficControls, controlAhead, controlLabel, controlIcon } from './controls.js';
import { slowSections, delayText, slowAhead } from './traffic.js';
import { routeHeading, followZoom, steadyZoom, aheadCenter, headingAway, bearing, coverSize, nextBearing, screenToMap } from './follow.js';
import { BUSY, NEAR_M, parkable, apiBase, deviceId, statusText, busyLevel, parkingStatus, myCheckin, checkIn, checkOut } from './parking.js';
import { samePlace, withPlace, updatePlace } from './places.js';
import { fuelPlan, fuelWindow, FUEL_DEFAULTS } from './fuel.js';
import { weatherAlong } from './weather.js';
import { roadNotes, noteText } from './roadnotes.js';
/* Clearway — the page: map, trip form, warnings, trip plan, drive mode.
   All checking logic lives in the other modules and is covered by tests/; this file wires it to the page. */
import { IN, MI, FT, esc, ftIn, tons, lbs, miles, hhmm, plural, sleep, truckSpec } from './units.js';
import { prepRoute, pointAt, snap, simplify, hav } from './geo.js';
import { analyze, classify, VERDICT, hazSign, hazMargin, limitsOf, exceeds } from './restrictions.js';
import { geocode, suggest, reverseGeocode, encodeTrip, decodeTrip, routeHERE, routeHEREAll, routeORS, routeOSRMAll, routeOSRMLegs, stitch, hereHazards, closuresAlong, hereIncidents, fetchRestrictions, overpass , serverKey, viaServer } from './services.js';
import { fedData, fedAlongRoute, fedConcern, fedLabel, fedSignCls, fedPopup, FED_KIND, CONCERN, SEVERE, fedCategory } from './federal.js';
import { osmData, osmAlongRoute, offlineStops, offlineAlong, weighAlongRoute, toElement } from './osmdata.js';
import { CATEGORIES, searchAlong } from './along.js';
import { timeline, driveSeconds, secsAt, planHOS, findStops, STOP_LABEL , clockAt } from './hos.js';
import { passableRoute, offRouteMonitor, stopsAhead, roadProblems, blockers, detourPoints, avoidsAll, doublesBack } from './reroute.js';
import { dedupe, rankChoices, tagChoices, tollLabel, tollText } from './choices.js';
import { arrowSvg, speedAt, mphSign, speedMonitor , turnStage, spokenText } from './guidance.js';
import { isNative, carPayload, sendToCar, carAlert, carEnd, onCarStop, watchPosition } from './carbridge.js';
import { closuresOnRoute, closureHazard, stillClosed, worthOffering } from './closures.js';
import { resolveTheme, nextChange, THEME_COLOR } from './theme.js';
import { OFFLINE_MAX_ZOOM, corridorTiles, estimateBytes, mb, downloadMap, packAvailable, keepStorage, tripSnapshot, saveTrip, loadTrip, deleteTrip, tripName, sameTrip, VectorSource, sourceAvailable, sourceKind, downloadTiles, deletePack, listPacks } from './offline.js';

const $ = s => document.querySelector(s);
const ALERT_AT = [[MI, 'one mile'], [0.25 * MI, 'a quarter mile']];

/* ---------- storage ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const DEFAULTS = { hFt: 13, hIn: 6, weightLb: 80000, lengthFt: 72, widthIn: 102, axleLb: 34000, bufferIn: 3, maxMph: 65, axles: 5, hazmat: false };
const profile = { ...DEFAULTS, ...store.get('cw.profile', {}) };
const hours = { drive: 0, duty: 0, cycle: 0, ...store.get('cw.hours', {}) };
let orsKey = store.get('cw.orsKey', ''), myHereKey = store.get('cw.hereKey', ''), hereKey = myHereKey;   // hereKey: your own, or the Clearway server's
const spec = () => truckSpec(profile);

const state = { stops: [], route: null, hazards: [], fed: [], weigh: [], avoid: [], drive: null, hos: null, tl: null, hosStops: [], notes: [], reroute: null, detours: [] };
const CLOSURE_POLL_MS = 3 * 60 * 1000;                             // HERE updates incidents about every 2 minutes
const CLOSURE_AHEAD = 150 * MI;                                    // how far ahead to look for closures

function setStatus(msg, cls = '') { const el = $('#status'); el.textContent = msg; el.className = 'status ' + cls; }
const fmtTime = d => d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/* ---------- map ---------- */
const map = L.map('map').setView([40.73, -74.1], 10);
const osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
const layers = { ctrl: L.layerGroup(), fuel: L.layerGroup().addTo(map), wx: L.layerGroup().addTo(map), notes: L.layerGroup().addTo(map), find: L.layerGroup().addTo(map), alts: L.layerGroup().addTo(map), route: L.layerGroup().addTo(map), haz: L.layerGroup().addTo(map), plan: L.layerGroup().addTo(map), area: L.layerGroup().addTo(map), me: L.layerGroup().addTo(map) };
const signIcon = (txt, cls) => L.divIcon({ className: 'clr', html: `<span class="sign ${cls}">${esc(txt)}</span>`, iconSize: null, iconAnchor: [24, 12] });
const dotIcon = (color, label = '') => L.divIcon({ className: 'clr', html: `<span class="dot" style="background:${color}">${esc(label)}</span>`, iconAnchor: [11, 11] });
const poiIcon = L.divIcon({ className: 'clr', html: '<span class="poi" aria-hidden="true">P</span>', iconAnchor: [12, 12] });
const weighIcon = L.divIcon({ className: 'clr', html: '<span class="poi weigh" aria-hidden="true">W</span>', iconAnchor: [12, 12] });

/* ---------- trip form: stops, suggestions, recent places ---------- */
let stopSeq = 0;
const recent = () => store.get('cw.recent', []);
function remember(places) {
  const list = recent().filter(r => !places.some(p => p.label === r.label));
  store.set('cw.recent', [...places.filter(p => p.label && !/^-?\d/.test(p.label)), ...list].slice(0, 10));
}
const savedPlaces = () => store.get('cw.places', []);
const savedMatches = q => savedPlaces().filter(p => p.label.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 5).map(p => ({ ...p, saved: true }));
const recentMatches = q => {
  const saved = savedMatches(q);
  const rec = recent().filter(r => r.label.toLowerCase().includes(q.trim().toLowerCase()) && !saved.some(s => s.label === r.label)).slice(0, 5 - Math.min(saved.length, 3)).map(r => ({ ...r, recent: true }));
  return [...saved, ...rec];
};
/** ☆ next to each address: saved places (depot, home, regular customers) come first in suggestions */
function updateStars() {
  for (const inp of document.querySelectorAll('#stopList input')) {
    const btn = inp.parentElement.querySelector('.star'); if (!btn) continue;
    const on = !!inp.dataset.lat && savedPlaces().some(p => samePlace(p, { lat: +inp.dataset.lat, lng: +inp.dataset.lng }));
    btn.textContent = on ? '★' : '☆';
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'Remove from saved places' : 'Save this place');
  }
}
async function toggleSaved(inp) {
  const q = inp.value.trim(); if (!q) { setStatus('Type an address first, then tap ☆ to save it.', 'warn'); return; }
  if (!inp.dataset.lat) {
    try { setStatus(`Looking up “${q}”…`); const g = await geocode(q, { hereKey }); inp.dataset.lat = g.lat; inp.dataset.lng = g.lng; setStatus(''); }
    catch (err) { setStatus(err.message, 'err'); return; }
  }
  const here = { lat: +inp.dataset.lat, lng: +inp.dataset.lng, label: q };
  const list = savedPlaces(), had = list.some(p => samePlace(p, here));
  store.set('cw.places', had ? list.filter(p => !samePlace(p, here)) : [here, ...list].slice(0, 30));
  setStatus(had ? `Removed “${q}” from saved places.` : `Saved “${q}”. It comes up first when you type or tap an address box.`);
  updateStars(); renderSavedPlaces();
}
function renderSavedPlaces() {
  const list = savedPlaces();
  $('#savedPlaces').replaceChildren(...(list.length ? list.map(p => {
    const li = document.createElement('li');
    li.className = 'place';
    li.innerHTML = `<div class="place-row"><span>★ ${esc(p.label)}${p.entrance ? ' <span class="tag plain">truck entrance</span>' : ''}${p.note ? ' <span class="tag plain">notes</span>' : ''}</span>
      <span class="place-acts"><button type="button" class="edit" aria-expanded="false" aria-label="Notes and truck entrance for ${esc(p.label)}">✎</button><button type="button" class="del" aria-label="Remove ${esc(p.label)}">✕</button></span></div>
      <div class="place-edit" hidden>
        <label>Notes (gate, dock hours, check-in, where trucks go in)<textarea rows="3" maxlength="500"></textarea></label>
        <div class="place-btns"><button type="button" class="ghost small pin">${p.entrance ? 'Move truck entrance' : 'Set truck entrance on map'}</button>${p.entrance ? '<button type="button" class="ghost small unpin">Clear entrance</button>' : ''}<button type="button" class="primary small save">Save notes</button></div>
      </div>`;
    li.querySelector('textarea').value = p.note || '';
    const ed = li.querySelector('.place-edit'), editBtn = li.querySelector('.edit');
    editBtn.addEventListener('click', () => { ed.hidden = !ed.hidden; editBtn.setAttribute('aria-expanded', String(!ed.hidden)); });
    li.querySelector('.del').addEventListener('click', () => { store.set('cw.places', savedPlaces().filter(x => !samePlace(x, p))); renderSavedPlaces(); updateStars(); });
    li.querySelector('.save').addEventListener('click', () => {
      store.set('cw.places', updatePlace(savedPlaces(), p, { note: li.querySelector('textarea').value.trim() }));
      setStatus(`Saved notes for “${p.label}”.`); renderSavedPlaces();
    });
    li.querySelector('.pin').addEventListener('click', () => pickEntrance(p));
    li.querySelector('.unpin')?.addEventListener('click', () => { store.set('cw.places', updatePlace(savedPlaces(), p, { entrance: null })); renderSavedPlaces(); });
    return li;
  }) : [Object.assign(document.createElement('li'), { textContent: 'None yet.' })]));
}
/** Next tap on the map sets where trucks go in at a saved place */
function pickEntrance(p) {
  map.setView([p.lat, p.lng], 17);
  if (window.innerWidth < 800) $('#mapwrap').scrollIntoView({ behavior: 'smooth' });
  banner(`Tap the truck entrance for ${esc(p.label)} <small>Clearway will route here instead of the front door. Tap ✕ to cancel.</small> <button type="button" id="pinCancel" class="ghost small">✕ Cancel</button>`, 'warn');
  const done = () => { map.off('click', onTap); if (!state.drive) banner(''); map.getContainer().style.cursor = ''; };
  const onTap = e => {
    done();
    store.set('cw.places', updatePlace(savedPlaces(), p, { entrance: { lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) } }));
    L.marker(e.latlng, { icon: dotIcon('#0a6b4c', 'T'), title: 'Truck entrance' }).bindPopup(`<b>Truck entrance</b><br>${esc(p.label)}`).addTo(layers.route).openPopup();
    setStatus(`Truck entrance saved for “${p.label}”. Trips there will end at the entrance.`);
    renderSavedPlaces();
  };
  map.getContainer().style.cursor = 'crosshair';
  map.on('click', onTap);
  $('#pinCancel')?.addEventListener('click', done);
}

function attachSuggest(input) {
  const list = document.createElement('ul');
  list.className = 'suggest'; list.id = input.id + '-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
  input.after(list);
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id); input.setAttribute('aria-expanded', 'false');
  let items = [], active = -1, ctl = null, timer = 0;
  const show = arr => {
    items = arr; active = -1; input.removeAttribute('aria-activedescendant');
    list.innerHTML = arr.map((it, i) => `<li role="option" id="${list.id}-${i}" data-i="${i}">${it.saved ? '<span class="rc sv">★ Saved</span>' : it.recent ? '<span class="rc">Recent</span>' : ''}${esc(it.label)}</li>`).join('');
    list.hidden = !arr.length; input.setAttribute('aria-expanded', String(!!arr.length));
  };
  const choose = i => {
    const it = items[i]; if (!it) return;
    input.value = it.label; input.dataset.lat = it.lat; input.dataset.lng = it.lng; show([]); updateStars();
  };
  input.addEventListener('input', () => {
    delete input.dataset.lat; delete input.dataset.lng; clearTimeout(timer); updateStars();
    const q = input.value;
    if (q.trim().length < 3) { show(recentMatches(q)); return; }
    timer = setTimeout(async () => {
      ctl?.abort(); ctl = new AbortController();
      try {
        const c = map.getCenter();
        const found = await suggest(q, { hereKey, near: [c.lat, c.lng], signal: ctl.signal });
        if (document.activeElement === input) show([...recentMatches(q).slice(0, 2), ...found].slice(0, 7));
      } catch {}
    }, 300);
  });
  input.addEventListener('focus', () => { if (input.value.trim().length < 3) show(recentMatches('')); });
  input.addEventListener('keydown', e => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      [...list.children].forEach((li, i) => li.classList.toggle('on', i === active));
      input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
    } else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') show([]);
  });
  list.addEventListener('mousedown', e => { const li = e.target.closest('li'); if (li) { e.preventDefault(); choose(+li.dataset.i); } });
  input.addEventListener('blur', () => setTimeout(() => show([]), 150));
}

function stopRow(value = '') {
  const id = 'stop-' + stopSeq++;
  const row = document.createElement('div');
  row.className = 'stop-row';
  row.innerHTML = `<label for="${id}"></label><div class="stop-input"><input id="${id}" placeholder="Address, business, city, or lat,lng" autocomplete="off" required><button type="button" class="star" aria-pressed="false" aria-label="Save this place">☆</button></div><button type="button" class="ghost icon rm" aria-label="Remove this stop">✕</button>`;
  row.querySelector('input').value = value;
  attachSuggest(row.querySelector('input'));
  row.querySelector('.star').addEventListener('click', () => toggleSaved(row.querySelector('input')));
  row.querySelector('.rm').addEventListener('click', () => { row.remove(); relabel(); });
  return row;
}
function relabel() {
  const rows = [...document.querySelectorAll('#stopList .stop-row')];
  rows.forEach((r, i) => {
    r.querySelector('label').textContent = i === 0 ? 'From' : i === rows.length - 1 ? 'To' : `Stop ${i}`;
    r.querySelector('.rm').hidden = i === 0 || i === rows.length - 1;
  });
}
function addStop() {
  const rows = document.querySelectorAll('#stopList .stop-row');
  if (rows.length >= 10) { setStatus('Up to 8 stops between start and destination.', 'warn'); return; }
  const row = stopRow(); rows[rows.length - 1].before(row); relabel(); row.querySelector('input').focus();
}
function reverseStops() {
  const list = $('#stopList'); [...list.children].reverse().forEach(r => list.appendChild(r)); relabel();
}
function useMyLocation() {
  if (!navigator.geolocation) { setStatus('This browser has no location access.', 'err'); return; }
  setStatus('Finding your location…');
  navigator.geolocation.getCurrentPosition(async pos => {
    const inp = $('#stopList .stop-row input'), { latitude: lat, longitude: lng } = pos.coords;
    inp.value = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    inp.dataset.lat = lat; inp.dataset.lng = lng;
    setStatus('Start set to your location.');
    const label = await reverseGeocode(lat, lng, { hereKey });
    if (label && inp.dataset.lat == lat) inp.value = 'Near ' + label;
  }, err => setStatus('Location: ' + err.message + ' (open the app on localhost or https)', 'err'), { enableHighAccuracy: true, timeout: 15000 });
}

/* ---------- planning ---------- */
async function resolveStops() {
  const out = [];
  for (const inp of document.querySelectorAll('#stopList input')) {
    const q = inp.value.trim();
    if (!q) throw new Error('Fill in every stop, or remove the empty one.');
    if (inp.dataset.lat) { out.push({ lat: +inp.dataset.lat, lng: +inp.dataset.lng, label: q }); continue; }
    setStatus(`Looking up “${q}”…`);
    const g = await geocode(q, { hereKey });
    inp.dataset.lat = g.lat; inp.dataset.lng = g.lng;               // replanning doesn't look it up again
    out.push({ ...g, label: g.label || q });
    if (!hereKey) await sleep(1100);                                // Nominatim allows ~1 request/second
  }
  const places = savedPlaces();
  return out.map(s => withPlace(s, places));                         // saved truck entrances and notes
}

async function plan(e) {
  e?.preventDefault();
  await Promise.race([state.serverReady, sleep(4000)]);              // know whether the server offers truck routing first
  if (!navigator.onLine) {
    setStatus(saved ? `You're offline, and planning a route needs service. Open your saved trip (${tripName(saved)}) instead, or plan when you have signal.` : "You're offline, and planning a route needs service. Plan when you have signal.", 'err');
    return;
  }
  stopDrive();
  const btn = $('#planBtn'); btn.disabled = true;
  try {
    state.stops = await resolveStops();
    remember(state.stops.map(s => ({ label: s.label, lat: s.lat, lng: s.lng })));
    state.avoid = [];
    state.detours = [];
    await computeRoute();
  } catch (err) { console.error(err); setStatus(err.message || String(err), 'err'); }
  finally { btn.disabled = false; }
}

/** Restrictions along the route: offline state files first, live Overpass only for stretches they don't cover */
async function restrictionsFor(r) {
  const notes = [], live = r.engine !== 'here' || $('#osmCheck').checked;
  const off = await osmAlongRoute(r);
  let elements = off ? off.elements : [];
  if (off) notes.push(`Offline map data checked (${off.states.join(', ')}).`);
  const runs = off ? off.uncovered : [r.coords];
  if (live && runs.length) {
    const total = runs.reduce((n, run) => n + Math.max(1, Math.ceil(simplify(run, 8).length / 180)), 0);
    let done = 0;
    try {
      for (const run of runs) {
        const got = await fetchRestrictions({ coords: run }, () => setStatus(`Checking live map data${off ? ' outside your offline states' : ''}… ${++done}/${total}`));
        elements = elements.concat(got);
      }
      notes.push(off ? `Live map check covered ${plural(runs.length, 'stretch')} outside your offline data.` : 'Checked against live OpenStreetMap data.');
    } catch (err) {
      notes.push(`Live map check didn't finish (${err.message}) — ${off ? 'parts outside your offline states are unchecked' : 'build offline data (see README) so long trips don\'t depend on the public server'}.`);
      state.liveFailed = true;
    }
  } else if (!live && runs.length && off) notes.push(`${plural(runs.length, 'stretch')} outside your offline data rely on HERE alone.`);
  return { elements, notes };
}

/** Height, weight and truck-ban warnings for one candidate route */
async function evaluate(r, sp) {
  state.liveFailed = false;
  const { elements, notes } = await restrictionsFor(r);
  const extra = r.engine === 'here' ? hereHazards(r) : [];
  if (closuresOn()) {
    try {
      const found = closuresOnRoute(r, await closuresAlong(hereKey, stretch(r, 0, CLOSURE_AHEAD)), { aheadM: CLOSURE_AHEAD });
      extra.push(...found.map(closureHazard));
      notes.push(`Live road closures checked for the first ${Math.round(Math.min(CLOSURE_AHEAD, r.distance) / MI)} miles.`);
    } catch (err) { notes.push(`Live closure check didn't finish (${err.message}).`); }
  } else if (!hereKey) notes.push('No live road-closure check without a HERE key.');
  return { hazards: classify(analyze(r, elements, extra), sp, { stopAlongs: stopAlongs(r) }), notes, liveFailed: state.liveFailed, elements };
}
/** Where the trip's stops sit along a route (a local-deliveries road is fine only next to one of them) */
function stopAlongs(r) {
  return state.stops.map(s => snap(r, [s.lat, s.lng]).along);
}

const closuresOn = () => !!hereKey && $('#closureCheck').checked;
/** Route points between two distances along it */
function stretch(R, from, to) {
  const i0 = Math.max(0, R.cum.findIndex(c => c >= from) - 1), i1 = R.cum.findIndex(c => c > to);
  return R.coords.slice(i0, i1 < 0 ? undefined : i1 + 1);
}
const nearSpot = (a, lat, lng, m = 250) => Math.abs(a[0] - lat) < m / 111000 && Math.abs(a[1] - lng) < m / 85000;
function addDetour(c) {
  if (!state.detours.some(d => d.id === c.id || (Math.abs(d.lat - c.lat) < 0.002 && Math.abs(d.lng - c.lng) < 0.002)))
    state.detours.push({ id: c.id, lat: c.lat, lng: c.lng, text: c.text || c.raw || 'Road closed', until: c.until || null });
}

/** Closures HERE quietly routed around: compare with the route it would take if every road were open (departureTime=any) */
async function findHiddenDetours() {
  if (!closuresOn() || state.route?.engine !== 'here') return;
  const R = state.route;
  try {
    const ideal = prepRoute(await routeHERE(state.stops, spec(), hereKey, state.avoid.filter(a => !state.detours.some(d => nearSpot(a, d.lat, d.lng))), { departureTime: 'any' }));
    if (state.route !== R) return;
    const on = closuresOnRoute(ideal, await closuresAlong(hereKey, stretch(ideal, 0, CLOSURE_AHEAD)), { aheadM: CLOSURE_AHEAD });
    if (state.route !== R) return;
    const before = state.detours.length;
    for (const c of on) if (!closuresOnRoute(R, [c], { aheadM: Infinity }).length) addDetour(c);
    if (state.detours.length !== before) render();
  } catch (err) { console.warn('Detour check:', err.message); }
}

/* ---------- planning: real-road options from the router, each checked, picked the way the driver asked ---------- */
async function gatherRoutes(sp, base, avoidTolls) {
  const pool = [];
  state.serverFallback = false;
  if (hereKey) {
    if (avoidTolls) {   // HERE avoids tolls where it can; if it can't, it says so (violatedAvoidTollRoad) or finds nothing
      try { pool.push(...await routeHEREAll(state.stops, sp, hereKey, base, { avoidTolls: true, alternatives: 2, course: state.course })); }
      catch (err) { console.warn('No toll-avoiding route:', err.message); }
    }
    try { pool.push(...await routeHEREAll(state.stops, sp, hereKey, base, { alternatives: 2, course: state.course })); }
    catch (err) {
      if (!viaServer(hereKey) || pool.length) throw err;          // your own key: show its error
      // the Clearway server is busy, out of this month's free allowance, or down: plan with free routing instead
      console.warn('Clearway server routing unavailable:', err.message);
      state.serverFallback = true;
      pool.push(...await routeOSRMAll(state.stops, true, { course: state.course }));
    }
  } else if (orsKey) {
    if (avoidTolls) { try { pool.push(await routeORS(state.stops, sp, orsKey, base, { avoidTolls: true })); } catch (err) { console.warn(err.message); } }
    pool.push(await routeORS(state.stops, sp, orsKey, base));
  } else pool.push(...await routeOSRMAll(state.stops, true, { course: state.course }));
  return pool;
}

async function computeRoute() {
  const t0 = performance.now(), sp = spec(), base = state.avoid.slice();
  const auto = true, truckRouter = !!(hereKey || orsKey), avoidTolls = $('#tollPref').value === 'avoid';
  setStatus(truckRouter ? 'Planning truck route…' : 'Planning route…');
  const check = async r => {
    state.route = prepRoute(r); drawRoute();
    const ev = await evaluate(r, sp);
    return { route: r, ...ev, block: blockers(ev.hazards), avoided: [] };
  };
  // 1. real-road options only: no ferries, no straight lines off the road network
  const raw = await gatherRoutes(sp, base, avoidTolls), pool = raw.filter(r => !roadProblems(r).length);
  if (!pool.length) throw new Error(`The router's route can't be used: ${roadProblems(raw[0]).join(', ')}. Try again.`);
  const evals = [];
  for (const r of dedupe(pool.map(r => prepRoute(r))).slice(0, 4)) evals.push(await check(r));
  // 2. free router, trip with stops: if every option is blocked, dodge problems leg by leg
  if (!truckRouter && auto && state.stops.length > 2 && evals.every(e => e.block.length)) {
    try {
      const pick = [];
      for (const alts of await routeOSRMLegs(state.stops)) {
        let ok = null;
        for (const r of alts.filter(r => !roadProblems(r).length)) { const e = await check(r); if (!e.block.length) { ok = r; break; } }
        pick.push(ok || alts[0]);
      }
      evals.push(await check(stitch(pick)));
    } catch (err) { console.warn('Leg-by-leg routing:', err.message); }
  }
  // 3. still blocked: ask the truck router again, steering clear of the whole restricted roads, until it's clear
  let ranked = rankChoices(evals, { avoidTolls }), res = null;
  if (ranked[0].block.length && auto && truckRouter) {
    const from = ranked[0], o = { avoidTolls: !!from.route.avoidTolls, course: state.course };
    const ask = avoid => hereKey ? routeHERE(state.stops, sp, hereKey, base.concat(avoid), o) : routeORS(state.stops, sp, orsKey, base.concat(avoid), o);
    res = await passableRoute({
      candidates: [from.route], known: new Map([[from.route, from]]),
      evaluate: r => { state.route = prepRoute(r); drawRoute(); return evaluate(r, sp); },
      reroute: ask, onRoads: roadProblems,
      onRound: (n, k) => setStatus(`Your truck can't pass ${plural(k, 'spot')} on this route. Finding another way (try ${n})…`, 'warn')
    });
    if (!evals.includes(res.best)) { prepRoute(res.best.route); evals.push(res.best); }
    ranked = rankChoices(evals, { avoidTolls });
  } else if (ranked[0].block.length && auto) {
    // free router: it can't avoid a spot, so route through a point beside each blocked spot (on real roads)
    const from = ranked[0];
    res = await passableRoute({
      candidates: [from.route], known: new Map([[from.route, from]]),
      evaluate: r => { state.route = prepRoute(r); drawRoute(); return evaluate(r, sp); },
      reroute: freeDetour(from.route), onRoads: roadProblems,
      onRound: (n, k) => setStatus(`Your truck can't pass ${plural(k, 'spot')} on this route. Looking for a way around (try ${n})…`, 'warn')
    });
    if (!evals.includes(res.best)) { prepRoute(res.best.route); evals.push(res.best); }
    ranked = rankChoices(evals, { avoidTolls });
  }
  const fastest = evals.reduce((a, b) => (b.route.duration || 0) < (a.route.duration || 0) ? b : a);
  const clear = ranked.filter(e => !e.block.length);
  // a route through a spot the truck can't use or isn't allowed on is never offered, not even as the only option
  if (!clear.length) {
    if (state.drive) throw new Error('no route your truck is allowed on was found from here');
    showNoRoute(ranked, { truckRouter, error: res?.error });
    return;
  }
  state.choices = clear.slice(0, 3);
  state.planCtx = { avoidTolls, truckRouter, auto, fastest, base, error: res?.error || null, t0 };
  await adopt(state.choices[0]);
}

/** Free-router detours: each call routes through a point beside the first blocked spot still on the route,
 *  keeping the through-points that worked for earlier spots */
function freeDetour(first) {
  const vias = [];
  let last = first;
  return async avoid => {
    const R0 = prepRoute(last), spot = avoid.find(p => snap(R0, p).d <= 40);
    if (!spot) throw new Error('nothing left to go around');
    for (const c of detourPoints(R0, { lat: spot[0], lng: spot[1] })) {
      const via = { lat: c.via[0], lng: c.via[1], via: true, label: 'detour' };
      const pts = [...state.stops.map((s, i) => ({ ...s, i, at: snap(R0, [s.lat, s.lng]).along })),
                   ...[...vias, via].map(v => ({ ...v, at: snap(R0, [v.lat, v.lng]).along }))];
      const first_ = pts.find(p => p.i === 0), last_ = pts.find(p => p.i === state.stops.length - 1);
      const middle = pts.filter(p => p !== first_ && p !== last_).sort((a, b) => a.at - b.at);
      let r;
      try { [r] = await routeOSRMAll([first_, ...middle, last_], false); } catch { continue; }
      prepRoute(r);
      if (roadProblems(r).length || !avoidsAll(r, avoid) || doublesBack(r, c.via) || r.distance > 2 * R0.distance + 5000) continue;
      vias.push(via); last = r;
      return r;
    }
    throw new Error("the free router found no way around it");
  };
}

/** No legal route: show none. Say what blocks every option, mark those spots, and what to try. */
function showNoRoute(ranked, { truckRouter, error }) {
  stopDrive();
  Object.assign(state, { route: null, choices: [], chosen: null, hazards: [], fed: [], weigh: [], reroute: null });
  for (const k of ['route', 'alts', 'haz', 'plan', 'find', 'notes', 'fuel', 'wx']) layers[k].clearLayers();
  $('#results').hidden = true;
  const spots = ranked[0].block;
  const pts = state.stops.map(s => [s.lat, s.lng]);
  state.stops.forEach((s, i) => L.marker([s.lat, s.lng], { icon: dotIcon(i === 0 ? '#12916a' : i === state.stops.length - 1 ? '#e5484d' : '#2f81f7', i && i < state.stops.length - 1 ? String(i) : '') }).addTo(layers.route));
  for (const h of spots) {
    const s = hazSign(h);
    L.marker([h.lat, h.lng], { icon: signIcon(s.txt, s.cls), title: VERDICT[h.type][h.level] })
      .bindPopup(`<b>${esc(VERDICT[h.type][h.level])}</b><br>${esc(h.kind)} · ${esc(h.name || 'Unnamed road')}`).addTo(layers.haz);
    pts.push([h.lat, h.lng]);
  }
  if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [40, 40] });
  const what = spots.slice(0, 3).map(h => `${hazSign(h).txt.toLowerCase().replace(/^no trucks$/, 'a no-trucks road').replace(/^local only$/, 'a local-deliveries-only road')} (${h.name || h.kind})`).join(', ');
  setStatus(`No route your truck is allowed on was found, so no route is shown. Every way found passes ${plural(spots.length, 'spot')} your truck can't use: ${what}${spots.length > 3 ? ', …' : ''}. `
    + (truckRouter ? 'Check the truck profile, or try a stop on the other side of these spots.' : 'Add a HERE key in Settings: it plans legal truck routes and can usually go around these.')
    + (error ? ` (${error.message})` : ''), 'err');
}

/** Make one checked option the trip: warnings, federal records, weigh stations, break plan, status */
async function adopt(choice) {
  const { avoidTolls, truckRouter, auto, fastest, base, error, t0 } = state.planCtx, sp = spec();
  state.route = choice.route;
  drawRoute();
  const near = (a, b) => Math.abs(a.lat - b.lat) < 0.0005 && Math.abs(a.lng - b.lng) < 0.0005;
  state.reroute = {
    first: fastest, best: choice, firstRoute: fastest.route, bestRoute: choice.route, error,
    rerouted: choice !== fastest && fastest.block.length > 0,
    cleared: fastest.block.length > 0 && !choice.block.length,
    avoidedSpots: choice === fastest ? [] : fastest.block.filter(h => !choice.block.some(b => near(b, h)))
  };
  for (const h of state.reroute.avoidedSpots) if (h.type === 'closed') addDetour({ id: h.closureId, lat: h.lat, lng: h.lng, text: h.raw, until: h.until });
  Object.assign(state, { chosen: choice, avoid: base.concat(choice.avoided || []), notes: choice.notes, hazards: choice.hazards, liveFailed: choice.liveFailed, unsafeOk: false });
  state.roadNotes = roadNotes(state.route, choice.elements || []);
  state.controls = trafficControls(state.route, choice.elements || []);
  for (const [i, h] of lanesForSteps(state.route, choice.elements || [])) state.route.steps[i].lanes = h;
  drawControls();
  setStatus('Checking federal bridge records…');
  state.fed = await fedAlongRoute(state.route, state.hazards, sp);
  state.weigh = (await weighAlongRoute(state.route)) || [];
  planTrip();
  state.planSecs = ((performance.now() - t0) / 1000).toFixed(1);
  render();
  renderChoices();
  layers.find.clearLayers(); $('#findList').replaceChildren(); $('#findStatus').textContent = '';
  document.querySelectorAll('#findCard .chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
  const n = flagged().length, m = state.fed.length, left = choice.block.length;
  const found = n || m ? `${plural(n, 'warning')} on the route${m ? `, ${plural(m, 'federal record')} to check` : ''}.` : 'No height, weight or truck restrictions found on this route.';
  const why = rerouteText(state.reroute, truckRouter, auto);
  const toll = tollText(choice, state.choices, { avoidTolls, engine: choice.route.engine });
  setStatus(state.liveFailed ? `Route planned, but the live map check didn't finish, so warnings may be incomplete. ${why} ${toll} ${n || m ? found : ''}`.replace(/\s+/g, ' ').trim()
    : [why, toll, found, `Planned in ${state.planSecs} s.`].filter(Boolean).join(' '), state.liveFailed || left ? 'err' : n || m ? 'warn' : '');
  findTruckStops();
  findHiddenDetours();
  checkWeather();
}

/** Route options, like a car GPS: tap one to use it */
function renderChoices() {
  const list = state.choices || [], tags = tagChoices(list);
  $('#choiceCard').hidden = list.length < 2;
  // the other options, gray under the chosen one; tap a gray line to switch, like a car GPS
  layers.alts.clearLayers();
  for (const c of list) if (c !== state.chosen && !state.drive) L.polyline(c.route.coords, { color: '#7d8590', weight: 7, opacity: 0.85 })
    .bindTooltip(`${hhmm(c.route.duration || 0)} · ${miles(c.route.distance)} mi${tollLabel(c.route) ? ' · ' + tollLabel(c.route) : ''}`, { sticky: true })
    .on('click', () => { stopDrive(); adopt(c); }).addTo(layers.alts);
  $('#choiceList').replaceChildren(...list.map((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'choice';
    b.setAttribute('aria-pressed', String(c === state.chosen));
    const warn = c.hazards.filter(h => h.level !== 'ok').length, toll = tags.get(c).includes('No tolls') ? '' : tollLabel(c.route);
    b.innerHTML = `<span class="tags">${tags.get(c).map(t => `<span class="tag">${esc(t)}</span>`).join('') || `<span class="tag plain">Route ${i + 1}</span>`}</span>
      <b>${hhmm(c.route.duration || 0)}</b> <span>${miles(c.route.distance)} mi</span>${toll ? ` <span>${esc(toll)}</span>` : ''}
      <span class="${warn ? 'w' : ''}">${warn ? plural(warn, 'warning') : 'no warnings'}</span>`;
    b.addEventListener('click', () => { if (c !== state.chosen) { stopDrive(); adopt(c); } });
    return b;
  }));
}

/** One sentence on what automatic rerouting did, for the status line and the results card */
function rerouteText(res, truckRouter, auto) {
  const left = res.best.block.length, had = res.first.block.length;
  if (!had) return '';
  const what = list => { const c = list.filter(h => h.type === 'closed').length, o = list.length - c;
    return [c ? plural(c, 'road closure') : '', o ? `${plural(o, 'spot')} your truck can't pass` : ''].filter(Boolean).join(' and '); };
  if (res.cleared) {
    const dMi = res.bestRoute.distance - res.firstRoute.distance;
    const dMin = Math.round(((res.bestRoute.duration || 0) - (res.firstRoute.duration || 0)) / 60);
    const extra = [Math.abs(dMi) >= 0.1 * MI ? `${dMi > 0 ? '+' : '−'}${miles(Math.abs(dMi))} mi` : '', dMin ? `${dMin > 0 ? '+' : '−'}${Math.abs(dMin)} min` : ''].filter(Boolean).join(', ');
    return `Rerouted around ${what(res.first.block)}${extra ? ` (${extra} vs. the fastest route)` : ''}.`;
  }
  const fewer = res.rerouted ? ` Rerouting cleared ${had - left} of ${had}.` : '';
  if (!truckRouter) return `Your truck can't pass ${plural(left, 'spot')} on this route and the free router has no other way.${fewer} Add a HERE key in Settings so Clearway can route around them.`;
  return `Couldn't find a way around ${left === had ? 'them' : 'all of them'}: your truck still can't pass ${plural(left, 'spot')}.${fewer}${res.error ? ` (${res.error.message})` : ''} Don't drive this route as-is.`;
}

async function routeAround() {
  if (!orsKey && !hereKey) { setStatus('Add a HERE or OpenRouteService key in Settings to reroute automatically.', 'warn'); return; }
  const f = flagged(); if (!f.length) return;
  stopDrive();
  const btn = $('#avoidBtn'); btn.disabled = true;
  try { state.avoid.push(...f.map(h => [h.lat, h.lng])); await computeRoute(); }
  catch (err) { setStatus(err.message, 'err'); }
  finally { btn.disabled = false; }
}
const flagged = () => state.hazards.filter(h => h.level !== 'ok');

/* ---------- hours of service ---------- */
function departure() { const v = $('#hosStart').value; const d = v ? new Date(v) : new Date(); return isNaN(d) ? new Date() : d; }
function planTrip() {
  if (!state.route) return;
  state.tl = timeline(state.route, spec());
  state.hos = planHOS(state.tl, { start: departure(), used: hours });
}
async function findTruckStops() {
  const R = state.route, H = state.hos;
  state.hosStops = H.stops.map(() => null);
  renderPlan();
  if (!H.stops.length) return;
  const got = await findStops(R, H.stops, { offline: offlineStops });
  if (state.route !== R) return;                                    // a newer plan replaced this one
  state.hosStops = got;
  renderPlan();
}

/* ---------- rendering ---------- */
function drawRoute() {
  const R = state.route;
  layers.route.clearLayers(); layers.haz.clearLayers(); layers.plan.clearLayers(); layers.notes.clearLayers(); layers.fuel.clearLayers(); layers.wx.clearLayers();
  L.polyline(R.coords, { color: '#000', weight: 9, opacity: 0.5 }).addTo(layers.route);
  L.polyline(R.coords, { color: R.engine === 'osrm' ? '#f5a524' : '#12916a', weight: 6 }).addTo(layers.route);
  state.slow = slowSections(R);                                       // live traffic (HERE): slow stretches in orange, jams in red
  for (const sl of state.slow) L.polyline(stretch(R, sl.from, sl.to), { color: sl.level === 'jam' ? '#d63a3f' : '#f08c00', weight: 6, opacity: 0.95 })
    .bindTooltip(`${sl.level === 'jam' ? 'Heavy traffic' : 'Slow traffic'}: about ${sl.mph} mph for ${miles(sl.to - sl.from)} mi`).addTo(layers.route);
  state.stops.forEach((s, i) => {
    const last = i === state.stops.length - 1;
    L.marker([s.lat, s.lng], { icon: dotIcon(i === 0 ? '#12916a' : last ? '#e5484d' : '#2f81f7', i && !last ? String(i) : ''), title: s.label })
      .bindPopup(`${s.entrance ? '<b>Truck entrance</b><br>' : ''}${esc(s.label)}${s.note ? `<br><small>📝 ${esc(s.note)}</small>` : ''}`).addTo(layers.route);
  });
  if (!state.drive) map.fitBounds(L.latLngBounds(R.coords), { padding: [30, 30] });   // while driving, stay on the truck
}

/** Traffic lights and stop signs: small icons, shown when zoomed in to street level */
function drawControls() {
  layers.ctrl.clearLayers();
  if (!$('#showControls').checked) return;
  for (const c of state.controls || []) L.marker([c.lat, c.lng], { icon: L.divIcon({ className: 'clr', html: `<span class="ctl ${c.type}" aria-hidden="true">${controlIcon(c)}</span>`, iconAnchor: [9, 9] }), title: controlLabel(c), keyboard: false }).addTo(layers.ctrl);
}
const ctrlZoom = () => { const on = map.getZoom() >= 15; if (on !== map.hasLayer(layers.ctrl)) on ? layers.ctrl.addTo(map) : layers.ctrl.remove(); };
map.on('zoomend', ctrlZoom);

function hazPopup(h) {
  const v = VERDICT[h.type][h.level], m = hazMargin(h);
  return `<b>${esc(hazSign(h).txt)} · ${esc(h.kind)}</b><br>${esc(v)}${m ? ' (' + esc(m) + ')' : ''}<br>${esc(h.name || 'Unnamed road')} · mile ${esc(miles(h.along))}<br><small>${h.osm ? `${esc(h.src)}: ${esc(h.raw)} · <a href="${h.osm}" target="_blank" rel="noopener">view</a>` : `${esc(h.src || 'Source')}: ${esc(h.raw)}`}</small>`;
}

function render() {
  const R = state.route; if (!R) return;
  $('#results').hidden = false;
  $('#startFab').hidden = !!state.drive;
  renderSaved();
  $('#sumDist').textContent = miles(R.distance);
  $('#sumTime').textContent = hhmm(driveSeconds(state.tl));
  $('#sumEta').textContent = fmtTime(state.hos.arrival);
  const tr = delayText(R), slowN = (state.slow || []).length;
  $('#sumTraffic').hidden = false;
  $('#sumTraffic').className = 'traffic ' + (!tr ? 'none' : tr === 'Light traffic' ? 'light' : 'heavy');
  $('#sumTraffic').textContent = tr ? `${tr}${slowN ? ` · ${slowN} slow ${slowN === 1 ? 'stretch' : 'stretches'} (orange and red on the map)` : ''}`
    : R.engine === 'here' ? 'No live traffic data for this route' : 'Live traffic comes with HERE truck routing';
  $('#sumEtaNote').textContent = state.hos.stops.length ? `with ${plural(state.hos.stops.length, 'required stop')}` : 'no required breaks';
  const f = flagged(), severe = f.some(h => h.level === 'strike');
  $('#sumRisk').textContent = f.length;
  $('#sumRisk').style.color = severe ? 'var(--red)' : f.length ? 'var(--amber)' : 'var(--ok)';

  const note = $('#engineNote'), who = `${ftIn(spec().heightM)}, ${profile.weightLb.toLocaleString('en-US')} lb${profile.hazmat ? ', hazmat' : ''}`;
  const nAvoid = state.reroute?.avoidedSpots?.length || 0;                // problem spots, not the points used to steer around them
  const avoiding = nAvoid ? ` · avoiding ${plural(nAvoid, 'spot')}` : '';
  note.className = 'engine ' + (R.engine === 'osrm' ? 'car' : 'truck');
  note.textContent = (R.engine === 'here' ? `HERE truck routing for ${who}${avoiding}. HERE plans around the restrictions it knows; any it couldn't avoid are listed below.`
    : R.engine === 'ors' ? `OpenRouteService truck routing for ${who}${avoiding}. The map check below is a second opinion.`
    : state.serverFallback ? `Car routing: the Clearway truck-routing server isn't available right now (busy, or this month's free allowance is used up). This route may use parkways or truck-restricted roads; Clearway's own checks below still apply. Drive time is capped at ${profile.maxMph} mph.`
    : `Car routing (no API key): this route may use parkways or truck-restricted roads. Drive time is capped at ${profile.maxMph} mph. Add a key in Settings for truck-legal routing.`);
  $('#dataNote').textContent = state.notes.join(' ');
  const rr = state.reroute, rrText = rr ? rerouteText(rr, R.engine !== 'osrm', true) : '';
  const dt = state.detours.filter(d => !d.declined);
  const dtText = dt.length ? `Detouring around ${dt.length === 1 ? 'a road closure' : plural(dt.length, 'road closure')}: ${dt.map(d => d.text).join('; ')}. If ${dt.length === 1 ? 'it reopens' : 'one reopens'} while you drive, Clearway will offer the faster way.` : '';
  const shown = [rrText, dtText && !rrText.includes('road closure') ? dtText : rr?.cleared && dtText ? 'If it reopens while you drive, Clearway will offer the faster way.' : ''].filter(Boolean).join(' ');
  $('#rerouteNote').hidden = !shown;
  $('#rerouteNote').textContent = shown;
  $('#rerouteNote').className = 'engine ' + (rr?.cleared ? 'truck' : 'bad');
  $('#avoidBtn').hidden = !f.length;
  const withNotes = state.stops.filter(s => s.note || s.entrance);
  $('#stopNotes').hidden = !withNotes.length;
  $('#stopNotes').innerHTML = withNotes.map(s => `<p><b>${esc(s.label)}</b>${s.entrance ? ' · routed to your saved truck entrance' : ''}${s.note ? `<br>📝 ${esc(s.note)}` : ''}</p>`).join('');

  const show = $('#showOk').checked ? state.hazards : f;
  layers.haz.clearLayers();
  if (rr?.rerouted) L.polyline(rr.firstRoute.coords, { color: '#5b6573', weight: 4, opacity: 0.8, dashArray: '6 8', interactive: false }).addTo(layers.haz);
  for (const h of rr?.avoidedSpots || []) {                         // what the fastest route would have hit, now avoided
    const s = hazSign(h);
    L.marker([h.lat, h.lng], { icon: signIcon(s.txt, s.cls.replace(/s-\w+/, 's-avoided')), title: 'Avoided' })
      .bindPopup(`<b>Avoided:</b> ${esc(s.txt)} · ${esc(h.kind)}<br>${esc(h.name || 'Unnamed road')}<br><small>The fastest route goes through here. Your truck can't, so Clearway routed around it.</small>`).addTo(layers.haz);
  }
  for (const h of show) {
    const s = hazSign(h);
    L.marker([h.lat, h.lng], { icon: signIcon(s.txt, s.cls), zIndexOffset: h.level === 'strike' ? 1000 : 0 }).bindPopup(hazPopup(h)).addTo(layers.haz);
  }
  $('#hazList').innerHTML = show.length ? show.map(h => {
    const s = hazSign(h), m = hazMargin(h);
    return `<li class="lvl-${h.level}"><button type="button" data-i="${state.hazards.indexOf(h)}">
      <span class="sign ${s.cls}">${esc(s.txt)}</span>
      <span class="t"><b>${esc(VERDICT[h.type][h.level])}${m ? ` (${esc(m)})` : ''}</b>${esc(h.kind)}${h.name ? ' · ' + esc(h.name) : ''} · mile ${esc(miles(h.along))}</span>
    </button></li>`;
  }).join('') : `<li class="empty">${state.hazards.length ? `Your truck is within all ${state.hazards.length} mapped limits.` : state.liveFailed ? 'The live map check didn\'t finish, so this list may be incomplete.' : 'No mapped limits on this route.'}</li>`;

  renderNotes();
  renderFuel();
  const fed = state.fed;
  for (const r of fed) L.marker([r.lat, r.lng], { icon: signIcon(fedLabel(r), fedSignCls(r)) }).bindPopup(fedPopup(r)).addTo(layers.haz);
  $('#fedCard').hidden = false;
  $('#fedList').innerHTML = fedData.index === null
    ? '<li class="empty">Federal bridge data isn\'t installed yet. Run <code>python3 tools/build_clearances.py --download</code> (see README).</li>'
    : fed.length ? fed.map((r, i) => `
    <li class="lvl-${SEVERE.has(r.concern) ? 'strike' : 'tight'}"><button type="button" data-f="${i}">
      <span class="sign ${fedSignCls(r)}">${esc(fedLabel(r))}</span>
      <span class="t"><b>${CONCERN[r.concern]}</b>${esc(FED_KIND[r.k])}${r.over && fedCategory(r.k) !== 'height' ? ' · ' + esc(r.over) : r.under ? ' · ' + esc(r.under) : ''} · mile ${esc(miles(r.along))}</span>
    </button></li>`).join('') : '<li class="empty">No federal records of concern near this route.</li>';

  $('#weighCard').hidden = !state.weigh.length;
  $('#weighList').innerHTML = state.weigh.map((w, i) => `<li><button type="button" data-w="${i}"><span class="poi weigh" aria-hidden="true">W</span><span class="t"><b>${esc(w.name)}</b>mile ${esc(miles(w.along))}</span></button></li>`).join('');
  for (const w of state.weigh) L.marker([w.lat, w.lng], { icon: weighIcon, title: w.name }).bindPopup(`<b>${esc(w.name)}</b><br>Weigh station · mile ${esc(miles(w.along))}<br><small>Open or closed status isn't known. Watch the signs.</small>`).addTo(layers.haz);

  $('#steps').innerHTML = R.steps.map((s, i) => `<li data-i="${i}">${esc(s.text)}<span>${s.dist ? miles(s.dist) + ' mi' : ''}</span></li>`).join('');
  renderPlan();
}

function renderPlan() {
  const H = state.hos; if (!H) return;
  layers.plan.clearLayers();
  $('#planSummary').textContent = H.stops.length
    ? `${hhmm(driveSeconds(state.tl))} of driving plus ${plural(H.stops.filter(s => s.type === 'break').length, 'break')}${H.stops.some(s => s.type !== 'break') ? ` and ${plural(H.stops.filter(s => s.type !== 'break').length, 'overnight rest')}` : ''}. Arrive ${fmtTime(H.arrival)}.`
    : `No required breaks: ${hhmm(driveSeconds(state.tl))} of driving fits in your hours. Arrive ${fmtTime(H.arrival)}.`;
  $('#planList').innerHTML = H.stops.map((st, i) => {
    const picks = state.hosStops[i];
    const where = picks == null ? '<span class="muted">Finding truck stops…</span>'
      : picks.error ? '<span class="muted">Couldn\'t reach the map server to look for truck stops. Build offline data for this trip\'s states (see README), or try again later.</span>'
      : picks.length ? picks.map((p, j) => `<button type="button" class="pick" data-s="${i}" data-p="${j}"><b>${esc(p.tags.name || p.kind)}</b> ${esc(p.kind)} · mile ${esc(miles(p.along))}${p.off > 400 ? ` · ${(p.off / MI).toFixed(1)} mi off route` : ''}</button>`).join('')
      : '<span class="muted">No truck stops found in the 60 miles before this point. Plan this one by hand.</span>';
    return `<li><div class="plan-head"><b>${STOP_LABEL[st.type]}</b> by mile ${esc(miles(st.along))} · ${esc(fmtTime(st.at))}</div>${where}</li>`;
  }).join('') || '<li class="empty">Nothing to schedule.</li>';
  H.stops.forEach((st, i) => {
    const p = pointAt(state.route, st.along);
    L.marker(p, { icon: dotIcon('#7c5cff', st.type === 'break' ? '½' : 'Z'), title: STOP_LABEL[st.type] }).bindPopup(`${esc(STOP_LABEL[st.type])} due by mile ${esc(miles(st.along))}<br>${esc(fmtTime(st.at))}`).addTo(layers.plan);
    for (const pk of Array.isArray(state.hosStops[i]) ? state.hosStops[i] : []) L.marker([pk.lat, pk.lng], { icon: poiIcon, title: pk.tags.name || pk.kind }).bindPopup(`<b>${esc(pk.tags.name || pk.kind)}</b><br>${esc(pk.kind)} · mile ${esc(miles(pk.along))}`).addTo(layers.plan);
  });
}

/* ---------- export ---------- */
function exportGPX() {
  const R = state.route; if (!R) return;
  const x = s => esc(String(s)).replace(/&#39;/g, '&apos;');
  const wpt = (lat, lng, name, desc) => `<wpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}"><name>${x(name)}</name>${desc ? `<desc>${x(desc)}</desc>` : ''}</wpt>`;
  const w = [
    ...state.stops.map((s, i) => wpt(s.lat, s.lng, i === 0 ? 'Start' : i === state.stops.length - 1 ? 'Destination' : `Stop ${i}`, s.label)),
    ...flagged().map(h => wpt(h.lat, h.lng, `${hazSign(h).txt} ${h.kind}`, `${VERDICT[h.type][h.level]} · mile ${miles(h.along)}`)),
    ...state.fed.map(r => wpt(r.lat, r.lng, `${fedLabel(r)} ${FED_KIND[r.k]}`, CONCERN[r.concern])),
    ...state.hosStops.filter(Array.isArray).flat().map(p => wpt(p.lat, p.lng, p.tags.name || p.kind, p.kind))
  ];
  const trk = simplify(R.coords, 5).map(([a, b]) => `<trkpt lat="${a.toFixed(6)}" lon="${b.toFixed(6)}"/>`).join('');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Clearway Truck GPS" xmlns="http://www.topografix.com/GPX/1/1">\n${w.join('\n')}\n<trk><name>${x(state.stops[0].label)} to ${x(state.stops.at(-1).label)}</name><trkseg>${trk}</trkseg></trk>\n</gpx>\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([gpx], { type: 'application/gpx+xml' }));
  a.download = 'clearway-route.gpx';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  setStatus('Saved clearway-route.gpx.');
}
function tripSummary() {
  const R = state.route, H = state.hos, sp = spec();
  const lines = [
    `Clearway Truck GPS trip: ${state.stops.map(s => s.label).join(' → ')}`,
    `Truck: ${ftIn(sp.heightM)}, ${profile.weightLb.toLocaleString('en-US')} lb${profile.hazmat ? ', hazmat' : ''}`,
    `${miles(R.distance)} mi · ${hhmm(driveSeconds(state.tl))} driving · leave ${fmtTime(departure())} · arrive ${fmtTime(H.arrival)}`,
    `Routing: ${R.engine === 'here' ? 'HERE truck' : R.engine === 'ors' ? 'OpenRouteService truck' : 'car routing (not truck-checked)'}`,
    '', flagged().length ? 'Warnings:' : 'No mapped restrictions on the route.',
    ...flagged().map(h => `  mile ${miles(h.along)}: ${hazSign(h).txt} ${h.kind}${h.name ? ' (' + h.name + ')' : ''}: ${VERDICT[h.type][h.level]}`),
    ...(state.fed.length ? ['', 'Federal records to check:', ...state.fed.map(r => `  mile ${miles(r.along)}: ${fedLabel(r)} ${FED_KIND[r.k]}: ${CONCERN[r.concern]}`)] : []),
    ...(H.stops.length ? ['', 'Hours-of-service plan:', ...H.stops.map((st, i) => `  ${STOP_LABEL[st.type]} by mile ${miles(st.along)} (${fmtTime(st.at)})${Array.isArray(state.hosStops[i]) && state.hosStops[i][0] ? ': ' + (state.hosStops[i][0].tags.name || state.hosStops[i][0].kind) + ', mile ' + miles(state.hosStops[i][0].along) : ''}`)] : []),
    '', 'Map data can be wrong. Posted signs always win.'
  ];
  return lines.join('\n');
}
async function copyLink() {
  const url = `${location.origin}${location.pathname}?trip=${encodeURIComponent(encodeTrip(state.stops))}`;
  try { await navigator.clipboard.writeText(url); setStatus('Trip link copied. Whoever opens it gets the same stops, with their own truck profile.'); }
  catch { setStatus('Copying was blocked by the browser.', 'err'); }
}
async function copySummary() {
  try { await navigator.clipboard.writeText(tripSummary()); setStatus('Trip summary copied.'); }
  catch { setStatus('Copying was blocked by the browser.', 'err'); }
}

/* ---------- drive mode (simulation or real GPS) ---------- */
/* ---------- fuel plan ---------- */
const fuel = { ...FUEL_DEFAULTS, ...store.get('cw.fuel', {}) };
function renderFuel() {
  const R = state.route; if (!R || !state.tl) return;
  const P = fuelPlan(R.distance, fuel), start = departure();
  layers.fuel.clearLayers();
  const money = n => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  $('#fuelSummary').textContent = `About ${Math.round(P.gallons).toLocaleString('en-US')} gallons of diesel${fuel.dieselPrice ? `, about ${money(P.cost)} at $${(+fuel.dieselPrice).toFixed(2)}/gal` : ''}. `
    + (P.stops.length ? `${plural(P.stops.length, 'fill-up')} needed (${Math.round(P.rangeMi)} miles per tank down to your ${fuel.reservePct}% reserve).` : `No fill-up needed: you'll arrive with fuel above your ${fuel.reservePct}% reserve.`);
  $('#fuelList').innerHTML = P.stops.map((s, i) => `<li><div class="plan-head"><b>${s.along < 1 ? 'Fuel before you leave' : `Fuel by mile ${esc(miles(s.along))}`}</b>${s.along < 1 ? '' : ` · ${esc(fmtTime(clockAt(state.tl, state.hos, start, s.along)))}`}</div>
    <button type="button" class="pick" data-fuel="${i}"><b>Find diesel before here</b></button></li>`).join('');
  P.stops.forEach(s => { if (s.along > 1) L.marker(pointAt(R, s.along), { icon: dotIcon('#c2410c', '⛽'), title: 'Fuel by here' }).bindPopup(`Fuel by mile ${esc(miles(s.along))}`).addTo(layers.fuel); });
  state.fuelPlan = P;
}
$('#fuelList').addEventListener('click', e => {
  const b = e.target.closest('button[data-fuel]'); if (!b) return;
  const s = state.fuelPlan.stops[+b.dataset.fuel];
  findAlong('diesel', fuelWindow(s.along, state.drive?.lastAlong || 0));
  $('#findCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
for (const k of Object.keys(FUEL_DEFAULTS)) {
  const el = $('#f-' + k); el.value = fuel[k];
  el.addEventListener('input', () => { const v = parseFloat(el.value); if (!Number.isFinite(v)) return; fuel[k] = v; store.set('cw.fuel', fuel); renderFuel(); });
}

/* ---------- weather along the route ---------- */
const mileAt = a => a < 0.5 * MI ? 'at the start' : `around mile ${Math.round(a / MI)}`;
const WX_ICON = { wind: '💨', snow: '❄', ice: '🧊', rain: '🌧', storm: '⛈', fog: '🌫' };
async function checkWeather() {
  const R = state.route, card = $('#wxCard');
  layers.wx.clearLayers();
  if (!$('#wxCheck').checked || !R) { card.hidden = true; state.wx = null; return; }
  card.hidden = false;
  $('#wxList').replaceChildren();
  $('#wxStatus').textContent = 'Checking the forecast along the route…';
  const start = departure(), tl = state.tl, hos = state.hos;
  const wx = await weatherAlong(R, a => clockAt(tl, hos, start, a));
  if (state.route !== R) return;                                     // a newer plan replaced this one
  state.wx = wx;
  renderWeather();
}
function renderWeather() {
  const wx = state.wx; if (!wx) return;
  const when = d => d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const rows = [
    ...wx.alerts.map(a => ({ icon: '⚠', level: a.severity === 'Extreme' || a.severity === 'Severe' || /warning/i.test(a.event) ? 'strike' : 'tight', title: a.event, sub: `${a.area ? a.area.split(';')[0] + ' · ' : ''}${mileAt(a.along)}, ${when(a.at)}`, lat: a.lat, lng: a.lng, along: a.along })),
    ...wx.items.map(it => ({ icon: WX_ICON[it.kind] || '•', level: it.level === 'warn' ? 'strike' : 'tight', title: it.text,
      sub: `${it.to - it.from > MI ? `miles ${Math.round(it.from / MI)}–${Math.round(it.to / MI)}` : mileAt(it.from)}, ${when(it.at)}${+it.untilAt !== +it.at ? '–' + it.untilAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`, lat: it.lat, lng: it.lng, along: it.from }))
  ].sort((a, b) => a.along - b.along);
  const bad = rows.filter(r => r.level === 'strike').length;
  $('#wxStatus').textContent = wx.errors.length && !wx.covered ? `Couldn't get the forecast (${wx.errors[0]}). Check the weather before you leave.`
    : rows.length ? `${plural(rows.length, 'weather concern')} where you'll be driving${bad ? `, ${bad} serious` : ''}.`
    : `No strong wind, snow, ice, storms or fog expected along the route at the times you'll be there${wx.covered < wx.points.length ? ' (the last part is past the 7-day forecast)' : ''}.`;
  $('#wxStatus').className = rows.length ? (bad ? 'status err' : 'status warn') : 'muted';
  $('#wxList').innerHTML = rows.map((r, i) => `<li class="lvl-${r.level}"><button type="button" data-w="${i}"><span class="note-ico n-wx" aria-hidden="true">${r.icon}</span><span class="t"><b>${esc(r.title)}</b>${esc(r.sub)}</span></button></li>`).join('');
  state.wxRows = rows;
  for (const r of rows) L.marker([r.lat, r.lng], { icon: L.divIcon({ className: 'clr', html: `<span class="note-ico n-wx" aria-hidden="true">${r.icon}</span>`, iconAnchor: [12, 12] }), title: r.title })
    .bindPopup(`<b>${esc(r.title)}</b><br>${esc(r.sub)}`).addTo(layers.wx);
}
$('#wxList').addEventListener('click', e => { const b = e.target.closest('button[data-w]'); if (!b) return; const r = state.wxRows[+b.dataset.w]; focusMap(r.lat, r.lng, `<b>${esc(r.title)}</b><br>${esc(r.sub)}`); });

/** Grades, curves and crossings: a short list (on the map too) that doesn't count as warnings */
function renderNotes() {
  const N = state.roadNotes || [], on = $('#roadNotes').checked;
  layers.notes.clearLayers();
  $('#notesCard').hidden = !on || !N.length;
  if (!on || !N.length) return;
  const count = t => N.filter(n => n.type === t).length, parts = [];
  if (count('grade')) parts.push(plural(count('grade'), 'steep grade'));
  if (count('curve')) parts.push(plural(count('curve'), 'sharp curve'));
  if (count('rail')) parts.push(plural(count('rail'), 'railroad crossing'));
  $('#notesSum').textContent = parts.join(' · ');
  $('#notesList').innerHTML = N.map((n, i) => {
    const t = noteText(n, { hazmat: profile.hazmat });
    return `<li><button type="button" data-n="${i}"><span class="note-ico n-${n.type}" aria-hidden="true">${t.icon}</span>
      <span class="t"><b>${esc(t.what)}</b>${n.name ? esc(n.name) + ' · ' : ''}mile ${esc(miles(n.along))}</span></button></li>`;
  }).join('');
  for (const n of N) {
    const t = noteText(n, { hazmat: profile.hazmat });
    L.marker([n.lat, n.lng], { icon: L.divIcon({ className: 'clr', html: `<span class="note-ico n-${n.type}" aria-hidden="true">${t.icon}</span>`, iconAnchor: [12, 12] }), title: t.what })
      .bindPopup(`<b>${esc(t.what)}</b><br>${esc(t.tip)}${n.name ? '<br>' + esc(n.name) : ''}`).addTo(layers.notes);
  }
}
$('#notesList').addEventListener('click', e => {
  const b = e.target.closest('button[data-n]'); if (!b) return;
  const n = state.roadNotes[+b.dataset.n], t = noteText(n, { hazmat: profile.hazmat });
  focusMap(n.lat, n.lng, `<b>${esc(t.what)}</b><br>${esc(t.tip)}`);
});
/** The next grade, curve or railroad crossing close enough to mention (grades from 1½ mi, the rest from ½ mi) */
function roadNoteAhead(along, speedMps) {
  if (!$('#roadNotes').checked) return null;
  const fast = (speedMps ?? 0) >= 20;
  for (const n of state.roadNotes || []) {
    const d = n.along - along;
    if (d < -10) continue;
    const show = n.type === 'grade' ? 1.5 * MI : 0.5 * MI;
    if (d > show) return null;                                       // notes are in route order: nothing closer
    const at = n.type === 'grade' ? MI : fast ? 0.3 * MI : 0.12 * MI;
    const words = n.type === 'grade' ? 'one mile' : fast ? 'a quarter mile' : '500 feet';
    return { n, t: noteText(n, { hazmat: profile.hazmat }), at, words };
  }
  return null;
}
/** A stop with the driver's own notes coming up within 2 miles */
function noteAhead(along) {
  const R = state.route;
  return state.stops.slice(1).find(s => s.note && (() => { const a = snap(R, [s.lat, s.lng]).along; return a >= along - 50 && a - along <= 2 * MI; })()) || null;
}
/** Say the next turn at the right moments (2 mi, ½ mi and just before on fast roads; ¼ mi and just before on slow ones) */
function speakTurn(step, along, speedMps) {
  const D = state.drive;
  if (!step || !$('#speakTurns').checked) return;
  const idx = state.route.steps.indexOf(step), st = turnStage(step.along - along, speedMps);
  if (!st || D.spoken.has(`t${idx}${st.key}`)) return;
  D.spoken.add(`t${idx}${st.key}`);
  const t = spokenText(step.text).replace(/\.\s*$/, ''), lanes = !st.last && step.lanes ? '. ' + laneWords(step.lanes) : '';
  say((st.lead ? `${st.lead} ${t.charAt(0).toLowerCase()}${t.slice(1)}` : t) + lanes, 1);
}
/** Speak. Warnings (priority 2) cut off a turn prompt (priority 1); a turn prompt waits for a warning to finish. */
let speaking = null;
function say(text, prio = 2) {
  try {
    if (speaking && speechSynthesis.speaking && speaking.prio < prio) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.prio = prio; u.onend = u.onerror = () => { if (speaking === u) speaking = null; };
    speaking = u;
    speechSynthesis.speak(u);
  } catch {}
}
function banner(html, cls = '') {
  const b = $('#banner');
  if (b._html === html && b.className === cls) return;               // same text as a second ago: don't repaint
  b._html = html; b.innerHTML = html; b.className = cls; b.hidden = !html;
}

/** Everything the driver should hear about, in route order. Built once per change, not on every GPS update. */
let alertCache = null;
function alertItems() {
  const key = [state.hazards, state.hazards.length, state.fed, state.fed.length, JSON.stringify(spec()), $('#showOk').checked].join('|');
  if (alertCache && alertCache.h === state.hazards && alertCache.f === state.fed && alertCache.key === key) return alertCache.list;
  const list = buildAlertItems();
  alertCache = { h: state.hazards, f: state.fed, key, list };
  return list;
}
function buildAlertItems() {
  const sp = spec(), you = `Your truck is ${ftIn(sp.heightM, true)}.`;
  const osm = flagged().map(h => {
    const what = h.type === 'height' ? `${ftIn(h.limit)} clearance` : h.type === 'ban' || h.type === 'restrict' ? h.kind : `${tons(h.limit)} ${h.type === 'axle' ? 'axle' : 'weight'} limit`;
    const speak = w => h.type === 'height' ? `Warning. Low clearance in ${w}. ${ftIn(h.limit, true)}. ${you}`
      : h.type === 'ban' ? `Warning. ${h.raw === 'no' ? 'Trucks prohibited' : 'Local deliveries only'} in ${w}.`
      : h.type === 'restrict' ? `Warning. Truck restriction in ${w}.`
      : `Warning. ${tons(h.limit, true)} ${h.type === 'axle' ? 'axle' : 'weight'} limit in ${w}. You are ${lbs(h.type === 'axle' ? sp.axleKg : sp.grossKg).replace(' lb', ' pounds')}.`;
    return { id: h.id, along: h.along, what, why: VERDICT[h.type][h.level], sure: true, name: h.name || h.kind, speak };
  });
  const fed = state.fed.map(r => {
    const c = r.concern;
    const what = r.k === 'K' ? 'Closed bridge' : r.k === 'P' ? (r.wt != null ? `${tons(r.wt * 1000)} weight limit` : 'Weight-posted bridge')
      : c === 'narrow' ? `${ftIn(r.h)} wide opening` : r.v != null ? `${ftIn(r.v)} clearance` : 'Rail bridge, height unknown';
    const speak = w => r.k === 'K' ? `Caution. Possible closed bridge in ${w}.`
      : r.k === 'P' ? `Caution. Possible weight-posted bridge in ${w}. Check the sign.`
      : c === 'narrow' ? `Caution. Narrow opening in ${w}.`
      : c === 'unknown' ? `Caution. Railroad bridge in ${w}. Clearance unknown. Check the sign.`
      : `Caution. Possible low clearance in ${w}. ${ftIn(r.v, true)}. ${you}`;
    return { id: r.id + r.k, along: r.along, what, why: CONCERN[c], sure: false, name: r.k === 'P' || r.k === 'K' ? r.over || FED_KIND[r.k] : r.under || r.over || FED_KIND[r.k], speak };
  });
  return [...osm, ...fed].sort((a, b) => a.along - b.along);
}

function showMe(p) {
  const D = state.drive;
  if (D?.saver) return;                                               // battery saver: the map isn't drawn at all
  if (state.me && layers.me.hasLayer(state.me)) state.me.setLatLng(p);
  else { layers.me.clearLayers(); state.me = L.marker(p, { icon: L.divIcon({ className: 'clr', html: '<span class="me"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l8 19-8-5-8 5z"/></svg></span>', iconAnchor: [17, 17] }), interactive: false, zIndexOffset: 1000 }).addTo(layers.me); }
  const hdg = D?.hdg ?? null, el = state.me.getElement()?.firstChild;
  if (el) { el.style.transform = hdg == null ? '' : `rotate(${Math.round(hdg)}deg)`; el.classList.toggle('dir', hdg != null); }
  if (!D?.follow) return;                                             // freehand: the map stays where the driver put it
  // follow: zoom by speed and how close the next turn is; keep the truck low on screen with the road ahead in view
  const up = headingUp() && hdg != null;
  if (up) rotateTo(hdg); else unrotate();
  const z = D.manualZoom ?? steadyZoom(D.zoomGate ??= {}, followZoom(D.speed, D.toTurn), Date.now(), { now: D.toTurn < 250 });
  const vis = { x: $('#mapwrap').clientWidth, y: $('#mapwrap').clientHeight };
  let c;
  if (up) {                                                           // truck low in the open space between the turn card and the bottom bar
    const wrap = $('#mapwrap').getBoundingClientRect(), bn = $('#banner'), bar = $('#driveBar');
    const top = bn.hidden ? 0 : bn.getBoundingClientRect().bottom - wrap.top, bottom = bar.hidden ? vis.y : bar.getBoundingClientRect().top - wrap.top;
    const truckY = top + 0.78 * Math.max(0, bottom - top), shift = Math.max(0, truckY - vis.y / 2);
    c = aheadCenter(map.project(p, z), hdg, { x: 1, y: 1 }, shift);
  } else c = aheadCenter(map.project(p, z), hdg, vis, 0.22);
  const center = map.unproject(L.point(c.x, c.y), z);
  if (z === map.getZoom()) {                                          // skip the repaint when the view moved less than 3 pixels
    const a = map.latLngToContainerPoint(center), m = map.getSize().divideBy(2);
    if (Math.abs(a.x - m.x) < 3 && Math.abs(a.y - m.y) < 3) return;
  }
  D.autoMove = true;
  map.setView(center, z, { animate: false });
  D.autoMove = false;
}
/* ---------- freehand: the driver can move the map; ◎ Recenter goes back to following the truck ---------- */
/** The driver moved the map (or looked at something on it): stop following until they tap Recenter */
function unfollow() {
  const D = state.drive; if (!D || D.autoMove || !D.follow) return;
  D.follow = false;
  $('#recenterBtn').hidden = false;
  document.body.classList.add('freehand');                            // finish any turn now, so the drag goes the right way
}
function recenter() {
  const D = state.drive; if (!D) return;
  D.follow = true; D.manualZoom = null;
  $('#recenterBtn').hidden = true;
  document.body.classList.remove('freehand');
  if (D.lastP) showMe(D.lastP);
}

/* ---------- heading-up: the map turns so the road ahead points up ----------
   The map element is made a square as big as the screen's diagonal, centered behind the screen, and turned with CSS.
   Overlays (turn card, speed, buttons) sit outside it and stay put; markers are turned back so their labels stay
   upright; the truck arrow turns with the map, so it always points up. Leaflet itself keeps working north up. */
const rot = { on: false, b: 0 };
const headingUp = () => $('#mapTurn').value === 'heading';
function sizeRotated() {
  const w = $('#mapwrap').clientWidth, h = $('#mapwrap').clientHeight, d = coverSize(w, h), el = $('#map');
  Object.assign(el.style, { inset: 'auto', width: d + 'px', height: d + 'px', left: Math.round((w - d) / 2) + 'px', top: Math.round((h - d) / 2) + 'px' });
  map.invalidateSize({ animate: false, pan: false });
}
function rotateTo(hdg) {
  if (!rot.on) {
    rot.on = true; rot.b = hdg;
    document.body.classList.add('rotated');
    map.dragging.disable(); map.touchZoom.disable();
    $('#rotAttr').innerHTML = map.attributionControl.getContainer().innerHTML;   // the map's credits, kept on screen
    sizeRotated();
  } else rot.b = nextBearing(rot.b, hdg);
  $('#map').style.transform = `rotate(${-rot.b}deg)`;
  document.documentElement.style.setProperty('--bearing', `${rot.b}deg`);
  $('#compassBtn .needle').style.transform = `rotate(${-rot.b}deg)`;
}
function unrotate() {
  if (!rot.on) return;
  rot.on = false; rot.b = 0;
  document.body.classList.remove('rotated');
  map.dragging.enable(); map.touchZoom.enable();
  const el = $('#map');
  for (const k of ['inset', 'width', 'height', 'left', 'top', 'transform']) el.style[k] = '';
  document.documentElement.style.removeProperty('--bearing');
  $('#compassBtn .needle').style.transform = '';
  map.invalidateSize({ animate: false, pan: false });
}
window.addEventListener('resize', () => { if (rot.on) sizeRotated(); });
// any touch or click on the turned map means "I want to look around": go north up first, so dragging works normally
$('#map').addEventListener('pointerdown', () => { if (rot.on) unfollow(); }, true);
$('#mapTurn').value = store.get('cw.mapTurn', 'heading');
$('#mapTurn').addEventListener('change', e => { store.set('cw.mapTurn', e.target.value); syncCompass(); const D = state.drive; if (D?.lastP) showMe(D.lastP); });
const syncCompass = () => { const b = $('#compassBtn'); b.setAttribute('aria-pressed', String(headingUp())); b.title = b.ariaLabel = headingUp() ? 'Map turns with you. Tap for north up' : 'North up. Tap to turn the map with you'; };
$('#compassBtn').addEventListener('click', () => {
  $('#mapTurn').value = headingUp() ? 'north' : 'heading';
  $('#mapTurn').dispatchEvent(new Event('change'));
  const D = state.drive; if (D && !D.follow) recenter();
  if (!headingUp()) unrotate();
});
syncCompass();
map.on('dragstart', () => unfollow());                                // north up: Leaflet's own dragging
$('#map').addEventListener('wheel', () => unfollow(), { passive: true });
$('#recenterBtn').addEventListener('click', recenter);

/* On the turned map Leaflet's dragging would go the wrong way, so fingers are handled here: one finger pans
   (turned back into map directions), two fingers zoom. Taps still reach markers. */
const gest = { pts: new Map(), moved: false };
$('#map').addEventListener('pointerdown', e => {
  if (!state.drive) return;
  gest.pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
  gest.moved = false;
  if (gest.pts.size === 2) { const [a, b] = [...gest.pts.values()]; gest.d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1; gest.z0 = map.getZoom(); }
}, true);
window.addEventListener('pointermove', e => {
  const g = gest.pts.get(e.pointerId); if (!g || !state.drive) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  g.x = e.clientX; g.y = e.clientY;
  if (!gest.moved && Math.hypot(g.x - g.x0, g.y - g.y0) < 6 && gest.pts.size < 2) return;   // still a tap
  if (!gest.moved) { gest.moved = true; unfollow(); }
  if (!rot.on) return;                                                // north up: Leaflet pans and zooms by itself
  if (gest.pts.size === 1) {
    const m = screenToMap(dx, dy, rot.b);
    map.panBy([-m.x, -m.y], { animate: false });
  } else if (gest.pts.size === 2 && gest.d0) {
    const [a, b] = [...gest.pts.values()], z = Math.round(gest.z0 + Math.log2(Math.hypot(a.x - b.x, a.y - b.y) / gest.d0));
    if (z !== map.getZoom()) map.setZoom(z, { animate: false });
  }
});
for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, e => {
  if (!gest.pts.delete(e.pointerId)) return;
  if (gest.pts.size < 2) gest.d0 = null;
});

/** Distance for the turn card: feet when close, miles otherwise */
const distText = d => d < 0.1 * MI ? `${Math.max(10, Math.round(d / FT / 10) * 10)} ft` : `${miles(d)} mi`;

function tick(along, p, where = 'on', speedMps = null) {
  const D = state.drive, R = state.route;
  const limit = speedAt(R, along);
  const step = R.steps.find(s => s.along > along + 5);
  D.speed = speedMps ?? limit; D.toTurn = step ? step.along - along : Infinity;
  D.hdg = (speedMps == null || speedMps > 2) && D.heading != null && where !== 'on' ? D.heading : routeHeading(R, along) ?? D.heading ?? null;
  showMe(p);
  showSpeed(limit, speedMps);

  const toStep = step ? `${esc(step.text)} in ${distText(step.along - along)}` : 'Arriving';
  const arrow = arrowSvg(step ? step.man : 'arrive');
  const fastRoad = (speedMps ?? limit ?? 0) >= 20;
  const showLanes = step?.lanes && step.along - along < (fastRoad ? 3300 : 500);
  const after = step && R.steps[R.steps.indexOf(step) + 1];         // the turn right after this one, if it comes quickly
  const thenTurn = after && after.man !== 'arrive' && after.along - step.along < (fastRoad ? 800 : 300) && step.along - along < (fastRoad ? 3300 : 500)
    ? `<span class="then">Then ${arrowSvg(after.man, 18)}</span>` : '';
  const ctl = $('#showControls').checked ? controlAhead(state.controls, along, fastRoad ? 600 : 300) : null;
  const slow = slowAhead(state.slow, along);
  const lanes = showLanes ? laneSvg(step.lanes, step.man) : '';          // the lane strip goes under whatever the card shows
  const carMsg = { R, along, pos: p, heading: D.heading ?? null, destination: state.stops.at(-1)?.label || '', speedLimitMph: mphSign(limit), speedMph: speedMps == null ? null : speedMps / (MI / 3600) };
  const nextStop = state.hos?.stops.find(s => s.along > along);
  const hosLine = nextStop ? ` · ${STOP_LABEL[nextStop.type]} due in ${hhmm(Math.max(0, nextStop.driven - secsAt(state.tl, along)))}` : '';
  const next = alertItems().find(a => a.along > along - 10);
  const scale = state.weigh.find(w => w.along > along - 10 && w.along - along < 2 * MI);
  const rn = roadNoteAhead(along, speedMps ?? limit);

  if (where === 'maybe' && !navigator.onLine && D.noService) { banner(NO_SERVICE_OFF, 'alert'); return; }   // keep saying why there's no new route
  if (where === 'maybe') { banner(`Leaving the route? <small>Checking your position… next: ${toStep}</small>`, 'warn'); return; }
  D.noService = false;
  let carWarn = null;
  if (next && next.along - along < 2 * MI) {
    const d = next.along - along;
    banner(`⚠ ${esc(next.what)} in ${d < 300 ? Math.round(d / FT) + ' ft' : miles(d) + ' mi'}${next.sure ? '' : ' (federal record, unconfirmed)'} <small>${esc(next.why)} · ${esc(next.name)} · next: ${toStep}</small>${lanes}`, 'alert');
    carWarn = { id: next.id, text: `${next.what} in ${d < 300 ? Math.round(d / FT) + ' ft' : miles(d) + ' mi'}`, detail: `${next.why} · ${next.name}`, distanceM: d, kind: next.sure ? 'warning' : 'caution' };
    for (const [th, words] of ALERT_AT) {
      const key = next.id + th;
      if (d <= th && !D.spoken.has(key)) { D.spoken.add(key); say(next.speak(words)); carAlert(carWarn); }
    }
  } else if (rn) {
    const d = rn.n.along - along, t = rn.t;
    banner(`<span class="turn"><span class="note-ico" aria-hidden="true">${t.icon}</span><span>${esc(t.what)} in ${d < 300 ? Math.round(d / FT) + ' ft' : miles(d) + ' mi'}<small>${esc(t.tip)} · next: ${toStep}</small></span></span>${lanes}`, 'warn');
    carWarn = { id: rn.n.id, text: `${t.what} in ${miles(d)} mi`, detail: t.tip, distanceM: d, kind: 'caution' };
    if (d <= rn.at && !D.spoken.has(rn.n.id)) { D.spoken.add(rn.n.id); say(t.speak(rn.words)); carAlert(carWarn); }
  } else if (scale) {
    const d = scale.along - along;
    banner(`Weigh station in ${d < 300 ? Math.round(d / FT) + ' ft' : miles(d) + ' mi'} <small>${esc(scale.name)} · next: ${toStep}</small>${lanes}`);
    carWarn = { id: 'w' + scale.id, text: `Weigh station in ${miles(d)} mi`, detail: scale.name, distanceM: d, kind: 'weigh' };
    if (d <= MI && !D.spoken.has('w' + scale.id)) { D.spoken.add('w' + scale.id); say('Weigh station in one mile.'); carAlert(carWarn); }
  } else {
    const exitTag = step?.exit ? `<span class="exitsign">EXIT ${esc(step.exit)}</span>` : '';
    const near = noteAhead(along);
    const small = near ? `📝 ${near.label}: ${near.note}`
      : ctl && (!step || ctl.along <= step.along) ? `${controlIcon(ctl)} ${controlLabel(ctl)} in ${distText(ctl.along - along)}`
      : slow ? (slow.from <= along ? `${slow.level === 'jam' ? 'Heavy' : 'Slow'} traffic for the next ${miles(slow.to - along)} mi (about ${slow.mph} mph)` : `${slow.level === 'jam' ? 'Heavy' : 'Slow'} traffic in ${miles(slow.from - along)} mi, for ${miles(slow.to - slow.from)} mi`)
      : hosLine.replace(/^ · /, '');
    banner(`<span class="turn">${arrow}<span>${exitTag}${toStep}${thenTurn}${small ? `<small>${esc(small)}</small>` : ''}</span></span>${lanes}`);
  }
  speakTurn(step, along, speedMps ?? limit);                         // turns are spoken even while a warning is on screen
  if (ctl?.type === 'stop' && ctl.along - along < 160 && !D.spoken.has(ctl.id) && $('#roadNotes').checked) { D.spoken.add(ctl.id); say(ctl.allWay ? 'All-way stop ahead.' : 'Stop sign ahead.', 1); }
  if (slow && slow.from > along && slow.from - along < 3300 && !D.spoken.has('slow' + slow.from)) {
    D.spoken.add('slow' + slow.from); say(`${slow.level === 'jam' ? 'Heavy' : 'Slow'} traffic ahead in ${slow.from - along < 1200 ? 'less than a mile' : Math.round((slow.from - along) / MI) + (Math.round((slow.from - along) / MI) === 1 ? ' mile' : ' miles')}.`, 1);
  }
  const car = carPayload({ ...carMsg, alert: carWarn });
  sendToCar(car);
  $('#dbEta').textContent = new Date(car.etaMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#dbLeft').textContent = `${miles(car.remainingM)} mi · ${hhmm(car.remainingS)}${flagged().filter(h => h.along > along).length ? ` · ${plural(flagged().filter(h => h.along > along).length, 'warning')} left` : ''}`;
}

/** Posted limit (from HERE, for this vehicle) and the truck's speed, bottom-left of the map; warn when well over */
function showSpeed(limitMps, speedMps) {
  const D = state.drive, lim = mphSign(limitMps), box = $('#speedBox');
  box.hidden = lim == null && speedMps == null;
  $('#limitSign').hidden = lim == null;
  $('#limitVal').textContent = lim ?? '';
  $('#speedVal').textContent = speedMps == null ? '–' : Math.round(speedMps / (MI / 3600));
  const v = D?.speeding?.update({ mps: speedMps, limitMps }) || 'ok';
  box.classList.toggle('over', v !== 'ok');
  if (v === 'warn') say(`You are over the speed limit. The limit is ${lim} miles per hour.`);
}

/* ---------- battery saver: no map while driving, big directions on black ---------- */
function setSaver(on, { manual = false } = {}) {
  const D = state.drive;
  if (D) { D.saver = on; if (manual) D.saverManual = true; }
  document.body.classList.toggle('saver', !!(on && D));
  $('#dbSaver').setAttribute('aria-pressed', String(!!(on && D)));
  if (!on && D) { setTimeout(() => { map.invalidateSize(); if (D.lastP) showMe(D.lastP); }, 50); }
}
async function initSaver() {
  const pref = $('#saverPref').value;
  setSaver(pref === 'always');
  if (pref !== 'low' || !navigator.getBattery) return;
  try {
    const bat = await navigator.getBattery();
    const check = () => {
      const D = state.drive; if (!D || D.saverManual) return;
      const low = bat.level <= 0.2 && !bat.charging;
      if (low !== !!D.saver) { setSaver(low); if (low) setStatus('Battery is low: battery saver is on (map hidden, directions and warnings keep going). Tap 🔋 to show the map.', 'warn'); }
    };
    check();
    if (!state.batWatch) { state.batWatch = true; bat.addEventListener('levelchange', check); bat.addEventListener('chargingchange', check); }
  } catch { /* no battery info: the 🔋 button still works */ }
}
$('#dbSaver').addEventListener('click', () => setSaver(!state.drive?.saver, { manual: true }));
$('#saverPref').value = store.get('cw.saverPref', 'low');
$('#saverPref').addEventListener('change', e => { store.set('cw.saverPref', e.target.value); if (state.drive) { state.drive.saverManual = false; initSaver(); } });

/** Keep the phone screen on while navigating (where the browser allows it) */
async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && document.visibilityState === 'visible') state.wake = await navigator.wakeLock.request('screen');
    else if (!on && state.wake) { await state.wake.release(); state.wake = null; }
  } catch { state.wake = null; }
}
document.addEventListener('visibilitychange', () => { if (state.drive && document.visibilityState === 'visible') keepAwake(true); });

/** A route with a spot the truck can't pass needs a second, deliberate press to drive */
function okToDrive() {
  const n = state.hazards.filter(h => h.level === 'strike').length;
  if (!n || state.unsafeOk) return true;
  state.unsafeOk = true;
  setStatus(`This route still has ${plural(n, 'spot')} your truck can't pass. Pick another route, or press the drive button again to drive it anyway.`, 'err');
  say('Warning. This route has a spot your truck cannot pass.');
  return false;
}

function startSim() {
  if (!okToDrive()) return;
  layers.alts.clearLayers();
  if (!state.route) return;
  stopDrive();
  const R = state.route, speed = 55 * MI / 3600 * 15;              // 55 mph at 15× speed
  let along = 0;
  state.drive = { follow: true, spoken: new Set(), lastAlong: 0, timer: setInterval(() => {
    if (state.drive.rerouting || state.route !== R) return;
    along += speed * 0.25;
    if (along >= R.distance) { stopDrive(); banner('Arrived (simulation finished)'); return; }
    const p = pointAt(R, along); state.drive.lastAlong = along; state.drive.lastP = p;
    tick(along, p, 'on', 55 * MI / 3600);
  }, 250) };
  state.drive.closureTimer = setInterval(checkClosures, CLOSURE_POLL_MS);
  state.drive.speeding = speedMonitor();
  keepAwake(true);
  initSaver();
  say('Simulation started.');
  toggleDriveButtons(true);
}
function startGPS() {
  if (!okToDrive()) return;
  layers.alts.clearLayers();
  if (!state.route) return;
  if (!navigator.geolocation && !isNative()) { setStatus('This browser has no GPS access.', 'err'); return; }
  stopDrive();
  const D = state.drive = { follow: true, spoken: new Set(), off: offRouteMonitor(), speeding: speedMonitor(), lastAlong: 0, closureTimer: setInterval(checkClosures, CLOSURE_POLL_MS) };
  watchPosition(pos => {
    D.gpsHeading = pos.coords.heading != null && !isNaN(pos.coords.heading) && (pos.coords.speed ?? 1) > 0.5 ? pos.coords.heading : null;
    onFix([pos.coords.latitude, pos.coords.longitude], pos.coords.accuracy || 0, pos.coords.speed ?? null);
  }, err => gpsError(err))
    .then(stop => { if (state.drive === D) D.unwatch = stop; else stop(); })      // stopped before GPS started
    .catch(err => gpsError({ code: 2, message: err.message }));
  keepAwake(true);
  initSaver();
  say('Navigation started.');
  toggleDriveButtons(true);
}
/** GPS trouble while driving: a lost signal is normal (tunnels, garages) and the watch keeps trying; only a refusal ends it */
function gpsError(err) {
  if (err.code === 1) {                                               // PERMISSION_DENIED
    stopDrive();
    setStatus('GPS access was refused. Allow location for this site (it must be opened over https or on localhost).', 'err');
  } else if (state.drive && !state.drive.rerouting) {
    banner('GPS signal lost <small>Keep following the last directions. Clearway picks up again when the signal is back.</small>', 'warn');
  }
}

/** One GPS fix while driving: follow the route, or reroute from here once we're sure the driver left it */
function onFix(p, accuracy = 0, speedMps = null) {
  const D = state.drive; if (!D) return;
  if (D.rerouting) { showMe(p); return; }
  D.lastP = p;
  const pk = parkedHere();                                            // drove off from where you were parked: check out
  if (pk && hav(p, [pk.lat, pk.lng]) > 2 * NEAR_M) leaveParking({ quiet: true });
  const s = snap(state.route, p);
  if (D.prevP && hav(D.prevP, p) > 8) D.moveHdg = bearing(D.prevP, p);     // direction of travel from the fixes themselves
  D.prevP = p;
  D.heading = D.gpsHeading ?? D.moveHdg ?? null;                      // the phone's compass heading when it has one
  const away = (speedMps ?? 5) > 3 && headingAway(D.heading ?? D.moveHdg, routeHeading(state.route, s.along));
  const where = D.off.update({ offBy: s.d, accuracy, away });
  if (where === 'on') D.lastAlong = s.along;
  if (where === 'off' && $('#driveReroute').checked) { driveReroute(p); return; }
  tick(where === 'on' ? s.along : D.lastAlong, p, where === 'unsure' ? 'on' : where === 'off' ? 'maybe' : where, speedMps);
}

const NO_SERVICE_OFF = `No service <small>Clearway can't find a new route offline. When it's safe, turn around and head back to the planned route.</small>`;
/** Off route: plan a new truck-safe route from the truck's position to the stops still ahead */
async function driveReroute(p, { title = 'Off route', doing = 'Finding a new truck route from here…', speak = 'Off route. Finding a new truck route.', insert = null } = {}) {
  const D = state.drive, R = state.route, before = state.stops;
  if (!navigator.onLine) {                                           // no service: nothing to plan with
    D.off?.rerouted();
    D.noService = true;
    banner(NO_SERVICE_OFF, 'alert');
    say('No service. Clearway cannot find a new route. Head back to the planned route when it is safe.');
    return;
  }
  D.rerouting = true;
  D.off?.rerouted();
  showMe(p);
  banner(`${esc(title)} <small>${esc(doing)}</small>`, 'warn');
  if (speak) say(speak);
  const ahead = stopsAhead(before, before.map(s => snap(R, [s.lat, s.lng]).along), D.lastAlong);
  state.stops = [{ lat: p[0], lng: p[1], label: 'Your position' }, ...(insert ? [insert] : []), ...ahead];
  state.course = D.heading ?? D.moveHdg ?? null;                      // plan from the way the truck is facing: keep going, don't turn around
  try {
    await computeRoute();
    if (state.drive !== D) return;                                  // the driver pressed Stop meanwhile
    D.lastAlong = 0;
    const first = state.route.steps.find(x => x.man !== 'depart' && x.along < 400);
    if (first?.man === 'uturn') {                                     // only when the router found no way forward
      banner(`<span class="turn">${arrowSvg('uturn')}<span>Turn around when it's safe and legal<small>No way ahead for your truck. Use a lot or a loop if you can; don't back up on the road.</small></span></span>`, 'warn');
      say('Turn around when it is safe and legal. There is no way ahead for your truck.');
      return;
    }
    const left = state.reroute?.best.block.length || 0;
    if (left) {
      banner(`New route still has ${plural(left, 'spot')} your truck can't pass <small>Pull over and check the route before continuing.</small>`, 'alert');
      say('Warning. The new route has a spot your truck cannot pass. Pull over and check the route.');
    } else {
      say(state.reroute?.cleared ? `New route ready. It avoids ${state.reroute.avoidedSpots.every(h => h.type === 'closed') ? 'the road closure' : 'a spot your truck cannot pass'}.` : title === 'Off route' ? 'New route ready. Keep going.' : 'New route ready.');
      tick(0, p);
    }
  } catch (err) {
    state.stops = before;
    if (state.drive !== D) return;
    banner(`Off route <small>Couldn't get a new route (${esc(err.message)}). Head back to the route or pull over to re-plan. Trying again shortly.</small>`, 'warn');
    say('Could not get a new route.');
    D.off?.retrySoon();
  } finally { D.rerouting = false; state.course = null; }
}

/* ---------- live road closures while driving ---------- */
/** Every few minutes: a new closure on the road ahead → detour; a closure we're detouring around reopened → offer the faster way */
async function checkClosures() {
  const D = state.drive;
  if (!D || D.rerouting || D.checking || !closuresOn() || !D.lastP || !navigator.onLine) return;
  D.checking = true;
  try {
    const R = state.route, from = D.lastAlong || 0;
    const ahead = closuresOnRoute(R, await closuresAlong(hereKey, stretch(R, from, from + CLOSURE_AHEAD)), { fromAlong: from, aheadM: CLOSURE_AHEAD });
    if (state.drive !== D || state.route !== R) return;
    if (ahead.length) {
      const c = ahead[0], d = Math.max(0, c.along - from);
      addDetour(c);
      D.checking = false;
      say(`Road closed ahead in ${d < MI ? 'less than a mile' : Math.round(d / MI) + ' miles'}. Finding a detour.`);
      await driveReroute(D.lastP, { title: `Road closed ahead in ${miles(d)} mi`, doing: `${c.text}. Finding a detour…`, speak: '' });
      return;
    }
    if (!$('#offer').hidden) return;                                // one offer at a time
    for (const det of state.detours.filter(x => !x.declined)) {
      const fresh = await hereIncidents(hereKey, `circle:${det.lat},${det.lng};r=150`);
      if (state.drive !== D || state.route !== R) return;
      if (stillClosed(det, fresh)) continue;
      // reopened: how long would the way through it take from here?
      const stops = [{ lat: D.lastP[0], lng: D.lastP[1], label: 'Your position' }, ...stopsAhead(state.stops, state.stops.map(s => snap(R, [s.lat, s.lng]).along), from)];
      const alt = await routeHERE(stops, spec(), hereKey, state.avoid.filter(a => !nearSpot(a, det.lat, det.lng)));
      if (state.drive !== D || state.route !== R) return;
      const mins = worthOffering((R.duration || 0) * (1 - from / R.distance), alt.duration || Infinity);
      if (!mins) { det.declined = true; continue; }                // reopened, but the detour is about as quick now
      offerReopened(det, mins);
      return;
    }
  } catch (err) { console.warn('Closure check:', err.message); }
  finally { if (state.drive === D) D.checking = false; }
}

let offerTimer = null;
function offerReopened(det, mins) {
  $('#offerText').innerHTML = `Road reopened <small>${esc(det.text)} is open again. Going back that way saves about ${mins} min.</small>`;
  $('#offer').hidden = false;
  $('#offer').dataset.id = det.id;
  say(`The road closure ahead has been lifted. A route that saves about ${mins} minutes is available.`);
  clearTimeout(offerTimer);
  offerTimer = setTimeout(() => declineOffer(), 2 * 60 * 1000);   // the chance to turn back passes; stay on the detour
}
function hideOffer() { clearTimeout(offerTimer); const o = $('#offer'); if (o) o.hidden = true; }
function declineOffer() {
  const det = state.detours.find(d => d.id === $('#offer').dataset.id);
  if (det) det.declined = true;
  hideOffer();
}
async function acceptOffer() {
  const D = state.drive, det = state.detours.find(d => d.id === $('#offer').dataset.id);
  hideOffer();
  if (!D || !det) return;
  state.detours = state.detours.filter(d => d !== det);
  state.avoid = state.avoid.filter(a => !nearSpot(a, det.lat, det.lng));
  await driveReroute(D.lastP, { title: 'Taking the reopened road', doing: 'Planning the faster route…', speak: '' });
}

/* ---------- save for offline ---------- */
let saved = null;                                                    // the trip saved on this device, if any
/* ---------- the map: the low-data vector map when a source is set up, the picture map otherwise ----------
   Vector tiles are small and drawn on the phone; past street level (zoom 14) the same tiles are enlarged, so
   zooming in, zooming out and turning the map cost no extra data. Saved tiles (a trip or whole states) are used
   first, online or not. */
let vecLayer = null, vecSrc = null, vecOk = null, packsSaved = 0;     // vecOk: is the source reachable (null = not checked)
const mapSource = () => $('#mapPack').value.trim() || DEFAULT_MAP_SOURCE || 'data/map/clearway.pmtiles';
const packUrl = mapSource;
const lib = () => window.pmtiles && window.protomapsL ? window.pmtiles : null;
function vectorLayer() {
  if (!vecLayer) {
    vecSrc = new VectorSource(mapSource(), lib());
    vecLayer = protomapsL.leafletLayer({ url: vecSrc, flavor: 'light', lang: 'en', maxDataZoom: OFFLINE_MAX_ZOOM,
      attribution: '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://protomaps.com">Protomaps</a>' });
  }
  return vecLayer;
}
/* OpenFreeMap: a free vector map with no key or account, drawn with MapLibre. Loaded only when used. */
let glLayer = null, glOk = null, glErrors = [];
const glSupported = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } };
const loadScript = src => new Promise((res, rej) => { const el = document.createElement('script'); el.src = src; el.onload = res; el.onerror = () => rej(new Error('Could not load ' + src)); document.head.append(el); });
async function glLayerGet() {
  if (glLayer) return glLayer;
  if (!window.maplibregl) {
    window.maplibregl = await import('../vendor/maplibre/maplibre-gl.mjs');
    if (!L.maplibreGL) await loadScript('vendor/maplibre/leaflet-maplibre-gl.js');
  }
  glLayer = L.maplibreGL({ style: DEFAULT_STYLE, padding: 0.05, interactive: false,
    // the map's required credits, shown in the corner like the picture map's
    attributionControl: { customAttribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' } });
  glLayer.once('add', () => {
    const gl = glLayer.getMaplibreMap();
    // the map service down or unreachable: go back to the picture map rather than show a blank map
    gl.on('error', () => {
      const now = Date.now(); glErrors = glErrors.filter(t => now - t < 60000).concat(now);
      if ((!gl.isStyleLoaded() || glErrors.length > 12) && glOk !== false) { glOk = false; console.warn('Low-data map unavailable: using the picture map'); applyMapLayer(); }
    });
    gl.once('load', () => { glOk = true; mapNote(); });
  });
  return glLayer;
}
let mapBusy = Promise.resolve();
/** Pick the map. Online: your own vector source if one is set up, else OpenFreeMap, else pictures.
 *  Offline: your saved maps if you have any, else pictures (from what the phone has already seen). */
function applyMapLayer() { return (mapBusy = mapBusy.then(pickMap, pickMap)); }
async function pickMap() {
  const pics = $('#mapStyle').value === 'pictures';
  let mode = 'pictures';
  if (!pics && navigator.onLine) {
    if (lib() && vecOk === null) vecOk = await sourceAvailable(mapSource());
    if (lib() && vecOk) mode = 'vector';
    else if (glSupported() && glOk !== false) mode = 'gl';
  } else if (!pics && lib() && packsSaved > 0) mode = 'vector';
  let gl = null;
  if (mode === 'gl') { try { gl = await glLayerGet(); } catch (err) { console.warn(err.message); glOk = false; mode = 'pictures'; } }
  for (const [m, layer] of [['vector', vecLayer], ['gl', glLayer], ['pictures', osmLayer]]) if (layer && m !== mode && map.hasLayer(layer)) map.removeLayer(layer);
  const want = mode === 'vector' ? vectorLayer() : mode === 'gl' ? gl : osmLayer;
  if (!map.hasLayer(want)) want.addTo(map);
  state.mapMode = mode; state.vectorMap = mode !== 'pictures'; state.offlineMap = mode === 'vector' && !navigator.onLine;
  mapNote();
}
const useOfflineMap = () => applyMapLayer();
function mapNote() {
  const n = $('#mapNote'); if (!n) return;
  n.textContent = state.mapMode === 'gl'
    ? 'Low-data map from OpenFreeMap: about 3–4 MB an hour of driving (measured on a real route), about the same as Google Maps. Nothing to download or set up.'
    : state.vectorMap
    ? (navigator.onLine ? `Low-data map: roughly 3–6 MB an hour of driving (estimate), from ${sourceKind(mapSource()) === 'zxy' ? 'the map tile service' : 'the map file'}${packsSaved ? ', and your saved maps first' : ''}.` : 'Offline: the map shows your saved maps only.')
    : $('#mapStyle').value === 'pictures' ? 'Picture map: about 10–16 MB an hour of driving.'
    : navigator.onLine ? "The low-data map isn't available on this phone right now, so the picture map is used (about 10–16 MB an hour of driving)."
    : "Offline: the map shows what this phone has already seen. Save a trip or a state for offline to have the whole map.";
  $('#stateBox').hidden = !vecOk;
}

function renderSaved() {
  $('#savedCard').hidden = !saved;
  if (saved) {
    const when = new Date(saved.savedAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    $('#savedText').textContent = `${tripName(saved)} · saved ${when}${saved.map?.tiles ? ` · map ${mb(saved.map.bytes)} MB` : ' · no map'}`;
  }
  if (state.route) $('#offlineBtn').textContent = sameTrip(saved, state.stops) ? 'Saved for offline ✓' : 'Save for offline';
}

async function openSaveDialog() {
  if (!state.route) return;
  const dlg = $('#offlineDlg'), R = state.route;
  $('#offlineAck').checked = false;
  $('#offlineGo').disabled = true;
  $('#offlineGo').hidden = false;
  $('#offlineProgress').hidden = true;
  $('#offlineDone').textContent = '';
  $('#offlineTrip').textContent = `${miles(R.distance)} mi route with ${plural(R.steps.length, 'direction')}, ${plural(flagged().length, 'warning')}, ${plural(state.weigh.length, 'weigh station')}, and your break plan with truck stops.`;
  $('#offlineMap').textContent = 'Checking for a map pack…';
  dlg.showModal();
  const ok = lib() && await packAvailable(packUrl());
  dlg.dataset.pack = ok ? '1' : '';
  $('#offlineMap').textContent = ok
    ? `Map along the route: about ${mb(estimateBytes(corridorTiles(R, { spots: state.stops.map(s => [s.lat, s.lng]) })))} MB, from your map pack. Street detail around every turn and stop.`
    : `No map pack found at ${packUrl()}, so only the trip is saved. The map will show just the areas you've already looked at. To save the map too, build a map pack (see README, "Offline map pack").`;
}

async function saveForOffline() {
  const R = state.route, dlg = $('#offlineDlg'), bar = $('#offlineProgress');
  $('#offlineGo').disabled = true;
  await keepStorage();
  let map = null;
  try {
    if (dlg.dataset.pack) {
      bar.hidden = false;
      map = await downloadMap(R, { url: packUrl(), lib: pmtiles, spots: state.stops.map(s => [s.lat, s.lng]),
        onProgress: (n, total, bytes) => { bar.max = total; bar.value = n; $('#offlineDone').textContent = `Downloading map… ${n} of ${total} tiles (${mb(bytes)} MB)`; } });
    }
    saved = tripSnapshot(state, { map, packUrl: map ? packUrl() : null });
    await saveTrip(saved);
    await renderPacks(); applyMapLayer();
    $('#offlineDone').textContent = map
      ? `Saved: the trip and ${map.tiles.toLocaleString()} map tiles (${mb(map.bytes)} MB) are on this device.${map.missing ? ` ${map.missing} tiles at the edges weren't in your map pack.` : ''}`
      : 'Saved: the trip is on this device (no map).';
    $('#offlineGo').hidden = true;
    renderSaved();
  } catch (err) {
    console.error(err);
    $('#offlineDone').textContent = `Couldn't save: ${err.message}. ${/quota/i.test(err.name + err.message) ? 'Your device is out of storage space for this site.' : 'Check your connection and try again.'}`;
    $('#offlineGo').disabled = false;
  }
}

/** Open the saved trip without any network: route, warnings, plan and map all come from the device */
function openSaved() {
  if (!saved) return;
  stopDrive();
  state.stops = saved.stops;
  state.route = prepRoute(structuredClone(saved.route));
  Object.assign(state, { hazards: saved.hazards, fed: saved.fed, weigh: saved.weigh, avoid: saved.avoid || [], detours: saved.detours || [],
    notes: [...(saved.notes || []), 'Opened from the trip saved on this device.'], reroute: null, liveFailed: false, planSecs: '0.0' });
  $('#stopList').replaceChildren(...saved.stops.map(s => { const row = stopRow(s.label), inp = row.querySelector('input'); inp.dataset.lat = s.lat; inp.dataset.lng = s.lng; return row; }));
  relabel(); updateStars();
  planTrip();
  state.hosStops = saved.hosStops?.length === state.hos.stops.length ? saved.hosStops : state.hos.stops.map(() => null);
  if (!navigator.onLine && saved.map) useOfflineMap();
  drawRoute();
  render();
  renderPlan();
  renderSaved();
  setStatus(navigator.onLine ? `Opened your saved trip: ${tripName(saved)}.`
    : `Offline: opened your saved trip. Clearway will follow this route only. It can't reroute you or give you alternative routes until you have service.`, navigator.onLine ? '' : 'warn');
}

async function removeSaved() {
  await deleteTrip();
  saved = null;
  await renderPacks();
  renderSaved();
}

/* ---------- whole-state map downloads ---------- */
let stateCtl = null;
function stateEstimate() {
  const code = $('#stateSel').value, b = stateBytes(code), big = b > 2e9;
  $('#stateEst').textContent = big ? `About ${(b / 1e9).toFixed(1)} GB: too big to download on a phone. Use "Save for offline" along your trip instead.`
    : `About ${mb(b)} MB. Download on Wi-Fi.`;
  $('#stateGo').disabled = big || !!stateCtl;
}
async function renderPacks() {
  const packs = await listPacks().catch(() => []);
  packsSaved = packs.length;
  const states = packs.filter(p => STATES[p.pack]);
  $('#stateList').replaceChildren(...states.map(p => {
    const li = document.createElement('li');
    li.innerHTML = `<span><b>${esc(STATES[p.pack][0])}</b> · ${mb(p.bytes)} MB${p.missing ? '' : ''}</span><button type="button" class="ghost small">Delete</button>`;
    li.querySelector('button').addEventListener('click', async () => { await deletePack(p.pack); await renderPacks(); applyMapLayer(); });
    return li;
  }));
  $('#stateListNote').hidden = !states.length;
}
async function downloadState() {
  const code = $('#stateSel').value, bar = $('#stateProg'), name = STATES[code][0];
  stateCtl = new AbortController();
  $('#stateGo').disabled = true; $('#stateCancel').hidden = false; bar.hidden = false;
  await keepStorage();
  try {
    const src = new VectorSource(mapSource(), lib()), h = await src.header();
    const tiles = stateTiles(code, { minZoom: Math.max(5, h.minZoom ?? 0), maxZoom: Math.min(OFFLINE_MAX_ZOOM, h.maxZoom ?? 14) });
    const info = await downloadTiles(src, tiles, code, { signal: stateCtl.signal,
      onProgress: (n, total, bytes) => { bar.max = total; bar.value = n; $('#stateEst').textContent = `Downloading ${name}… ${Math.round(100 * n / total)}% (${mb(bytes)} MB)`; } });
    $('#stateEst').textContent = `${name} is saved on this device (${mb(info.bytes)} MB). The map works there without service.`;
  } catch (err) {
    $('#stateEst').textContent = err.name === 'AbortError' ? 'Download stopped. Tiles already saved are kept; start again to finish.'
      : `Couldn't finish: ${err.message}. ${/quota/i.test(err.name + err.message) ? 'This device is out of storage space for this site.' : 'Check your connection and try again; tiles already saved are kept.'}`;
  } finally {
    stateCtl = null; bar.hidden = true; $('#stateCancel').hidden = true; $('#stateGo').disabled = false;
    await renderPacks(); applyMapLayer();
  }
}
$('#stateSel').replaceChildren(...Object.entries(STATES).sort((a, b) => a[1][0].localeCompare(b[1][0])).map(([k, v]) => new Option(v[0], k)));
$('#stateSel').value = 'NJ';
$('#stateSel').addEventListener('change', stateEstimate);
$('#stateGo').addEventListener('click', downloadState);
$('#stateCancel').addEventListener('click', () => stateCtl?.abort());
stateEstimate();

function stopDrive() {
  const D = state.drive; if (!D) return;
  if (D.timer) clearInterval(D.timer);
  if (D.closureTimer) clearInterval(D.closureTimer);
  hideOffer();
  D.unwatch?.();
  state.drive = null; layers.me.clearLayers(); state.me = null; banner('');
  document.body.classList.remove('freehand');
  unrotate();
  setSaver(false);
  $('#speedBox').hidden = true;
  keepAwake(false);
  carEnd();
  toggleDriveButtons(false);
}
function toggleDriveButtons(on) {
  $('#stopBtn').hidden = !on; $('#simBtn').hidden = on; $('#gpsBtn').hidden = on;
  $('#startFab').hidden = on || !state.route; $('#recenterBtn').hidden = true; $('#compassBtn').hidden = !on;
  $('#driveBar').hidden = !on;
  document.body.classList.toggle('driving', on);                      // phones: full-screen map while driving
  if (!on) { document.body.classList.remove('finding'); $('#dbFind').setAttribute('aria-expanded', 'false'); }
  setTimeout(() => map.invalidateSize(), 50);
}

/* ---------- explore: limits in the current map view ---------- */
async function scanView() {
  if (map.getZoom() < 12) { setStatus('Zoom in to town level (12+) to scan an area.', 'warn'); return; }
  const btn = $('#areaBtn'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Scanning…';
  try {
    const b = map.getBounds(), box = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()], sp = spec();
    let els, src = 'offline';
    const idx = await osmData.getIndex(), c = map.getCenter();
    const covered = idx && Object.values(idx.states).some(s => c.lat >= s.bbox[0] && c.lat <= s.bbox[2] && c.lng >= s.bbox[1] && c.lng <= s.bbox[3]);
    if (covered) els = (await osmData.rows(box)).filter(r => r.k !== 'p').map(toElement);
    else {
      src = 'live';
      const bb = box.map(v => v.toFixed(5)).join(',');
      const sel = ['way["maxheight"]', 'node["maxheight"]', 'way["maxheight:physical"]', 'way["maxweight"]', 'way["maxweight:hgv"]', 'way["maxaxleload"]'].map(s => `${s}(${bb});`).join('');
      els = (await overpass(`[out:json][timeout:40];(${sel});out geom;`, { attempts: 3 })).elements;
    }
    layers.area.clearLayers();
    let n = 0;
    for (const el of els) {
      const t = el.tags || {};
      const p = el.type === 'node' ? [el.lat, el.lon] : el.geometry && [el.geometry[el.geometry.length >> 1].lat, el.geometry[el.geometry.length >> 1].lon];
      if (!p) continue;
      for (const l of limitsOf(t)) {
        if (!exceeds(l, sp)) continue;
        n++;
        const s = hazSign({ ...l, level: 'dim' });
        L.marker(p, { icon: signIcon(s.txt, s.cls) }).bindPopup(`${esc(s.txt)} · ${esc(l.kind)}<br>${esc(t.name || '')}`).addTo(layers.area);
      }
    }
    let m = 0;
    for (const r of await fedData.rows(box)) {
      if (!fedConcern(r, sp)) continue;
      m++;
      L.marker([r.lat, r.lng], { icon: signIcon(fedLabel(r), fedSignCls(r)) }).bindPopup(fedPopup(r)).addTo(layers.area);
    }
    setStatus(`${plural(n, 'mapped limit')} your truck exceeds in view (${src} map data)${fedData.index ? `, plus ${plural(m, 'federal record')} (dashed)` : ''}.`, n || m ? 'warn' : '');
  } catch (err) { setStatus(err.message, 'err'); }
  finally { btn.disabled = false; btn.textContent = label; }
}

/* ---------- profile, hours and settings ---------- */
const FIELDS = ['hFt', 'hIn', 'weightLb', 'lengthFt', 'widthIn', 'axleLb', 'bufferIn', 'maxMph', 'axles'];
function chip() { $('#truckChip').textContent = `${ftIn(spec().heightM)} · ${Math.round(profile.weightLb / 1000)}k lb${profile.hazmat ? ' · HM' : ''}`; }
function refreshChecks() {
  if (!state.route) return;
  classify(state.hazards, spec(), { stopAlongs: stopAlongs(state.route) });
  fedAlongRoute(state.route, state.hazards, spec()).then(f => { state.fed = f; planTrip(); render(); findTruckStops(); });
}
for (const k of FIELDS) {
  const el = $('#p-' + k); el.value = profile[k];
  el.addEventListener('input', () => {
    const v = parseFloat(el.value); if (!Number.isFinite(v)) return;
    profile[k] = v; store.set('cw.profile', profile); chip(); refreshChecks();
  });
}
$('#p-hazmat').checked = profile.hazmat;
$('#p-hazmat').addEventListener('change', e => { profile.hazmat = e.target.checked; store.set('cw.profile', profile); chip(); });
$('#truckChip').addEventListener('click', () => { const d = $('#truckDetails'); d.open = true; d.scrollIntoView({ behavior: 'smooth' }); $('#p-hFt').focus(); });
chip();

for (const k of ['drive', 'duty', 'cycle']) {
  const el = $('#h-' + k); el.value = hours[k];
  el.addEventListener('change', () => {
    const v = parseFloat(el.value); hours[k] = Number.isFinite(v) ? v : 0; store.set('cw.hours', hours);
    if (state.route) { planTrip(); render(); findTruckStops(); }
  });
}
const localNow = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset(), 0, 0); return d.toISOString().slice(0, 16); };
$('#hosStart').value = localNow();
$('#hosStart').addEventListener('change', () => { if (state.route) { planTrip(); render(); findTruckStops(); checkWeather(); } });

async function dataStatus() {
  const [osm, fed] = await Promise.all([osmData.getIndex(), fedData.getIndex()]);
  $('#dataStatus').textContent = (osm ? `Offline map data: ${Object.keys(osm.states).join(', ')} (built ${osm.built}).` : 'Offline map data: not installed. Long trips will depend on the public map server.')
    + ' ' + (fed ? `Federal bridge data: built ${fed.built}.` : 'Federal bridge data: not installed.');
}

/* ---------- wiring ---------- */
/* a shared ?trip= link fills in its stops; otherwise start with an example trip */
const shared = decodeTrip(new URLSearchParams(location.search).get('trip') || '');
if (shared) {
  for (const s of shared) { const row = stopRow(s.label), inp = row.querySelector('input'); inp.dataset.lat = s.lat; inp.dataset.lng = s.lng; $('#stopList').append(row); }
  setStatus(`Shared trip with ${plural(shared.length, 'stop')} loaded. Check your truck profile, then plan.`);
} else $('#stopList').append(stopRow('Newark, NJ'), stopRow('Hunts Point, Bronx, NY'));
relabel();
$('#addStop').addEventListener('click', addStop);
$('#swap').addEventListener('click', reverseStops);
$('#myLoc').addEventListener('click', useMyLocation);
$('#hereKey').value = myHereKey;
$('#hereKey').addEventListener('change', e => { myHereKey = e.target.value.trim(); store.set('cw.hereKey', myHereKey); checkServer(); });
$('#orsKey').value = orsKey;
$('#orsKey').addEventListener('change', e => { orsKey = e.target.value.trim(); store.set('cw.orsKey', orsKey); });
$('#tripForm').addEventListener('submit', plan);
$('#avoidBtn').addEventListener('click', routeAround);
$('#driveReroute').checked = store.get('cw.driveReroute', true);
$('#driveReroute').addEventListener('change', e => store.set('cw.driveReroute', e.target.checked));
$('#simBtn').addEventListener('click', startSim);
$('#gpsBtn').addEventListener('click', startGPS);
$('#startFab').addEventListener('click', startGPS);
$('#showControls').checked = store.get('cw.showControls', true);
$('#showControls').addEventListener('change', e => { store.set('cw.showControls', e.target.checked); drawControls(); });
$('#stopBtn').addEventListener('click', stopDrive);
$('#dbStop').addEventListener('click', stopDrive);
$('#gpxBtn').addEventListener('click', exportGPX);
$('#copyBtn').addEventListener('click', copySummary);
$('#linkBtn').addEventListener('click', copyLink);
$('#areaBtn').addEventListener('click', scanView);
$('#showOk').addEventListener('change', render);
const focusMap = (lat, lng, html) => { map.setView([lat, lng], 17); L.popup().setLatLng([lat, lng]).setContent(html).openOn(map); if (state.drive) unfollow(); };
$('#hazList').addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (!b) return; const h = state.hazards[+b.dataset.i]; focusMap(h.lat, h.lng, hazPopup(h)); });
$('#fedList').addEventListener('click', e => { const b = e.target.closest('button[data-f]'); if (!b) return; const r = state.fed[+b.dataset.f]; focusMap(r.lat, r.lng, fedPopup(r)); });
$('#planList').addEventListener('click', e => {
  const b = e.target.closest('button.pick'); if (!b) return;
  const p = state.hosStops[+b.dataset.s][+b.dataset.p];
  focusMap(p.lat, p.lng, `<b>${esc(p.tags.name || p.kind)}</b><br>${esc(p.kind)} · mile ${esc(miles(p.along))}${p.tags.opening_hours ? '<br>Hours: ' + esc(p.tags.opening_hours) : ''}`);
});
$('#weighList').addEventListener('click', e => { const b = e.target.closest('button[data-w]'); if (!b) return; const w = state.weigh[+b.dataset.w]; focusMap(w.lat, w.lng, `<b>${esc(w.name)}</b><br>Weigh station · mile ${esc(miles(w.along))}`); });
$('#steps').addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (!li) return; const s = state.route.steps[+li.dataset.i]; if (s.loc) map.setView(s.loc, 16); });
dataStatus();

if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

// exposed for quick checks in the browser console
/* ---------- find along the route ---------- */
async function findAlong(cat, win = null) {
  if (!state.route) return;
  const from = win ? win.fromAlong : state.drive?.lastAlong || 0, label = CATEGORIES[cat].label;
  document.querySelectorAll('#findCard .chip').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.cat === cat)));
  $('#findStatus').textContent = `Looking for ${label.toLowerCase()} ${from ? 'on the road ahead' : 'along the route'}…`;
  $('#findList').replaceChildren();
  try {
    const list = await searchAlong(state.route, cat, { fromAlong: from, offline: offlineAlong, ...(win ? { aheadM: win.aheadM } : {}) });
    if ($('#findCard .chip[aria-pressed="true"]')?.dataset.cat !== cat) return;    // another search started meanwhile
    renderFound(list, label, from, win);
  } catch (err) {
    $('#findStatus').textContent = `Couldn't search right now (${err.message}). Try again in a minute.`;
  }
}
function renderFound(list, label, from, win = null) {
  layers.find.clearLayers();
  const span = !win ? 'in the next 150 miles' : win.fromAlong < MI ? `in the first ${Math.round(win.aheadM / MI)} miles` : `between mile ${Math.round(win.fromAlong / MI)} and mile ${Math.round((win.fromAlong + win.aheadM) / MI)}`;
  $('#findStatus').textContent = list.length ? `${plural(list.length, 'place')} near the route ${win ? span : from ? 'ahead' : ''}, in the order you'll reach them.`.replace(/ ,/, ',')
    : `No ${label.toLowerCase()} found near the route ${span}.`;
  const parkItems = [];
  $('#findList').replaceChildren(...list.map(p => {
    const li = document.createElement('li');
    const inMi = Math.max(0, p.along - (state.drive?.lastAlong || 0));
    const pk = parkable(p);
    li.innerHTML = `<div><b>${esc(p.name)}</b><span>${esc(p.kind)} · in ${miles(inMi)} mi · ${p.off < 160 ? 'on the route' : miles(p.off) + ' mi off the route'}</span></div><div class="acts"><button type="button" class="show">Show</button><button type="button" class="add">Add stop</button></div>`
      + (pk ? `<p class="pk" data-level="none">🅿 Checking parking reports…</p><div class="pk-acts"><button type="button" class="ghost small park">🅿 I'm parked here</button>
        <div class="rate" hidden><span>How busy is it?</span><div class="busy-row" role="group" aria-label="How busy is ${esc(p.name)}, 1 plenty of room to 5 packed">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-busy="${n}" title="${BUSY[n]}">${n}</button>`).join('')}</div><small>1 = plenty of room · 5 = packed</small></div></div>` : '');
    const mk = L.marker([p.lat, p.lng], { icon: poiIcon, title: p.name }).bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.kind)} · in ${miles(inMi)} mi`).addTo(layers.find);
    if (pk) {
      parkItems.push({ p, li, mk });
      li.querySelector('.park').addEventListener('click', () => { const r = li.querySelector('.rate'); r.hidden = !r.hidden; });
      li.querySelectorAll('.rate [data-busy]').forEach(b => b.addEventListener('click', () => parkAt(p, +b.dataset.busy, li)));
    }
    li.querySelector('.show').addEventListener('click', () => { document.body.classList.remove('finding'); if (state.drive) unfollow(); map.setView([p.lat, p.lng], 15); mk.openPopup(); });
    li.querySelector('.add').addEventListener('click', () => addStopAt(p));
    return li;
  }));
  showParking(parkItems);
}
/* ---------- parking reports: who's parked where, and how busy it is ---------- */
const serverBase = () => apiBase(store.get('cw.parkingApi', '') || DEFAULT_SERVER, location.origin).replace(/\/api\/parking$/, '');
const parkBase = () => serverBase() + '/api/parking';
/** Does the Clearway server offer HERE truck routing? Then drivers without their own key use it. */
async function checkServer() {
  let st = null;
  try { const r = await fetch(serverBase() + '/api/here/status', { cache: 'no-store' }); if (r.ok) st = await r.json(); } catch { /* no server */ }
  state.serverHere = !!st?.here;
  hereKey = myHereKey || (state.serverHere ? serverKey(serverBase()) : '');
  $('#serverNote').textContent = myHereKey ? 'Truck routing: your own HERE key.'
    : state.serverHere ? 'Truck routing: through the Clearway server. Connected.'
    : 'Truck routing: no server with a HERE key found, so routes use free car routing plus Clearway\'s own checks.';
  return state.serverHere;
}
state.serverReady = checkServer();
const myDevice = () => deviceId(store);
$('#parkingApi').value = store.get('cw.parkingApi', '');
$('#parkingApi').addEventListener('change', e => { store.set('cw.parkingApi', e.target.value.trim()); state.parkingDown = false; syncParked(); checkServer(); });

function parkedHere() { const p = store.get('cw.parked', null); return p && p.expires > Date.now() / 1000 ? p : null; }
function renderParkedBar() {
  const p = parkedHere(), bar = $('#parkedBar');
  bar.hidden = !p;
  if (!p) return;
  bar.innerHTML = `<p>🅿 You're checked in at <b>${esc(p.name)}</b>${p.busy ? ` · you said: ${esc(BUSY[p.busy])}` : ''}</p>
    <div class="busy-row" role="group" aria-label="Update how busy it is">${[1, 2, 3, 4, 5].map(n => `<button type="button" data-busy="${n}" aria-pressed="${p.busy === n}" title="${BUSY[n]}">${n}</button>`).join('')}</div>
    <button type="button" class="ghost small leave">Leaving</button>`;
  bar.querySelectorAll('[data-busy]').forEach(b => b.addEventListener('click', () => parkAt(p, +b.dataset.busy)));
  bar.querySelector('.leave').addEventListener('click', () => leaveParking());
}
/** Where the phone is now (the GPS fix while driving, otherwise ask once) */
function hereNow() {
  if (state.drive?.lastP) return Promise.resolve(state.drive.lastP);
  return new Promise((ok, no) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => ok([p.coords.latitude, p.coords.longitude]), e => no(new Error(e.code === 1 ? 'Location is off for this site, so Clearway can\'t tell you\'re there.' : 'Couldn\'t get your location.')), { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }) : no(new Error('No location on this device.')));
}
async function parkAt(place, busy, li = null) {
  const say1 = t => { if (li) li.querySelector('.pk').textContent = t; else setStatus(t); };
  try {
    const at = await hereNow();
    const far = hav(at, [place.lat, place.lng]);
    if (far > NEAR_M) throw new Error(`You need to be at ${place.name} to check in (you're ${miles(far)} mi away).`);
    const out = await checkIn(parkBase(), { device: myDevice(), place, busy, lat: at[0], lng: at[1] });
    store.set('cw.parked', { id: place.id, name: place.name, lat: place.lat, lng: place.lng, busy, expires: out.expiresAt });
    renderParkedBar();
    if (li) { li.querySelector('.pk').textContent = statusText(out.status); li.querySelector('.pk').dataset.level = busyLevel(out.status); li.querySelector('.rate').hidden = true; }
    setStatus(`Checked in at ${place.name}: ${BUSY[busy].toLowerCase()}. Thanks, other drivers will see it.`);
  } catch (e) { say1(e.message); }
}
async function leaveParking({ quiet = false } = {}) {
  const p = parkedHere();
  store.set('cw.parked', null); renderParkedBar();
  try { await checkOut(parkBase(), myDevice()); if (!quiet && p) setStatus(`Checked out of ${p.name}.`); } catch { /* it expires on its own */ }
}
/** Ask the server what this phone is checked in to (it may have expired or been moved) */
async function syncParked() {
  try {
    const c = await myCheckin(parkBase(), myDevice());
    state.parkingDown = false; $('#parkingNote').textContent = 'Parking server: connected.';
    store.set('cw.parked', c ? { id: c.place, name: c.name, lat: c.lat, lng: c.lng, busy: c.busy, expires: c.expires } : null);
  } catch (e) { state.parkingDown = true; $('#parkingNote').textContent = `Parking server: not reachable (${e.message}).`; }
  renderParkedBar();
}
/** Fill in "N parked · how busy" for the parkable places in a find list */
async function showParking(items) {
  if (!items.length) return;
  try {
    const st = await parkingStatus(parkBase(), items.map(x => x.p.id));
    state.parkingDown = false;
    for (const { p, li, mk } of items) {
      const line = li.querySelector('.pk'), s = st[p.id];
      line.textContent = statusText(s); line.dataset.level = busyLevel(s);
      mk.setPopupContent(`<b>${esc(p.name)}</b><br>${esc(p.kind)}<br>${esc(statusText(s))}`);
    }
  } catch (e) {
    state.parkingDown = true;
    for (const { li } of items) { li.querySelector('.pk').textContent = '🅿 Parking reports unavailable (no parking server set up; see Settings → Parking reports).'; li.querySelector('.park').hidden = true; }
  }
}
renderParkedBar();
syncParked();

/** Add a found place as the next stop: while driving, replan from here; otherwise put it before the destination */
function addStopAt(p) {
  const stop = { lat: p.lat, lng: p.lng, label: p.name };
  document.body.classList.remove('finding'); $('#dbFind').setAttribute('aria-expanded', 'false');
  layers.find.clearLayers(); $('#findList').replaceChildren(); $('#findStatus').textContent = '';
  if (state.drive?.lastP) { driveReroute(state.drive.lastP, { title: 'Adding a stop', doing: `${p.name}. Planning the route…`, speak: '', insert: stop }); return; }
  const rows = document.querySelectorAll('#stopList .stop-row');
  const row = stopRow(p.name), inp = row.querySelector('input');
  inp.dataset.lat = p.lat; inp.dataset.lng = p.lng;
  rows[rows.length - 1].before(row); relabel(); updateStars();
  plan();
}
document.querySelectorAll('#findCard .chip').forEach(c => c.addEventListener('click', () => findAlong(c.dataset.cat)));
$('#dbFind').addEventListener('click', () => {
  const open = document.body.classList.toggle('finding');
  $('#dbFind').setAttribute('aria-expanded', String(open));
  if (open && matchMedia('(min-width: 801px)').matches) $('#findCard').scrollIntoView({ block: 'nearest' });
});

/* ---------- say the destination ---------- */
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
if (Speech) {
  $('#voiceBtn').hidden = false;
  $('#voiceBtn').addEventListener('click', () => {
    const r = new Speech();
    r.lang = 'en-US'; r.interimResults = false; r.maxAlternatives = 1;
    r.onresult = e => {
      const text = e.results[0][0].transcript.trim(), inp = [...document.querySelectorAll('#stopList input')].at(-1);
      inp.focus(); inp.value = text; inp.dispatchEvent(new Event('input'));
      setStatus(`Heard “${text}”. Pick the right place from the list.`);
    };
    r.onerror = e => setStatus(e.error === 'not-allowed' ? 'Microphone access was refused. Allow it for this site to say the destination.' : "Didn't catch that. Tap 🎤 and try again.", 'warn');
    r.onend = () => $('#voiceBtn').classList.remove('listening');
    $('#voiceBtn').classList.add('listening');
    setStatus('Listening… say the destination.');
    r.start();
  });
}
renderSavedPlaces();

window.clearway = { state, profile, tripSummary, map, osmLayer, glMap: () => glLayer?.getMaplibreMap() ?? null, checkClosuresNow: checkClosures, onFix };
onCarStop(() => { stopDrive(); setStatus('Navigation stopped from the car screen.'); });
$('#offerYes').addEventListener('click', acceptOffer);
$('#offlineBtn').addEventListener('click', openSaveDialog);
$('#offlineAck').addEventListener('change', e => { $('#offlineGo').disabled = !e.target.checked; });
$('#offlineGo').addEventListener('click', saveForOffline);
$('#offlineClose').addEventListener('click', () => $('#offlineDlg').close());
$('#savedOpen').addEventListener('click', openSaved);
$('#savedDelete').addEventListener('click', removeSaved);
$('#mapPack').value = store.get('cw.mapPack', '');
$('#tollPref').value = store.get('cw.tollPref', 'allow');
$('#tollPref').addEventListener('change', e => store.set('cw.tollPref', e.target.value));
$('#mapPack').addEventListener('change', e => {
  store.set('cw.mapPack', e.target.value.trim());
  if (vecLayer && map.hasLayer(vecLayer)) map.removeLayer(vecLayer);
  vecLayer = null; vecOk = null; renderPacks().then(applyMapLayer);
});
$('#mapStyle').value = store.get('cw.mapStyle', 'auto');
$('#mapStyle').addEventListener('change', e => { store.set('cw.mapStyle', e.target.value); applyMapLayer(); });
renderPacks().then(applyMapLayer);
window.addEventListener('offline', () => {
  applyMapLayer();
  if (saved && sameTrip(saved, state.stops)) return setStatus("You're offline. Following your saved trip: directions and warnings keep working, but Clearway can't reroute you or give you alternative routes.", 'warn');
  setStatus(saved ? "You're offline. Directions and warnings keep working for the planned route, but Clearway can't reroute you or offer other routes." : "You're offline. Directions keep working for the planned route, but Clearway can't reroute you.", 'warn');
});
window.addEventListener('online', () => { vecOk = null; if (glOk === false) glOk = null; applyMapLayer(); setStatus('Back online.'); });
loadTrip().then(s => {
  saved = s || null;
  renderSaved();
  if (saved && !navigator.onLine && !shared) openSaved();          // no service at startup: go straight to the saved trip
});
$('#offerNo').addEventListener('click', declineOffer);
$('#closureCheck').checked = store.get('cw.closureCheck', true);
$('#closureCheck').addEventListener('change', e => store.set('cw.closureCheck', e.target.checked));

/* ---------- day / night look ---------- */
const darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
function applyTheme() {
  const pref = store.get('cw.theme', 'auto'), c = map.getCenter(), now = new Date();
  const theme = resolveTheme(pref, { date: now, lat: c.lat, lng: c.lng, prefersDark: !!darkQuery?.matches });
  if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
  store.set('cw.lastTheme', theme);
  const next = pref === 'auto' && nextChange(now, c.lat, c.lng);
  $('#themeNote').textContent = pref === 'night' ? 'Dark all the time, day or night.'
    : pref === 'day' ? 'Light all the time. Auto switches to dark at sunset.'
    : `Dark from sunset to sunrise where you are${next ? `. Switches to ${next.to === 'dark' ? 'dark' : 'light'} at ${next.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}.`;
}
for (const r of document.querySelectorAll('input[name="theme"]')) {
  r.checked = r.value === store.get('cw.theme', 'auto');
  r.addEventListener('change', () => { store.set('cw.theme', r.value); applyTheme(); });
}
applyTheme();
setInterval(applyTheme, 60000);                                     // auto turns dark at sunset, even mid-drive
map.on('moveend', applyTheme);
darkQuery?.addEventListener?.('change', applyTheme);

for (const id of ['speakTurns', 'roadNotes', 'wxCheck']) {
  $('#' + id).checked = store.get('cw.' + id, true);
  $('#' + id).addEventListener('change', e => store.set('cw.' + id, e.target.checked));
}
