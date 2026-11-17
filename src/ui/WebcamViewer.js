/**
 * WebcamViewer — PIP windows for live city cameras
 * ================================================
 * Up to 4 simultaneously running HLS streams from webkamery.plzen.eu, draggable with the mouse,
 * with an OSD (name, timecode, coordinates, player state). Clicking the image
 * centres the map on the camera point, double-clicking switches the window to a large preview.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import state from '../core/State.js';
import audio from './AudioFX.js';
import { timecode } from '../api/WebcamService.js';
import { escapeHtml } from '../core/utils.js';

export class WebcamViewer {
  constructor({ webcams, map }) {
    this.webcams = webcams;
    this.map = map;
    this.dock = document.getElementById('hud-cctv');
    this.windows = new Map();

    bus.on('cctv:open', ({ id }) => this.open(id));
    bus.on('cctv:close', ({ id }) => this.close(id));
    bus.on('target:select', ({ kind, id }) => {
      if (kind === 'cam') this.open(id);
    });

    setInterval(() => this.updateOsd(), 1000);
  }

  async open(id) {
    if (this.windows.has(id)) return this.flash(id);
    const cam = this.webcams.byId(id);
    if (!cam) return;

    if (this.windows.size >= CONFIG.api.webcams.maxWindows) {
      this.close(this.windows.keys().next().value);
      bus.emit('ui:toast', {
        text: `LIMIT ${CONFIG.api.webcams.maxWindows} WINDOWS — CLOSING OLDEST`,
        level: 'warn',
      });
    }

    const node = document.createElement('div');
    node.className = 'cctv-window';
    node.innerHTML = `
      <div class="cctv-head">
        <span class="rec">●</span>
        <b>${escapeHtml(cam.name)}</b>
        <span class="cc-big" title="enlarge">⛶</span>
        <span class="cc-x" title="close">✕</span>
      </div>
      <div class="cctv-view">
        <div class="cctv-mount" style="position:absolute;inset:0"></div>
        <div class="cctv-osd">
          <div class="row">
            <span data-osd="id">${escapeHtml(cam.area ?? cam.name)}</span>
            <span data-osd="mode">CONNECTING…</span>
          </div>
          <div class="row">
            <span data-osd="tc">--:--:--</span>
            <span data-osd="geo">${cam.lat.toFixed(4)} ${cam.lon.toFixed(4)}</span>
          </div>
        </div>
      </div>`;
    this.dock.appendChild(node);

    const modeEl = node.querySelector('[data-osd="mode"]');
    const mount = node.querySelector('.cctv-mount');

    const feed = await this.webcams.attach(cam, mount, {
      onState: (s, detail) => {
        if (s === 'playing') {
          modeEl.textContent = 'LIVE';
          modeEl.style.color = 'var(--neon)';
        } else {
          modeEl.textContent = `ERROR — ${String(detail ?? '').toUpperCase()}`;
          modeEl.style.color = 'var(--red)';
        }
      },
    });

    node.querySelector('.cc-x').addEventListener('click', (e) => {
      e.stopPropagation();
      this.close(id);
    });
    node.querySelector('.cc-big').addEventListener('click', (e) => {
      e.stopPropagation();
      node.classList.toggle('big');
      audio.click();
    });
    node.querySelector('.cctv-view').addEventListener('click', () => {
      this.map.flyToPoint(cam.lon, cam.lat, 17.2);
      audio.click();
    });
    this.makeDraggable(node, node.querySelector('.cctv-head'));

    this.windows.set(id, { node, feed, cam });
    state.openCams = [...this.windows.keys()];
    audio.ok();
  }

  close(id) {
    const w = this.windows.get(id);
    if (!w) return;
    w.feed?.stop?.();
    w.node.remove();
    this.windows.delete(id);
    state.openCams = [...this.windows.keys()];
    audio.click();
  }

  flash(id) {
    const w = this.windows.get(id);
    if (!w) return;
    w.node.style.outline = '2px solid var(--neon)';
    setTimeout(() => (w.node.style.outline = ''), 320);
  }

  updateOsd() {
    const tc = timecode();
    for (const { node } of this.windows.values()) {
      const el = node.querySelector('[data-osd="tc"]');
      if (el) el.textContent = tc;
    }
  }

  makeDraggable(node, handle) {
    let start = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('cc-x') || e.target.classList.contains('cc-big')) return;
      const rect = node.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top };
      node.style.position = 'fixed';
      node.style.left = `${rect.left}px`;
      node.style.top = `${rect.top}px`;
      node.style.zIndex = 60;
      handle.setPointerCapture(e.pointerId);
      handle.style.cursor = 'grabbing';
    });
    handle.addEventListener('pointermove', (e) => {
      if (!start) return;
      node.style.left = `${Math.max(4, start.left + e.clientX - start.x)}px`;
      node.style.top = `${Math.max(4, start.top + e.clientY - start.y)}px`;
    });
    const end = (e) => {
      if (!start) return;
      start = null;
      handle.style.cursor = 'grab';
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {
        /* the pointer may already have been released */
      }
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
}

export default WebcamViewer;
