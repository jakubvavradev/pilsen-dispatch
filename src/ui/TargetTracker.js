/**
 * TargetTracker — pravý panel s detailem sledovaného cíle
 * =======================================================
 *
 * Vozidlo   telemetrie ze živého feedu PMDP: rychlost (dopočítaná z pohybu),
 *           kurz, zpoždění v sekundách, poslední a následující zastávka,
 *           evidenční číslo vozu, nízkopodlažnost, klimatizace + zámek kamery.
 * Zastávka  odjezdová tabule s živým zpožděním, kompletní seznam obsluhujících
 *           linek se směry a informace o bezbariérovosti.
 * Kolo      stanoviště Pilsen Bike s detailem každého elektrokola a jeho
 *           dojezdem v km. Procento nabití se neuvádí — kola mají dojezd
 *           100 km, takže by šlo o totéž číslo dvakrát.
 */

import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { escapeHtml, hhmm, signedDelay } from '../core/utils.js';

const MODE_LABEL = {
  tram: 'TRAMVAJ',
  trolleybus: 'TROLEJBUS',
  bus: 'AUTOBUS',
};

const MODE_VAR = {
  tram: '--tram',
  trolleybus: '--trolley',
  bus: '--bus',
};

/** Barva podle zbývajícího dojezdu v kilometrech. */
function rangeColor(km) {
  if (km == null) return 'var(--muted)';
  if (km >= 60) return 'var(--neon)';
  if (km >= 30) return 'var(--amber)';
  return 'var(--red)';
}

/** Dojezd kola v celých kilometrech. */
const rangeKm = (bike) => Math.round((bike?.rangeM ?? 0) / 1000);

export class TargetTracker {
  constructor({ map, webcams, pmdp }) {
    this.map = map;
    this.webcams = webcams;
    this.pmdp = pmdp;
    this.root = document.getElementById('hud-right');
    this.history = new Map();
    this.departureTimer = null;
    this.mount();
  }

  mount() {
    this.root.innerHTML = `
      <div class="panel-head">Target tracker <span class="ph-id" id="tt-id">IDLE</span></div>
      <div class="panel-body" id="tt-body"></div>
    `;
    this.body = this.root.querySelector('#tt-body');
    this.renderEmpty();

    bus.on('target:select', () => this.render(true));
    bus.on('target:clear', () => {
      this.stopDepartureRefresh();
      this.renderEmpty();
    });
  }

  renderEmpty() {
    this.root.querySelector('#tt-id').textContent = 'IDLE';
    this.body.innerHTML = `
      <div class="tt-empty">
        <div>‹ ŽÁDNÝ CÍL NEUZAMČEN ›</div>
        <div style="margin-top:10px">KLIKNI NA VOZIDLO, ZASTÁVKU,<br>STANOVIŠTĚ KOL NEBO KAMERU</div>
        <div style="margin-top:14px" class="blink">▮ ČEKÁM NA VÝBĚR</div>
      </div>`;
  }

  stopDepartureRefresh() {
    clearInterval(this.departureTimer);
    this.departureTimer = null;
  }

  /* --------------------------- routing výběru ------------------------ */

  render(fromSelection = false) {
    const sel = state.selection;
    this.stopDepartureRefresh();
    if (!sel) return this.renderEmpty();
    if (fromSelection) audio.select();
    this.root.querySelector('#tt-id').textContent = `${sel.kind.toUpperCase()} ${sel.id}`.slice(0, 28);

    if (sel.kind === 'vehicle') return this.renderVehicleShell(sel.id);
    if (sel.kind === 'freebike') return this.renderFreeBike(sel.id);
    if (sel.kind === 'bike') return this.renderBike(sel.id);
    if (sel.kind === 'cam') return this.renderCam(sel.id);
    if (sel.kind === 'stop') return this.renderStop(sel.id);
    if (sel.kind === 'poi') return this.renderPoi(sel.id);
    return this.renderEmpty();
  }

  /* ------------------------------ vozidlo ---------------------------- */

