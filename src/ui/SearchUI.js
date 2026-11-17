/**
 * SearchUI — place search
 * =======================
 * One input: stops, bike stations and loaded POIs are matched locally
 * (instant), addresses come from Nominatim. Picking a result flies the camera
 * there; known objects open in the target panel, anything else gets a pin.
 */

import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { debounce, escapeHtml } from '../core/utils.js';

export class SearchUI {
  constructor({ geocoder, map }) {
    this.geocoder = geocoder;
    this.map = map;
    this.root = document.getElementById('hud-search');
    this.items = [];
    this.mount();
  }

  mount() {
    this.root.classList.add('collapsed');
    this.root.innerHTML = `
      <div class="panel-head">Place search <span class="ph-id">FIND-01</span></div>
      <div class="planner-body">
        <div class="io-row">
          <input type="search" id="sr-q" placeholder="Stop, bike station, place or address…" autocomplete="off" style="flex:1">
          <button class="btn sm ghost" id="sr-clear" title="clear pin">✕</button>
        </div>
        <div id="sr-results"></div>
      </div>`;
    this.input = this.root.querySelector('#sr-q');
    this.results = this.root.querySelector('#sr-results');

    const run = debounce(() => this.suggest(), 220);
    this.input.addEventListener('input', run);
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && this.items[0]) this.pick(this.items[0]);
      if (e.key === 'Escape') this.toggle(false);
    });
    this.root.querySelector('#sr-clear').addEventListener('click', () => {
      this.input.value = '';
      this.results.innerHTML = '';
      this.map.setSearchPin(null);
      audio.click();
    });
    bus.on('search:toggle', () => this.toggle());
  }

  toggle(force) {
    const open = force ?? this.root.classList.contains('collapsed');
    this.root.classList.toggle('collapsed', !open);
    if (open) setTimeout(() => this.input.focus(), 50);
  }

  async suggest() {
    const q = this.input.value.trim();
    // ponytail: a slower request can overwrite a newer one; add a sequence check if it shows up
    this.items = q.length < 2 ? [] : await this.geocoder.suggest(q, 8);
    this.results.innerHTML = this.items.length
      ? this.items
          .map(
            (it, i) => `
          <div class="layer-row" data-idx="${i}" style="color:var(--cyan);padding:5px 8px;cursor:pointer">
            <span class="lr-label" style="font-size:12px">${escapeHtml(it.name)}</span>
            <span class="lr-count">${escapeHtml(it.extra ?? it.kind)}</span>
          </div>`,
          )
          .join('')
      : q.length >= 2
        ? '<div style="color:var(--muted);font-family:var(--font-mono);font-size:10.5px;padding:6px 2px">NO MATCH</div>'
        : '';
    this.results.querySelectorAll('[data-idx]').forEach((row) =>
      row.addEventListener('click', () => this.pick(this.items[Number(row.dataset.idx)])),
    );
  }

  pick(it) {
    this.input.value = it.name;
    this.results.innerHTML = '';
    this.map.flyToPoint(it.lon, it.lat, 17);
    audio.ok();
    if (it.id != null && ['stop', 'bike', 'poi'].includes(it.kind)) {
      this.map.setSearchPin(null);
      state.select(it.kind, it.id);
    } else {
      this.map.setSearchPin({ name: it.name, lon: it.lon, lat: it.lat });
    }
  }
}

export default SearchUI;
