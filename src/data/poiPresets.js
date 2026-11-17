/**
 * Definition of POI categories for Overpass API queries.
 * Each category = a set of OSM filters + color + icon (glyph).
 */

export const POI_CATEGORIES = [
  {
    id: 'shop',
    label: 'Shops',
    glyph: '▣',
    color: [255, 176, 32],
    filters: [
      'nwr["shop"~"^(supermarket|convenience|mall|department_store|greengrocer|bakery)$"]',
    ],
    weight: 1,
  },
  {
    id: 'office',
    label: 'Offices & institutions',
    glyph: '⬢',
    color: [36, 215, 255],
    filters: [
      'nwr["amenity"~"^(townhall|police|fire_station|courthouse|post_office)$"]',
      'nwr["office"="government"]',
    ],
    weight: 2,
  },
  {
    id: 'education',
    label: 'Schools & ZČU',
    glyph: '✦',
    color: [176, 107, 255],
    filters: ['nwr["amenity"~"^(university|college|school)$"]'],
    weight: 2,
  },
  {
    id: 'health',
    label: 'Healthcare',
    glyph: '✚',
    color: [255, 59, 92],
    filters: ['nwr["amenity"~"^(hospital|clinic|doctors|pharmacy)$"]'],
    weight: 3,
  },
  {
    id: 'food',
    label: 'Restaurants & bars',
    glyph: '◈',
    color: [0, 255, 168],
    filters: ['nwr["amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"]'],
    weight: 1,
  },
  {
    id: 'culture',
    label: 'Culture & landmarks',
    glyph: '★',
    color: [255, 138, 212],
    filters: [
      'nwr["tourism"~"^(museum|gallery|attraction|viewpoint)$"]',
      'nwr["amenity"~"^(theatre|cinema|library)$"]',
      'nwr["historic"~"^(monument|memorial|castle)$"]',
    ],
    weight: 2,
  },
];

export const POI_BY_ID = new Map(POI_CATEGORIES.map((c) => [c.id, c]));

export default POI_CATEGORIES;
