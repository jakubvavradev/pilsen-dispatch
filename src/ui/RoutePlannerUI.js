/**
 * RoutePlannerUI — panel multimodální navigace
 * ============================================
 * Zadání start/cíl (našeptávač nebo klik do mapy), parametry jízdy
 * (běh, limity volných 15 minut u Pilsen Bike, maximální chůze)
 * a výpis variant s rozpadem na jednotlivé úseky.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { debounce, escapeHtml, hhmm, humanDuration, mmss } from '../core/utils.js';

const BIKE_POLICIES = [
  {
    id: 'unlimited',
    key: 'A',
    label: 'Bez omezení',
    hint: 'jedna souvislá jízda na kole, délka neřešena (platí se nad 15 min)',
  },
  {
    id: 'single15',
    key: 'B',
    label: 'Max 1× 15 minut zdarma',
    hint: 'jediná výpůjčka, plánováno na 14 min + rezerva na doražení ke stojanu',
  },
  {
    id: 'chain15',
    key: 'C',
    label: 'Chain-riding 2× 15 min',
    hint: 'jízda ke stojanu ve 14. minutě, zaparkovat, po prodlevě půjčit další kolo',
  },
  { id: 'none', key: 'D', label: 'Vypnuto', hint: 'pouze MHD a chůze' },
];

const MODE_CHIP = {
  tram: 'tram',
  trolleybus: 'trolley',
  bus: 'bus',
  regional: 'bus',
  rail: 'rail',
};

/**
 * Režimy cesty. „Vlastní kolo“ jede celou trasu na kole po cyklotrasách
 * a neřeší stanoviště ani volných 15 minut — na rozdíl od Pilsen Bike,
 * kde se kolo musí vyzvednout a vrátit na stanovišti.
 */
const TRAVEL_MODES = [
  { id: 'transit', label: 'MHD + chůze', hint: 'tramvaje, trolejbusy, autobusy a pěší úseky' },
  { id: 'bikeshare', label: 'MHD + Pilsen Bike', hint: 'kombinace se sdílenými elektrokoly' },
  { id: 'ownbike', label: 'Na vlastním kole', hint: 'celá trasa po cyklotrasách a ulicích' },
  { id: 'walk', label: 'Jen pěšky', hint: 'po chodnících a pěšinách' },
];

export class RoutePlannerUI {
  constructor({ router, geocoder, map, geo }) {
    this.router = router;
    this.geocoder = geocoder;
    this.map = map;
    this.geo = geo;
    this.travelMode = 'bikeshare';
    this.root = document.getElementById('hud-planner');
    this.open = false;
    this.mount();
  }

