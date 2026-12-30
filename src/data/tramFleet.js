/**
 * Pilsen tram fleet: fleet number → vehicle type.
 *
 * The PMDP feed sends the fleet number increased by 1000 (1295 = car 295).
 * Ranges follow the public roster at plzensketramvaje.cz (state: December 2026).
 * T3R.PLF and the short Varios run as permanently coupled pairs; the feed reports
 * only one car of the pair, so `cars: 2` tells the renderer to draw both.
 */

export const TRAM_TYPES = {
  kt8: { name: 'Tatra KT8D5-RN2P', cars: 1 },
  t3plf: { name: 'Tatra T3R.PLF', cars: 2 },
  vario: { name: 'Vario LFR.S', cars: 2 },
  varioPlus: { name: 'Vario LF plus', cars: 2, model: 'vario' },
  vario22: { name: 'Vario LF2/2 IN', cars: 1 },
  evo2: { name: 'EVO2', cars: 1 },
  t40: { name: 'Škoda 40T ForCity Smart', cars: 1 },
};

const RANGES = [
  [288, 299, 'kt8'],
  [315, 332, 't3plf'],
  [333, 335, 'vario'],
  [336, 337, 'varioPlus'],
  [338, 353, 'vario'],
  [354, 355, 'varioPlus'],
  [356, 360, 'vario'],
  [361, 363, 'vario22'],
  [364, 365, 'vario'],
  [366, 366, 'vario22'],
  [367, 368, 'varioPlus'],
  [369, 384, 'evo2'],
  [385, 406, 't40'],
];

/** @returns {{id:string,name:string,cars:number,model:string,fleetNumber:number}|null} null = unknown car */
export function tramType(vehicleNumber) {
  const raw = Number(vehicleNumber);
  if (!Number.isInteger(raw)) return null;
  const n = raw >= 1000 && raw < 2000 ? raw - 1000 : raw;
  const hit = RANGES.find(([from, to]) => n >= from && n <= to);
  if (!hit) return null;
  const id = hit[2];
  return { id, model: id, ...TRAM_TYPES[id], fleetNumber: n };
}
