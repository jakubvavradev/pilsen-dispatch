/**
 * AlarmPanel — user alarm management
 * ==================================
 * Slide-out panel with a list of rules and a form for new ones.
 * Quick add also works from the stop detail or the bike station
 * (the `alarm:compose` event pre-fills the target).
 */

import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { ALARM_KINDS } from '../engine/AlarmEngine.js';
import { escapeHtml, hhmm } from '../core/utils.js';

const DAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

export class AlarmPanel {
  constructor({ engine, map }) {
    this.engine = engine;
    this.map = map;
    this.open = false;
    this.draft = null;
    this.root = document.createElement('section');
    this.root.className = 'alarms collapsed';
    this.root.id = 'hud-alarms';
    document.getElementById('hud').appendChild(this.root);
    this.mount();
  }

  mount() {
    this.render();
    bus.on('alarms:toggle', () => this.toggle());
    bus.on('alarms:changed', () => this.render());
    bus.on('alarm:compose', (patch) => {
      this.draft = { ...patch };
      this.toggle(true);
      this.render();
    });
    bus.on('alarm:fired', ({ alarm, text }) => {
      audio.alert();
      bus.emit('ui:toast', { text: `⏰ ${text}`, level: 'warn' });
      this.notify(alarm, text);
      this.render();
    });
  }

  toggle(force) {
    this.open = force ?? !this.open;
    this.root.classList.toggle('collapsed', !this.open);
    if (this.open) this.render();
  }

  /**
   * System notification, if the user has allowed it.
   * The Notification API is only available in a secure context (https or
   * localhost) — on a NAS served over plain http it silently drops out
   * and the alarm stays with the toast and sound.
   */
  notify(alarm, text) {
    if (!('Notification' in window) || !window.isSecureContext) return;
    if (Notification.permission === 'granted') {
      new Notification('PILSEN DISPATCH', { body: text, tag: alarm.id });
    }
  }

  async requestNotifications() {
    if (!('Notification' in window)) {
      bus.emit('ui:toast', { text: 'BROWSER DOES NOT SUPPORT NOTIFICATIONS', level: 'warn' });
      return;
    }
    if (!window.isSecureContext) {
      bus.emit('ui:toast', {
        text: 'NOTIFICATIONS REQUIRE HTTPS — ALARMS USE TOAST AND SOUND',
        level: 'warn',
      });
      return;
    }
    const res = await Notification.requestPermission();
    bus.emit('ui:toast', {
      text: res === 'granted' ? 'SYSTEM NOTIFICATIONS ENABLED' : 'NOTIFICATIONS DENIED',
      level: res === 'granted' ? 'ok' : 'warn',
    });
  }

  /* ------------------------------ render ----------------------------- */

  render() {
    const alarms = this.engine.alarms;
    const active = alarms.filter((a) => a.enabled).length;

    this.root.innerHTML = `
      <div class="panel-head">
        Alarms <span class="ph-id">${active}/${alarms.length} ACTIVE</span>
      </div>
      <div class="alarms-body">
        <div class="sec" style="padding-left:0;padding-right:0">
          <div class="btn-row">
            <button class="btn sm" data-new="departure">+ DEPARTURE</button>
            <button class="btn sm" data-new="arrival">+ VEHICLE ARRIVAL</button>
            <button class="btn sm" data-new="delay">+ DELAY</button>
            <button class="btn sm" data-new="bike">+ BIKES</button>
          </div>
        </div>
        ${this.draft ? this.formHtml(this.draft) : ''}
        <div class="sec" style="padding-left:0;padding-right:0">
          <div class="sec-title">Rules</div>
          ${alarms.length ? alarms.map((a) => this.rowHtml(a)).join('') : '<div style="color:var(--muted);font-size:11px;padding:4px 2px">none yet</div>'}
        </div>
        <div class="sec" style="padding-left:0;padding-right:0">
          <button class="btn sm ghost wide" id="al-notify">
            ENABLE SYSTEM NOTIFICATIONS${window.isSecureContext ? '' : ' (REQUIRES HTTPS)'}
          </button>
        </div>
      </div>`;

    this.wire();
  }

  rowHtml(a) {
    const kind = ALARM_KINDS[a.kind] ?? { icon: '•', label: a.kind };
    return `
      <div class="alarm-row ${a.enabled ? 'on' : 'off'}" data-id="${a.id}">
        <span class="al-icon">${kind.icon}</span>
        <div class="al-txt">
          <b>${escapeHtml(kind.label)}</b>
          <span>${escapeHtml(this.engine.describe(a))}</span>
          ${a.firedCount ? `<span style="color:var(--amber)">fired ${a.firedCount}× · last at ${hhmm(a.lastFiredAt)}</span>` : ''}
        </div>
        <button class="btn sm ghost" data-act="toggle" data-id="${a.id}">${a.enabled ? 'ON' : 'OFF'}</button>
        <button class="btn sm danger" data-act="del" data-id="${a.id}">✕</button>
      </div>`;
  }

