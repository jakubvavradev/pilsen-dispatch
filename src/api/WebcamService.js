/**
 * WebcamService — real city webcams of Pilsen
 * ==============================================
 *
 * The catalog is based on the page https://plzen.eu/o-meste/multimedia/webkamery/
 * and on the individual players at https://webkamery.plzen.eu/kameraN.html.
 * Each camera is a **live HLS stream** (not a still image):
 *
 *   https://cdn.streaming.cesnet.cz/plzen/plzenN.stream/playlist.m3u8
 *   https://wowza2.plzen.eu/live/<jmeno>.stream/playlist.m3u8
 *
 * Both servers send `Access-Control-Allow-Origin: *`, so the stream can be
 * played directly in the browser via hls.js without a proxy.
 *
 * Coordinates are the location of the camera point (accurate to tens of meters) —
 * the operator does not publish them, they were filled in based on the name of the site.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import { pad2 } from '../core/utils.js';

const FEED_ID = 'webcams';

/**
 * Verified list. `page` is the operator's page (source of truth),
 * `stream` is the HLS playlist extracted from its player.
 */
export const PLZEN_WEBCAMS = [
  {
    id: 'cam-namesti-republiky',
    name: 'náměstí Republiky',
    area: 'St. Bartholomew Cathedral',
    lon: 13.37759, lat: 49.74769, heading: 120,
    tags: ['centre', 'pedestrian zone'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen1.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera1.html',
  },
  {
    id: 'cam-sady-petatricatniku',
    name: 'sady Pětatřicátníků',
    area: 'tram interchange 1 · 2 · 4',
    lon: 13.37452, lat: 49.74691, heading: 190,
    tags: ['transit hub', 'tram'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen2.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera2.html',
  },
  {
    id: 'cam-mlynska-strouha',
    name: 'Mlýnská strouha',
    area: 'Pražská × Anglické nábřeží',
    lon: 13.38105, lat: 49.74755, heading: 300,
    tags: ['centre'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen3.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera3.html',
  },
  {
    id: 'cam-rokycanska',
    name: 'Rokycanská třída',
    area: 'approach from D5 / Doubravka',
    lon: 13.41892, lat: 49.75302, heading: 250,
    tags: ['approach', 'traffic'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen4.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera4.html',
  },
  {
    id: 'cam-milady-horakove',
    name: 'náměstí Milady Horákové',
    area: 'Slovany',
    lon: 13.39310, lat: 49.73690, heading: 20,
    tags: ['junction', 'Slovany'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen5.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera5.html',
  },
  {
    id: 'cam-makro-folmavska',
    name: 'Okružní křižovatka u Makra',
    area: 'view Folmavská',
    lon: 13.33580, lat: 49.73040, heading: 210,
    tags: ['roundabout', 'traffic'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen6.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera8.html',
  },
  {
    id: 'cam-makro-regensburska',
    name: 'Okružní křižovatka u Makra',
    area: 'view Regensburská, Domažlická',
    lon: 13.33500, lat: 49.73000, heading: 320,
    tags: ['roundabout', 'traffic'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen7.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera12.html',
  },
  {
    id: 'cam-obvod-2',
    name: 'Městský obvod Plzeň 2',
    area: 'Slovany',
    lon: 13.39000, lat: 49.73750, heading: 150,
    tags: ['district'],
    stream: 'https://cdn.streaming.cesnet.cz/plzen/plzen8.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera13.html',
  },
  {
    id: 'cam-koterovska-naves',
    name: 'Koterovská náves',
    area: 'Koterov',
    lon: 13.40982, lat: 49.71915, heading: 80,
    tags: ['village green'],
    stream: 'https://wowza2.plzen.eu/live/naves.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera9.html',
  },
  {
    id: 'cam-skoda-sport-park',
    name: 'Škoda sport park',
    area: 'ice rink',
    lon: 13.38230, lat: 49.75050, heading: 200,
    tags: ['sport'],
    stream: 'https://wowza2.plzen.eu/live/kluziste.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera6.html',
  },
  {
    id: 'cam-skoda-sport-park-2',
    name: 'Škoda sport park II',
    area: 'grounds',
    lon: 13.38300, lat: 49.75110, heading: 40,
    tags: ['sport'],
    stream: 'https://wowza2.plzen.eu/live_t/skoda_sport.stream_h264/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera10.html',
  },
  {
    id: 'cam-skodaland',
    name: 'Škodaland',
    area: 'Bory recreation area',
    lon: 13.35630, lat: 49.72040, heading: 300,
    tags: ['recreation'],
    stream: 'https://wowza2.plzen.eu/live/skodaland.stream/playlist.m3u8',
    page: 'https://webkamery.plzen.eu/kamera7.html',
  },
];

export class WebcamService {
  constructor() {
    this.cameras = [];
    this.Hls = null;
  }

  async start() {
    let catalog = PLZEN_WEBCAMS;

    if (CONFIG.api.webcams.catalogUrl) {
      try {
        const res = await fetch(CONFIG.api.webcams.catalogUrl);
        const json = await res.json();
        if (Array.isArray(json) && json.length) catalog = json;
      } catch {
        /* the built-in catalog remains */
      }
    }

    this.cameras = catalog.map((c) => ({ ...c, position: [c.lon, c.lat], status: 'unknown' }));
    bus.emit('webcams:update', { cameras: this.cameras });
    bus.emit('boot:log', { text: `CAMERAS: ${this.cameras.length} live streams plzen.eu`, level: 'ok' });
    bus.emit('feed:status', {
      id: FEED_ID,
      state: 'ok',
      count: this.cameras.length,
      detail: 'webkamery.plzen.eu (HLS)',
    });

    // playlist availability is checked in the background so boot doesn't wait
    this.probeAll();
  }

  byId(id) {
    return this.cameras.find((c) => c.id === id);
  }

  /** Verifies that the playlist responds — purely informational for the HUD. */
  async probeAll() {
    let live = 0;
    await Promise.all(
      this.cameras.map(async (cam) => {
        try {
          const res = await fetch(cam.stream, { method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(12000) });
          const text = await res.text();
          cam.status = res.ok && text.includes('#EXTM3U') ? 'live' : 'down';
        } catch {
          cam.status = 'down';
        }
        if (cam.status === 'live') live++;
      }),
    );
    bus.emit('webcams:update', { cameras: this.cameras });
    bus.emit('feed:status', {
      id: FEED_ID,
      state: live ? 'ok' : 'err',
      count: this.cameras.length,
      detail: `${live}/${this.cameras.length} live`,
    });
  }

  /** hls.js is loaded lazily — it's ~400 kB that the dispatch center doesn't need until you open a camera. */
  async loadHls() {
    if (!this.Hls) {
      const mod = await import('hls.js');
      this.Hls = mod.default ?? mod;
    }
    return this.Hls;
  }

  /**
   * Attaches the live stream to a container. Returns a handle with `stop()`.
   * Safari uses native HLS, other browsers use hls.js.
   */
  async attach(cam, mount, { onState } = {}) {
    mount.innerHTML = '';
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.controls = false;
    video.preload = 'auto';
    mount.appendChild(video);

    const report = (s, detail) => onState?.(s, detail);

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = cam.stream;
      video.addEventListener('loadeddata', () => report('playing'));
      video.addEventListener('error', () => report('error', 'native HLS failed'));
      video.play().catch(() => report('error', 'playback blocked'));
      return {
        kind: 'native',
        video,
        stop() {
          video.pause();
          video.removeAttribute('src');
          video.load();
        },
      };
    }

    const Hls = await this.loadHls();
    if (!Hls.isSupported()) {
      report('error', 'browser does not support HLS');
      return { kind: 'unsupported', stop() {} };
    }

    const hls = new Hls({
      lowLatencyMode: true,
      liveSyncDurationCount: 2,
      manifestLoadingTimeOut: 15000,
      fragLoadingTimeOut: 20000,
      enableWorker: true,
    });
    hls.loadSource(cam.stream);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      report('playing');
      video.play().catch(() => report('error', 'playback blocked'));
    });
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        report('error', 'network — recovering');
        hls.startLoad();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        report('error', 'decoder — recovering');
        hls.recoverMediaError();
      } else {
        report('error', data.details ?? 'fatal error');
        hls.destroy();
      }
    });

    return {
      kind: 'hls',
      video,
      hls,
      stop() {
        try {
          hls.destroy();
        } catch {
          /* it may already have been destroyed */
        }
      },
    };
  }
}

/** CCTV-style OSD timecode. */
export function timecode(d = new Date()) {
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

export default WebcamService;
