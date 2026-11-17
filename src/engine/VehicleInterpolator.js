/**
 * VehicleInterpolator — plynulý pohyb vozidel mezi GPS aktualizacemi
 * ==================================================================
 *
 * PMDP posílá polohy přes SignalR zhruba každých 10–30 s. Aby se vozidla
 * po mapě nešoupala skokem, drží tenhle modul mezi aktualizacemi vlastní
 * vykreslovaný stav na 60 FPS:
 *
 *  1) ODHAD RYCHLOSTI — z posledních dvou hlášených poloh a jejich časů.
 *     Feed rychlost neposílá, takže se dopočítá (a vyhladí, aby neskákala).
 *  2) DEAD RECKONING — od poslední známé polohy se pokračuje v hlášeném
 *     azimutu odhadovanou rychlostí. Extrapolace je stropovaná, aby se při
 *     výpadku feedu vozidlo nerozjelo přes půl města.
 *  3) SNAP NA TRASU — když je k vozidlu známá trasa spoje (PMDP
 *     `/provoz/trasaspoje`), nepracuje se s lon/lat, ale se vzdáleností podél
 *     trasy. Vůz pak nikdy nesjede z kolejí a v obloucích se natáčí správně.
 *  4) DOHÁNĚNÍ MÍSTO SKOKŮ — vykreslená poloha se nikdy nevrací zpátky.
 *     Když se virtuální vůz dostane před ten skutečný (extrapolace přestřelí),
 *     nezacouvá — jen zpomalí a počká, až ho živá poloha dožene. Když naopak
 *     zaostává, zrychlí. Vozidlo se tak po trase pohybuje plynule a pořád
 *     dopředu, jak by jelo doopravdy.
 *
 * Z téhož modelu padají predikční vektory (+30/60/120 s) i světelné stopy.
 */

import CONFIG from '../config.js';
import {
  bearing as calcBearing,
  clamp,
  cumulativeDistances,
  destination,
  haversine,
  lerpAngle,
  pointAtDistance,
  projectOnPath,
} from '../core/utils.js';

const CFG = CONFIG.interpolation;

class Track {
  constructor(v) {
    this.id = v.id;
    this.meta = v;
    this.renderPos = [v.lon, v.lat];
    this.renderBearing = v.bearing ?? 0;
    this.renderSpeed = 0;
    this.speedEstimate = 0;
    this.renderDist = null;
    this.targetDist = null;
    /** rychlost, kterou se právě pohybuje vykreslený vůz (m/s) */
    this.renderMps = 0;
    this.shape = null; // { path, cum } — trasa spoje
    this.shapeConnectionId = null;
    this.trail = [];
    /** od kdy hlášená poloha zaostává za vykreslenou (pojistka proti zaseknutí) */
    this.behindSince = null;
    this.lastUpdate = v.timestamp ?? Date.now();
    this.prevObs = null;
  }
}

export class VehicleInterpolator {
  constructor() {
    this.tracks = new Map();
    this.lastFrame = performance.now();
    /** @type {(vehicle:object)=>void} volitelný požadavek na dotažení trasy spoje */
    this.requestPath = null;
  }

  /**
   * Přiřadí vozidlu geometrii jeho spoje (z PMDP `/provoz/trasaspoje`).
   * Vozidlo se pak vykresluje po trase, ne po vzdušné čáře.
   */
  setPath(vehicleId, connectionId, geometry) {
    const track = this.tracks.get(vehicleId);
    if (!track || !geometry?.length || geometry.length < 2) return;
    track.shape = { path: geometry, cum: cumulativeDistances(geometry) };
    track.shapeConnectionId = connectionId;
    const proj = projectOnPath(track.shape.path, track.shape.cum, track.renderPos);
    track.renderDist = proj.dist < 200 ? proj.along : null;
    if (track.renderDist == null) track.shape = null;
  }

  /* ------------------------------ příjem ----------------------------- */

