/**
 * Map3DController
 * ===============
 * MapLibre GL (podklad, 3D zástavba) + deck.gl (všechny live vrstvy).
 *
 * Obsahuje:
 *   • generátor „dark tactical“ stylu nad OpenMapTiles dlaždicemi
 *   • 3D vozidla jako extrudované chevrony orientované podle kurzu
 *   • světelné stopy (TripsLayer), predikční vektory, heatmapu hustoty
 *   • Target Tracking kameru (third-person follow)
 *   • vykreslení naplánované trasy
 */

import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import {
  IconLayer,
  PathLayer,
  PolygonLayer,
  ScatterplotLayer,
  SolidPolygonLayer,
  TextLayer,
} from '@deck.gl/layers';
import { TripsLayer } from '@deck.gl/geo-layers';
import { HeatmapLayer } from '@deck.gl/aggregation-layers';

import CONFIG, { modeColor } from '../config.js';
import bus from '../core/EventBus.js';
import state from '../core/State.js';
import { clamp, lerpAngle, hhmm } from '../core/utils.js';
import { buildVehicleGeometry, modelHeight, modelLength } from './VehicleModels.js';

/* ===================== styl podkladové mapy =========================== */

/**
 * Paleta podkladu. Držíme se tmavého tónu, ale ne tak tmavého, aby město
 * splynulo s pozadím — zástavba a silnice musí být čitelné i vedle svítících
 * vektorů deck.gl.
 */
const C = {
  bg: '#04090c',
  water: '#06222c',
  waterLine: '#10485a',
  green: '#08201a',
  land: '#081519',
  building: '#0e2f3b',
  buildingMid: '#164a5b',
  buildingTop: '#1f6d80',
  roadMinor: '#14383a',
  road: '#1a5450',
  roadMajor: '#226b62',
  motorway: '#2d8f7f',
  rail: '#3a2f55',
  label: '#63e8c4',
  labelHalo: '#020a08',
};

function buildTacticalStyle() {
  return {
    version: 8,
    name: 'PILSEN TACTICAL',
    glyphs: CONFIG.map.glyphsUrl,
    sources: {
      omt: { type: 'vector', url: CONFIG.map.tilesUrl },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': C.bg } },
      {
        id: 'landcover',
        type: 'fill',
        source: 'omt',
        'source-layer': 'landcover',
        paint: { 'fill-color': C.green, 'fill-opacity': 0.55 },
      },
      {
        id: 'landuse',
        type: 'fill',
        source: 'omt',
        'source-layer': 'landuse',
        paint: { 'fill-color': C.land, 'fill-opacity': 0.6 },
      },
      {
        id: 'water',
        type: 'fill',
        source: 'omt',
        'source-layer': 'water',
        paint: { 'fill-color': C.water, 'fill-opacity': 0.9 },
      },
      {
        id: 'waterway',
        type: 'line',
        source: 'omt',
        'source-layer': 'waterway',
        paint: { 'line-color': C.waterLine, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 16, 3] },
      },
      /* --- silnice: tenké neonové vektory --- */
      {
        id: 'road-minor',
        type: 'line',
        source: 'omt',
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track']]],
        minzoom: 12,
        paint: {
          'line-color': C.roadMinor,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 12, 0.3, 18, 6],
        },
      },
      {
        id: 'road-secondary',
        type: 'line',
        source: 'omt',
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['secondary', 'tertiary']]],
        paint: {
          'line-color': C.road,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 10, 0.5, 18, 10],
        },
      },
      {
        id: 'road-primary',
        type: 'line',
        source: 'omt',
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['primary', 'trunk']]],
        paint: {
          'line-color': C.roadMajor,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 9, 0.8, 18, 14],
        },
      },
      {
        id: 'road-motorway',
        type: 'line',
        source: 'omt',
        'source-layer': 'transportation',
        filter: ['==', ['get', 'class'], 'motorway'],
        paint: {
          'line-color': C.motorway,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 8, 1, 18, 18],
          'line-opacity': 0.9,
        },
      },
      {
        id: 'rail',
        type: 'line',
        source: 'omt',
        'source-layer': 'transportation',
        filter: ['==', ['get', 'class'], 'rail'],
        minzoom: 11,
        paint: {
          'line-color': '#38304f',
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.4, 18, 3],
          'line-dasharray': [3, 2],
        },
      },
      /* --- 3D zástavba --- */
      {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'omt',
        'source-layer': 'building',
        minzoom: 13,
        paint: {
          'fill-extrusion-color': [
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'render_height'], 8],
            0, C.building,
            18, C.buildingMid,
            45, C.buildingTop,
            90, '#2a8ba0',
          ],
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.9,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      /* --- popisky --- */
      {
        id: 'label-place',
        type: 'symbol',
        source: 'omt',
        'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'suburb', 'neighbourhood', 'quarter']]],
        layout: {
          'text-field': ['coalesce', ['get', 'name:cs'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 9, 16, 14],
          'text-letter-spacing': 0.22,
          'text-transform': 'uppercase',
          'text-max-width': 8,
        },
        paint: {
          'text-color': C.label,
          'text-halo-color': C.labelHalo,
          'text-halo-width': 1.6,
          'text-opacity': 0.75,
        },
      },
      {
        id: 'label-street',
        type: 'symbol',
        source: 'omt',
        'source-layer': 'transportation_name',
        minzoom: 15,
        layout: {
          'text-field': ['coalesce', ['get', 'name:cs'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10,
          'symbol-placement': 'line',
          'text-letter-spacing': 0.1,
        },
        paint: {
          'text-color': '#2f8d7a',
          'text-halo-color': C.labelHalo,
          'text-halo-width': 1.2,
          'text-opacity': 0.6,
        },
      },
    ],
  };
}