  mount() {
    this.root.classList.add('collapsed');
    this.root.innerHTML = `
      <div class="panel-head">Smart navigace <span class="ph-id">NAV-01</span></div>
      <div class="planner-body">
        <div class="sec" style="padding-left:0;padding-right:0">
          <div class="io-row">
            <span class="io-dot"></span>
            <input type="text" id="pl-from" placeholder="Odkud… (zastávka, adresa, POI)" autocomplete="off">
            <button class="btn sm pick-btn" id="pl-pick-from" title="vybrat klikem do mapy">◎</button>
          </div>
          <div class="io-row">
            <span class="io-dot b"></span>
            <input type="text" id="pl-to" placeholder="Kam…" autocomplete="off">
            <button class="btn sm pick-btn" id="pl-pick-to" title="vybrat klikem do mapy">◎</button>
          </div>
          <div id="pl-suggest"></div>
          <div class="io-row">
            <button class="btn sm ghost" id="pl-swap" title="prohodit">⇅</button>
            <input type="time" id="pl-time" style="flex:1">
            <button class="btn sm" id="pl-now">TEĎ</button>
          </div>
          <div class="btn-row">
            <button class="btn sm wide" id="pl-here">◉ ZAČÍT OD MÉ POLOHY</button>
          </div>
        </div>

        <div class="sec">
          <div class="sec-title">Způsob cesty</div>
          <div class="btn-row">
            ${TRAVEL_MODES.map(
              (m) =>
                `<button class="btn sm ${m.id === 'bikeshare' ? 'on' : ''}" data-mode="${m.id}"
                   title="${escapeHtml(m.hint)}">${escapeHtml(m.label)}</button>`,
            ).join('')}
          </div>
        </div>

        <div class="sec">
          <div class="sec-title">Pilsen Bike — limiter volných 15 min</div>
          ${BIKE_POLICIES.map(
            (p) => `
            <div class="opt-card ${p.id === state.planner.bikePolicy ? 'on' : ''}" data-policy="${p.id}">
              <span class="oc-key">${p.key}</span>
              <span class="oc-txt"><b>${escapeHtml(p.label)}</b><span>${escapeHtml(p.hint)}</span></span>
            </div>`,
          ).join('')}
        </div>

        <div class="sec">
          <div class="sec-title">Parametry</div>
          <div class="btn-row" style="margin-bottom:8px">
            <button class="btn sm ${state.planner.sprint ? 'on' : ''}" id="pl-sprint">
              POPOBĚHNOUT ${CONFIG.routing.sprintSpeedKmh} KM/H
            </button>
            <button class="btn sm ${state.planner.allowTransit ? 'on' : ''}" id="pl-transit">MHD</button>
          </div>
          <div class="field">
            <label>MAX. CHŮZE <b id="pl-walk-lbl">${state.planner.maxWalkM} m</b></label>
            <input type="range" id="pl-walk" min="200" max="2500" step="50" value="${state.planner.maxWalkM}">
          </div>
        </div>

        <div class="sec" style="padding-bottom:4px">
          <button class="btn wide" id="pl-go">▶ VYPOČÍTAT TRASU</button>
        </div>

        <div class="sec" id="pl-shift" hidden>
          <div class="btn-row">
            <button class="btn sm" id="pl-earlier">‹ DŘÍVĚJŠÍ SPOJE</button>
            <button class="btn sm" id="pl-later">POZDĚJŠÍ SPOJE ›</button>
            <button class="btn sm ghost" id="pl-reset-time">TEĎ</button>
          </div>
          <div style="font-family:var(--font-mono);font-size:9.5px;color:var(--muted);margin-top:4px">
            odjezd <b id="pl-shift-at" style="color:var(--cyan)">teď</b>
          </div>
        </div>

        <div id="pl-results"></div>
      </div>
    `;

    this.fromInput = this.root.querySelector('#pl-from');
    this.toInput = this.root.querySelector('#pl-to');
    this.results = this.root.querySelector('#pl-results');
    this.suggestHost = this.root.querySelector('#pl-suggest');

    this.wire();
  }

