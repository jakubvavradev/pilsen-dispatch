/**
 * VehicleInterpolator — smooth vehicle movement between GPS updates
 * ==================================================================
 *
 * PMDP sends positions over SignalR roughly every 10–30 s. So that vehicles
 * don't jump around the map in steps, this module keeps its own rendered
 * state at 60 FPS between updates:
 *
 *  1) SPEED ESTIMATE — from the last two reported positions and their times.
 *     The feed doesn't send speed, so it is derived (and smoothed so it
 *     doesn't jump around).
 *  2) DEAD RECKONING — from the last known position, it continues along the
 *     reported bearing at the estimated speed. Extrapolation is capped so
 *     that during a feed outage the vehicle doesn't drive off across half
 *     the city.
 *  3) SNAP TO ROUTE — when the route of the vehicle's trip is known (PMDP
 *     `/provoz/trasaspoje`), we don't work with lon/lat but with the distance
 *     along the route. The vehicle then never leaves the rails and turns
 *     correctly in curves.
 *  4) CATCH-UP INSTEAD OF JUMPS — the rendered position never goes backwards.
 *     When the virtual vehicle gets ahead of the real one (extrapolation
 *     overshoots), it doesn't reverse — it just slows down and waits until
 *     the live position catches up. When it lags behind, it speeds up. The
 *     vehicle thus moves smoothly along the route and always forward, as it
 *     would really drive.
 *
 * Prediction vectors (+30/60/120 s) and light trails come from the same model.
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
    /** speed at which the rendered vehicle is currently moving (m/s) */
    this.renderMps = 0;
    this.shape = null; // { path, cum } — trip route
    this.shapeConnectionId = null;
    this.trail = [];
    /** since when the reported position has been lagging behind the rendered one (safeguard against getting stuck) */
    this.behindSince = null;
    this.lastUpdate = v.timestamp ?? Date.now();
    this.prevObs = null;
  }
}

export class VehicleInterpolator {
  constructor() {
    this.tracks = new Map();
    this.lastFrame = performance.now();
    /** @type {(vehicle:object)=>void} optional request to fetch the trip route */
    this.requestPath = null;
  }

  /**
   * Assigns the vehicle the geometry of its trip (from PMDP `/provoz/trasaspoje`).
   * The vehicle is then rendered along the route, not along a straight line.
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

  /* ------------------------------ ingest ----------------------------- */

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

      // the feed doesn't send speed — we derive it from the displacement between reports
      if (dt > 1 && dt < 180 && moved >= 0) {
        const raw = (moved / dt) * 3.6;
        // ignore nonsensical jumps (GPS skips, vehicle swap on a run)
        if (raw < 90) {
          track.speedEstimate = track.speedEstimate
            ? track.speedEstimate * 0.55 + raw * 0.45
            : raw;
        }
      }

      // heading: the feed sends a bearing, but when stationary it tends to be 0 → fill in from movement
      let bearing = v.bearing;
      if ((bearing == null || bearing === 0) && moved > 6) {
        bearing = calcBearing([prev.lon, prev.lat], [v.lon, v.lat]);
      }
      if (bearing == null) bearing = track.renderBearing;

      // trip change = new route; discard the old one
      if (prev && prev.connectionId !== v.connectionId) {
        track.shape = null;
        track.renderDist = null;
        track.trail.length = 0;
      }

      track.prevObs = prev;
      track.meta = { ...v, bearing, speedKmh: track.speedEstimate };
      track.lastUpdate = v.timestamp ?? ts;

      // position along the route, if we know it
      if (track.shape) {
        const proj = projectOnPath(track.shape.path, track.shape.cum, [v.lon, v.lat]);
        if (proj.dist < 160) {
          if (track.renderDist == null) track.renderDist = proj.along;

          /*
           * Within a single run the vehicle never goes back: the target only moves forward.
           * A new run is recognized by a change of ConnectionId
           * (handled above), so we don't need any backward reset here — it would only cause
           * a visible jump backwards when a report lags for a moment.
           */
          track.targetDist = Math.max(track.targetDist ?? proj.along, proj.along);

          /*
           * Safeguard against getting stuck: if the vehicle got snapped to the route wrongly
           * and the reported position stays behind the rendered one for a long time, we
           * discard the geometry and go back to raw coordinates.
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
          track.shape = null; // detour — we don't trust the geometry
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

  /* ----------------------------- rendering --------------------------- */

  /**
   * @param {number} nowMs  scene time
   * @param {object} opts   `dt` forces the frame length in seconds — used
   *                        in tests and in deterministic playback,
   *                        otherwise the real time between frames is used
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
        /* --- along the trip route --- */
        const total = track.shape.cum[track.shape.cum.length - 1];
        // where the vehicle would get to if it held the last known speed
        const target = clamp(track.targetDist + speedMps * sinceObs, 0, total);
        const err = target - track.renderDist;

        /*
         * The speed of the rendered vehicle depends on whether it is behind
         * or ahead — but it is never negative. If it overtakes the real vehicle,
         * it just slows down (even to zero) and lets itself be caught up; reversing
         * would look unnatural and confuse the dispatcher.
         */
        const desired = clamp(
          speedMps + err * CFG.catchUpGain,
          0,
          Math.max(speedMps * CFG.maxOvershoot, CFG.minCatchUpMps),
        );
        // the change of speed is limited so the vehicle doesn't jerk
        const accel = clamp(desired - track.renderMps, -CFG.maxDecel * dt, CFG.maxAccel * dt);
        track.renderMps = Math.max(0, track.renderMps + accel);

        track.renderDist = clamp(track.renderDist + track.renderMps * dt, 0, total);
        const at = pointAtDistance(track.shape.path, track.shape.cum, track.renderDist);
        track.renderPos = at.position;
        track.renderBearing = lerpAngle(track.renderBearing, at.bearing, clamp(dt * 5.5, 0, 1));
        track.renderSpeed = track.renderMps * 3.6;
      } else {
        /* --- free movement: dead reckoning + settling --- */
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

      /* --- trail --- */
      if (withTrails) {
        const tSec = nowMs / 1000;
        const last = track.trail[track.trail.length - 1];
        if (!last || haversine([last[0], last[1]], track.renderPos) > 6) {
          track.trail.push([track.renderPos[0], track.renderPos[1], tSec]);
        }
        while (track.trail.length && track.trail[0][2] < trailCutoff) track.trail.shift();
        if (track.trail.length > 220) track.trail.splice(0, track.trail.length - 220);
      }

      /* --- prediction --- */
      let predictions = null;
      if (withPredictions && track.renderSpeed > 2) predictions = this.predict(track, CFG.predictSec);

      out.push({
        ...v,
        __kind: 'vehicle', // tells the map what was clicked
        lon: track.renderPos[0],
        lat: track.renderPos[1],
        position: track.renderPos,
        bearing: track.renderBearing,
        renderSpeedKmh: track.renderSpeed,
        speedKmh: track.speedEstimate,
        speedEstimated: true,
        onRoute: !!track.shape,
        // position along the trip route — articulated trams bend by it
        shape: track.shape,
        along: track.renderDist,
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