/**
 * Má se zapnout MSAA?
 *
 * Multisamplovaný WebGL kontext je v softwarových rendererech (SwiftShader,
 * llvmpipe — typicky VM, vzdálená plocha, headless prohlížeč) rozbitý:
 * MapLibre hlásí, že vrstvy vykreslil, ale plátno zůstane černé. Proto se
 * antialiasing zapíná jen tam, kde je pod rukama skutečná GPU.
 */
function preferAntialias() {
  const cfg = CONFIG.map.antialias;
  if (cfg !== 'auto') return cfg === true || cfg === 'true';
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return false;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    if (!renderer) return false; // neznámý renderer → raději bez MSAA
    return !/swiftshader|llvmpipe|software|basic render|microsoft basic/i.test(renderer);
  } catch {
    return false;
  }
}

/* ========================= ikony (procedurální) ======================== */

/** Vygeneruje atlas ikon do canvasu — žádné externí assety. */
function makeIconAtlas() {
  const size = 64;
  const glyphs = ['cam', 'bike', 'pin-a', 'pin-b'];
  const canvas = document.createElement('canvas');
  canvas.width = size * glyphs.length;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  glyphs.forEach((g, i) => {
    const x = i * size;
    ctx.save();
    ctx.translate(x + size / 2, size / 2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';

    if (g === 'cam') {
      ctx.beginPath();
      ctx.moveTo(-20, -10);
      ctx.lineTo(8, -10);
      ctx.lineTo(8, 10);
      ctx.lineTo(-20, 10);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(8, -4);
      ctx.lineTo(20, -12);
      ctx.lineTo(20, 12);
      ctx.lineTo(8, 4);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-6, 0, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (g === 'bike') {
      ctx.beginPath();
      ctx.arc(-11, 6, 8, 0, Math.PI * 2);
      ctx.moveTo(19, 6);
      ctx.arc(11, 6, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-11, 6);
      ctx.lineTo(0, -8);
      ctx.lineTo(11, 6);
      ctx.moveTo(0, -8);
      ctx.lineTo(6, -14);
      ctx.stroke();
    } else {
      // špendlík: A = start (kruh), B = cíl (trojúhelník)
      ctx.beginPath();
      ctx.moveTo(0, 22);
      ctx.lineTo(-13, -4);
      ctx.lineTo(13, -4);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      if (g === 'pin-a') ctx.arc(0, -12, 11, 0, Math.PI * 2);
      else {
        ctx.moveTo(0, -24);
        ctx.lineTo(12, -2);
        ctx.lineTo(-12, -2);
        ctx.closePath();
      }
      ctx.fill();
    }
    ctx.restore();
  });

  const mapping = {};
  glyphs.forEach((g, i) => {
    mapping[g] = { x: i * size, y: 0, width: size, height: size, mask: true, anchorY: size / 2 };
  });
  return { atlas: canvas, mapping };
}

/* ============================ controller ============================== */

export class Map3DController {
  /**
   * @param {HTMLElement} container
   * @param {{preserveDrawingBuffer?: boolean}} options
   *   preserveDrawingBuffer se hodí, když chceš z mapy číst pixely
   *   (export snímku, automatizované testy) — jinak ho nech vypnutý, stojí výkon.
   */
  constructor(container, options = {}) {
    this.container = container;
    this.options = options;
    this.map = null;
    this.overlay = null;
    this.icons = makeIconAtlas();
    this.frame = 0;
    this.follow = { id: null, lon: null, lat: null, bearing: 0, zoom: 16.6, active: false };
    this.hoverInfo = null;
    this.plannedItinerary = null;
    this.hoverLeg = null;
    this.pickMode = null;
    this.data = {
      vehicles: [],
      stops: [],
      routes: [],
      bikes: [],
      freeBikes: [],
      zones: [],
      myPosition: null,
      cams: [],
      pois: [],
    };
  }

  /* ------------------------------- init ------------------------------- */

  async init() {
    const v = CONFIG.view;
    const antialias = preferAntialias();
    this.map = new maplibregl.Map({
      container: this.container,
      style: buildTacticalStyle(),
      center: [v.longitude, v.latitude],
      zoom: v.zoom,
      pitch: v.pitch,
      bearing: v.bearing,
      maxPitch: v.maxPitch,
      minZoom: v.minZoom,
      maxZoom: v.maxZoom,
      antialias,
      preserveDrawingBuffer: !!(this.options.preserveDrawingBuffer ?? CONFIG.map.preserveDrawingBuffer),
      attributionControl: { compact: true },
      dragRotate: true,
      hash: false,
    });

    this.map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    this.map.addControl(
      new maplibregl.ScaleControl({ maxWidth: 110, unit: 'metric' }),
      'bottom-right',
    );

    await new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        if (!ok) {
          bus.emit('boot:log', {
            text: 'MAPA: vektorové dlaždice nedostupné — jedu bez podkladu',
            level: 'warn',
          });
        }
        resolve();
      };
      this.map.once('load', () => finish(true));
      this.map.once('error', (e) => {
        // chyba dlaždic aplikaci nesmí zabít
        console.warn('[map]', e?.error?.message ?? e);
      });
      setTimeout(() => finish(false), 12000);
    });

    this.installOverlay();
    this.installInteractions();

    bus.emit('boot:log', {
      text: `MAPA: 3D scéna inicializována (MSAA ${antialias ? 'zap' : 'vyp — softwarový rendering'})`,
      level: 'ok',
    });
    return this;
  }

  installOverlay() {
    const create = (interleaved) =>
      new MapboxOverlay({
        interleaved,
        layers: [],
        getTooltip: (info) => this.tooltip(info),
        onClick: (info) => this.onPick(info),
        onHover: (info) => {
          this.hoverInfo = info?.object ? info : null;
        },
      });

    try {
      this.overlay = create(CONFIG.map.interleaved);
      this.map.addControl(this.overlay);
    } catch (err) {
      console.warn('[deck] interleaved režim selhal, přepínám na overlay', err);
      this.overlay = create(false);
      this.map.addControl(this.overlay);
    }
  }

  installInteractions() {
    this.map.on('click', (e) => {
      if (this.pickMode) {
        const role = this.pickMode;
        this.pickMode = null;
        this.container.style.cursor = '';
        bus.emit('map:picked', { role, lon: e.lngLat.lng, lat: e.lngLat.lat });
        return;
      }
      // klik mimo objekt = zrušení výběru (deck si klik na objekt vezme dřív)
      setTimeout(() => {
        if (!this._pickedThisTick) state.clearSelection();
        this._pickedThisTick = false;
      }, 0);
    });

    this.map.on('movestart', () => {
      if (this.follow.active && !this._followMoving) this.stopFollow();
    });

    bus.on('camera:follow', (p) => {
      if (p?.vehicleId) this.startFollow(p.vehicleId);
      else this.stopFollow();
    });

    bus.on('map:pick-request', ({ role }) => {
      this.pickMode = role;
      this.container.style.cursor = 'crosshair';
      bus.emit('ui:toast', {
        text: role === 'origin' ? 'KLIKNI DO MAPY: VÝCHOZÍ BOD' : 'KLIKNI DO MAPY: CÍL',
        level: 'ok',
      });
    });
  }

  onPick(info) {
    if (!info?.object) return;
    this._pickedThisTick = true;
    const o = info.object;
    if (o.__kind === 'vehicle') state.select('vehicle', o.id);
    else if (o.__kind === 'bike') state.select('bike', o.id);
    else if (o.__kind === 'freebike') state.select('freebike', o.id);
    else if (o.__kind === 'cam') state.select('cam', o.id);
    else if (o.__kind === 'stop') state.select('stop', o.id);
    else if (o.__kind === 'poi') state.select('poi', o.id);
  }

  tooltip(info) {
    const o = info?.object;
    if (!o) return null;
    if (o.__kind === 'vehicle') {
      return {
        html:
          `<b>${o.label}</b> ${o.headsign ?? ''}<br/>` +
          `${Math.round(o.renderSpeedKmh ?? 0)} km/h · zpoždění ${Math.round((o.delaySec ?? 0) / 60)} min<br/>` +
          `vůz ${o.vehicleNumber ?? '—'} → ${o.nextStopName ?? '—'}<br/>` +
          `<span style="opacity:.7">${o.barrierFree ? 'nízkopodlažní' : 'vysokopodlažní'}` +
          `${o.airConditioned ? ' · klimatizace' : ''}</span>`,
        className: 'deck-tooltip',
      };
    }
    if (o.__kind === 'bike') {
      const best = o.bikeList?.[0];
      return {
        html:
          `<b>${o.name}</b><br/>elektrokol: ${o.bikes} · volné doky: ${o.docks ?? '?'}` +
          (best
            ? `<br/>nejdelší dojezd: ${Math.round(best.rangeM / 1000)} km`
            : '<br/>žádné kolo k dispozici'),
        className: 'deck-tooltip',
      };
    }
    if (o.__kind === 'freebike') {
      return {
        html:
          `<b>Volné kolo #${o.label}</b><br/>dojezd ${Math.round((o.rangeM ?? 0) / 1000)} km` +
          `<br/><span style="opacity:.7">${o.parking?.ok ? 'stojí v povolené oblasti' : `POZOR: ${o.parking?.reason ?? 'mimo zónu'}`}</span>`,
        className: 'deck-tooltip',
      };
    }
    if (o.zone) {
      const r = o.zone.rules ?? {};
      return {
        html:
          `<b>${o.zone.name}</b><br/>` +
          (o.zone.forbidden
            ? 'zákaz jízdy i vrácení kola'
            : 'provozní oblast Pilsen Bike — mimo ni se nesmí jezdit') +
          (r.maximum_speed_kph ? `<br/>limit ${r.maximum_speed_kph} km/h` : ''),
        className: 'deck-tooltip',
      };
    }
    if (o.__kind === 'cam') {
      return { html: `<b>CAM ${o.name}</b><br/>${o.area ?? ''}<br/>klik = otevřít PIP`, className: 'deck-tooltip' };
    }
    if (o.__kind === 'stop') {
      return {
        html:
          `<b>${o.name}</b><br/>linky: ${(o.lineNames ?? []).join(', ') || '—'}` +
          `<br/>${o.barrierFree ? 'bezbariérová' : 'bez bezbariérového přístupu'}` +
          '<br/><span style="opacity:.7">klik = odjezdová tabule</span>',
        className: 'deck-tooltip',
      };
    }
    if (o.__kind === 'poi') {
      return {
        html: `<b>${o.name}</b><br/>${o.tags?.kind ?? ''}${o.tags?.street ? '<br/>' + o.tags.street : ''}`,
        className: 'deck-tooltip',
      };
    }
    return null;
  }

  /* --------------------------- data pro vrstvy ------------------------ */

  setNetwork(network) {
    this.network = network;
    // oficiální úseky vedení linek PMDP (jeden záznam = jeden úsek trasy)
    this.data.routes = (network.routes ?? []).map((r) => ({
      id: r.id,
      path: r.path,
      color: modeColor(r.mode),
      mode: r.mode,
      label: r.label,
      nightLine: r.nightLine,
    }));
    this.data.stops = (network.stops ?? []).map((s) => ({ ...s, __kind: 'stop' }));
  }

  setVehicles(list) {
    this.data.vehicles = list;
  }
  setBikes(list) {
    this.data.bikes = list.map((b) => ({ ...b, __kind: 'bike' }));
  }
  setFreeBikes(list) {
    this.data.freeBikes = (list ?? []).map((b) => ({ ...b, __kind: 'freebike' }));
  }
  setZones(list) {
    this.data.zones = list ?? [];
  }
  setMyPosition(pos) {
    this.data.myPosition = pos;
  }
  setCams(list) {
    this.data.cams = list.map((c) => ({ ...c, __kind: 'cam' }));
  }
  setPois(list) {
    this.data.pois = list.map((p) => ({ ...p, __kind: 'poi' }));
  }
  setItinerary(it) {
    this.plannedItinerary = it;
  }
  setHoverLeg(legIndex) {
    this.hoverLeg = legIndex;
  }

  /* ------------------------------ kamera ------------------------------ */

  startFollow(vehicleId) {
    this.follow.id = vehicleId;
    this.follow.active = true;
    this.follow.zoom = Math.max(this.map.getZoom(), 16.2);
    bus.emit('ui:toast', { text: `TARGET LOCK: ${vehicleId}`, level: 'ok' });
  }

  stopFollow() {
    if (!this.follow.active) return;
    this.follow.active = false;
    this.follow.id = null;
    document.getElementById('hud-crosshair')?.setAttribute('hidden', '');
  }

  updateFollow(vehicles, dt) {
    if (!this.follow.active) return;
    const v = vehicles.find((x) => x.id === this.follow.id);
    if (!v) return;
    const f = this.follow;
    const k = clamp(dt * 4.5, 0, 1);
    f.lon = f.lon == null ? v.lon : f.lon + (v.lon - f.lon) * k;
    f.lat = f.lat == null ? v.lat : f.lat + (v.lat - f.lat) * k;
    f.bearing = lerpAngle(f.bearing, v.bearing ?? 0, clamp(dt * 1.6, 0, 1));

    this._followMoving = true;
    this.map.jumpTo({
      center: [f.lon, f.lat],
      bearing: f.bearing,
      pitch: 68,
      zoom: f.zoom,
    });
    this._followMoving = false;
    document.getElementById('hud-crosshair')?.removeAttribute('hidden');
  }

  flyToPoint(lon, lat, zoom = 16.5) {
    this.map.flyTo({ center: [lon, lat], zoom, pitch: 60, duration: 1400, essential: true });
  }

  fitItinerary(it) {
    if (!it?.legs?.length) return;
    let w = 180;
    let s = 90;
    let e = -180;
    let n = -90;
    for (const leg of it.legs) {
      for (const p of leg.geometry ?? []) {
        w = Math.min(w, p[0]);
        e = Math.max(e, p[0]);
        s = Math.min(s, p[1]);
        n = Math.max(n, p[1]);
      }
    }
    if (w > e) return;
    this.map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: { top: 110, bottom: 120, left: 400, right: 360 }, pitch: 48, duration: 1500 },
    );
  }

  setBuildings(on) {
    const layer = this.map?.getLayer('buildings-3d');
    if (layer) this.map.setLayoutProperty('buildings-3d', 'visibility', on ? 'visible' : 'none');
  }

  /* ------------------------------ vrstvy ------------------------------ */

  buildLayers(nowMs) {
    const L = state.layers;
    const zoom = this.map.getZoom();
    const layers = [];
    const sel = state.selection;

    /* --- trasy linek --- */
    if (L.routes) {
      const visible = this.data.routes.filter((r) => L[r.mode] !== false);
      layers.push(
        new PathLayer({
          id: 'routes-glow',
          data: visible,
          getPath: (d) => d.path,
          getColor: (d) => [...d.color, 26],
          getWidth: 26,
          widthUnits: 'meters',
          widthMinPixels: 3,
          widthMaxPixels: 22,
          jointRounded: true,
          capRounded: true,
          parameters: { depthTest: false },
          pickable: false,
        }),
        new PathLayer({
          id: 'routes',
          data: visible,
          getPath: (d) => d.path,
          getColor: (d) => [...d.color, 130],
          getWidth: 5,
          widthUnits: 'meters',
          widthMinPixels: 1.2,
          widthMaxPixels: 4,
          parameters: { depthTest: false },
          pickable: false,
        }),
      );
    }

    /* --- zastávky --- */
    if (L.stops) {
      layers.push(
        new ScatterplotLayer({
          id: 'stops',
          data: this.data.stops,
          getPosition: (d) => d.position,
          getRadius: 26,
          radiusMinPixels: 2.5,
          radiusMaxPixels: 8,
          stroked: true,
          filled: false,
          lineWidthMinPixels: 1,
          getLineColor: [0, 255, 168, 150],
          pickable: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- heatmapa hustoty --- */
    if (L.heatmap && this.data.vehicles.length) {
      layers.push(
        new HeatmapLayer({
          id: 'density',
          data: this.data.vehicles,
          getPosition: (d) => [d.lon, d.lat],
          getWeight: (d) => 0.35 + (d.occupancy ?? 0.3) * 2.2,
          radiusPixels: 62,
          intensity: 1.5,
          threshold: 0.05,
          colorRange: [
            [0, 40, 60, 0],
            [0, 120, 130, 90],
            [0, 220, 170, 140],
            [180, 240, 60, 180],
            [255, 176, 32, 210],
            [255, 59, 92, 240],
          ],
          opacity: 0.55,
        }),
      );
    }

    /* --- světelné stopy --- */
    if (L.trails) {
      const trailData = this.data.vehicles.filter((v) => L[v.mode] !== false && v.trail?.length > 2);
      layers.push(
        new TripsLayer({
          id: 'trails',
          data: trailData,
          getPath: (d) => d.trail.map((p) => [p[0], p[1]]),
          getTimestamps: (d) => d.trail.map((p) => p[2]),
          getColor: (d) => modeColor(d.mode),
          opacity: 0.5,
          widthMinPixels: 1.5,
          widthMaxPixels: 5,
          getWidth: 4,
          widthUnits: 'meters',
          trailLength: CONFIG.interpolation.trailSec,
          currentTime: nowMs / 1000,
          fadeTrail: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- predikční vektory --- */
    if (L.predict) {
      const predData = this.data.vehicles.filter(
        (v) => L[v.mode] !== false && v.predictions?.length && (v.renderSpeedKmh ?? 0) > 3,
      );
      layers.push(
        new PathLayer({
          id: 'predict-path',
          data: predData,
          getPath: (d) => [[d.lon, d.lat], ...d.predictions.map((p) => p.position)],
          getColor: (d) => [...modeColor(d.mode), 90],
          getWidth: 3,
          widthUnits: 'meters',
          widthMinPixels: 1,
          widthMaxPixels: 3,
          parameters: { depthTest: false },
        }),
        new ScatterplotLayer({
          id: 'predict-nodes',
          data: predData.flatMap((d) =>
            d.predictions.map((p) => ({ ...p, mode: d.mode, vid: d.id })),
          ),
          getPosition: (d) => p3(d.position, 6),
          getRadius: (d) => (d.sec === 30 ? 7 : d.sec === 60 ? 5 : 3.5),
          radiusUnits: 'meters',
          radiusMinPixels: 1.5,
          radiusMaxPixels: 6,
          getFillColor: (d) => [...modeColor(d.mode), d.sec === 30 ? 200 : d.sec === 60 ? 140 : 90],
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- 3D vozidla (procedurální modely podle druhu dopravy) --- */
    const vehicles = this.data.vehicles.filter((v) => L[v.mode] !== false);
    if (vehicles.length) {
      const model = buildVehicleGeometry(vehicles, {
        zoom,
        colorFor: (v) => modeColor(v.mode),
        selectedId: sel?.kind === 'vehicle' ? sel.id : null,
      });
      const scale = model.scale;

      layers.push(
        // podsvícení pod vozem — glow na vozovce a zároveň terč pro klikání
        new ScatterplotLayer({
          id: 'vehicle-glow',
          data: vehicles,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => modelLength(d.mode, scale) * 0.42,
          radiusUnits: 'meters',
          radiusMinPixels: 7,
          radiusMaxPixels: 70,
          getFillColor: (d) => [...modeColor(d.mode), d.stale ? 18 : 40],
          pickable: true,
          onClick: (info) => this.onPick(info),
          parameters: { depthTest: false },
          updateTriggers: { getRadius: [scale] },
        }),
        // skříň, okna, střecha, světla — každý díl vlastní extruze
        new SolidPolygonLayer({
          id: 'vehicle-body',
          data: model.parts,
          getPolygon: (d) => d.polygon,
          extruded: true,
          getElevation: (d) => d.height,
          getFillColor: (d) => d.color,
          material: { ambient: 0.62, diffuse: 0.62, shininess: 96, specularColor: [90, 230, 220] },
          pickable: false,
          updateTriggers: {
            getPolygon: [this.frame],
            getElevation: [this.frame],
            getFillColor: [this.frame],
          },
          parameters: { depthTest: true },
        }),
        // sběrače tramvají a tyče trolejbusů
        new PathLayer({
          id: 'vehicle-poles',
          data: model.poles,
          getPath: (d) => d.path,
          getColor: (d) => d.color,
          getWidth: 0.22 * scale,
          widthUnits: 'meters',
          widthMinPixels: 1,
          widthMaxPixels: 4,
          capRounded: true,
          jointRounded: true,
          billboard: false,
          parameters: { depthTest: true },
          updateTriggers: { getPath: [this.frame], getColor: [this.frame] },
        }),
        new TextLayer({
          id: 'vehicle-label',
          data: zoom > 13.4 ? vehicles : [],
          getPosition: (d) => p3([d.lon, d.lat], modelHeight(d.mode, scale) + 4 * scale),
          getText: (d) => String(d.label ?? ''),
          getSize: 11,
          sizeUnits: 'pixels',
          getColor: (d) => (sel?.id === d.id ? [255, 255, 255, 255] : [...modeColor(d.mode), 215]),
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          background: true,
          getBackgroundColor: [2, 12, 12, 165],
          backgroundPadding: [3, 1, 3, 1],
          getPixelOffset: [0, -14],
          billboard: true,
          pickable: false,
          parameters: { depthTest: false },
          updateTriggers: { getPosition: [scale, this.frame], getColor: [sel?.id] },
        }),
      );

      // multi-lock: prstenec kolem každého uzamčeného vozu + jeho číslo
      const locked = vehicles.filter((v) => state.lockedVehicles.includes(v.id));
      if (locked.length) {
        const pulse = 0.5 + 0.5 * Math.sin(nowMs / 340);
        layers.push(
          new ScatterplotLayer({
            id: 'lock-rings',
            data: locked,
            getPosition: (d) => [d.lon, d.lat],
            getRadius: (d) => modelLength(d.mode, scale) * (0.75 + pulse * 0.2),
            radiusUnits: 'meters',
            stroked: true,
            filled: false,
            lineWidthMinPixels: 2,
            getLineColor: [255, 176, 32, 220],
            parameters: { depthTest: false },
            updateTriggers: { getRadius: [pulse, scale], getLineColor: [pulse] },
          }),
          new TextLayer({
            id: 'lock-tags',
            data: locked,
            getPosition: (d) => p3([d.lon, d.lat], modelHeight(d.mode, scale) + 14 * scale),
            getText: (d) => `🔒 ${d.vehicleNumber ?? d.label}`,
            getSize: 10,
            getColor: [255, 200, 90, 240],
            fontFamily: '"Share Tech Mono", monospace',
            characterSet: 'auto',
            background: true,
            getBackgroundColor: [26, 14, 2, 200],
            backgroundPadding: [3, 1, 3, 1],
            getPixelOffset: [0, -26],
            billboard: true,
            parameters: { depthTest: false },
            updateTriggers: { getPosition: [scale, this.frame] },
          }),
        );
      }

      // kroužek kolem sledovaného cíle
      const target = vehicles.find((v) => v.id === sel?.id);
      if (target) {
        const pulse = 0.5 + 0.5 * Math.sin(nowMs / 260);
        const ring = modelLength(target.mode, scale);
        layers.push(
          new ScatterplotLayer({
            id: 'target-ring',
            data: [target],
            getPosition: (d) => [d.lon, d.lat],
            getRadius: ring * (0.62 + pulse * 0.28),
            radiusUnits: 'meters',
            stroked: true,
            filled: false,
            lineWidthMinPixels: 1.6,
            getLineColor: [255, 255, 255, 180 - pulse * 90],
            parameters: { depthTest: false },
            updateTriggers: { getRadius: [pulse, scale], getLineColor: [pulse] },
          }),
        );
      }
    }

    /* --- zóny Pilsen Bike (zákazy a provozní oblast) --- */
    if (L.zones && this.data.zones.length) {
      const forbidden = this.data.zones.filter((z) => z.forbidden);
      const area = this.data.zones.filter((z) => z.operatingArea);
      const rings = (z) =>
        (z.geometry.type === 'MultiPolygon' ? z.geometry.coordinates : [z.geometry.coordinates]);

      /*
       * Mimo provozní oblast platí globální zákaz jízdy, takže hranice není
       * jen orientační čára — je to místo, kam se s kolem nesmí. Kreslí se
       * proto jako výrazný obrys a okolí se ztlumí: velký obdélník kolem
       * města s provozní oblastí vyříznutou jako díra.
       */
      const outside = area.length
        ? [
            {
              polygon: [
                [
                  [12.9, 49.4],
                  [13.9, 49.4],
                  [13.9, 50.1],
                  [12.9, 50.1],
                  [12.9, 49.4],
                ],
                ...area.flatMap((z) => rings(z).map((poly) => poly[0])),
              ],
            },
          ]
        : [];

      layers.push(
        new PolygonLayer({
          id: 'bike-outside',
          data: outside,
          getPolygon: (d) => d.polygon,
          filled: true,
          stroked: false,
          getFillColor: [4, 8, 12, 120],
          pickable: false,
          parameters: { depthTest: false },
        }),
        new PolygonLayer({
          id: 'bike-area',
          data: area.flatMap((z) => rings(z).map((poly) => ({ zone: z, polygon: poly }))),
          getPolygon: (d) => d.polygon,
          filled: false,
          stroked: true,
          getLineColor: [176, 107, 255, 210],
          getLineWidth: 26,
          lineWidthUnits: 'meters',
          lineWidthMinPixels: 2.5,
          lineWidthMaxPixels: 6,
          pickable: true,
          parameters: { depthTest: false },
        }),
        new TextLayer({
          id: 'bike-area-label',
          data: zoom > 11.5 ? area.map((z) => ({ zone: z, position: areaEdgeLabel(z) })) : [],
          getPosition: (d) => d.position,
          getText: () => 'HRANICE PROVOZNÍ OBLASTI PILSEN BIKE — DÁL SE NESMÍ',
          getSize: 10,
          getColor: [206, 170, 255, 235],
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          background: true,
          getBackgroundColor: [22, 6, 34, 200],
          backgroundPadding: [5, 2, 5, 2],
          billboard: true,
          parameters: { depthTest: false },
        }),
        new PolygonLayer({
          id: 'bike-forbidden',
          data: forbidden.flatMap((z) => rings(z).map((poly) => ({ zone: z, polygon: poly }))),
          getPolygon: (d) => d.polygon,
          filled: true,
          stroked: true,
          getFillColor: [255, 59, 92, 42],
          getLineColor: [255, 59, 92, 190],
          getLineWidth: 6,
          lineWidthUnits: 'meters',
          lineWidthMinPixels: 1.5,
          pickable: true,
          parameters: { depthTest: false },
        }),
        new TextLayer({
          id: 'bike-zone-labels',
          data: zoom > 13 ? forbidden.map((z) => ({ zone: z, position: zoneCenter(z) })) : [],
          getPosition: (d) => d.position,
          getText: (d) => `ZÁKAZ VRÁCENÍ · ${d.zone.name}`,
          getSize: 10,
          getColor: [255, 120, 140, 230],
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          background: true,
          getBackgroundColor: [30, 4, 10, 190],
          backgroundPadding: [4, 2, 4, 2],
          billboard: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- volná kola mimo stanoviště --- */
    if (L.bikes && this.data.freeBikes.length) {
      layers.push(
        new ScatterplotLayer({
          id: 'free-bikes',
          data: this.data.freeBikes,
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 16,
          radiusUnits: 'meters',
          radiusMinPixels: 4,
          radiusMaxPixels: 14,
          stroked: true,
          lineWidthMinPixels: 1.4,
          getFillColor: (d) => [176, 107, 255, d.parking?.ok ? 170 : 90],
          getLineColor: (d) => (d.parking?.ok ? [220, 190, 255, 220] : [255, 59, 92, 230]),
          pickable: true,
          onClick: (info) => this.onPick(info),
          parameters: { depthTest: false },
        }),
        new TextLayer({
          id: 'free-bike-labels',
          data: zoom > 14.5 ? this.data.freeBikes : [],
          getPosition: (d) => [d.lon, d.lat],
          getText: (d) => `${Math.round((d.rangeM ?? 0) / 1000)}km`,
          getSize: 9,
          getColor: [220, 190, 255, 225],
          getPixelOffset: [0, -12],
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          billboard: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- stojany kol --- */
    if (L.bikes && this.data.bikes.length) {
      layers.push(
        new ScatterplotLayer({
          id: 'bike-glow',
          data: this.data.bikes,
          getPosition: (d) => d.position,
          getRadius: (d) => 26 + d.bikes * 2.6,
          radiusUnits: 'meters',
          radiusMinPixels: 5,
          radiusMaxPixels: 40,
          getFillColor: (d) => [176, 107, 255, d.bikes > 0 ? 55 : 18],
          pickable: true,
          onClick: (info) => this.onPick(info),
          parameters: { depthTest: false },
        }),
        new IconLayer({
          id: 'bike-icons',
          data: this.data.bikes,
          iconAtlas: this.icons.atlas,
          iconMapping: this.icons.mapping,
          getIcon: () => 'bike',
          getPosition: (d) => d.position,
          getSize: 18,
          sizeUnits: 'pixels',
          getColor: (d) => (d.bikes > 0 ? [200, 150, 255, 230] : [110, 90, 130, 160]),
          pickable: true,
          onClick: (info) => this.onPick(info),
          parameters: { depthTest: false },
        }),
        new TextLayer({
          id: 'bike-count',
          data: zoom > 13.2 ? this.data.bikes : [],
          getPosition: (d) => d.position,
          getText: (d) => (d.bikes ? `${d.bikes}  ${Math.round((d.bestRangeM ?? 0) / 1000)}km` : '0'),
          getSize: 10,
          getColor: [220, 190, 255, 235],
          getPixelOffset: [0, 15],
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          background: true,
          getBackgroundColor: [18, 4, 30, 180],
          backgroundPadding: [3, 1, 3, 1],
          billboard: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- kamery --- */
    if (L.cams && this.data.cams.length) {
      const pulse = 0.5 + 0.5 * Math.sin(nowMs / 500);
      layers.push(
        new ScatterplotLayer({
          id: 'cam-fov',
          data: this.data.cams,
          getPosition: (d) => d.position,
          getRadius: 90,
          radiusUnits: 'meters',
          radiusMinPixels: 6,
          radiusMaxPixels: 46,
          getFillColor: [255, 138, 212, 24 + pulse * 16],
          pickable: false,
          parameters: { depthTest: false },
          updateTriggers: { getFillColor: [pulse] },
        }),
        new IconLayer({
          id: 'cam-icons',
          data: this.data.cams,
          iconAtlas: this.icons.atlas,
          iconMapping: this.icons.mapping,
          getIcon: () => 'cam',
          getPosition: (d) => d.position,
          getSize: 22,
          sizeUnits: 'pixels',
          getAngle: (d) => -(d.heading ?? 0),
          getColor: (d) =>
            state.openCams.includes(d.id) ? [255, 255, 255, 255] : [255, 138, 212, 225],
          pickable: true,
          onClick: (info) => this.onPick(info),
          parameters: { depthTest: false },
          updateTriggers: { getColor: [state.openCams.join()] },
        }),
      );
    }

    /* --- POI --- */
    if (L.poi && this.data.pois.length) {
      layers.push(
        new ScatterplotLayer({
          id: 'poi',
          data: this.data.pois,
          getPosition: (d) => d.position,
          getRadius: 14,
          radiusUnits: 'meters',
          radiusMinPixels: 2.5,
          radiusMaxPixels: 9,
          getFillColor: (d) => [...(d.color ?? [143, 166, 181]), 190],
          stroked: false,
          pickable: true,
          onClick: (info) => this.onPick(info),
          parameters: { depthTest: false },
        }),
        new TextLayer({
          id: 'poi-label',
          data: zoom > 15.6 ? this.data.pois.slice(0, 900) : [],
          getPosition: (d) => d.position,
          getText: (d) => d.name,
          getSize: 9,
          getColor: (d) => [...(d.color ?? [143, 166, 181]), 200],
          getPixelOffset: [0, 11],
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          maxWidth: 120,
          billboard: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- vlastní poloha --- */
    if (this.data.myPosition) {
      const me = this.data.myPosition;
      const pulse = 0.5 + 0.5 * Math.sin(nowMs / 700);
      layers.push(
        // kruh přesnosti měření
        new ScatterplotLayer({
          id: 'me-accuracy',
          data: [me],
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => Math.max(12, d.accuracy ?? 30),
          radiusUnits: 'meters',
          getFillColor: [36, 215, 255, 26],
          stroked: true,
          lineWidthMinPixels: 1,
          getLineColor: [36, 215, 255, 90],
          parameters: { depthTest: false },
          updateTriggers: { getRadius: [me.accuracy] },
        }),
        new ScatterplotLayer({
          id: 'me-dot',
          data: [me],
          getPosition: (d) => [d.lon, d.lat],
          getRadius: 7 + pulse * 2,
          radiusUnits: 'pixels',
          getFillColor: [36, 215, 255, 245],
          stroked: true,
          lineWidthMinPixels: 2,
          getLineColor: [255, 255, 255, 235],
          pickable: false,
          parameters: { depthTest: false },
          updateTriggers: { getRadius: [pulse] },
        }),
        new TextLayer({
          id: 'me-label',
          data: [me],
          getPosition: (d) => [d.lon, d.lat],
          getText: () => 'MOJE POLOHA',
          getSize: 9,
          getColor: [36, 215, 255, 230],
          getPixelOffset: [0, -18],
          fontFamily: '"Share Tech Mono", monospace',
          characterSet: 'auto',
          background: true,
          getBackgroundColor: [2, 14, 20, 200],
          backgroundPadding: [3, 1, 3, 1],
          billboard: true,
          parameters: { depthTest: false },
        }),
      );
    }

    /* --- naplánovaná trasa --- */
    if (this.plannedItinerary) {
      layers.push(...this.itineraryLayers(this.plannedItinerary, nowMs));
    }

    return layers;
  }

  itineraryLayers(it, nowMs) {
    const legs = it.legs.map((leg, i) => ({ ...leg, __i: i }));
    const colorFor = (leg) => {
      if (leg.mode === 'walk') return [143, 166, 181];
      if (leg.mode === 'sprint') return [255, 176, 32];
      if (leg.mode === 'bike' || leg.mode === 'ownbike') return [176, 107, 255];
      return modeColor(leg.transitMode ?? 'bus');
    };
    const dash = Math.floor(nowMs / 60) % 40;

    const out = [
      new PathLayer({
        id: 'route-halo',
        data: legs,
        getPath: (d) => d.geometry ?? [],
        getColor: (d) => [...colorFor(d), this.hoverLeg === d.__i ? 90 : 45],
        getWidth: 34,
        widthUnits: 'meters',
        widthMinPixels: 8,
        widthMaxPixels: 30,
        capRounded: true,
        jointRounded: true,
        parameters: { depthTest: false },
        updateTriggers: { getColor: [this.hoverLeg] },
      }),
      new PathLayer({
        id: 'route-core',
        data: legs,
        getPath: (d) => d.geometry ?? [],
        getColor: (d) => [...colorFor(d), 245],
        getWidth: (d) => (d.mode === 'walk' || d.mode === 'sprint' ? 6 : d.mode === 'ownbike' ? 8 : 11),
        widthUnits: 'meters',
        widthMinPixels: 2.5,
        widthMaxPixels: 9,
        capRounded: true,
        jointRounded: true,
        parameters: { depthTest: false },
      }),
      // pohyblivé značky ve směru jízdy — „časové vektory“
      new ScatterplotLayer({
        id: 'route-flow',
        data: legs.flatMap((leg) => flowDots(leg, dash)),
        getPosition: (d) => d.position,
        getRadius: 5,
        radiusUnits: 'meters',
        radiusMinPixels: 1.5,
        radiusMaxPixels: 5,
        getFillColor: (d) => [...d.color, 220],
        parameters: { depthTest: false },
        updateTriggers: { getPosition: [dash] },
      }),
      new IconLayer({
        id: 'route-pins',
        data: [
          { pos: [it.legs[0].from.lon, it.legs[0].from.lat], icon: 'pin-a', color: [0, 255, 168] },
          {
            pos: [it.legs.at(-1).to.lon, it.legs.at(-1).to.lat],
            icon: 'pin-b',
            color: [255, 59, 92],
          },
        ],
        iconAtlas: this.icons.atlas,
        iconMapping: this.icons.mapping,
        getIcon: (d) => d.icon,
        getPosition: (d) => d.pos,
        getSize: 34,
        sizeUnits: 'pixels',
        getColor: (d) => d.color,
        parameters: { depthTest: false },
      }),
      new TextLayer({
        id: 'route-leg-labels',
        data: legs.filter((l) => l.geometry?.length),
        getPosition: (d) => d.geometry[Math.floor(d.geometry.length / 2)],
        getText: (d) =>
          d.mode === 'transit'
            ? `${d.lineLabel} · ${hhmm(d.departAt)}`
            : d.mode === 'bike' || d.mode === 'ownbike'
              ? `KOLO ${Math.round(d.durationSec / 60)}′`
              : d.mode === 'sprint'
                ? `BĚH ${Math.round(d.distanceM)} m`
                : `${Math.round(d.distanceM)} m`,
        getSize: 11,
        getColor: (d) => [...colorFor(d), 255],
        fontFamily: '"Share Tech Mono", monospace',
        characterSet: 'auto',
        background: true,
        getBackgroundColor: [2, 10, 12, 210],
        backgroundPadding: [4, 2, 4, 2],
        billboard: true,
        parameters: { depthTest: false },
      }),
    ];
    return out;
  }

  /* ------------------------------ render ------------------------------ */

  render(nowMs, dt) {
    this.frame++;
    this.updateFollow(this.data.vehicles, dt);
    this.overlay?.setProps({ layers: this.buildLayers(nowMs) });
  }
}

/* ------------------------------ pomocné -------------------------------- */

function p3(pos, z) {
  return [pos[0], pos[1], z];
}

/** Nejsevernější bod provozní oblasti — tam se posadí popisek hranice. */
function areaEdgeLabel(zone) {
  const polys =
    zone.geometry.type === 'MultiPolygon' ? zone.geometry.coordinates : [zone.geometry.coordinates];
  let best = null;
  for (const poly of polys) {
    for (const p of poly[0] ?? []) {
      if (!best || p[1] > best[1]) best = p;
    }
  }
  return best ?? [0, 0];
}

/** Těžiště prvního prstence zóny — kam posadit její popisek. */
function zoneCenter(zone) {
  const polys = zone.geometry.type === 'MultiPolygon' ? zone.geometry.coordinates : [zone.geometry.coordinates];
  const ring = polys[0]?.[0] ?? [];
  if (!ring.length) return [0, 0];
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}

/** Body plynoucí po úseku trasy — vizuál „proudění“. */
function flowDots(leg, phase) {
  const g = leg.geometry;
  if (!g || g.length < 2) return [];
  const color =
    leg.mode === 'walk'
      ? [143, 166, 181]
      : leg.mode === 'sprint'
        ? [255, 176, 32]
        : leg.mode === 'bike' || leg.mode === 'ownbike'
          ? [176, 107, 255]
          : modeColor(leg.transitMode ?? 'bus');
  const out = [];
  const n = Math.min(14, Math.max(3, Math.floor(g.length / 3)));
  for (let i = 0; i < n; i++) {
    const t = ((i + phase / 40) % n) / n;
    const idx = clamp(Math.floor(t * (g.length - 1)), 0, g.length - 2);
    const frac = t * (g.length - 1) - idx;
    const a = g[idx];
    const b = g[idx + 1];
    out.push({ position: [a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac], color });
  }
  return out;
}

export default Map3DController;
