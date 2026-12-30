/**
 * TargetTracker — right panel with details of the tracked target
 * ===============================================================
 *
 * Vehicle   telemetry from the live PMDP feed: speed (derived from movement),
 *           heading, delay in seconds, last and next stop,
 *           vehicle registration number, low-floor access, air conditioning + camera lock.
 * Stop      departure board with live delay, complete list of serving
 *           lines with directions and accessibility information.
 * Bike      Pilsen Bike station with detail of each e-bike and its
 *           range in km. Charge percentage is not shown — the bikes have a range
 *           of 100 km, so it would be the same number twice.
 */

import { tramType } from '../data/tramFleet.js';
import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { escapeHtml, hhmm, signedDelay } from '../core/utils.js';

const MODE_LABEL = {
  tram: 'TRAM',
  trolleybus: 'TROLLEYBUS',
  bus: 'BUS',
};

const MODE_VAR = {
  tram: '--tram',
  trolleybus: '--trolley',
  bus: '--bus',
};

/** Color based on remaining range in kilometers. */
function rangeColor(km) {
  if (km == null) return 'var(--muted)';
  if (km >= 60) return 'var(--neon)';
  if (km >= 30) return 'var(--amber)';
  return 'var(--red)';
}

/** Bike range in whole kilometers. */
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
        <div>‹ NO TARGET LOCKED ›</div>
        <div style="margin-top:10px">CLICK A VEHICLE, STOP,<br>BIKE STATION OR CAMERA</div>
        <div style="margin-top:14px" class="blink">▮ AWAITING SELECTION</div>
      </div>`;
  }

  stopDepartureRefresh() {
    clearInterval(this.departureTimer);
    this.departureTimer = null;
  }

  /* --------------------------- selection routing --------------------- */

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

  /* ------------------------------ vehicle ---------------------------- */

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
    const tram = v.mode === 'tram' ? tramType(v.vehicleNumber) : null;

    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" id="tt-badge" style="background: var(${colorVar})">${escapeHtml(v.label ?? '?')}</div>
        <div class="tt-hero-txt">
          <b id="tt-headsign">${escapeHtml(v.headsign || '—')}</b>
          <span id="tt-sub">${MODE_LABEL[v.mode] ?? v.mode} · VEHICLE ${escapeHtml(v.vehicleNumber ?? '—')}</span>
        </div>
      </div>

      <div class="tt-grid">
        <div class="tt-cell"><span>Speed km/h</span><b id="tt-speed">0</b></div>
        <div class="tt-cell"><span>Heading</span><b id="tt-course">0°</b></div>
        <div class="tt-cell"><span>Delay</span><b id="tt-delay">—</b></div>
        <div class="tt-cell"><span>Route</span><b id="tt-onroute">—</b></div>
      </div>

      <div class="sec">
        <div class="sec-title">Speed profile</div>
        <canvas class="spark" id="tt-spark" width="300" height="34"></canvas>
        <div style="font-family:var(--font-mono);font-size:9px;color:var(--muted);margin-top:2px">
          PMDP feed does not send speed — derived from displacement between reports
        </div>
      </div>

      <div class="sec">
        <div class="sec-title">Position on trip</div>
        <ul class="stoplist" id="tt-stops"></ul>
      </div>

      <div class="sec">
        <div class="sec-title">Vehicle</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);line-height:1.8">
          <div>REG &nbsp;<span style="color:var(--white)">${escapeHtml(v.vehicleNumber ?? '—')}</span></div>
          ${tram ? `<div>TYPE <span style="color:var(--white)">${escapeHtml(tram.name)}${tram.cars > 1 ? ' · coupled pair' : ''}</span></div>` : ''}
          <div>TRIP <span style="color:var(--white)">${escapeHtml(String(v.connectionId ?? '—'))}</span></div>
          <div>ORIGIN <span style="color:var(--white)">${escapeHtml(v.startName ?? '—')}</span></div>
          <div>ACCESS <span style="color:${v.barrierFree ? 'var(--neon)' : 'var(--amber)'}">
            ${v.barrierFree ? 'low-floor' : 'high-floor'}</span></div>
          <div>A/C <span style="color:var(--white)">${v.airConditioned ? 'yes' : 'no'}</span></div>
          <div>SOURCE <span style="color:var(--white)">${escapeHtml(v.source ?? '—')}</span></div>
        </div>
      </div>

      <div class="sec">
        <div class="btn-row">
          <button class="btn ${state.followVehicleId === v.id ? 'on' : ''}" id="tt-lock">
            ${state.followVehicleId === v.id ? 'UNLOCK' : 'LOCK CAMERA'}
          </button>
          <button class="btn ghost" id="tt-center">CENTER</button>
        </div>
        <div class="btn-row" style="margin-top:6px">
          <button class="btn sm ${state.isLocked(v.id) ? 'on' : ''}" id="tt-multilock">
            ${state.isLocked(v.id) ? 'REMOVE FROM MULTI-LOCK' : 'ADD TO MULTI-LOCK'}
          </button>
          <button class="btn sm ghost" id="tt-alarm-delay">DELAY ALARM</button>
        </div>
      </div>
    `;

    this.body.querySelector('#tt-multilock').addEventListener('click', () => {
      const on = state.toggleLock(v.id);
      audio.lock();
      bus.emit('ui:toast', {
        text: on ? `MULTI-LOCK: VEHICLE ${v.vehicleNumber} ADDED` : `MULTI-LOCK: VEHICLE ${v.vehicleNumber} REMOVED`,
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

    // the trip path is fetched in the background — for the stop list and for snapping to the route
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
    onRoute.textContent = v.onRoute ? 'ON ROUTE' : 'GPS';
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
              ${!s.barrierFree ? '<span class="sl-d" title="no step-free access">⚠</span>' : ''}
            </li>`;
        })
        .join('');
    } else {
      html =
        `<li class="next"><span>${escapeHtml(v.nextStopName ?? '—')}</span><span class="sl-t">next</span></li>` +
        `<li><span style="opacity:.6">${escapeHtml(v.lastStopName ?? '—')}</span><span class="sl-t">last</span></li>`;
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

  /* ------------------------------ stop ------------------------------- */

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
          <span>PMDP STOP · ${stop.lines.length} LINES · ${stop.markers.length || 1} POSTS</span>
        </div>
      </div>

      <div class="tt-grid">
        <div class="tt-cell"><span>Step-free</span>
          <b class="${stop.barrierFree ? 'pos' : 'warn'}">${stop.barrierFree ? 'YES' : 'NO'}</b></div>
        <div class="tt-cell"><span>CIS number</span><b style="font-size:13px">${stop.cisNumber ?? '—'}</b></div>
      </div>

      <div class="sec">
        <div class="sec-title">Departures — live <span id="tt-dep-age" style="color:var(--muted);font-size:9px"></span></div>
        <div id="tt-departures"><div class="tt-empty" style="padding:14px"><span class="blink">▮</span> LOADING BOARD…</div></div>
      </div>

      <div class="sec">
        <div class="sec-title">Serving lines</div>
        <div class="rc-chain">${lineChips || '<span style="color:var(--muted)">—</span>'}</div>
      </div>

      <div class="sec">
        <div class="sec-title">Directions</div>
        ${directions || '<span style="color:var(--muted);font-size:11px">—</span>'}
      </div>

      <div class="sec" id="tt-infotexts" hidden></div>

      <div class="sec">
        <div class="btn-row">
          <button class="btn wide" id="tt-board">FULLSCREEN BOARD</button>
        </div>
        <div class="btn-row" style="margin-top:6px">
          <button class="btn sm" id="tt-alarm-dep">DEPARTURE ALARM</button>
          <button class="btn sm" id="tt-alarm-arr">VEHICLE ARRIVAL ALARM</button>
        </div>
      </div>

      <div class="sec btn-row">
        <button class="btn ghost" id="tt-center">CENTER</button>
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

    // info texts (closures, relocations) — shown only when there are any
    this.pmdp
      .stopInfoTexts(stop)
      .then((texts) => {
        const host = this.body.querySelector('#tt-infotexts');
        if (!host || !texts.length || state.selection?.id !== id) return;
        host.hidden = false;
        host.innerHTML =
          '<div class="sec-title" style="color:var(--amber)">Stop information</div>' +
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
        if (host) host.innerHTML = `<div class="tt-empty" style="padding:12px;color:var(--red)">BOARD UNAVAILABLE<br>${escapeHtml(err.message)}</div>`;
      }
    };
    await load();
    this.departureTimer = setInterval(load, 30000);
  }

  renderDepartures(deps) {
    const host = this.body.querySelector('#tt-departures');
    if (!host) return;
    const age = this.body.querySelector('#tt-dep-age');
    if (age) age.textContent = `· updated ${hhmm(Date.now())}`;

    if (!deps.length) {
      host.innerHTML = '<div class="tt-empty" style="padding:12px">NO DEPARTURES</div>';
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
              ${late ? `<em>+${Math.round(d.delaySec / 60)} min (${d.delaySec} s)</em>` : '<span style="color:var(--neon)">on time</span>'}
              · in ${mins} min
              ${d.nightLine ? ' · night' : ''}
              ${d.barrierFree === false ? ' · high-floor' : ''}
            </span>
          </div>
        </div>`;
      })
      .join('');
  }

  /* -------------------------------- bikes ---------------------------- */

  renderBike(id) {
    const s = state.bikeStations.get(id);
    if (!s) return this.renderEmpty();

    const bikes = s.bikeList ?? [];
    const rows =
      bikes
        .map((b) => {
          const km = rangeKm(b);
          // the bar shows range against the vehicle maximum (100 km)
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
        .join('') || '<span style="color:var(--muted);font-size:11px">no bikes at this station</span>';

    const fill = s.capacity ? Math.round((s.bikes / s.capacity) * 100) : null;

    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--bike);font-size:16px">⚡</div>
        <div class="tt-hero-txt">
          <b>${escapeHtml(s.name)}</b>
          <span>PILSEN BIKE · GBFS 3.0 · ${s.virtual ? 'virtual station' : 'dock'}</span>
        </div>
      </div>

      <div class="tt-grid">
        <div class="tt-cell"><span>E-bikes</span><b>${s.bikes}</b></div>
        <div class="tt-cell"><span>Longest range</span>
          <b style="color:${rangeColor(Math.round(s.bestRangeM / 1000))}">${Math.round(s.bestRangeM / 1000)} km</b></div>
        <div class="tt-cell"><span>Free docks</span><b>${s.docks ?? '—'}</b></div>
        <div class="tt-cell"><span>Capacity</span><b>${s.capacity ?? '—'}</b></div>
      </div>

      ${fill != null ? `<div class="sec"><div class="sec-title">Fill level (capacity ${s.capacity})</div>
        <div class="bar"><i style="width:${fill}%"></i></div></div>` : ''}

      <div class="sec">
        <div class="sec-title">Individual bikes — remaining range</div>
        ${rows}
      </div>

      <div class="sec">
        <div class="sec-title">Operational status</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);line-height:1.7">
          <div>RENTING <span style="color:${s.renting ? 'var(--neon)' : 'var(--red)'}">${s.renting ? 'operating' : 'suspended'}</span></div>
          <div>RETURNING <span style="color:${s.returning ? 'var(--neon)' : 'var(--red)'}">${s.returning ? 'operating' : 'suspended'}</span></div>
          ${s.disabled ? `<div>OUT OF SERVICE <span style="color:var(--amber)">${s.disabled} bikes</span></div>` : ''}
          <div>UPDATED <span style="color:var(--white)">${hhmm(s.updatedAt)}</span></div>
        </div>
      </div>

      <div class="sec">
        <div class="btn-row">
          <button class="btn sm wide" id="tt-alarm-bike">BIKE AVAILABILITY ALARM</button>
        </div>
      </div>

      <div class="sec btn-row">
        <button class="btn ghost" id="tt-center">CENTER</button>
      </div>`;
    this.wireCommon({ lon: s.lon, lat: s.lat, name: s.name });
    this.body.querySelector('#tt-alarm-bike').addEventListener('click', () => {
      bus.emit('alarm:compose', { kind: 'bike', stationId: s.id, stationName: s.name, minBikes: 1 });
      audio.ok();
    });
  }

  /* ---------------------------- free bike ---------------------------- */

  renderFreeBike(id) {
    const b = (state.freeBikes ?? []).find((x) => x.id === id);
    if (!b) return this.renderEmpty();
    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--bike);font-size:15px">⚡</div>
        <div class="tt-hero-txt">
          <b>Free bike #${escapeHtml(b.label)}</b>
          <span>PILSEN BIKE · outside station</span>
        </div>
      </div>
      <div class="tt-grid">
        <div class="tt-cell"><span>Range</span>
          <b style="color:${rangeColor(rangeKm(b))}">${rangeKm(b)} km</b></div>
        <div class="tt-cell"><span>Type</span><b style="font-size:12px">${escapeHtml(b.typeName ?? 'Freebike')}</b></div>
      </div>
      <div class="sec">
        <div class="sec-title">Location</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;line-height:1.7;color:var(--muted)">
          <div>POSITION <span style="color:var(--white)">${b.lat.toFixed(5)}, ${b.lon.toFixed(5)}</span></div>
          <div>ZONE <span style="color:${b.parking?.ok ? 'var(--neon)' : 'var(--red)'}">
            ${b.parking?.ok ? 'inside permitted area' : escapeHtml(b.parking?.reason ?? 'outside permitted area')}</span></div>
          ${b.reportedProblem ? '<div style="color:var(--amber)">REPORTED FAULT</div>' : ''}
        </div>
      </div>
      <div class="sec btn-row">
        <button class="btn ghost" id="tt-center">CENTER</button>
      </div>`;
    this.wireCommon({ lon: b.lon, lat: b.lat, name: `Free bike #${b.label}` });
  }

  /* ------------------------------- camera ---------------------------- */

  renderCam(id) {
    const c = this.webcams.byId(id);
    if (!c) return this.renderEmpty();
    this.body.innerHTML = `
      <div class="tt-hero">
        <div class="tt-badge" style="background:var(--cam);font-size:16px">◉</div>
        <div class="tt-hero-txt"><b>${escapeHtml(c.name)}</b><span>${escapeHtml(c.area ?? '')}</span></div>
      </div>
      <div class="tt-grid">
        <div class="tt-cell"><span>Status</span>
          <b class="${c.status === 'live' ? 'pos' : c.status === 'down' ? 'neg' : 'warn'}">
            ${c.status === 'live' ? 'LIVE' : c.status === 'down' ? 'DOWN' : 'VERIFYING'}</b></div>
        <div class="tt-cell"><span>Azimuth</span><b>${Math.round(c.heading ?? 0)}°</b></div>
      </div>
      <div class="sec">
        <div class="sec-title">Source</div>
        <div style="font-family:var(--font-mono);font-size:10px;color:var(--muted);line-height:1.6;word-break:break-all">
          Live HLS stream of the city camera system.<br>
          <a href="${escapeHtml(c.page)}" target="_blank" rel="noopener" style="color:var(--cyan)">operator's page</a>
        </div>
      </div>
      <div class="sec btn-row">
        <button class="btn wide" id="tt-open-cam">OPEN PIP WINDOW</button>
        <button class="btn ghost" id="tt-center">CENTER</button>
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
        <div class="sec-title">OSM detail</div>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--muted);line-height:1.8">
          ${p.tags?.street ? `<div>ADDRESS <span style="color:var(--white)">${escapeHtml(p.tags.street)}</span></div>` : ''}
          ${p.tags?.opening_hours ? `<div>OPEN <span style="color:var(--white)">${escapeHtml(p.tags.opening_hours)}</span></div>` : ''}
          ${p.tags?.phone ? `<div>TEL <span style="color:var(--white)">${escapeHtml(p.tags.phone)}</span></div>` : ''}
          ${p.tags?.website ? `<div>WEB <a style="color:var(--cyan)" target="_blank" rel="noopener" href="${escapeHtml(p.tags.website)}">link</a></div>` : ''}
          <div>OSM <span style="color:var(--white)">${escapeHtml(p.id)}</span></div>
        </div>
      </div>
      <div class="sec btn-row">
        <button class="btn ghost" id="tt-center">CENTER</button>
      </div>`;
    this.wireCommon({ lon: p.lon, lat: p.lat, name: p.name });
  }

  wireCommon(point) {
    this.body.querySelector('#tt-center')?.addEventListener('click', () => {
      this.map.flyToPoint(point.lon, point.lat, 17);
      audio.click();
    });
  }
}

/** Stop times arrive with a fictitious date — shift them to today. */
function shiftToToday(iso) {
  const t = new Date(iso);
  const now = new Date();
  t.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  return t.getTime();
}

export default TargetTracker;
