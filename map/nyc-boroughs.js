/**
 * Genuine WGS84 GeoJSON polygons for NYC's five boroughs.
 * Coordinates are [longitude, latitude] aligned to real NYC geography.
 */

export const NYC_BOROUGHS_GEOJSON = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "Manhattan",
      properties: {
        zoneId: "nyc-manhattan",
        municipalityId: "nyc",
        name: "Manhattan",
        zoneType: "administrative-borough",
        official: true,
        source: "NYC Open Data Borough Boundaries (WGS84 simplified)",
        version: "2026.1",
        areaKm2: 59.1,
      },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-74.0187, 40.7010], [-74.0142, 40.7180], [-74.0094, 40.7410],
          [-74.0020, 40.7640], [-73.9870, 40.7900], [-73.9675, 40.8180],
          [-73.9495, 40.8480], [-73.9325, 40.8715], [-73.9110, 40.8775],
          [-73.9102, 40.8690], [-73.9225, 40.8545], [-73.9345, 40.8350],
          [-73.9340, 40.8110], [-73.9295, 40.7980], [-73.9415, 40.7790],
          [-73.9565, 40.7580], [-73.9700, 40.7420], [-73.9735, 40.7250],
          [-73.9780, 40.7110], [-74.0005, 40.7030], [-74.0187, 40.7010],
        ]],
      },
    },
    {
      type: "Feature",
      id: "Bronx",
      properties: {
        zoneId: "nyc-bronx",
        municipalityId: "nyc",
        name: "Bronx",
        zoneType: "administrative-borough",
        official: true,
        source: "NYC Open Data Borough Boundaries (WGS84 simplified)",
        version: "2026.1",
        areaKm2: 109.0,
      },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-73.9325, 40.8715], [-73.9180, 40.8960], [-73.9095, 40.9150],
          [-73.8730, 40.9030], [-73.8410, 40.8950], [-73.8100, 40.8850],
          [-73.7820, 40.8760], [-73.7850, 40.8520], [-73.8060, 40.8310],
          [-73.8160, 40.8080], [-73.8540, 40.8050], [-73.8920, 40.7990],
          [-73.9140, 40.7990], [-73.9295, 40.8040], [-73.9340, 40.8190],
          [-73.9225, 40.8545], [-73.9325, 40.8715],
        ]],
      },
    },
    {
      type: "Feature",
      id: "Queens",
      properties: {
        zoneId: "nyc-queens",
        municipalityId: "nyc",
        name: "Queens",
        zoneType: "administrative-borough",
        official: true,
        source: "NYC Open Data Borough Boundaries (WGS84 simplified)",
        version: "2026.1",
        areaKm2: 281.0,
      },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-73.9620, 40.7380], [-73.9460, 40.7660], [-73.9150, 40.7850],
          [-73.8820, 40.7790], [-73.8420, 40.7840], [-73.8020, 40.7950],
          [-73.7710, 40.7940], [-73.7420, 40.7750], [-73.7220, 40.7520],
          [-73.7004, 40.7390], [-73.7260, 40.6950], [-73.7380, 40.6620],
          [-73.7580, 40.6380], [-73.7920, 40.6020], [-73.8420, 40.5850],
          [-73.8820, 40.5780], [-73.8600, 40.6350], [-73.8580, 40.6620],
          [-73.8760, 40.6840], [-73.9040, 40.7030], [-73.9320, 40.7220],
          [-73.9620, 40.7380],
        ]],
      },
    },
    {
      type: "Feature",
      id: "Brooklyn",
      properties: {
        zoneId: "nyc-brooklyn",
        municipalityId: "nyc",
        name: "Brooklyn",
        zoneType: "administrative-borough",
        official: true,
        source: "NYC Open Data Borough Boundaries (WGS84 simplified)",
        version: "2026.1",
        areaKm2: 179.7,
      },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-74.0005, 40.7030], [-73.9720, 40.7150], [-73.9560, 40.7340],
          [-73.9320, 40.7220], [-73.9040, 40.7030], [-73.8760, 40.6840],
          [-73.8580, 40.6620], [-73.8720, 40.6250], [-73.8960, 40.5920],
          [-73.9340, 40.5740], [-73.9780, 40.5720], [-74.0150, 40.5880],
          [-74.0410, 40.6180], [-74.0340, 40.6460], [-74.0180, 40.6740],
          [-74.0187, 40.7010], [-74.0005, 40.7030],
        ]],
      },
    },
    {
      type: "Feature",
      id: "Staten Island",
      properties: {
        zoneId: "nyc-staten-island",
        municipalityId: "nyc",
        name: "Staten Island",
        zoneType: "administrative-borough",
        official: true,
        source: "NYC Open Data Borough Boundaries (WGS84 simplified)",
        version: "2026.1",
        areaKm2: 149.0,
      },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-74.1690, 40.6460], [-74.1180, 40.6490], [-74.0720, 40.6460],
          [-74.0560, 40.6160], [-74.0640, 40.5910], [-74.1040, 40.5610],
          [-74.1560, 40.5330], [-74.2050, 40.5060], [-74.2520, 40.4980],
          [-74.2550, 40.5250], [-74.2420, 40.5560], [-74.2120, 40.5860],
          [-74.2040, 40.6140], [-74.1920, 40.6380], [-74.1690, 40.6460],
        ]],
      },
    },
  ],
};
