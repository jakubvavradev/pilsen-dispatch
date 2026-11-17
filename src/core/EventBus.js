/**
 * Minimalistická událostní sběrnice. Moduly se navzájem neznají — mluví přes ni.
 *
 * Kanály používané v aplikaci:
 *   boot:log            { text, level }
 *   feed:status         { id, state, detail, count, latencyMs }
 *   vehicles:update     { vehicles, source, ts }
 *   bikes:update        { stations, source, ts }
 *   webcams:update      { cameras }
 *   poi:update          { pois }
 *   alerts:update       { alerts }
 *   network:ready       { network }
 *   target:select       { kind, id }        kind: vehicle|stop|bike|cam|poi
 *   target:clear        {}
 *   camera:follow       { vehicleId } | null
 *   layers:changed      { layers }
 *   route:result        { itineraries }
 *   route:hover         { itineraryId, legIndex } | null
 *   route:selected      { itinerary }
 *   map:click           { lngLat, object }
 *   map:pick-request    { role }            role: origin|destination
 *   ui:toast            { text, level }
 */
export class EventBus {
  constructor() {
    this.channels = new Map();
    this.anyHandlers = new Set();
  }

  on(channel, handler) {
    let set = this.channels.get(channel);
    if (!set) this.channels.set(channel, (set = new Set()));
    set.add(handler);
    return () => this.off(channel, handler);
  }

  once(channel, handler) {
    const off = this.on(channel, (payload) => {
      off();
      handler(payload);
    });
    return off;
  }

  off(channel, handler) {
    this.channels.get(channel)?.delete(handler);
  }

  onAny(handler) {
    this.anyHandlers.add(handler);
    return () => this.anyHandlers.delete(handler);
  }

  emit(channel, payload) {
    const set = this.channels.get(channel);
    if (set) {
      for (const handler of [...set]) {
        try {
          handler(payload);
        } catch (err) {
          console.error(`[bus] handler failed on "${channel}"`, err);
        }
      }
    }
    for (const handler of this.anyHandlers) {
      try {
        handler(channel, payload);
      } catch {
        /* ignore */
      }
    }
  }
}

export const bus = new EventBus();
export default bus;
