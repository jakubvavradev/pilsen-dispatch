/**
 * HUDManager — tactical dispatch interface
 * ========================================
 * Top status bar, left layers and feeds panel, bottom incident ticker,
 * toasts, radar sweep on the FX canvas and keyboard shortcuts.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { el, escapeHtml, hhmmss, humanDuration } from '../core/utils.js';

const FEED_LABELS = {
  transit: 'PMDP · LIVE TRAFFIC',
  stops: 'PMDP · STOPS',
  bikes: 'PILSEN BIKE · GBFS',
  webcams: 'WEBCAMS PLZEN.EU',
  poi: 'OSM / OVERPASS',
};

export class HUDManager {
  constructor({ map }) {
    this.map = map;
    this.topbar = document.getElementById('hud-topbar');
    this.left = document.getElementById('hud-left');
    this.bottom = document.getElementById('hud-bottom');
    this.toastHost = document.getElementById('hud-toasts');
    this.fx = document.getElementById('fx-canvas');
    this.fxCtx = this.fx.getContext('2d');
    this.fps = { frames: 0, last: performance.now(), value: 0 };
    this.sweep = 0;
    this.alerts = [];
  }

  mount() {
    this.buildTopbar();
    this.buildLeftPanel();
    this.buildBottom();
    this.bindEvents();
    this.resizeFx();
    window.addEventListener('resize', () => this.resizeFx());
  }

  /* ------------------------------ topbar ------------------------------ */

  buildTopbar() {
    this.topbar.innerHTML = `
      <div class="tb-brand">PILSEN<span style="color:var(--white)">·</span>DISPATCH
        <small>${CONFIG.city.codename} // 3D TACTICAL</small>
      </div>
      <div class="tb-sep"></div>
      <div class="tb-stat keep" title="vehicles in scene"><b id="tb-veh">0</b><span>UNITS</span></div>
      <div class="tb-stat" title="trams"><b id="tb-tram">0</b><span>TRAM</span></div>
      <div class="tb-stat" title="trolleybuses"><b id="tb-trol">0</b><span>TROLEJ</span></div>
      <div class="tb-stat" title="buses"><b id="tb-bus">0</b><span>BUS</span></div>
      <div class="tb-sep"></div>
      <div class="tb-stat" title="average delay"><b id="tb-delay">0:00</b><span>Ø DELAY</span></div>
      <div class="tb-stat" title="available Pilsen Bike e-bikes"><b id="tb-bikes">0</b><span>E-BIKES</span></div>
      <div class="tb-stat" title="average remaining range of the bike fleet"><b id="tb-batt">—</b><span>Ø RANGE</span></div>
      <div class="tb-stat" title="vehicles in multi-lock"><b id="tb-locks">0</b><span>LOCKS</span></div>
      <div class="tb-stat" title="estimate of bikes currently in motion (GBFS does not publish rentals)">
        <b id="tb-riders">—</b><span>RIDERS</span></div>
      <div class="tb-spacer"></div>
      <div class="tb-stat" title="frame rate"><b id="tb-fps">60</b><span>FPS</span></div>
      <div class="tb-sep"></div>
      <div class="tb-clock-box">
        <div class="tb-clock" id="tb-clock">--:--:--</div>
        <div class="tb-date" id="tb-date">—</div>
      </div>
      <div class="led ok" id="tb-led" title="system status"></div>
    `;
  }

  /* --------------------------- left panel ----------------------------- */

  buildLeftPanel() {
    const layerRows = state.layerDefs
      .map(
        (d) => `
        <div class="layer-row ${state.layers[d.id] ? 'on' : ''}" data-layer="${d.id}"
             style="color: var(--${d.color})" title="${escapeHtml(d.hint)}">
          <span class="lr-box"></span>
          <span class="lr-label">${escapeHtml(d.label)}</span>
          <span class="lr-count" data-count="${d.id}">—</span>
        </div>`,
      )
      .join('');

    this.left.innerHTML = `
      <div class="panel-head">Layers &amp; sources <span class="ph-id">LYR-01</span></div>
      <div class="panel-body">
        <div class="sec">
          <div class="sec-title">Data layers</div>
          ${layerRows}
        </div>

        <div class="sec">
          <div class="sec-title">Feed status</div>
          <div id="feed-list"></div>
          <div class="btn-row" style="margin-top:8px">
            <button class="btn sm" id="btn-reload-poi">LOAD POI</button>
            <button class="btn sm ghost" id="btn-clear-cache">CLEAR CACHE</button>
          </div>
        </div>

        <div class="sec">
          <div class="sec-title">View</div>
          <div class="field">
            <label>TILT <b id="lbl-pitch">${CONFIG.view.pitch}°</b></label>
            <input type="range" id="rng-pitch" min="0" max="78" value="${CONFIG.view.pitch}">
          </div>
          <div class="field">
            <label>ROTATION <b id="lbl-bearing">${CONFIG.view.bearing}°</b></label>
            <input type="range" id="rng-bearing" min="-180" max="180" value="${CONFIG.view.bearing}">
          </div>
          <div class="btn-row">
            <button class="btn sm" id="btn-reset-view">RESET</button>
            <button class="btn sm" id="btn-orbit">ORBIT</button>
            <button class="btn sm ghost" id="btn-audio">${CONFIG.ui.audio ? 'AUDIO ON' : 'AUDIO OFF'}</button>
          </div>
        </div>

        <div class="sec">
          <div class="sec-title">Shortcuts</div>
          <div style="font-family:var(--font-mono);font-size:10px;color:var(--muted);line-height:1.75">
            <div><b style="color:var(--neon)">F</b> follow target · <b style="color:var(--neon)">ESC</b> unlock</div>
            <div><b style="color:var(--neon)">P</b> planner · <b style="color:var(--neon)">H</b> heatmap</div>
            <div><b style="color:var(--neon)">1-5</b> transport modes · <b style="color:var(--neon)">O</b> orbit</div>
            <div><b style="color:var(--neon)">L/R</b> hide panels · <b style="color:var(--neon)">A</b> alarms</div>
            <div><b style="color:var(--neon)">B</b> stop board · <b style="color:var(--neon)">M</b> multi-lock</div>
            <div><b style="color:var(--neon)">G</b> track my location</div>
          </div>
        </div>
      </div>
    `;

    this.left.querySelectorAll('.layer-row').forEach((row) => {
      row.addEventListener('click', () => {
        const id = row.dataset.layer;
        state.toggleLayer(id);
        row.classList.toggle('on', state.layers[id]);
        audio.click();
        if (id === 'buildings') this.map.setBuildings(state.layers[id]);
        if (id === 'poi' && state.layers.poi && !state.pois.length) {
          bus.emit('poi:request', {});
        }
      });
    });

    const pitch = this.left.querySelector('#rng-pitch');
    pitch.addEventListener('input', () => {
      this.map.map.setPitch(Number(pitch.value));
      this.left.querySelector('#lbl-pitch').textContent = `${pitch.value}°`;
    });
    const bearing = this.left.querySelector('#rng-bearing');
    bearing.addEventListener('input', () => {
      this.map.map.setBearing(Number(bearing.value));
      this.left.querySelector('#lbl-bearing').textContent = `${bearing.value}°`;
    });

    this.left.querySelector('#btn-reset-view').addEventListener('click', () => {
      audio.click();
      this.map.stopFollow();
      this.map.map.easeTo({
        center: CONFIG.city.center,
        zoom: CONFIG.view.zoom,
        pitch: CONFIG.view.pitch,
        bearing: CONFIG.view.bearing,
        duration: 900,
      });
    });

    this.orbit = false;
    this.left.querySelector('#btn-orbit').addEventListener('click', (e) => {
      this.orbit = !this.orbit;
      e.currentTarget.classList.toggle('on', this.orbit);
      audio.click();
    });

    this.left.querySelector('#btn-audio').addEventListener('click', (e) => {
      const on = !audio.enabled;
      audio.unlock();
      audio.setEnabled(on);
      e.currentTarget.textContent = on ? 'AUDIO ON' : 'AUDIO OFF';
      if (on) audio.ok();
    });

    this.left.querySelector('#btn-reload-poi').addEventListener('click', () => {
      audio.click();
      state.setLayer('poi', true);
      this.left.querySelector('[data-layer="poi"]').classList.add('on');
      bus.emit('poi:request', { force: true });
    });

    this.left.querySelector('#btn-clear-cache').addEventListener('click', () => {
      Object.keys(localStorage)
        .filter((k) => k.startsWith('pilsen.'))
        .forEach((k) => localStorage.removeItem(k));
      this.toast('CACHE CLEARED — RELOAD FOR NEW DATA', 'warn');
      audio.alert();
    });
  }

  /* ---------------------------- bottom bar ---------------------------- */

  buildBottom() {
    this.bottom.innerHTML = `
      <span style="color:var(--red);letter-spacing:.2em" class="blink">● REC</span>
      <span style="color:var(--muted)">INCIDENTS</span>
      <div class="ticker"><div class="ticker-track" id="ticker-track"></div></div>
      <button class="btn sm" id="btn-geo" title="track my location">◉ LOCATION</button>
      <button class="btn sm" id="btn-alarms">ALARMS <span id="btn-alarms-n"></span></button>
      <button class="btn sm" id="btn-search" title="search places (/)">⌕ SEARCH</button>
      <button class="btn sm ghost" id="btn-panels">PANELS</button>
    `;
    this.bottom.querySelector('#btn-geo').addEventListener('click', () => {
      audio.click();
      if (state.geoTracking) bus.emit('geo:center', {});
      bus.emit('geo:toggle', {});
    });
    this.bottom.querySelector('#btn-alarms').addEventListener('click', () => {
      audio.click();
      bus.emit('alarms:toggle', {});
    });
    this.bottom.querySelector('#btn-search').addEventListener('click', () => {
      audio.click();
      bus.emit('search:toggle', {});
    });
    this.bottom.querySelector('#btn-panels').addEventListener('click', () => {
      audio.click();
      const hidden = document.querySelector('.panel-left').classList.toggle('collapsed');
      document.querySelector('.panel-right').classList.toggle('collapsed', hidden);
    });
  }

  setTicker(items) {
    const track = document.getElementById('ticker-track');
    if (!track) return;
    const content = items.length
      ? items
      : [{ text: 'Traffic running with no reported incidents', severity: 'low' }];
    track.innerHTML = content
      .concat(content)
      .map(
        (a) =>
          `<span class="ticker-item ${a.severity === 'high' ? 'alert' : ''}">` +
          `<b>▸</b> ${escapeHtml(a.text)}</span>`,
      )
      .join('');
  }

  /* ------------------------------ events ------------------------------ */

  bindEvents() {
    bus.on('feed:status', (payload) => {
      // services report status via the bus; here it is stored in state and re-rendered
      state.feeds.set(payload.id, { ...(state.feeds.get(payload.id) ?? {}), ...payload });
      this.renderFeeds();
    });
    bus.on('alerts:update', ({ alerts }) => {
      this.alerts = alerts;
      this.setTicker(alerts);
    });
    bus.on('ui:toast', ({ text, level }) => this.toast(text, level));
    bus.on('alarms:changed', ({ alarms }) => {
      const n = alarms.filter((a) => a.enabled).length;
      const node = document.getElementById('btn-alarms-n');
      if (node) node.textContent = n ? `(${n})` : '';
    });
    bus.on('geo:state', ({ tracking }) => {
      document.getElementById('btn-geo')?.classList.toggle('on', tracking);
    });
    bus.on('locks:changed', ({ locked }) => {
      const node = document.getElementById('tb-locks');
      if (node) {
        node.textContent = locked.length || '0';
        node.parentElement.className = `tb-stat ${locked.length ? 'warn' : ''}`;
      }
    });

    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      const modes = { 1: 'tram', 2: 'trolleybus', 3: 'bus', 4: 'bikes', 5: 'cams' };
      if (modes[k]) {
        state.toggleLayer(modes[k]);
        this.syncLayerRows();
        audio.click();
      } else if (k === 'h') {
        state.toggleLayer('heatmap');
        this.syncLayerRows();
        audio.click();
      } else if (k === 't') {
        state.toggleLayer('trails');
        this.syncLayerRows();
        audio.click();
      } else if (k === 'g') {
        bus.emit('geo:toggle', {});
      } else if (k === 'a') {
        bus.emit('alarms:toggle', {});
      } else if (k === 'b' && state.selection?.kind === 'stop') {
        bus.emit('board:open', { stopId: state.selection.id });
      } else if (k === 'm' && state.selection?.kind === 'vehicle') {
        state.toggleLock(state.selection.id);
        audio.lock();
      } else if (k === '/' || k === 's') {
        e.preventDefault();
        bus.emit('search:toggle', {});
        audio.click();
      } else if (k === 'f') {
        if (state.selection?.kind === 'vehicle') {
          state.setFollow(state.selection.id);
          audio.lock();
        }
      } else if (k === 'o') {
        this.orbit = !this.orbit;
        this.left.querySelector('#btn-orbit')?.classList.toggle('on', this.orbit);
      } else if (k === 'l') {
        document.querySelector('.panel-left').classList.toggle('collapsed');
      } else if (k === 'r') {
        document.querySelector('.panel-right').classList.toggle('collapsed');
      } else if (e.key === 'Escape') {
        state.clearSelection();
        audio.click();
      }
    });
  }

  syncLayerRows() {
    this.left.querySelectorAll('.layer-row').forEach((row) => {
      row.classList.toggle('on', !!state.layers[row.dataset.layer]);
    });
  }

  /* ------------------------------- render ----------------------------- */

  renderFeeds() {
    const host = document.getElementById('feed-list');
    if (!host) return;
    host.innerHTML = [...state.feeds.entries()]
      .map(([id, f]) => {
        const cls = f.state === 'ok' ? 'ok' : f.state === 'sim' ? 'sim' : f.state === 'err' ? 'err' : '';
        const meta =
          f.count != null
            ? `${f.count}${f.latencyMs != null ? ` · ${f.latencyMs}ms` : ''}`
            : f.state === 'load'
              ? '…'
              : '';
        return `
          <div class="feed-row" title="${escapeHtml(String(f.detail ?? ''))}">
            <span class="led ${cls}"></span>
            <b>${FEED_LABELS[id] ?? id.toUpperCase()}</b>
            <span class="fr-meta">${escapeHtml(meta)}</span>
          </div>`;
      })
      .join('');
  }

  updateStats(vehicles, bikes) {
    const byMode = { tram: 0, trolleybus: 0, bus: 0 };
    let delaySum = 0;
    for (const v of vehicles) {
      if (byMode[v.mode] != null) byMode[v.mode]++;
      delaySum += v.delaySec ?? 0;
    }
    const set = (id, val) => {
      const node = document.getElementById(id);
      if (node && node.textContent !== String(val)) node.textContent = val;
    };
    set('tb-veh', vehicles.length);
    set('tb-tram', byMode.tram);
    set('tb-trol', byMode.trolleybus);
    set('tb-bus', byMode.bus);
    const avg = vehicles.length ? delaySum / vehicles.length : 0;
    const delayNode = document.getElementById('tb-delay');
    if (delayNode) {
      delayNode.textContent = humanDuration(Math.abs(avg));
      delayNode.parentElement.className = `tb-stat ${avg > 180 ? 'bad' : avg > 60 ? 'warn' : ''}`;
    }
    const eb = bikes.reduce((a, b) => a + (b.bikes || 0), 0);
    set('tb-bikes', eb);
    const riders = document.getElementById('tb-riders');
    if (riders && state.bikeFleet) {
      const n = state.bikeFleet.riders;
      riders.textContent = n == null ? '—' : `~${n}`;
      riders.parentElement.title =
        n == null
          ? 'rider estimate not available yet — GBFS does not publish rentals, the value will refine during operation'
          : `estimate of bikes in motion: ${n} (of ${state.bikeFleet.fleetPeak} recorded)`;
    }
    const allBikes = bikes.flatMap((b) => b.bikeList ?? []);
    const rangeNode = document.getElementById('tb-batt');
    if (rangeNode) {
      const avg = allBikes.length
        ? Math.round(allBikes.reduce((a, b) => a + (b.rangeM ?? 0) / 1000, 0) / allBikes.length)
        : null;
      rangeNode.textContent = avg == null ? '—' : `${avg} km`;
      rangeNode.parentElement.className = `tb-stat ${avg != null && avg < 25 ? 'bad' : avg != null && avg < 45 ? 'warn' : ''}`;
    }

    // counts next to layer toggles
    const counts = {
      tram: byMode.tram,
      trolleybus: byMode.trolleybus,
      bus: byMode.bus,
      bikes: bikes.length,
      cams: state.cameras.length,
      poi: state.pois.length,
      stops: state.network?.stops?.length ?? 0,
      routes: state.network?.lines?.length ?? 0,
    };
    for (const [id, val] of Object.entries(counts)) {
      const node = this.left.querySelector(`[data-count="${id}"]`);
      if (node) node.textContent = val;
    }
  }

  update(nowMs) {
    // clock with date — in the right corner, updated every second
    const clock = document.getElementById('tb-clock');
    if (clock) {
      const t = hhmmss(Date.now());
      if (clock.textContent !== t) {
        clock.textContent = t;
        const dateNode = document.getElementById('tb-date');
        if (dateNode) {
          dateNode.textContent = new Date().toLocaleDateString('en-GB', {
            weekday: 'short',
            day: 'numeric',
            month: 'numeric',
          });
        }
      }
    }

    // FPS
    this.fps.frames++;
    if (nowMs - this.fps.last > 500) {
      this.fps.value = Math.round((this.fps.frames * 1000) / (nowMs - this.fps.last));
      this.fps.frames = 0;
      this.fps.last = nowMs;
      const node = document.getElementById('tb-fps');
      if (node) {
        node.textContent = this.fps.value;
        node.parentElement.className = `tb-stat ${this.fps.value < 25 ? 'bad' : this.fps.value < 45 ? 'warn' : ''}`;
      }
    }

    if (this.orbit) {
      const m = this.map.map;
      if (!this.map.follow.active) m.setBearing(m.getBearing() + 0.045);
    }

    this.drawFx(nowMs);
  }

  /* -------------------------------- FX -------------------------------- */

  resizeFx() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.fx.width = window.innerWidth * dpr;
    this.fx.height = window.innerHeight * dpr;
    this.fx.style.width = `${window.innerWidth}px`;
    this.fx.style.height = `${window.innerHeight}px`;
    this.fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * Subtle interference over the image. The radar sweep (rotating wedge and
   * concentric circles) is off by default — it obscured the map. It can be
   * brought back via VITE_RADAR=true.
   */
  drawFx(nowMs) {
    const ctx = this.fxCtx;
    const w = window.innerWidth;
    const h = window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    if (CONFIG.ui.radar) this.drawRadar(ctx, w, h, nowMs);

    // occasional glitch stripe
    if (Math.random() < 0.006) {
      const y = Math.random() * h;
      ctx.fillStyle = 'rgba(36,215,255,0.09)';
      ctx.fillRect(0, y, w, 1 + Math.random() * 3);
    }
  }

  drawRadar(ctx, w, h, nowMs) {
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.hypot(w, h) / 2;
    this.sweep = (nowMs / 4200) * Math.PI * 2;

    if (ctx.createConicGradient) {
      const grad = ctx.createConicGradient(this.sweep, cx, cy);
      grad.addColorStop(0, 'rgba(0,255,168,0.10)');
      grad.addColorStop(0.06, 'rgba(0,255,168,0.015)');
      grad.addColorStop(0.12, 'rgba(0,255,168,0)');
      grad.addColorStop(1, 'rgba(0,255,168,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(0,255,168,0.05)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, (radius / 3.4) * i, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /* ------------------------------- toasts ----------------------------- */

  toast(text, level = 'ok', ttl = 3400) {
    const node = el('div', `toast ${level === 'ok' ? '' : level}`, escapeHtml(text));
    this.toastHost.appendChild(node);
    if (level === 'err' || level === 'warn') audio.alert();
    setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => node.remove(), 260);
    }, ttl);
  }
}

export default HUDManager;