  formHtml(d) {
    const kind = d.kind ?? 'departure';
    const stops = state.network?.stops ?? [];
    const stations = [...state.bikeStations.values()];

    const stopSelect = (selected) =>
      `<select id="al-stop">${stops
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, 'cs'))
        .map((s) => `<option value="${s.stopId}" ${String(s.stopId) === String(selected) ? 'selected' : ''}>${escapeHtml(s.name)}</option>`)
        .join('')}</select>`;

    const stationSelect = (selected) =>
      `<select id="al-station">${stations
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, 'cs'))
        .map((s) => `<option value="${s.id}" ${String(s.id) === String(selected) ? 'selected' : ''}>${escapeHtml(s.name)}</option>`)
        .join('')}</select>`;

    let specific = '';
    if (kind === 'departure') {
      specific = `
        <div class="field"><label>STOP</label>${stopSelect(d.stopId)}</div>
        <div class="field"><label>LINE <b>optional</b></label>
          <input type="text" id="al-line" placeholder="e.g. 4 (empty = all)" value="${escapeHtml(d.lineName ?? '')}"></div>
        <div class="field"><label>DIRECTION CONTAINS <b>optional</b></label>
          <input type="text" id="al-headsign" placeholder="e.g. Bory" value="${escapeHtml(d.headsign ?? '')}"></div>
        <div class="field"><label>NOTIFY <b id="al-lead-lbl">${d.leadMin ?? 5} min ahead</b></label>
          <input type="range" id="al-lead" min="1" max="30" value="${d.leadMin ?? 5}"></div>`;
    } else if (kind === 'arrival') {
      specific = `
        <div class="field"><label>STOP</label>${stopSelect(d.stopId)}</div>
        <div class="field"><label>LINE <b>optional</b></label>
          <input type="text" id="al-line" placeholder="e.g. 2" value="${escapeHtml(d.lineName ?? '')}"></div>
        <div class="field"><label>TRIGGER WHEN WITHIN <b id="al-within-lbl">${d.withinMin ?? 2} min</b></label>
          <input type="range" id="al-within" min="1" max="15" value="${d.withinMin ?? 2}"></div>`;
    } else if (kind === 'delay') {
      specific = `
        <div class="field"><label>LINE <b>optional</b></label>
          <input type="text" id="al-line" placeholder="empty = any" value="${escapeHtml(d.lineName ?? '')}"></div>
        <div class="field"><label>DELAY OVER <b id="al-delay-lbl">${d.minDelayMin ?? 5} min</b></label>
          <input type="range" id="al-delay" min="1" max="30" value="${d.minDelayMin ?? 5}"></div>`;
    } else {
      specific = `
        <div class="field"><label>STATION</label>${stationSelect(d.stationId)}</div>
        <div class="field"><label>AT LEAST BIKES <b id="al-bikes-lbl">${d.minBikes ?? 1}</b></label>
          <input type="range" id="al-bikes" min="1" max="20" value="${d.minBikes ?? 1}"></div>
        <div class="field"><label>RANGE AT LEAST <b id="al-range-lbl">${d.minRangeKm != null ? d.minRangeKm + ' km' : 'ignore'}</b></label>
          <input type="range" id="al-range" min="0" max="100" step="5" value="${d.minRangeKm ?? 0}"></div>`;
    }

    return `
      <div class="sec alarm-form" style="padding-left:0;padding-right:0">
        <div class="sec-title">New alarm — ${escapeHtml(ALARM_KINDS[kind]?.label ?? kind)}</div>
        ${specific}
        <div class="field"><label>COUNTS ONLY AFTER <b>time</b></label>
          <input type="time" id="al-after" value="${escapeHtml(d.afterTime ?? '')}"></div>
        <div class="field"><label>AND NO LATER THAN <b>optional</b></label>
          <input type="time" id="al-before" value="${escapeHtml(d.beforeTime ?? '')}"></div>
        <div class="btn-row" style="margin:6px 0">
          <button class="btn sm ${d.onlyFirst ? 'on' : ''}" id="al-first">FIRST OCCURRENCE ONLY</button>
          <button class="btn sm ${d.repeat === 'once' ? 'on' : ''}" id="al-once">ONE-TIME</button>
        </div>
        <div class="days">
          ${DAY_LABELS.map(
            (lbl, i) =>
              `<button class="day ${(d.days ?? [0, 1, 2, 3, 4, 5, 6]).includes(i) ? 'on' : ''}" data-day="${i}">${lbl}</button>`,
          ).join('')}
        </div>
        <div class="btn-row" style="margin-top:8px">
          <button class="btn" id="al-save">SAVE ALARM</button>
          <button class="btn ghost" id="al-cancel">CANCEL</button>
        </div>
      </div>`;
  }