  tick(vehicles) {
    const sel = state.selection;
    if (sel?.kind !== 'vehicle') return;
    const v = vehicles.find((x) => x.id === sel.id);
    if (!v) return;

    let hist = this.history.get(v.id);
    if (!hist) this.history.set(v.id, (hist = []));
    if (!hist.length || performance.now() - hist[hist.length - 1].t > 500) {
      hist.push({ t: performance.now(), v: v.renderSpeedKmh ?? 0 });
      if (hist.length > 90) hist.shift();
    }
    this.patchVehicle(v, hist);
  }

  renderVehicleShell(id) {
    const v = state.vehicles.get(id) ?? this.lastVehicle;
    if (!v) return this.renderEmpty();
    this.lastVehicle = v;
    const colorVar = MODE_VAR[v.mode] ?? '--neon';

    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" id="tt-badge" style="background: var(${colorVar})">${escapeHtml(v.label ?? '?')}</div>
        <div class="tt-hero-txt">
          <b id="tt-headsign">${escapeHtml(v.headsign || '—')}</b>
          <span id="tt-sub">${MODE_LABEL[v.mode] ?? v.mode} · VŮZ ${escapeHtml(v.vehicleNumber ?? '—')}</span>
        </div>
      </div>

      <div class="tt-grid">
        <div class="tt-cell"><span>Rychlost km/h</span><b id="tt-speed">0</b></div>
        <div class="tt-cell"><span>Kurz</span><b id="tt-course">0°</b></div>
        <div class="tt-cell"><span>Zpoždění</span><b id="tt-delay">—</b></div>
        <div class="tt-cell"><span>Trasa</span><b id="tt-onroute">—</b></div>
      </div>

      <div class="sec">
        <div class="sec-title">Profil rychlosti</div>
        <canvas class="spark" id="tt-spark" width="300" height="34"></canvas>
        <div style="font-family:var(--font-mono);font-size:9px;color:var(--muted);margin-top:2px">
          feed PMDP rychlost neposílá — dopočítáno z posunu mezi hlášeními
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">Poloha na kurzu</div>
        <ul class="stoplist" id="tt-stops"></ul>
      </div>

      <div class="sec">
        <div class="sec-title">Vůz</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);line-height:1.8">
          <div>EVČ &nbsp;<span style="color:var(--white)">${escapeHtml(v.vehicleNumber ?? '—')}</span></div>
          <div>KURZ <span style="color:var(--white)">${escapeHtml(String(v.connectionId ?? '—'))}</span></div>
          <div>VÝCHOZÍ <span style="color:var(--white)">${escapeHtml(v.startName ?? '—')}</span></div>
          <div>PŘÍSTUP <span style="color:${v.barrierFree ? 'var(--neon)' : 'var(--amber)'}">
            ${v.barrierFree ? 'nízkopodlažní' : 'vysokopodlažní'}</span></div>
          <div>KLIMA <span style="color:var(--white)">${v.airConditioned ? 'ano' : 'ne'}</span></div>
          <div>ZDROJ <span style="color:var(--white)">${escapeHtml(v.source ?? '—')}</span></div>
        </div>
      </div>