  wire() {
    const r = this.root;

    bus.on('planner:toggle', () => this.toggle());
    bus.on('planner:set-point', (p) => this.setPoint(p.role, p));
    bus.on('map:picked', ({ role, lon, lat }) => {
      const place = this.geocoder.reverseLocal(lon, lat);
      this.setPoint(role, place);
    });

    r.querySelector('#pl-pick-from').addEventListener('click', () => {
      bus.emit('map:pick-request', { role: 'origin' });
      audio.click();
    });
    r.querySelector('#pl-pick-to').addEventListener('click', () => {
      bus.emit('map:pick-request', { role: 'destination' });
      audio.click();
    });

    r.querySelector('#pl-swap').addEventListener('click', () => {
      const { origin, destination } = state.planner;
      state.patchPlanner({ origin: destination, destination: origin });
      this.fromInput.value = destination?.name ?? '';
      this.toInput.value = origin?.name ?? '';
      audio.click();
    });

    r.querySelector('#pl-now').addEventListener('click', () => {
      r.querySelector('#pl-time').value = '';
      state.patchPlanner({ departAt: null });
      audio.click();
    });
    r.querySelector('#pl-time').addEventListener('change', (e) => {
      if (!e.target.value) return state.patchPlanner({ departAt: null });
      const [h, m] = e.target.value.split(':').map(Number);
      const d = new Date();
      d.setHours(h, m, 0, 0);
      if (d.getTime() < Date.now() - 3600e3) d.setDate(d.getDate() + 1);
      state.patchPlanner({ departAt: d.getTime() });
    });

    r.querySelectorAll('.opt-card').forEach((card) => {
      card.addEventListener('click', () => {
        r.querySelectorAll('.opt-card').forEach((c) => c.classList.remove('on'));
        card.classList.add('on');
        state.patchPlanner({ bikePolicy: card.dataset.policy });
        audio.click();
      });
    });

    r.querySelector('#pl-sprint').addEventListener('click', (e) => {
      const on = !state.planner.sprint;
      state.patchPlanner({ sprint: on });
      e.currentTarget.classList.toggle('on', on);
      audio.click();
    });
    r.querySelector('#pl-transit').addEventListener('click', (e) => {
      const on = !state.planner.allowTransit;
      state.patchPlanner({ allowTransit: on });
      e.currentTarget.classList.toggle('on', on);
      audio.click();
    });

    const walk = r.querySelector('#pl-walk');
    walk.addEventListener('input', () => {
      state.patchPlanner({ maxWalkM: Number(walk.value) });
      r.querySelector('#pl-walk-lbl').textContent = `${walk.value} m`;
    });

    r.querySelector('#pl-here').addEventListener('click', async () => {
      audio.click();
      const btn = r.querySelector('#pl-here');
      btn.textContent = '◉ ZJIŠŤUJI POLOHU…';
      try {
        const pos = await this.geo.once();
        this.setPoint('origin', { name: 'Moje poloha', lon: pos.lon, lat: pos.lat });
        this.geo.start();
      } catch (err) {
        bus.emit('ui:toast', { text: `POLOHA: ${err.message.toUpperCase()}`, level: 'warn' });
      } finally {
        btn.textContent = '◉ ZAČÍT OD MÉ POLOHY';
      }
    });

    r.querySelectorAll('[data-mode]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.travelMode = btn.dataset.mode;
        r.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b === btn));
        this.applyTravelMode();
        audio.click();
      }),
    );

    const shift = (minutes) => {
      const base = state.planner.departAt ?? Date.now();
      const next = Math.max(Date.now() - 3600e3, base + minutes * 60000);
      state.patchPlanner({ departAt: next });
      this.updateShiftLabel();
      audio.click();
      this.run();
    };
    r.querySelector('#pl-earlier').addEventListener('click', () => shift(-15));
    r.querySelector('#pl-later').addEventListener('click', () => shift(15));
    r.querySelector('#pl-reset-time').addEventListener('click', () => {
      state.patchPlanner({ departAt: null });
      r.querySelector('#pl-time').value = '';
      this.updateShiftLabel();
      audio.click();
      this.run();
    });

    r.querySelector('#pl-go').addEventListener('click', () => this.run());

    const suggest = debounce((input, role) => this.showSuggestions(input, role), 220);
    this.fromInput.addEventListener('input', () => suggest(this.fromInput, 'origin'));
    this.toInput.addEventListener('input', () => suggest(this.toInput, 'destination'));
    this.fromInput.addEventListener('keydown', (e) => e.key === 'Enter' && this.run());
    this.toInput.addEventListener('keydown', (e) => e.key === 'Enter' && this.run());
  }

  /** Režim cesty přepne příslušné přepínače pod ním. */
  applyTravelMode() {
    const m = this.travelMode;
    const transit = m === 'transit' || m === 'bikeshare';
    const bikePolicy = m === 'ownbike' ? 'unlimited' : m === 'bikeshare' ? state.planner.bikePolicy || 'chain15' : 'none';
    state.patchPlanner({ allowTransit: transit, bikePolicy, ownBike: m === 'ownbike' });

    const r = this.root;
    r.querySelector('#pl-transit')?.classList.toggle('on', transit);
    r.querySelectorAll('.opt-card').forEach((c) =>
      c.classList.toggle('on', c.dataset.policy === bikePolicy),
    );
    // limiter volných 15 minut dává smysl jen u sdílených kol
    const limiter = r.querySelector('.opt-card')?.closest('.sec');
    if (limiter) limiter.style.opacity = m === 'bikeshare' ? '1' : '0.4';
  }

  toggle(force) {
    this.open = force ?? !this.open;
    this.root.classList.toggle('collapsed', !this.open);
    if (this.open) this.fromInput.focus();
  }

  setPoint(role, place) {
    const point = { name: place.name, lon: place.lon, lat: place.lat };
    state.patchPlanner({ [role === 'origin' ? 'origin' : 'destination']: point });
    (role === 'origin' ? this.fromInput : this.toInput).value = place.name;
    this.toggle(true);
    bus.emit('ui:toast', {
      text: `${role === 'origin' ? 'START' : 'CÍL'}: ${place.name}`,
      level: 'ok',
    });
    if (state.planner.origin && state.planner.destination) this.run();
  }

  async showSuggestions(input, role) {
    const q = input.value.trim();
    if (q.length < 2) {
      this.suggestHost.innerHTML = '';
      return;
    }
    const items = await this.geocoder.suggest(q, 7);
    if (!items.length) {
      this.suggestHost.innerHTML = '';
      return;
    }
    this.suggestHost.innerHTML = `
      <div style="border:1px solid rgba(0,255,168,.2);background:rgba(0,18,18,.92);margin:2px 0 6px">
        ${items
          .map(
            (it, i) => `
          <div class="layer-row" data-idx="${i}" style="color:var(--cyan);padding:5px 8px">
            <span class="lr-label" style="font-size:12px">${escapeHtml(it.name)}</span>
            <span class="lr-count">${escapeHtml(it.extra ?? it.kind)}</span>
          </div>`,
          )
          .join('')}
      </div>`;
    this.suggestHost.querySelectorAll('[data-idx]').forEach((row) => {
      row.addEventListener('click', () => {
        const it = items[Number(row.dataset.idx)];
        this.suggestHost.innerHTML = '';
        this.setPoint(role, it);
      });
    });
  }

  /* ------------------------------- výpočet ---------------------------- */

  async run() {
    const { origin, destination } = state.planner;
    if (!origin || !destination) {
      bus.emit('ui:toast', { text: 'ZADEJ START I CÍL', level: 'warn' });
      return;
    }
    if (this.busy) return;
    this.busy = true;
    this.suggestHost.innerHTML = '';
    state.patchPlanner({ busy: true });
    audio.beep({ freq: 520, dur: 0.05 });

    const setStatus = (text) => {
      this.results.innerHTML = `<div class="tt-empty"><span class="blink">▮</span> ${escapeHtml(text)}</div>`;
    };
    setStatus('STAHUJI ŽIVÉ ODJEZDY PMDP…');

    let itineraries = [];
    try {
      this.router.resetCaches();
      itineraries = await this.router.plan(
        origin,
        destination,
        {
          departAt: state.planner.departAt ?? Date.now(),
          sprint: state.planner.sprint,
          bikePolicy: state.planner.bikePolicy,
          allowTransit: state.planner.allowTransit,
          maxWalkM: state.planner.maxWalkM,
          ownBike: this.travelMode === 'ownbike',
          walkOnly: this.travelMode === 'walk',
        },
        (p) => {
          if (p.phase === 'timetable') {
            setStatus(`ŽIVÝ JÍZDNÍ ŘÁD — ZASTÁVKA ${p.done}/${p.total}`);
          } else if (p.phase === 'streets') {
            setStatus('POČÍTÁM VZDÁLENOSTI PO ULICÍCH…');
          } else if (p.phase === 'geometry') {
            setStatus('KRESLÍM TRASU PO CHODNÍCÍCH A STEZKÁCH…');
          } else {
            setStatus('HLEDÁM NEJRYCHLEJŠÍ KOMBINACI…');
          }
        },
      );
    } catch (err) {
      console.error(err);
      bus.emit('ui:toast', { text: `PLÁNOVAČ SELHAL: ${err.message}`, level: 'err' });
    } finally {
      this.busy = false;
      state.patchPlanner({ busy: false });
    }

    state.patchPlanner({ itineraries });
    this.renderResults(itineraries);
    // posun času má smysl nabídnout, až když je co posouvat
    const shiftBox = this.root.querySelector('#pl-shift');
    if (shiftBox) shiftBox.hidden = !itineraries.length;
    this.updateShiftLabel();

    if (itineraries.length) {
      audio.ok();
      this.selectItinerary(itineraries[0]);
    } else {
      this.results.innerHTML =
        '<div class="tt-empty">TRASA NENALEZENA<br><span style="color:var(--muted)">' +
        'zkus zvětšit max. chůzi, povolit MHD nebo jiný režim kola</span></div>';
      audio.alert();
    }
  }

  /** Popisek u tlačítek „dřívější/pozdější spoje“. */
  updateShiftLabel() {
    const node = this.root.querySelector('#pl-shift-at');
    if (!node) return;
    const at = state.planner.departAt;
    node.textContent = at ? hhmm(at) : 'teď';
  }

  renderResults(list) {
    if (!list.length) return;
    this.results.innerHTML = `
      <div class="sec" style="padding-left:0;padding-right:0">
        <div class="sec-title">Varianty (${list.length})</div>
        ${list.map((it, i) => this.cardHtml(it, i)).join('')}
      </div>`;

    this.results.querySelectorAll('.route-card').forEach((card) => {
      const it = list[Number(card.dataset.idx)];
      card.addEventListener('click', () => this.selectItinerary(it));
      card.addEventListener('mouseleave', () => {
        this.map.setHoverLeg(null);
      });
    });
  }

  cardHtml(it, idx) {
    const chips = it.legs
      .map((leg) => {
        if (leg.mode === 'walk')
          return `<span class="chip walk">⭘ ${Math.round(leg.durationSec / 60)}′</span>`;
        if (leg.mode === 'sprint')
          return `<span class="chip sprint">⇶ BĚH ${Math.round(leg.durationSec / 60)}′</span>`;
        if (leg.mode === 'bike')
          return `<span class="chip bike">🚲 ${Math.round(leg.durationSec / 60)}′</span>`;
        if (leg.mode === 'ownbike')
          return `<span class="chip bike">🚲 vlastní ${Math.round(leg.durationSec / 60)}′</span>`;
        return `<span class="chip ${MODE_CHIP[leg.transitMode] ?? 'bus'}">${escapeHtml(leg.lineLabel)}</span>`;
      })
      .join('<span class="rc-arrow">›</span>');

    const s = it.summary;
    const warn = s.freeWindowRespected === false;

    return `
      <div class="route-card ${idx === 0 ? 'on' : ''}" data-idx="${idx}">
        <div class="rc-head">
          <span class="rc-dur">${humanDuration(it.durationSec)}</span>
          <span class="rc-win">${hhmm(it.departAt)} → ${hhmm(it.arriveAt)}</span>
          <span class="rc-tag">${escapeHtml(it.tag ?? '')}</span>
        </div>
        <div class="rc-chain">${chips}</div>
        <div class="rc-chain" style="padding-top:0;font-size:10px;color:var(--muted)">
          <span>chůze ${s.walkM} m</span>
          ${s.sprintM ? `<span style="color:var(--amber)">· běh ${s.sprintM} m</span>` : ''}
          ${s.bikeM ? `<span style="color:var(--bike)">· kolo ${(s.bikeM / 1000).toFixed(1)} km (${s.bikeRides}×)</span>` : ''}
          <span>· přestupy ${s.transfers}</span>
          ${s.onStreets === false ? '<span style="color:var(--amber)">· úsek odhadem</span>' : ''}
          ${s.maxDelaySec > 60 ? `<span style="color:var(--red)">· zpoždění +${Math.round(s.maxDelaySec / 60)}′</span>` : ''}
          ${warn ? '<span style="color:var(--red)">· PŘES VOLNÝCH 15 MIN</span>' : ''}
          ${s.zoneWarning ? `<span style="color:var(--red)">· ${escapeHtml(s.zoneWarning.toUpperCase())}</span>` : ''}
        </div>
        <div class="rc-legs" data-legs="${idx}" hidden></div>
      </div>`;
  }

  selectItinerary(it) {
    state.patchPlanner({ selectedItinerary: it });
    this.map.setItinerary(it);
    this.map.fitItinerary(it);
    bus.emit('route:selected', { itinerary: it });

    this.results.querySelectorAll('.route-card').forEach((card) => {
      const active = state.planner.itineraries[Number(card.dataset.idx)] === it;
      card.classList.toggle('on', active);
      const host = card.querySelector('.rc-legs');
      if (!host) return;
      host.hidden = !active;
      if (active) {
        host.innerHTML = this.legsHtml(it);
        host.querySelectorAll('[data-leg]').forEach((row) => {
          row.addEventListener('mouseenter', () => this.map.setHoverLeg(Number(row.dataset.leg)));
        });
      }
    });
    audio.click();
  }

  legsHtml(it) {
    return (
      `<div style="padding:2px 9px 10px">` +
      it.legs
        .map((leg, i) => {
          const color =
            leg.mode === 'ownbike'
              ? 'var(--bike)'
              : leg.mode === 'walk'
              ? 'var(--muted)'
              : leg.mode === 'sprint'
                ? 'var(--amber)'
                : leg.mode === 'bike'
                  ? 'var(--bike)'
                  : `var(--${MODE_CHIP[leg.transitMode] === 'trolley' ? 'trolley' : leg.transitMode ?? 'bus'})`;

          let title;
          let detail;

          if (leg.mode === 'transit') {
            title = `${leg.lineLabel} → ${escapeHtml(leg.headsign ?? '')}`;
            detail =
              `${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}<br>` +
              `${leg.stops.length - 1} zastávek · ${humanDuration(leg.durationSec)}` +
              (leg.waitSec > 30 ? ` · čekání ${mmss(leg.waitSec)}` : '') +
              (leg.delaySec > 60
                ? ` · <em>živé zpoždění +${Math.round(leg.delaySec / 60)} min (${leg.delaySec} s)</em>`
                : ' · na čas') +
              (leg.barrierFree === false ? ' · vysokopodlažní' : '') +
              (leg.nightLine ? ' · noční linka' : '');
          } else if (leg.mode === 'bike') {
            title =
              `Pilsen Bike ⚡ ${leg.bike ? `#${escapeHtml(leg.bike.label)}` : 'elektrokolo'}` +
              (leg.sameBike ? ' (totéž kolo)' : '');
            const used = leg.rideSec;
            const pct = Math.min(100, (used / leg.freeWindowSec) * 100);
            detail =
              `${escapeHtml(leg.station.from.name)} → ${escapeHtml(leg.station.to.name)}<br>` +
              (leg.sameBike
                ? `<em>pokračuje se na stejném kole #${escapeHtml(leg.bike?.label ?? '')} — zamknout u stojanu a hned zase odemknout</em><br>`
                : '') +
              (leg.bike ? `zbývající dojezd kola ${Math.round(leg.bike.rangeM / 1000)} km<br>` : '') +
              (leg.zoneWarning
                ? `<em style="color:var(--red)">pozor: trasa vede přes ${escapeHtml(leg.zoneWarning)}</em><br>`
                : '') +
              `${(leg.distanceM / 1000).toFixed(2)} km · jízda ${mmss(used)}` +
              (leg.gapSec ? ` · prodleva na novou výpůjčku ${mmss(leg.gapSec)}` : '') +
              `<div class="free-meter ${pct > 100 ? 'over' : ''}">
                 <span>15′</span><div class="bar"><i style="width:${pct}%"></i></div>
                 <span>${mmss(Math.max(0, leg.freeWindowSec - used))} rezerva</span>
               </div>`;
          } else if (leg.mode === 'ownbike') {
            title = 'Na vlastním kole';
            detail =
              `${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}<br>` +
              `${(leg.distanceM / 1000).toFixed(2)} km · ${mmss(leg.durationSec)}` +
              (leg.onStreets ? ' <em>po cyklotrasách a ulicích</em>' : ' <em>odhad — routování nedostupné</em>');
          } else if (leg.mode === 'sprint') {
            title = `Popoběhnout ${CONFIG.routing.sprintSpeedKmh} km/h`;
            detail = `${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}<br>${Math.round(leg.distanceM)} m · ${mmss(leg.durationSec)} <em>(stíháš přestup)</em>`;
          } else {
            title = 'Chůze';
            detail = `${escapeHtml(leg.from.name)} → ${escapeHtml(leg.to.name)}<br>${Math.round(leg.distanceM)} m · ${mmss(leg.durationSec)}`;
          }

          return `
            <div class="leg" data-leg="${i}">
              <div class="leg-time">${hhmm(leg.departAt)}</div>
              <div class="leg-rail" style="color:${color}"></div>
              <div class="leg-txt"><b style="color:${color}">${title}</b><span>${detail}</span></div>
            </div>`;
        })
        .join('') +
      `<div style="font-family:var(--font-mono);font-size:9.5px;color:var(--muted);padding-top:6px;border-top:1px solid rgba(0,255,168,.1)">
         PŘÍJEZD ${hhmm(it.arriveAt)} · ${it.tripCount ?? 0} živých spojů · výpočet ${it.computeMs} ms
       </div></div>`
    );
  }
}

export default RoutePlannerUI;
