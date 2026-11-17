/**
 * GeolocationService — tracking the user's own position
 * =====================================================
 *
 * Holds the position from `navigator.geolocation.watchPosition` and broadcasts it on the bus.
 * Used by the planner ("from here") and by the map (marker with accuracy circle).
 *
 * Two things to watch out for when deploying:
 *   • The Geolocation API works **only in a secure context** — https or
 *     localhost. On a NAS served over plain http the browser will not
 *     hand out the position, and the user has to be told so, not left in silence.
 *   • Consent is requested only on a user gesture, so tracking starts
 *     only after a click, not on its own at load.
 */

import bus from '../core/EventBus.js';

export class GeolocationService {
  constructor() {
    this.watchId = null;
    this.position = null;
    this.error = null;
    this.tracking = false;
  }

  get supported() {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
  }

  get secure() {
    return typeof window !== 'undefined' && window.isSecureContext;
  }

  /** Why tracking cannot be started — or `null` if everything is fine. */
  blockedReason() {
    if (!this.supported) return 'browser does not support geolocation';
    if (!this.secure) return 'location requires https (or localhost)';
    return null;
  }

  start() {
    const blocked = this.blockedReason();
    if (blocked) {
      this.error = blocked;
      bus.emit('geo:error', { message: blocked });
      bus.emit('ui:toast', { text: `LOCATION UNAVAILABLE — ${blocked.toUpperCase()}`, level: 'warn' });
      return false;
    }
    if (this.tracking) return true;

    this.tracking = true;
    bus.emit('geo:state', { tracking: true });

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.error = null;
        this.position = {
          lon: pos.coords.longitude,
          lat: pos.coords.latitude,
          accuracy: pos.coords.accuracy,
          heading: Number.isFinite(pos.coords.heading) ? pos.coords.heading : null,
          speedKmh: Number.isFinite(pos.coords.speed) ? pos.coords.speed * 3.6 : null,
          at: pos.timestamp,
        };
        bus.emit('geo:update', { position: this.position });
      },
      (err) => {
        const msg =
          {
            1: 'location access denied',
            2: 'location unavailable',
            3: 'location request timed out',
          }[err.code] ?? err.message;
        this.error = msg;
        bus.emit('geo:error', { message: msg });
        bus.emit('ui:toast', { text: `LOCATION: ${msg.toUpperCase()}`, level: 'warn' });
        // denial is permanent — no point in keeping the tracking going
        if (err.code === 1) this.stop();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
    return true;
  }

  stop() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.tracking = false;
    bus.emit('geo:state', { tracking: false });
  }

  toggle() {
    if (this.tracking) {
      this.stop();
      return false;
    }
    return this.start();
  }

  /** One-off position lookup — for the "from here" button. */
  once(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const blocked = this.blockedReason();
      if (blocked) return reject(new Error(blocked));
      if (this.position && Date.now() - this.position.at < 30000) return resolve(this.position);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.position = {
            lon: pos.coords.longitude,
            lat: pos.coords.latitude,
            accuracy: pos.coords.accuracy,
            heading: null,
            speedKmh: null,
            at: pos.timestamp,
          };
          bus.emit('geo:update', { position: this.position });
          resolve(this.position);
        },
        (err) => reject(new Error(err.message)),
        { enableHighAccuracy: true, timeout: timeoutMs },
      );
    });
  }
}

export default GeolocationService;