      <div class="sec">
        <div class="btn-row">
          <button class="btn ${state.followVehicleId === v.id ? 'on' : ''}" id="tt-lock">
            ${state.followVehicleId === v.id ? 'ODEMKNOUT' : 'UZAMKNOUT KAMERU'}
          </button>
          <button class="btn ghost" id="tt-center">CENTROVAT</button>
        </div>
        <div class="btn-row" style="margin-top:6px">
          <button class="btn sm ${state.isLocked(v.id) ? 'on' : ''}" id="tt-multilock">
            ${state.isLocked(v.id) ? 'ODEPNOUT Z MULTI-LOCK' : 'PŘIDAT DO MULTI-LOCK'}
          </button>
          <button class="btn sm ghost" id="tt-alarm-delay">ALARM NA ZPOŽDĚNÍ</button>
        </div>
      </div>
    `;

    this.body.querySelector('#tt-multilock').addEventListener('click', () => {
      const on = state.toggleLock(v.id);
      audio.lock();
      bus.emit('ui:toast', {
        text: on ? `MULTI-LOCK: PŘIDÁN VŮZ ${v.vehicleNumber}` : `MULTI-LOCK: ODEBRÁN VŮZ ${v.vehicleNumber}`,
        level: 'ok',
      });
      this.render();
    });
    this.body.querySelector('#tt-alarm-delay').addEventListener('click', () => {
      bus.emit('alarm:compose', { kind: 'delay', lineName: v.label, minDelayMin: 5 });
      audio.ok();
    });

    this.body.querySelector('#tt-lock').addEventListener('click', () => {
      state.setFollow(state.followVehicleId === v.id ? null : v.id);
      audio.lock();
      this.render();
    });
    this.body.querySelector('#tt-center').addEventListener('click', () => {
      const cur = state.vehicles.get(v.id) ?? v;
      this.map.flyToPoint(cur.lon, cur.lat, 16.8);
      audio.click();
    });

    // trasa spoje se dotáhne na pozadí — kvůli seznamu zastávek i snapu na trasu
    if (v.connectionId != null) bus.emit('vehicle:path-request', { vehicle: v });
  }

  patchVehicle(v, hist) {
    const q = (sel) => this.body.querySelector(sel);
    const speed = q('#tt-speed');
    if (!speed) return this.renderVehicleShell(v.id);

    speed.textContent = Math.round(v.renderSpeedKmh ?? 0);
    q('#tt-course').textContent = `${Math.round(v.bearing ?? 0)}°`;

    const delayNode = q('#tt-delay');
    delayNode.textContent = signedDelay(v.delaySec ?? 0);
    delayNode.className = (v.delaySec ?? 0) >= 180 ? 'neg' : (v.delaySec ?? 0) >= 60 ? 'warn' : 'pos';

    const onRoute = q('#tt-onroute');
    onRoute.textContent = v.onRoute ? 'PO TRASE' : 'GPS';
    onRoute.className = v.onRoute ? 'pos' : 'warn';

    q('#tt-headsign').textContent = v.headsign || '—';

    const path = this.pmdp?.pathCache?.get(v.connectionId);
    const list = q('#tt-stops');
    let html;
    if (path?.stops?.length) {
      const next = Math.max(0, v.nextStopIndex ?? 0);
      html = path.stops
        .slice(next, next + 6)
        .map((s, i) => {
          const t = s.departureTime ?? s.arrivalTime;
          const time = t ? hhmm(shiftToToday(t) + (v.delaySec ?? 0) * 1000) : '—';
          return `<li class="${i === 0 ? 'next' : ''}">
              <span>${escapeHtml(s.name)}</span>
              <span class="sl-t">${time}</span>
              ${!s.barrierFree ? '<span class="sl-d" title="bez bezbariérového přístupu">⚠</span>' : ''}
            </li>`;
        })
        .join('');
    } else {
      html =
        `<li class="next"><span>${escapeHtml(v.nextStopName ?? '—')}</span><span class="sl-t">další</span></li>` +
        `<li><span style="opacity:.6">${escapeHtml(v.lastStopName ?? '—')}</span><span class="sl-t">poslední</span></li>`;
    }
    if (list.dataset.sig !== html) {
      list.innerHTML = html;
      list.dataset.sig = html;
    }

    this.drawSpark(q('#tt-spark'), hist);
  }

  drawSpark(canvas, hist) {
    if (!canvas || hist.length < 2) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const max = Math.max(20, ...hist.map((p) => p.v));

    ctx.strokeStyle = 'rgba(0,255,168,0.12)';
    ctx.beginPath();
    ctx.moveTo(0, h - 1);
    ctx.lineTo(w, h - 1);
    ctx.stroke();

    ctx.beginPath();
    hist.forEach((p, i) => {
      const x = (i / (hist.length - 1)) * w;
      const y = h - (p.v / max) * (h - 4) - 2;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.strokeStyle = '#24d7ff';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(36,215,255,0.7)';
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.fillStyle = 'rgba(36,215,255,0.6)';
    ctx.font = '9px "Share Tech Mono", monospace';
    ctx.fillText(`${Math.round(max)} km/h`, 2, 9);
  }

  /* ------------------------------ zastávka --------------------------- */

  async renderStop(id) {
    const stop = state.network?.stopById?.get(id);
    if (!stop) return this.renderEmpty();

    const lineChips = stop.lines
      .map(
        (l) =>
          `<span class="chip ${l.mode === 'trolleybus' ? 'trolley' : l.mode}" title="${escapeHtml(
            (l.directions ?? []).map((d) => `${d.from} → ${d.to}`).join(' | '),
          )}">${escapeHtml(l.name)}</span>`,
      )
      .join('');

    const directions = stop.lines
      .flatMap((l) => (l.directions ?? []).map((d) => ({ line: l, d })))
      .slice(0, 14)
      .map(
        ({ line, d }) =>
          `<div class="leg" style="padding:3px 2px">
             <div class="leg-time" style="width:26px">${escapeHtml(line.name)}</div>
             <div class="leg-rail" style="color:var(${MODE_VAR[line.mode] ?? '--neon'})"></div>
             <div class="leg-txt"><span>${escapeHtml(d.from)} → ${escapeHtml(d.to)}</span></div>
           </div>`,
      )
      .join('');

    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--neon);font-size:15px">◎</div>
        <div class="tt-hero-txt">
          <b>${escapeHtml(stop.name)}</b>
          <span>ZASTÁVKA PMDP · ${stop.lines.length} LINEK · ${stop.markers.length || 1} SLOUPKŮ</span>
        </div>
      </div>

      <div class="tt-grid">
        <div class="tt-cell"><span>Bezbariérová</span>
          <b class="${stop.barrierFree ? 'pos' : 'warn'}">${stop.barrierFree ? 'ANO' : 'NE'}</b></div>
        <div class="tt-cell"><span>Číslo CIS</span><b style="font-size:13px">${stop.cisNumber ?? '—'}</b></div>
      </div>

      <div class="sec">
        <div class="sec-title">Odjezdy — živě <span id="tt-dep-age" style="color:var(--muted);font-size:9px"></span></div>
        <div id="tt-departures"><div class="tt-empty" style="padding:14px"><span class="blink">▮</span> NAČÍTÁM TABULI…</div></div>
      </div>

      <div class="sec">
        <div class="sec-title">Obsluhující linky</div>
        <div class="rc-chain">${lineChips || '<span style="color:var(--muted)">—</span>'}</div>
      </div>

      <div class="sec">
        <div class="sec-title">Směry</div>
        ${directions || '<span style="color:var(--muted);font-size:11px">—</span>'}
      </div>

      <div class="sec" id="tt-infotexts" hidden></div>

      <div class="sec">
        <div class="btn-row">
          <button class="btn wide" id="tt-board">CELOOBRAZOVKOVÁ TABULE</button>
        </div>
        <div class="btn-row" style="margin-top:6px">
          <button class="btn sm" id="tt-alarm-dep">ALARM NA ODJEZD</button>
          <button class="btn sm" id="tt-alarm-arr">ALARM NA PŘÍJEZD VOZU</button>
        </div>
      </div>

      <div class="sec btn-row">
        <button class="btn" id="tt-as-origin">ODSUD</button>
        <button class="btn" id="tt-as-dest">SEM</button>
        <button class="btn ghost" id="tt-center">CENTROVAT</button>
      </div>`;

    this.wireCommon({ lon: stop.lon, lat: stop.lat, name: stop.name });

    this.body.querySelector('#tt-board').addEventListener('click', () => {
      bus.emit('board:open', { stopId: stop.id });
    });
    this.body.querySelector('#tt-alarm-dep').addEventListener('click', () => {
      bus.emit('alarm:compose', { kind: 'departure', stopId: stop.stopId, stopName: stop.name, leadMin: 5 });
      audio.ok();
    });
    this.body.querySelector('#tt-alarm-arr').addEventListener('click', () => {
      bus.emit('alarm:compose', { kind: 'arrival', stopId: stop.stopId, stopName: stop.name, withinMin: 2 });
      audio.ok();
    });

    // informační texty (výluky, přemístění) — zobrazí se, jen když nějaké jsou
    this.pmdp
      .stopInfoTexts(stop)
      .then((texts) => {
        const host = this.body.querySelector('#tt-infotexts');
        if (!host || !texts.length || state.selection?.id !== id) return;
        host.hidden = false;
        host.innerHTML =
          '<div class="sec-title" style="color:var(--amber)">Informace k zastávce</div>' +
          texts
            .map(
              (t) =>
                `<div style="font-size:11px;line-height:1.5;color:var(--white);border-left:2px solid var(--amber);padding-left:7px;margin:4px 0">
                   ${t.title ? `<b>${escapeHtml(t.title)}</b><br>` : ''}${escapeHtml(t.text)}
                 </div>`,
            )
            .join('');
      })
      .catch(() => {});

    const load = async () => {
      if (state.selection?.id !== id) return this.stopDepartureRefresh();
      try {
        const deps = await this.pmdp.departures(stop, { maxResults: 10 });
        this.renderDepartures(deps);
      } catch (err) {
        const host = this.body.querySelector('#tt-departures');
        if (host) host.innerHTML = `<div class="tt-empty" style="padding:12px;color:var(--red)">TABULE NEDOSTUPNÁ<br>${escapeHtml(err.message)}</div>`;
      }
    };
    await load();
    this.departureTimer = setInterval(load, 30000);
  }

  renderDepartures(deps) {
    const host = this.body.querySelector('#tt-departures');
    if (!host) return;
    const age = this.body.querySelector('#tt-dep-age');
    if (age) age.textContent = `· aktualizováno ${hhmm(Date.now())}`;

    if (!deps.length) {
      host.innerHTML = '<div class="tt-empty" style="padding:12px">ŽÁDNÉ ODJEZDY</div>';
      return;
    }

    host.innerHTML = deps
      .map((d) => {
        const late = d.delaySec >= 60;
        const mins = Math.max(0, Math.round((d.departureAt + d.delaySec * 1000 - Date.now()) / 60000));
        return `
        <div class="leg" style="padding:5px 2px">
          <div class="leg-time" style="width:34px;color:var(${MODE_VAR[d.mode] ?? '--neon'});font-weight:700">
            ${escapeHtml(d.lineName)}
          </div>
          <div class="leg-rail" style="color:var(${MODE_VAR[d.mode] ?? '--neon'})"></div>
          <div class="leg-txt">
            <b>${escapeHtml(d.headsign ?? '—')}</b>
            <span>
              ${hhmm(d.departureAt)}
              ${late ? `<em>+${Math.round(d.delaySec / 60)} min (${d.delaySec} s)</em>` : '<span style="color:var(--neon)">na čas</span>'}
              · za ${mins} min
              ${d.nightLine ? ' · noční' : ''}
              ${d.barrierFree === false ? ' · vysokopodlažní' : ''}
            </span>
          </div>
        </div>`;
      })
      .join('');
  }

  /* -------------------------------- kola ----------------------------- */

  renderBike(id) {
    const s = state.bikeStations.get(id);
    if (!s) return this.renderEmpty();

    const bikes = s.bikeList ?? [];
    const rows =
      bikes
        .map((b) => {
          const km = rangeKm(b);
          // pruh ukazuje dojezd proti maximu vozu (100 km)
          const fill = Math.min(100, (km / ((b.maxRangeM ?? 100000) / 1000)) * 100);
          return `
          <div style="display:flex;align-items:center;gap:7px;padding:4px 0;font-family:var(--font-mono);font-size:10.5px">
            <span style="color:var(--bike);min-width:52px">#${escapeHtml(b.label)}</span>
            <div class="bar" style="flex:1;border-color:rgba(176,107,255,.3)">
              <i style="width:${fill}%;background:${rangeColor(km)};box-shadow:0 0 8px ${rangeColor(km)}"></i>
            </div>
            <span style="color:${rangeColor(km)};min-width:56px;text-align:right">${km} km</span>
          </div>`;
        })
        .join('') || '<span style="color:var(--muted);font-size:11px">na stanovišti není žádné kolo</span>';

    const fill = s.capacity ? Math.round((s.bikes / s.capacity) * 100) : null;

    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--bike);font-size:16px">⚡</div>
        <div class="tt-hero-txt">
          <b>${escapeHtml(s.name)}</b>
          <span>PILSEN BIKE · GBFS 3.0 · ${s.virtual ? 'virtuální stanoviště' : 'stojan'}</span>
        </div>
      </div>

      <div class="tt-grid">
        <div class="tt-cell"><span>Elektrokol</span><b>${s.bikes}</b></div>
        <div class="tt-cell"><span>Nejdelší dojezd</span>
          <b style="color:${rangeColor(Math.round(s.bestRangeM / 1000))}">${Math.round(s.bestRangeM / 1000)} km</b></div>
        <div class="tt-cell"><span>Volné doky</span><b>${s.docks ?? '—'}</b></div>
        <div class="tt-cell"><span>Kapacita</span><b>${s.capacity ?? '—'}</b></div>
      </div>

      ${fill != null ? `<div class="sec"><div class="sec-title">Naplnění (kapacita ${s.capacity})</div>
        <div class="bar"><i style="width:${fill}%"></i></div></div>` : ''}

      <div class="sec">
        <div class="sec-title">Jednotlivá kola — zbývající dojezd</div>
        ${rows}
      </div>

      <div class="sec">
        <div class="sec-title">Provozní stav</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);line-height:1.7">
          <div>PŮJČOVÁNÍ <span style="color:${s.renting ? 'var(--neon)' : 'var(--red)'}">${s.renting ? 'v provozu' : 'zastaveno'}</span></div>
          <div>VRACENÍ <span style="color:${s.returning ? 'var(--neon)' : 'var(--red)'}">${s.returning ? 'v provozu' : 'zastaveno'}</span></div>
          ${s.disabled ? `<div>MIMO PROVOZ <span style="color:var(--amber)">${s.disabled} kol</span></div>` : ''}
          <div>AKTUALIZACE <span style="color:var(--white)">${hhmm(s.updatedAt)}</span></div>
        </div>
      </div>

      <div class="sec">
        <div class="btn-row">
          <button class="btn sm wide" id="tt-alarm-bike">ALARM NA DOSTUPNOST KOL</button>
        </div>
      </div>

      <div class="sec btn-row">
        <button class="btn" id="tt-as-origin">ODSUD</button>
        <button class="btn" id="tt-as-dest">SEM</button>
        <button class="btn ghost" id="tt-center">CENTROVAT</button>
      </div>`;
    this.wireCommon({ lon: s.lon, lat: s.lat, name: s.name });
    this.body.querySelector('#tt-alarm-bike').addEventListener('click', () => {
      bus.emit('alarm:compose', { kind: 'bike', stationId: s.id, stationName: s.name, minBikes: 1 });
      audio.ok();
    });
  }

  /* ---------------------------- volné kolo --------------------------- */

  renderFreeBike(id) {
    const b = (state.freeBikes ?? []).find((x) => x.id === id);
    if (!b) return this.renderEmpty();
    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--bike);font-size:15px">⚡</div>
        <div class="tt-hero-txt">
          <b>Volné kolo #${escapeHtml(b.label)}</b>
          <span>PILSEN BIKE · mimo stanoviště</span>
        </div>
      </div>
      <div class="tt-grid">
        <div class="tt-cell"><span>Dojezd</span>
          <b style="color:${rangeColor(rangeKm(b))}">${rangeKm(b)} km</b></div>
        <div class="tt-cell"><span>Typ</span><b style="font-size:12px">${escapeHtml(b.typeName ?? 'Freebike')}</b></div>
      </div>
      <div class="sec">
        <div class="sec-title">Umístění</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;line-height:1.7;color:var(--muted)">
          <div>POZICE <span style="color:var(--white)">${b.lat.toFixed(5)}, ${b.lon.toFixed(5)}</span></div>
          <div>ZÓNA <span style="color:${b.parking?.ok ? 'var(--neon)' : 'var(--red)'}">
            ${b.parking?.ok ? 'v povolené oblasti' : escapeHtml(b.parking?.reason ?? 'mimo povolenou oblast')}</span></div>
          ${b.reportedProblem ? '<div style="color:var(--amber)">NAHLÁŠENÁ ZÁVADA</div>' : ''}
        </div>
      </div>
      <div class="sec btn-row">
        <button class="btn" id="tt-as-origin">ODSUD</button>
        <button class="btn ghost" id="tt-center">CENTROVAT</button>
      </div>`;
    this.wireCommon({ lon: b.lon, lat: b.lat, name: `Volné kolo #${b.label}` });
  }

  /* ------------------------------- kamera ---------------------------- */

  renderCam(id) {
    const c = this.webcams.byId(id);
    if (!c) return this.renderEmpty();
    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--cam);font-size:16px">◉</div>
        <div class="tt-hero-txt"><b>${escapeHtml(c.name)}</b><span>${escapeHtml(c.area ?? '')}</span></div>
      </div>
      <div class="tt-grid">
        <div class="tt-cell"><span>Stav</span>
          <b class="${c.status === 'live' ? 'pos' : c.status === 'down' ? 'neg' : 'warn'}">
            ${c.status === 'live' ? 'LIVE' : c.status === 'down' ? 'MIMO' : 'OVĚŘUJI'}</b></div>
        <div class="tt-cell"><span>Azimut</span><b>${Math.round(c.heading ?? 0)}°</b></div>
      </div>
      <div class="sec">
        <div class="sec-title">Zdroj</div>
        <div style="font-family:var(--font-mono);font-size:10px;color:var(--muted);line-height:1.6;word-break:break-all">
          Živý HLS stream městského kamerového systému.<br>
          <a href="${escapeHtml(c.page)}" target="_blank" rel="noopener" style="color:var(--cyan)">stránka provozovatele</a>
        </div>
      </div>
      <div class="sec btn-row">
        <button class="btn wide" id="tt-open-cam">OTEVŘÍT PIP OKNO</button>
        <button class="btn ghost" id="tt-center">CENTROVAT</button>
      </div>`;
    this.body.querySelector('#tt-open-cam').addEventListener('click', () => {
      bus.emit('cctv:open', { id: c.id });
      audio.ok();
    });
    this.wireCommon({ lon: c.lon, lat: c.lat, name: c.name });
  }

  /* --------------------------------- POI ----------------------------- */

  renderPoi(id) {
    const p = state.pois.find((x) => x.id === id);
    if (!p) return this.renderEmpty();
    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:rgb(${p.color.join(',')});font-size:17px">${p.glyph}</div>
        <div class="tt-hero-txt"><b>${escapeHtml(p.name)}</b><span>${escapeHtml(p.tags?.kind ?? p.category)}</span></div>
      </div>
      <div class="sec">
        <div class="sec-title">Detail OSM</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);line-height:1.8">
          ${p.tags?.street ? `<div>ADRESA <span style="color:var(--white)">${escapeHtml(p.tags.street)}</span></div>` : ''}
          ${p.tags?.opening_hours ? `<div>OTEVŘENO <span style="color:var(--white)">${escapeHtml(p.tags.opening_hours)}</span></div>` : ''}
          ${p.tags?.phone ? `<div>TEL <span style="color:var(--white)">${escapeHtml(p.tags.phone)}</span></div>` : ''}
          ${p.tags?.website ? `<div>WEB <a style="color:var(--cyan)" target="_blank" rel="noopener" href="${escapeHtml(p.tags.website)}">odkaz</a></div>` : ''}
          <div>OSM <span style="color:var(--white)">${escapeHtml(p.id)}</span></div>
        </div>
      </div>
      <div class="sec btn-row">
        <button class="btn" id="tt-as-origin">ODSUD</button>
        <button class="btn" id="tt-as-dest">SEM</button>
        <button class="btn ghost" id="tt-center">CENTROVAT</button>
      </div>`;
    this.wireCommon({ lon: p.lon, lat: p.lat, name: p.name });
  }

  wireCommon(point) {
    this.body.querySelector('#tt-center')?.addEventListener('click', () => {
      this.map.flyToPoint(point.lon, point.lat, 17);
      audio.click();
    });
    this.body.querySelector('#tt-as-origin')?.addEventListener('click', () => {
      bus.emit('planner:set-point', { role: 'origin', ...point });
      audio.ok();
    });
    this.body.querySelector('#tt-as-dest')?.addEventListener('click', () => {
      bus.emit('planner:set-point', { role: 'destination', ...point });
      audio.ok();
    });
  }
}

/** Časy zastávek přicházejí s fiktivním datem — posuneme je na dnešek. */
function shiftToToday(iso) {
  const t = new Date(iso);
  const now = new Date();
  t.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  return t.getTime();
}

export default TargetTracker;