  ingest(vehicles, ts = Date.now()) {
    const seen = new Set();

    for (const v of vehicles) {
      seen.add(v.id);
      let track = this.tracks.get(v.id);
      if (!track) {
        track = new Track(v);
        this.tracks.set(v.id, track);
      }

      const prev = track.meta;
      const dt = ((v.timestamp ?? ts) - (prev?.timestamp ?? 0)) / 1000;
      const moved = prev ? haversine([prev.lon, prev.lat], [v.lon, v.lat]) : 0;

      // rychlost feed neposílá — dopočítáme ji z posunu mezi hlášeními
      if (dt > 1 && dt < 180 && moved >= 0) {
        const raw = (moved / dt) * 3.6;
        // ignorujeme nesmyslné skoky (přeskočení GPS, výměna vozu na kurzu)
        if (raw < 90) {
          track.speedEstimate = track.speedEstimate
            ? track.speedEstimate * 0.55 + raw * 0.45
            : raw;
        }
      }

      // kurz: feed posílá azimut, ale při stání bývá 0 → doplníme z pohybu
      let bearing = v.bearing;
      if ((bearing == null || bearing === 0) && moved > 6) {
        bearing = calcBearing([prev.lon, prev.lat], [v.lon, v.lat]);
      }
      if (bearing == null) bearing = track.renderBearing;

      // změna spoje = nová trasa; starou zahodíme
      if (prev && prev.connectionId !== v.connectionId) {
        track.shape = null;
        track.renderDist = null;
        track.trail.length = 0;
      }

      track.prevObs = prev;
      track.meta = { ...v, bearing, speedKmh: track.speedEstimate };
      track.lastUpdate = v.timestamp ?? ts;

      // pozice podél trasy, pokud ji známe
      if (track.shape) {
        const proj = projectOnPath(track.shape.path, track.shape.cum, [v.lon, v.lat]);
        if (proj.dist < 160) {
          if (track.renderDist == null) track.renderDist = proj.along;

          /*
           * Uvnitř jedné jízdy se vůz nikdy nevrací: cíl jde jen dopředu.
           * Nová jízda se pozná podle změny ConnectionId (řeší se výš),
           * takže tady žádný zpětný reset nepotřebujeme — jen by způsobil
           * viditelný skok dozadu, když hlášení chvíli zaostane.
           */
          track.targetDist = Math.max(track.targetDist ?? proj.along, proj.along);

          /*
           * Pojistka proti zaseknutí: kdyby se vůz na trasu napasoval špatně
           * a hlášená poloha zůstávala dlouho za vykreslenou, geometrii
           * zahodíme a vrátíme se k syrovým souřadnicím.
           */
          if (proj.along < track.renderDist - 250) {
            track.behindSince = track.behindSince ?? track.lastUpdate;
            if (track.lastUpdate - track.behindSince > 45000) {
              track.shape = null;
              track.renderDist = null;
              track.targetDist = null;
              track.behindSince = null;
            }
          } else {
            track.behindSince = null;
          }
        } else {
          track.shape = null; // objížďka — geometrii nevěříme
          track.renderDist = null;
          track.targetDist = null;
          track.behindSince = null;
        }
      }
      if (!track.shape) track.targetPos = [v.lon, v.lat];
    }

    for (const [id, track] of this.tracks) {
      if (!seen.has(id) && ts - track.lastUpdate > 120000) this.tracks.delete(id);
    }
  }

  /* ---------------------------- vykreslení --------------------------- */

