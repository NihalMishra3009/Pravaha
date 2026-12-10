/**
 * Simplified authentic WGS84 coastline outline of India with detailed
 * Gujarat / Gulf of Khambhat / Konkan / Mumbai coastline for offline-safe
 * MapLibre GL JS base rendering when raster tiles are unavailable.
 * Coordinates are [longitude, latitude].
 */
export const INDIA_LANDMASS_GEOJSON: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'India' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            // Gujarat / Kutch -> Gulf of Khambhat -> Mumbai -> Konkan -> South -> East -> North
            [68.18, 23.68],
            [68.85, 22.95],
            [68.96, 22.24], // Dwarka
            [69.60, 21.64], // Porbandar
            [70.38, 20.89], // Veraval
            [70.95, 20.71], // Diu
            [72.15, 21.75], // Bhavnagar coast
            [72.55, 22.28], // Khambhat head
            [72.62, 21.70], // Bharuch / Narmada
            [72.66, 21.12], // Hazira / Surat mouth
            [72.83, 20.41], // Daman / Vapi coast
            [72.72, 19.79], // Boisar / Palghar coast
            [72.77, 19.45], // Virar coast
            [72.80, 19.04], // Mumbai coastline
            [72.92, 18.88], // Colaba / Alibaug
            [73.30, 17.00], // Ratnagiri
            [73.80, 15.49], // Goa
            [74.84, 12.87], // Mangaluru
            [76.26, 9.93], // Kochi
            [77.54, 8.08], // Kanyakumari
            [78.95, 9.28], // Rameswaram
            [79.85, 10.76], // Nagapattinam
            [80.28, 13.08], // Chennai
            [81.10, 15.80], // Krishna delta
            [83.31, 17.69], // Visakhapatnam
            [85.85, 19.80], // Puri coast
            [87.55, 21.45], // Balasore
            [88.36, 21.65], // Sundarbans
            [88.90, 24.10],
            [89.80, 26.20], // North Bengal / Assam
            [92.75, 24.80], // Tripura / Mizoram boundary
            [94.70, 26.80], // Nagaland / Arunachal
            [97.10, 28.20], // Eastern Arunachal
            [91.80, 27.80],
            [88.50, 27.90], // Sikkim
            [84.50, 27.50], // UP / Bihar border
            [80.20, 30.10], // Uttarakhand
            [78.90, 32.50], // Ladakh / Himachal
            [77.60, 35.40], // Northern Ladakh
            [74.50, 34.40], // Kashmir
            [74.80, 31.60], // Amritsar
            [73.10, 29.80], // Ganganagar
            [70.20, 27.00], // Jaisalmer
            [70.90, 24.60], // Rann of Kutch North
            [68.80, 24.20],
            [68.18, 23.68],
          ],
        ],
      },
    },
  ],
};

/**
 * Major corridor city / state label reference points strictly from published geography
 * for orientation inside the India map layer.
 */
export const INDIA_REGION_CONTEXT_LABELS: Array<{ name: string; lng: number; lat: number }> = [
  { name: 'ARABIAN SEA', lng: 70.6, lat: 19.6 },
  { name: 'GUJARAT', lng: 71.7, lat: 22.6 },
  { name: 'MAHARASHTRA', lng: 74.9, lat: 19.4 },
];
