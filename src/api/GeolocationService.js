/**
 * GeolocationService — sledování vlastní polohy
 * =============================================
 *
 * Drží polohu z `navigator.geolocation.watchPosition` a vysílá ji na sběrnici.
 * Používá ji plánovač („odsud“) i mapa (značka s kruhem přesnosti).
 *
 * Pozor na dvě věci, na které se dá narazit při nasazení:
 *   • Geolocation API funguje **jen v zabezpečeném kontextu** — https nebo
 *     localhost. Na NASu servírovaném přes prosté http prohlížeč polohu
 *     nevydá a je potřeba to uživateli říct, ne mlčet.
 *   • Souhlas se ptá pouze na uživatelské gesto, takže sledování startuje
 *     až po kliknutí, ne samo při načtení.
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

  /** Proč sledování nejde spustit — nebo `null`, když je vše v pořádku. */
  blockedReason() {
    if (!this.supported) return 'prohlížeč neumí geolokaci';
    if (!this.secure) return 'poloha vyžaduje https (nebo localhost)';
    return null;
  }

  start() {
    const blocked = this.blockedReason();
    if (blocked) {
      this.error = blocked;
      bus.emit('geo:error', { message: blocked });
      bus.emit('ui:toast', { text: `POLOHA NEDOSTUPNÁ — ${blocked.toUpperCase()}`, level: 'warn' });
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
            1: 'přístup k poloze zamítnut',
            2: 'poloha není dostupná',
            3: 'vypršel čas na určení polohy',
          }[err.code] ?? err.message;
        this.error = msg;
        bus.emit('geo:error', { message: msg });
        bus.emit('ui:toast', { text: `POLOHA: ${msg.toUpperCase()}`, level: 'warn' });
        // zamítnutí je trvalé — nemá smysl dál držet sledování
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

  /** Jednorázové zjištění polohy — pro tlačítko „odsud“. */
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