  /* ------------------------------- wiring ---------------------------- */

  wire() {
    const r = this.root;

    r.querySelectorAll('[data-new]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const kind = btn.dataset.new;
        const sel = state.selection;
        this.draft = { kind };
        // pre-fill from the current selection
        if (kind === 'bike' && sel?.kind === 'bike') {
          const st = state.bikeStations.get(sel.id);
          if (st) Object.assign(this.draft, { stationId: st.id, stationName: st.name });
        } else if ((kind === 'departure' || kind === 'arrival') && sel?.kind === 'stop') {
          const stop = state.network?.stopById?.get(sel.id);
          if (stop) Object.assign(this.draft, { stopId: stop.stopId, stopName: stop.name });
        }
        audio.click();
        this.render();
      }),
    );

    r.querySelector('#al-notify')?.addEventListener('click', () => this.requestNotifications());

    r.querySelectorAll('[data-act]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const { act, id } = btn.dataset;
        if (act === 'del') this.engine.remove(id);
        else if (act === 'toggle') {
          const a = this.engine.alarms.find((x) => x.id === id);
          this.engine.update(id, { enabled: !a.enabled, firedCount: a.enabled ? a.firedCount : 0 });
        }
        audio.click();
      }),
    );

    r.querySelectorAll('.alarm-row').forEach((row) =>
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const a = this.engine.alarms.find((x) => x.id === row.dataset.id);
        if (!a) return;
        const stop = a.stopId != null ? state.network?.stopByNumericId?.get(a.stopId) : null;
        const st = a.stationId != null ? state.bikeStations.get(String(a.stationId)) : null;
        const target = stop ?? st;
        if (target) this.map.flyToPoint(target.lon, target.lat, 16.6);
      }),
    );

    if (!this.draft) return;
    const d = this.draft;

    const bindRange = (id, key, fmt) => {
      const el = r.querySelector(`#${id}`);
      const lbl = r.querySelector(`#${id}-lbl`);
      el?.addEventListener('input', () => {
        d[key] = Number(el.value);
        if (lbl) lbl.textContent = fmt(Number(el.value));
      });
    };
    bindRange('al-lead', 'leadMin', (v) => `${v} min ahead`);
    bindRange('al-within', 'withinMin', (v) => `${v} min`);
    bindRange('al-delay', 'minDelayMin', (v) => `${v} min`);
    bindRange('al-bikes', 'minBikes', (v) => String(v));
    bindRange('al-range', 'minRangeKm', (v) => (v ? `${v} km` : 'ignore'));

    r.querySelector('#al-line')?.addEventListener('input', (e) => (d.lineName = e.target.value.trim()));
    r.querySelector('#al-headsign')?.addEventListener('input', (e) => (d.headsign = e.target.value.trim()));
    r.querySelector('#al-after')?.addEventListener('change', (e) => (d.afterTime = e.target.value));
    r.querySelector('#al-before')?.addEventListener('change', (e) => (d.beforeTime = e.target.value));

    r.querySelector('#al-first')?.addEventListener('click', (e) => {
      d.onlyFirst = !d.onlyFirst;
      e.currentTarget.classList.toggle('on', d.onlyFirst);
    });
    r.querySelector('#al-once')?.addEventListener('click', (e) => {
      d.repeat = d.repeat === 'once' ? 'always' : 'once';
      e.currentTarget.classList.toggle('on', d.repeat === 'once');
    });
    r.querySelectorAll('.day').forEach((btn) =>
      btn.addEventListener('click', () => {
        const day = Number(btn.dataset.day);
        d.days = d.days ?? [0, 1, 2, 3, 4, 5, 6];
        const i = d.days.indexOf(day);
        if (i >= 0) d.days.splice(i, 1);
        else d.days.push(day);
        btn.classList.toggle('on', d.days.includes(day));
      }),
    );

    r.querySelector('#al-cancel')?.addEventListener('click', () => {
      this.draft = null;
      this.render();
    });

    r.querySelector('#al-save')?.addEventListener('click', () => {
      const stopSel = r.querySelector('#al-stop');
      const stationSel = r.querySelector('#al-station');
      if (stopSel) {
        d.stopId = Number(stopSel.value);
        d.stopName = state.network?.stopByNumericId?.get(d.stopId)?.name ?? '';
      }
      if (stationSel) {
        d.stationId = stationSel.value;
        d.stationName = state.bikeStations.get(String(d.stationId))?.name ?? '';
      }
      // zero on the slider means "ignore"
      if (!d.minRangeKm) d.minRangeKm = null;

      this.engine.add(d);
      this.draft = null;
      audio.ok();
      bus.emit('ui:toast', { text: 'ALARM SAVED', level: 'ok' });
      this.render();
    });
  }
}

export default AlarmPanel;
