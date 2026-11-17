/**
 * DepartureBoard — fullscreen departure board for a stop
 * ======================================================
 * Mode for a big screen: large type, live delay, countdown and rotation
 * of info texts. Refreshes every 20 s, closes with Esc or the button.
 */

import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { escapeHtml, hhmm, hhmmss } from '../core/utils.js';

const MODE_VAR = { tram: '--tram', trolleybus: '--trolley', bus: '--bus' };

export class DepartureBoard {
  constructor({ pmdp }) {
    this.pmdp = pmdp;
    this.stop = null;
    this.timer = null;
    this.clockTimer = null;
    this.root = document.createElement('div');
    this.root.className = 'depboard';
    this.root.hidden = true;
    document.body.appendChild(this.root);

    bus.on('board:open', ({ stopId }) => this.open(stopId));
    bus.on('board:close', () => this.close());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.root.hidden) this.close();
    });
  }

  async open(stopId) {
    const stop =
      state.network?.stopById?.get(stopId) ?? state.network?.stopByNumericId?.get(Number(stopId));
    if (!stop) return;
    this.stop = stop;
    this.root.hidden = false;
    this.root.innerHTML = `
      <div class="db-head">
        <div class="db-name">${escapeHtml(stop.name)}</div>
        <div class="db-meta">
          <span>${stop.barrierFree ? '♿ step-free' : 'no step-free access'}</span>
          <span>· lines ${escapeHtml(stop.lineNames.join(' · '))}</span>
        </div>
        <div class="db-clock" id="db-clock">--:--:--</div>
        <button class="btn db-close" id="db-close">CLOSE ✕</button>
      </div>
      <div class="db-info" id="db-info" hidden></div>
      <div class="db-rows" id="db-rows">
        <div class="db-loading blink">LOADING DEPARTURES…</div>
      </div>
      <div class="db-foot">
        <span>PILSEN TACTICAL DISPATCH · live data PMDP</span>
        <span id="db-age">—</span>
      </div>`;

    this.root.querySelector('#db-close').addEventListener('click', () => this.close());
    audio.ok();

    this.tickClock();
    this.clockTimer = setInterval(() => this.tickClock(), 1000);
    await this.refresh();
    this.timer = setInterval(() => this.refresh(), 20000);
    this.loadInfoTexts();
  }

  close() {
    clearInterval(this.timer);
    clearInterval(this.clockTimer);
    this.timer = this.clockTimer = null;
    this.root.hidden = true;
    this.root.innerHTML = '';
    this.stop = null;
    audio.click();
  }

  tickClock() {
    const el = this.root.querySelector('#db-clock');
    if (el) el.textContent = hhmmss(Date.now());
    // countdowns are recalculated every second, even when the data stays the same
    this.root.querySelectorAll('[data-at]').forEach((node) => {
      const mins = Math.round((Number(node.dataset.at) - Date.now()) / 60000);
      node.textContent = mins <= 0 ? '<1' : String(mins);
      node.classList.toggle('now', mins <= 1);
    });
  }

  async loadInfoTexts() {
    if (!this.stop) return;
    try {
      const texts = await this.pmdp.stopInfoTexts(this.stop);
      const host = this.root.querySelector('#db-info');
      if (!host || !texts.length) return;
      host.hidden = false;
      host.innerHTML = texts
        .map((t) => `<div class="db-info-row">⚠ ${escapeHtml([t.title, t.text].filter(Boolean).join(' — '))}</div>`)
        .join('');
    } catch {
      /* info texts are a bonus */
    }
  }

  async refresh() {
    if (!this.stop) return;
    const host = this.root.querySelector('#db-rows');
    if (!host) return;
    try {
      const deps = await this.pmdp.departures(this.stop, { maxResults: 14 });
      if (!this.stop) return;
      host.innerHTML = deps.length
        ? deps.map((d) => this.rowHtml(d)).join('')
        : '<div class="db-loading">NO MORE DEPARTURES</div>';
      const age = this.root.querySelector('#db-age');
      if (age) age.textContent = `updated ${hhmm(Date.now())}`;
      this.tickClock();
    } catch (err) {
      host.innerHTML = `<div class="db-loading" style="color:var(--red)">BOARD UNAVAILABLE — ${escapeHtml(err.message)}</div>`;
    }
  }

  rowHtml(d) {
    const at = d.departureAt + d.delaySec * 1000;
    const late = d.delaySec >= 60;
    return `
      <div class="db-row">
        <div class="db-line" style="background:var(${MODE_VAR[d.mode] ?? '--neon'})">${escapeHtml(d.lineName)}</div>
        <div class="db-dest">
          ${escapeHtml(d.headsign ?? '—')}
          ${d.via ? `<span class="db-via">${escapeHtml(d.via)}</span>` : ''}
        </div>
        <div class="db-time">
          ${hhmm(d.departureAt)}
          ${late ? `<span class="db-late">+${Math.round(d.delaySec / 60)}</span>` : ''}
        </div>
        <div class="db-eta"><span data-at="${at}">–</span><small>min</small></div>
        <div class="db-flags">
          ${d.barrierFree === false ? '<span title="high-floor">▲</span>' : '<span class="ok" title="low-floor">♿</span>'}
          ${d.nightLine ? '<span title="night line">☾</span>' : ''}
        </div>
      </div>`;
  }
}

export default DepartureBoard;