  /**
   * @param {number} nowMs  čas scény
   * @param {object} opts   `dt` vnutí délku snímku v sekundách — používá se
   *                        v testech a při deterministickém přehrávání,
   *                        jinak se bere skutečný čas mezi snímky
   */
  sample(nowMs = Date.now(), { withTrails = true, withPredictions = true, dt: dtOverride } = {}) {
    const nowPerf = performance.now();
    const dt = dtOverride ?? clamp((nowPerf - this.lastFrame) / 1000, 0, 0.5);
    this.lastFrame = nowPerf;

    const out = [];
    const trailCutoff = nowMs / 1000 - CFG.trailSec;

    for (const track of this.tracks.values()) {
      const v = track.meta;
      const sinceObs = clamp((nowMs - track.lastUpdate) / 1000, 0, CFG.extrapolateMaxSec);
      const speedMps = Math.max(0, track.speedEstimate / 3.6);

      if (track.shape && track.targetDist != null) {
        /* --- po trase spoje --- */
        const total = track.shape.cum[track.shape.cum.length - 1];
        // kam by vůz dojel, kdyby držel poslední známou rychlost
        const target = clamp(track.targetDist + speedMps * sinceObs, 0, total);
        const err = target - track.renderDist;

        /*
         * Rychlost vykreslovaného vozu se odvíjí od toho, jestli je pozadu
         * nebo napřed — ale nikdy není záporná. Předjede-li skutečný vůz,
         * jen zpomalí (klidně až na nulu) a nechá se dohnat; couvání by
         * vypadalo nepřirozeně a mátlo by dispečera.
         */
        const desired = clamp(
          speedMps + err * CFG.catchUpGain,
          0,
          Math.max(speedMps * CFG.maxOvershoot, CFG.minCatchUpMps),
        );
        // změna rychlosti je omezená, aby vůz neškubal
        const accel = clamp(desired - track.renderMps, -CFG.maxDecel * dt, CFG.maxAccel * dt);
        track.renderMps = Math.max(0, track.renderMps + accel);

        track.renderDist = clamp(track.renderDist + track.renderMps * dt, 0, total);
        const at = pointAtDistance(track.shape.path, track.shape.cum, track.renderDist);
        track.renderPos = at.position;
        track.renderBearing = lerpAngle(track.renderBearing, at.bearing, clamp(dt * 5.5, 0, 1));
        track.renderSpeed = track.renderMps * 3.6;
      } else {
        /* --- volný pohyb: dead reckoning + dojezd --- */
        const target = destination([v.lon, v.lat], speedMps * sinceObs, v.bearing ?? 0);
        const distErr = haversine(track.renderPos, target);
        if (distErr > 0.2) {
          const step = Math.min(distErr, clamp(distErr * CFG.gain, 0, CFG.maxCorrectionSpeed) * dt);
          const brg = calcBearing(track.renderPos, target);
          track.renderPos = destination(track.renderPos, step, brg);
        }
        track.renderBearing = lerpAngle(track.renderBearing, v.bearing ?? track.renderBearing, clamp(dt * 3.5, 0, 1));
      }

      if (!track.shape) {
        track.renderSpeed += (track.speedEstimate - track.renderSpeed) * (1 - Math.exp(-8 * dt));
      }

      /* --- stopa --- */
      if (withTrails) {
        const tSec = nowMs / 1000;
        const last = track.trail[track.trail.length - 1];
        if (!last || haversine([last[0], last[1]], track.renderPos) > 6) {
          track.trail.push([track.renderPos[0], track.renderPos[1], tSec]);
        }
        while (track.trail.length && track.trail[0][2] < trailCutoff) track.trail.shift();
        if (track.trail.length > 220) track.trail.splice(0, track.trail.length - 220);
      }

      /* --- predikce --- */
      let predictions = null;
      if (withPredictions && track.renderSpeed > 2) predictions = this.predict(track, CFG.predictSec);

      out.push({
        ...v,
        lon: track.renderPos[0],
        lat: track.renderPos[1],
        position: track.renderPos,
        bearing: track.renderBearing,
        renderSpeedKmh: track.renderSpeed,
        speedKmh: track.speedEstimate,
        speedEstimated: true,
        onRoute: !!track.shape,
        trail: withTrails ? track.trail : null,
        predictions,
        stale: (nowMs - track.lastUpdate) / 1000 > 90,
      });
    }
    return out;
  }

  predict(track, horizons) {
    const speedMps = track.renderSpeed / 3.6;
    const out = [];
    for (const h of horizons) {
      if (track.shape && track.renderDist != null) {
        const total = track.shape.cum[track.shape.cum.length - 1];
        const at = pointAtDistance(
          track.shape.path,
          track.shape.cum,
          clamp(track.renderDist + speedMps * h, 0, total),
        );
        out.push({ sec: h, position: at.position, bearing: at.bearing });
      } else {
        out.push({
          sec: h,
          position: destination(track.renderPos, speedMps * h, track.renderBearing),
          bearing: track.renderBearing,
        });
      }
    }
    return out;
  }

  get(id) {
    return this.tracks.get(id);
  }
  get size() {
    return this.tracks.size;
  }
}

export default VehicleInterpolator;
