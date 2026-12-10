import {
  buildCorridor3dInfrastructureGeoJson,
  buildDarkDigitalTwinMapStyle,
  buildDigitalTwinBulletTrain3dGeoJson,
  CORRIDOR_CONSTANTS,
  MAHSR_CORRIDOR_BOUNDS,
  MAHSR_CORRIDOR_STATIONS,
  splitCorridorRouteAtTrain,
} from '@pravaha/contracts';
import {
  Compass,
  Crosshair,
  Globe,
  Layers,
  LocateFixed,
  Maximize,
  Maximize2,
  Minimize,
  Video,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DigitalTwinThreeLayer, type ThreeTrainInput } from './DigitalTwinThreeLayer';

if (typeof window !== 'undefined' && typeof maplibregl.setWorkerUrl === 'function') {
  maplibregl.setWorkerUrl(maplibreWorkerUrl);
}
import { OpsTrainSummary, Station } from '../types/operations';
import {
  buildCorridorGeoJson,
  getOrderedStationsForDirection,
  ResolvedTrainMarker,
  resolveTrainMarker,
} from '../utils/geoHelpers';
import { INDIA_LANDMASS_GEOJSON } from '../utils/indiaGeoPolygon';

interface CorridorGeoMapProps {
  stations: Station[];
  trains: OpsTrainSummary[];
  selectedScheduleId: number | null;
  onSelectSchedule: (scheduleId: number) => void;
}

const OFFLINE_VECTOR_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    'india-landmass': {
      type: 'geojson',
      data: INDIA_LANDMASS_GEOJSON,
    },
  },
  layers: [
    {
      id: 'arabian-sea-bg',
      type: 'background',
      paint: { 'background-color': '#090e1a' },
    },
    {
      id: 'india-land-fill',
      type: 'fill',
      source: 'india-landmass',
      paint: {
        'fill-color': '#111827',
        'fill-outline-color': '#334155',
      },
    },
  ],
};

function statusColorForTrain(marker: ResolvedTrainMarker): string {
  if (marker.phase === 'CANCELLED') return '#dc2626';
  if (marker.delayMinutes > 0) return '#d97706';
  if (marker.phase === 'ARRIVED') return '#059669';
  if (marker.phase === 'BOARDING') return '#7c3aed';
  return '#1d4ed8';
}

function createBulletTrainSvgIcon(color: string, isSelected: boolean, headingDeg: number): string {
  const stroke = isSelected ? '#f59e0b' : '#ffffff';
  const halo = isSelected
    ? '<circle cx="16" cy="16" r="14" fill="rgba(245,158,11,0.32)" stroke="#f59e0b" stroke-width="1.6"/>'
    : '';
  return `<svg width="32" height="32" viewBox="0 0 32 32" style="display:block;overflow:visible;">
    ${halo}
    <g transform="translate(16,16) rotate(${headingDeg.toFixed(1)})">
      <path d="M0,-12 C3.8,-8 5,-2 5,5 L4,11 L-4,11 L-5,5 C-5,-2 -3.8,-8 0,-12 Z" fill="${color}" stroke="${stroke}" stroke-width="1.7"/>
      <path d="M0,-9 L2.2,-4 L-2.2,-4 Z" fill="#fef3c7"/>
    </g>
  </svg>`;
}

export const CorridorGeoMap: React.FC<CorridorGeoMapProps> = React.memo(({
  stations,
  trains,
  selectedScheduleId,
  onSelectSchedule,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const trainMarkersRef = useRef<
    Map<
      number,
      {
        marker: maplibregl.Marker;
        root: HTMLButtonElement;
        iconWrap: HTMLSpanElement;
        labelEl: HTMLSpanElement;
        lastPosSig: string;
        lastSvgSig: string;
        lastLabelSig: string;
      }
    >
  >(new Map());
  const stationMarkersFallbackRef = useRef<maplibregl.Marker[]>([]);

  const [styleLoaded, setStyleLoaded] = useState(false);
  const [hasGlyphStyle, setHasGlyphStyle] = useState(true);
  const [is3d, setIs3d] = useState(true);
  const [useSatellite, setUseSatellite] = useState(false);
  const [cameraMode, setCameraMode] = useState<'overview' | 'follow' | 'chase' | 'side' | 'station' | 'explore'>('overview');
  const followSelected = cameraMode === 'follow' || cameraMode === 'chase' || cameraMode === 'side';
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(6.3);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [focusedStation, setFocusedStation] = useState<{
    code: string;
    name: string;
    city: string;
    kmFromMumbai: number;
    latitude: number;
    longitude: number;
  } | null>(null);
  const is3dRef = useRef(is3d);
  is3dRef.current = is3d;
  const threeLayerRef = useRef<DigitalTwinThreeLayer | null>(null);
  const lastStaticLayerSigRef = useRef('');
  const lastFollowCameraRef = useRef<{ lat: number; lng: number; heading: number; mode: string; is3d: boolean; at: number } | null>(null);

  const sortedStations = useMemo(() => {
    const valid = [...stations]
      .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
      .sort((a, b) => a.sequenceOrder - b.sequenceOrder);
    if (valid.length >= 2) return valid;
    return MAHSR_CORRIDOR_STATIONS.map((s) => ({
      id: s.sequenceOrder,
      code: s.code,
      name: s.name,
      shortName: s.shortName,
      city: s.city,
      state: s.state,
      sequenceOrder: s.sequenceOrder,
      kmFromMumbai: s.kmFromMumbai,
      isUnderground: s.isUnderground,
      latitude: s.latitude,
      longitude: s.longitude,
      platformCount: 4,
      defaultBoardingGatePrefix: `G-${s.code}`,
      tagline: '',
    }));
  }, [stations]);

  const corridorGeoJson = useMemo(() => buildCorridorGeoJson(sortedStations), [sortedStations]);
  const stationTerminals3dGeoJson = useMemo(() => {
    const fullInfra = buildCorridor3dInfrastructureGeoJson(sortedStations);
    return {
      type: 'FeatureCollection' as const,
      features: fullInfra.features.filter((f) =>
        ['platform', 'concourse', 'tunnel-portal', 'tunnel-arch'].includes(f.properties.part)
      ),
    };
  }, [sortedStations]);

  const stationsGeoJson = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: sortedStations.map((st, idx) => {
        const isOrigin = idx === 0;
        const isDest = idx === sortedStations.length - 1;
        const isEndpoint = isOrigin || isDest;
        return {
          type: 'Feature',
          id: `st-${st.code}`,
          properties: {
            code: st.code,
            name: st.name,
            city: st.city,
            kmFromMumbai: st.kmFromMumbai,
            label: isEndpoint ? `${st.shortName} (${st.code})` : st.shortName,
            role: isOrigin ? 'origin' : isDest ? 'destination' : 'intermediate',
            isEndpoint,
            sortKey: isEndpoint ? 1 : 5 + idx,
            dotRadius: isEndpoint ? 6.5 : 4.5,
            dotColor: isOrigin ? '#059669' : isDest ? '#dc2626' : '#ffffff',
          },
          geometry: { type: 'Point', coordinates: [st.longitude, st.latitude] },
        };
      }),
    }),
    [sortedStations]
  );

  const trainMarkers = useMemo(
    () =>
      trains
        .map((t) => resolveTrainMarker(t, sortedStations))
        .filter((m): m is ResolvedTrainMarker => m !== null),
    [trains, sortedStations]
  );

  const trains3dGeoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    if (hasGlyphStyle) {
      return { type: 'FeatureCollection', features: [] };
    }
    return {
      type: 'FeatureCollection',
      features: trainMarkers.flatMap((m) => {
        const ordered = getOrderedStationsForDirection(
          sortedStations,
          m.direction,
          m.originCode,
          m.destinationCode
        );
        const routeCoords = ordered.map((s): [number, number] => [s.longitude, s.latitude]);
        return buildDigitalTwinBulletTrain3dGeoJson(
          m.lat,
          m.lng,
          m.headingDeg,
          zoomLevel,
          routeCoords,
          m.progressRatio
        ).features;
      }),
    };
  }, [hasGlyphStyle, trainMarkers, sortedStations, zoomLevel]);

  const threeTrainsInput = useMemo<ThreeTrainInput[]>(
    () =>
      trainMarkers.map((m) => {
        const ordered = getOrderedStationsForDirection(
          sortedStations,
          m.direction,
          m.originCode,
          m.destinationCode
        );
        return {
          scheduleId: m.scheduleId,
          trainNumber: m.trainNumber,
          lat: m.lat,
          lng: m.lng,
          headingDeg: m.headingDeg,
          progressRatio: m.progressRatio,
          routeCoords: ordered.map((s) => [s.longitude, s.latitude]),
          isSelected: (selectedScheduleId ?? trainMarkers[0]?.scheduleId) === m.scheduleId,
          isRunning: m.isRunning,
          phase: m.phase,
        };
      }),
    [trainMarkers, sortedStations, selectedScheduleId]
  );

  const selectedMarker =
    trainMarkers.find((m) => m.scheduleId === selectedScheduleId) ?? trainMarkers[0] ?? null;

  const selectedRouteSplit = useMemo(() => {
    if (!selectedMarker) {
      return splitCorridorRouteAtTrain({ stations: [], progressRatio: 0 });
    }
    const ordered = getOrderedStationsForDirection(
      sortedStations,
      selectedMarker.direction,
      selectedMarker.originCode,
      selectedMarker.destinationCode
    );
    return splitCorridorRouteAtTrain({
      stations: ordered,
      currentLatitude: selectedMarker.lat,
      currentLongitude: selectedMarker.lng,
      progressRatio: selectedMarker.progressRatio,
      phase: selectedMarker.phase,
    });
  }, [selectedMarker, sortedStations]);

  const corridorRef = useRef(corridorGeoJson);
  const completedRouteRef = useRef(selectedRouteSplit.completed);
  const remainingRouteRef = useRef(selectedRouteSplit.remaining);
  const stationsGeoRef = useRef(stationsGeoJson);
  const sortedStationsRef = useRef(sortedStations);
  const stationTerminalsRef = useRef(stationTerminals3dGeoJson);
  const trains3dRef = useRef(trains3dGeoJson);
  const threeTrainsRef = useRef(threeTrainsInput);
  corridorRef.current = corridorGeoJson;
  completedRouteRef.current = selectedRouteSplit.completed;
  remainingRouteRef.current = selectedRouteSplit.remaining;
  stationsGeoRef.current = stationsGeoJson;
  sortedStationsRef.current = sortedStations;
  stationTerminalsRef.current = stationTerminals3dGeoJson;
  trains3dRef.current = trains3dGeoJson;
  threeTrainsRef.current = threeTrainsInput;

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      setTimeout(() => mapRef.current?.resize(), 60);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    let map: maplibregl.Map | null = null;
    let fellBackOffline = false;

    const ensureRealisticLayers = (m: maplibregl.Map, useSymbols: boolean) => {
      if (useSymbols) {
        try {
          m.setTerrain(is3dRef.current ? { source: 'mahsr-dem', exaggeration: 1.85 } : null);
          m.setSky({
            'sky-color': '#090e1a',
            'horizon-color': '#1e293b',
            'atmosphere-blend': 0.85,
          });
        } catch {
          // Safe guard if WebGL terrain fails on older GPU drivers
        }
      }

      if (m.getSource('mahsr-corridor')) {
        (m.getSource('mahsr-corridor') as maplibregl.GeoJSONSource).setData(corridorRef.current);
      } else {
        m.addSource('mahsr-corridor', { type: 'geojson', data: corridorRef.current });
      }
      if (!m.getLayer('corridor-casing')) {
        m.addLayer({
          id: 'corridor-casing',
          type: 'line',
          source: 'mahsr-corridor',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#0f172a', 'line-width': 7.5, 'line-opacity': 0.9 },
        });
      }
      if (!m.getLayer('corridor-rail-line')) {
        m.addLayer({
          id: 'corridor-rail-line',
          type: 'line',
          source: 'mahsr-corridor',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#475569', 'line-width': 4.2, 'line-opacity': 0.92 },
        });
      }
      if (!m.getLayer('corridor-center-rail')) {
        m.addLayer({
          id: 'corridor-center-rail',
          type: 'line',
          source: 'mahsr-corridor',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#94a3b8',
            'line-width': 1.2,
            'line-dasharray': [2.5, 2.5],
          },
        });
      }

      if (m.getSource('mahsr-remaining-route')) {
        (m.getSource('mahsr-remaining-route') as maplibregl.GeoJSONSource).setData(
          remainingRouteRef.current as unknown as GeoJSON.GeoJSON
        );
      } else {
        m.addSource('mahsr-remaining-route', {
          type: 'geojson',
          data: remainingRouteRef.current as unknown as GeoJSON.GeoJSON,
        });
      }
      if (!m.getLayer('mahsr-remaining-route-line')) {
        m.addLayer({
          id: 'mahsr-remaining-route-line',
          type: 'line',
          source: 'mahsr-remaining-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#38bdf8',
            'line-width': ['interpolate', ['linear'], ['zoom'], 6, 4.2, 13, 2.2],
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.86, 13, 0.42],
            'line-dasharray': [2.2, 1.6],
          },
        });
      }

      if (m.getSource('mahsr-completed-route')) {
        (m.getSource('mahsr-completed-route') as maplibregl.GeoJSONSource).setData(
          completedRouteRef.current as unknown as GeoJSON.GeoJSON
        );
      } else {
        m.addSource('mahsr-completed-route', {
          type: 'geojson',
          data: completedRouteRef.current as unknown as GeoJSON.GeoJSON,
        });
      }
      if (!m.getLayer('mahsr-completed-route-line')) {
        m.addLayer({
          id: 'mahsr-completed-route-line',
          type: 'line',
          source: 'mahsr-completed-route',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: {
            'line-color': '#1d4ed8',
            'line-width': ['interpolate', ['linear'], ['zoom'], 6, 5.2, 13, 2.6],
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0.92, 13, 0.45],
          },
        });
      }

      if (m.getSource('mahsr-station-terminals-3d')) {
        (m.getSource('mahsr-station-terminals-3d') as maplibregl.GeoJSONSource).setData(
          stationTerminalsRef.current
        );
      } else {
        m.addSource('mahsr-station-terminals-3d', {
          type: 'geojson',
          data: stationTerminalsRef.current,
        });
      }
      if (!m.getLayer('mahsr-stations-3d')) {
        m.addLayer({
          id: 'mahsr-stations-3d',
          type: 'fill-extrusion',
          source: 'mahsr-station-terminals-3d',
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-base': ['get', 'base'],
            'fill-extrusion-height': ['get', 'height'],
            'fill-extrusion-opacity': 0.85,
          },
        });
      }

      if (m.getSource('mahsr-trains-3d')) {
        (m.getSource('mahsr-trains-3d') as maplibregl.GeoJSONSource).setData(trains3dRef.current);
      } else {
        m.addSource('mahsr-trains-3d', { type: 'geojson', data: trains3dRef.current });
      }
      if (!m.getLayer('mahsr-trains-3d-layer')) {
        m.addLayer({
          id: 'mahsr-trains-3d-layer',
          type: 'fill-extrusion',
          source: 'mahsr-trains-3d',
          layout: { visibility: useSymbols ? 'none' : 'visible' },
          paint: {
            'fill-extrusion-color': ['get', 'color'],
            'fill-extrusion-base': ['get', 'base'],
            'fill-extrusion-height': ['get', 'height'],
            'fill-extrusion-opacity': 0.96,
          },
        });
      }

      if (useSymbols && !m.getLayer('mahsr-three-digital-twin')) {
        const threeLayer = new DigitalTwinThreeLayer();
        threeLayerRef.current = threeLayer;
        threeLayer.setStationsInfrastructure(sortedStationsRef.current);
        threeLayer.setTrains(threeTrainsRef.current);
        m.addLayer(threeLayer);
      }

      if (m.getSource('mahsr-stations')) {
        (m.getSource('mahsr-stations') as maplibregl.GeoJSONSource).setData(stationsGeoRef.current);
      } else {
        m.addSource('mahsr-stations', { type: 'geojson', data: stationsGeoRef.current });
      }
      if (!m.getLayer('mahsr-station-dots')) {
        m.addLayer({
          id: 'mahsr-station-dots',
          type: 'circle',
          source: 'mahsr-stations',
          paint: {
            'circle-radius': ['get', 'dotRadius'],
            'circle-color': ['get', 'dotColor'],
            'circle-stroke-color': '#1e3a8a',
            'circle-stroke-width': 2,
          },
        });
      }
      if (useSymbols && !m.getLayer('mahsr-station-labels')) {
        m.addLayer({
          id: 'mahsr-station-labels',
          type: 'symbol',
          source: 'mahsr-stations',
          layout: {
            'text-field': ['get', 'label'],
            'text-font': ['Noto Sans Bold'],
            'text-size': ['case', ['get', 'isEndpoint'], 12, 10.5],
            'text-anchor': 'left',
            'text-offset': [0.9, 0],
            'text-padding': 6,
            'text-allow-overlap': false,
            'text-optional': true,
            'symbol-sort-key': ['get', 'sortKey'],
          },
          paint: {
            'text-color': '#ffffff',
            'text-halo-color': '#0f172a',
            'text-halo-width': 2.2,
          },
        });
      }
      setStyleLoaded(true);
    };

    try {
      const darkStyle = buildDarkDigitalTwinMapStyle({
        includeSatelliteSource: true,
        satelliteVisible: false,
        includeDemTerrain: true,
      }) as unknown as maplibregl.StyleSpecification;

      map = new maplibregl.Map({
        container: containerRef.current,
        style: darkStyle,
        center: [72.85, 21.1],
        zoom: 6.5,
        pitch: 50,
        bearing: -8,
        maxPitch: 78,
        minZoom: 4.1,
        maxZoom: 16.5,
        attributionControl: false,
      });

      map.on('style.load', () => {
        if (!map) return;
        ensureRealisticLayers(map, !fellBackOffline);
      });

      map.on('load', () => {
        try {
          map?.fitBounds(
            [
              [MAHSR_CORRIDOR_BOUNDS[0], MAHSR_CORRIDOR_BOUNDS[1]],
              [MAHSR_CORRIDOR_BOUNDS[2], MAHSR_CORRIDOR_BOUNDS[3]],
            ],
            { padding: { top: 56, right: 56, bottom: 56, left: 56 }, pitch: 50, bearing: -8, duration: 0 }
          );
          setTimeout(() => threeLayerRef.current?.refreshTerrainElevations(), 1200);
        } catch {
          // ignore quick unmount
        }
      });

      map.on('zoomend', () => {
        if (map) setZoomLevel(map.getZoom());
      });

      map.on('dragstart', () => {
        setCameraMode('explore');
      });

      map.on('mouseenter', 'mahsr-station-dots', () => {
        if (map) map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'mahsr-station-dots', () => {
        if (map) map.getCanvas().style.cursor = '';
      });
      map.on('click', 'mahsr-station-dots', (evt) => {
        const feat = evt.features?.[0];
        if (!feat || feat.geometry.type !== 'Point') return;
        const [lng, lat] = feat.geometry.coordinates as [number, number];
        const props = (feat.properties ?? {}) as Record<string, unknown>;
        const code = String(props.code || '');
        if (!code) return;
        setCameraMode('station');
        setFocusedStation({
          code,
          name: String(props.name || props.label || code),
          city: String(props.city || ''),
          kmFromMumbai: Number(props.kmFromMumbai || 0),
          latitude: lat,
          longitude: lng,
        });
        map?.flyTo({
          center: [lng, lat],
          zoom: 14.1,
          pitch: is3dRef.current ? 60 : 0,
          bearing: is3dRef.current ? -18 : 0,
          duration: 540,
        });
      });

      map.on('error', (evt: { error?: { message?: string } }) => {
        const msg = String(evt?.error?.message || '').toLowerCase();
        if (msg.includes('webgl')) {
          setWebglUnavailable(true);
          return;
        }
        if (!fellBackOffline && !map?.isStyleLoaded() && msg.includes('fetch')) {
          fellBackOffline = true;
          setHasGlyphStyle(false);
          map?.setStyle(OFFLINE_VECTOR_STYLE);
        }
      });

      mapRef.current = map;
    } catch {
      setWebglUnavailable(true);
    }

    const onWebGlLost = (e: Event) => {
      e.preventDefault();
      threeLayerRef.current = null;
      setWebglUnavailable(true);
    };
    const canvasEl = map?.getCanvas();
    canvasEl?.addEventListener('webglcontextlost', onWebGlLost, false);

    return () => {
      canvasEl?.removeEventListener('webglcontextlost', onWebGlLost, false);
      trainMarkersRef.current.forEach(({ marker }) => marker.remove());
      trainMarkersRef.current.clear();
      stationMarkersFallbackRef.current.forEach((m) => m.remove());
      stationMarkersFallbackRef.current = [];
      threeLayerRef.current = null;
      if (map) map.remove();
      mapRef.current = null;
      setStyleLoaded(false);
    };
  }, []);

  // Toggle Satellite overlay visibility cleanly without rebuilding style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded || !map.getLayer('esri-sat-layer')) return;
    map.setLayoutProperty('esri-sat-layer', 'visibility', useSatellite ? 'visible' : 'none');
    if (map.getLayer('mahsr-station-labels')) {
      map.setPaintProperty('mahsr-station-labels', 'text-color', '#f8fafc');
      map.setPaintProperty('mahsr-station-labels', 'text-halo-color', '#090e1a');
    }
  }, [styleLoaded, useSatellite]);

  // Toggle 3D Terrain Elevation + Extrusions dynamically
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    try {
      if (map.getSource('mahsr-dem')) {
        map.setTerrain(is3d ? { source: 'mahsr-dem', exaggeration: 1.85 } : null);
      }
      if (map.getLayer('building-3d')) {
        map.setLayoutProperty('building-3d', 'visibility', is3d ? 'visible' : 'none');
      }
      if (map.getLayer('mahsr-trains-3d-layer')) {
        map.setLayoutProperty(
          'mahsr-trains-3d-layer',
          'visibility',
          !hasGlyphStyle && is3d ? 'visible' : 'none'
        );
      }
      if (map.getLayer('mahsr-three-digital-twin')) {
        map.setLayoutProperty('mahsr-three-digital-twin', 'visibility', is3d ? 'visible' : 'none');
      }
      if (map.getLayer('mahsr-stations-3d')) {
        map.setLayoutProperty('mahsr-stations-3d', 'visibility', is3d ? 'visible' : 'none');
      }
    } catch {
      // safe terrain toggle fallback
    }
  }, [styleLoaded, hasGlyphStyle, is3d]);

  // Keep static corridor, 3D terminals & stations synchronized
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    const staticSig = `${hasGlyphStyle ? 1 : 0}|${sortedStations.map((s) => `${s.code}:${s.latitude.toFixed(5)},${s.longitude.toFixed(5)}`).join('|')}`;
    if (staticSig === lastStaticLayerSigRef.current) {
      threeLayerRef.current?.setStationsInfrastructure(sortedStations);
      return;
    }
    lastStaticLayerSigRef.current = staticSig;

    const cSrc = map.getSource('mahsr-corridor') as maplibregl.GeoJSONSource | undefined;
    if (cSrc) cSrc.setData(corridorGeoJson);
    const sSrc = map.getSource('mahsr-stations') as maplibregl.GeoJSONSource | undefined;
    if (sSrc) sSrc.setData(stationsGeoJson);
    const st3Src = map.getSource('mahsr-station-terminals-3d') as maplibregl.GeoJSONSource | undefined;
    if (st3Src) st3Src.setData(stationTerminals3dGeoJson);

    threeLayerRef.current?.setStationsInfrastructure(sortedStations);

    stationMarkersFallbackRef.current.forEach((m) => m.remove());
    stationMarkersFallbackRef.current = [];
    if (!hasGlyphStyle) {
      stationMarkersFallbackRef.current = sortedStations
        .filter((_, idx) => idx === 0 || idx === sortedStations.length - 1 || idx % 2 === 0)
        .map((st) => {
          const el = document.createElement('span');
          el.textContent = st.shortName;
          el.style.fontSize = '10px';
          el.style.fontWeight = '700';
          el.style.color = '#f8fafc';
          el.style.background = 'rgba(15,23,42,0.88)';
          el.style.padding = '1px 4px';
          el.style.borderRadius = '4px';
          el.style.pointerEvents = 'none';
          return new maplibregl.Marker({ element: el, anchor: 'left', offset: [8, 0] })
            .setLngLat([st.longitude, st.latitude])
            .addTo(map);
        });
    }
  }, [styleLoaded, hasGlyphStyle, corridorGeoJson, stationsGeoJson, stationTerminals3dGeoJson, sortedStations]);

  // Update Three.js 3D bullet trains; only serialize fallback GeoJSON layer when Three.js is hidden
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    threeLayerRef.current?.setTrains(threeTrainsInput);
    if (!hasGlyphStyle) {
      const t3Src = map.getSource('mahsr-trains-3d') as maplibregl.GeoJSONSource | undefined;
      if (t3Src) t3Src.setData(trains3dGeoJson);
    }
  }, [styleLoaded, hasGlyphStyle, threeTrainsInput, trains3dGeoJson]);

  // Update completed vs remaining route split cleanly without touching base corridor layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    const compSrc = map.getSource('mahsr-completed-route') as maplibregl.GeoJSONSource | undefined;
    if (compSrc) compSrc.setData(selectedRouteSplit.completed as unknown as GeoJSON.GeoJSON);
    const remSrc = map.getSource('mahsr-remaining-route') as maplibregl.GeoJSONSource | undefined;
    if (remSrc) remSrc.setData(selectedRouteSplit.remaining as unknown as GeoJSON.GeoJSON);
  }, [styleLoaded, selectedRouteSplit]);

  // Smooth camera Follow / Chase / Side updates on selected train without altering simulation state
  useEffect(() => {
    if (!followSelected || !selectedMarker || !mapRef.current) return;
    const now = Date.now();
    const prev = lastFollowCameraRef.current;
    if (
      prev &&
      prev.mode === cameraMode &&
      prev.is3d === is3d &&
      now - prev.at < 800 &&
      Math.abs(prev.lat - selectedMarker.lat) < 0.0005 &&
      Math.abs(prev.lng - selectedMarker.lng) < 0.0005
    ) {
      return;
    }
    if (
      prev &&
      prev.mode === cameraMode &&
      prev.is3d === is3d &&
      Math.abs(prev.lat - selectedMarker.lat) < 0.00015 &&
      Math.abs(prev.lng - selectedMarker.lng) < 0.00015 &&
      Math.abs(prev.heading - selectedMarker.headingDeg) < 2
    ) {
      return;
    }
    lastFollowCameraRef.current = {
      lat: selectedMarker.lat,
      lng: selectedMarker.lng,
      heading: selectedMarker.headingDeg,
      mode: cameraMode,
      is3d,
      at: now,
    };

    const isChase = cameraMode === 'chase';
    const isSide = cameraMode === 'side';
    mapRef.current.easeTo({
      center: [selectedMarker.lng, selectedMarker.lat],
      zoom: isChase ? 14.5 : isSide ? 14.3 : Math.max(mapRef.current.getZoom(), 13.6),
      pitch: is3d ? (isChase ? 66 : isSide ? 68 : 58) : 0,
      bearing: is3d
        ? isChase
          ? selectedMarker.headingDeg
          : isSide
            ? selectedMarker.headingDeg + 78
            : selectedMarker.headingDeg - 28
        : 0,
      duration: 650,
    });
  }, [
    followSelected,
    cameraMode,
    selectedMarker?.lat,
    selectedMarker?.lng,
    selectedMarker?.headingDeg,
    is3d,
  ]);

  // Collision-aware clickable bullet-train labels/markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;

    const activeIds = new Set(trainMarkers.map((m) => m.scheduleId));
    trainMarkersRef.current.forEach(({ marker }, id) => {
      if (!activeIds.has(id)) {
        marker.remove();
        trainMarkersRef.current.delete(id);
      }
    });

    const acceptedLabelCoords: Array<{ lat: number; lng: number }> = [];
    if (selectedMarker) {
      acceptedLabelCoords.push({ lat: selectedMarker.lat, lng: selectedMarker.lng });
    }

    for (const m of trainMarkers) {
      const isSelected = selectedMarker?.scheduleId === m.scheduleId;
      const color = statusColorForTrain(m);
      const pct = Math.round(m.progressRatio * 100);

      const minDegSep = Math.max(0.06, 0.42 / Math.pow(2, Math.max(0, zoomLevel - 5.5)));
      const overlapsOtherLabel =
        !isSelected &&
        acceptedLabelCoords.some(
          (other) =>
            Math.abs(other.lat - m.lat) < minDegSep &&
            Math.abs(other.lng - m.lng) < minDegSep * 1.4
        );
      if (!isSelected && !overlapsOtherLabel) {
        acceptedLabelCoords.push({ lat: m.lat, lng: m.lng });
      }
      const showCompactLabel = isSelected || (zoomLevel >= 6.4 && !overlapsOtherLabel);

      let entry = trainMarkersRef.current.get(m.scheduleId);
      if (!entry) {
        const root = document.createElement('button');
        root.type = 'button';
        root.style.background = 'transparent';
        root.style.border = 'none';
        root.style.padding = '0';
        root.style.cursor = 'pointer';
        root.style.display = 'inline-flex';
        root.style.alignItems = 'center';
        root.style.gap = '4px';
        root.style.filter = 'drop-shadow(0 2px 6px rgba(15, 23, 42, 0.45))';
        root.style.transition = 'transform 180ms ease';

        const iconWrap = document.createElement('span');
        const labelEl = document.createElement('span');
        labelEl.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
        labelEl.style.borderRadius = '6px';
        labelEl.style.whiteSpace = 'nowrap';

        root.appendChild(iconWrap);
        root.appendChild(labelEl);
        root.addEventListener('click', (e) => {
          e.stopPropagation();
          onSelectSchedule(m.scheduleId);
        });

        const marker = new maplibregl.Marker({ element: root, anchor: 'bottom', offset: [0, -24] })
          .setLngLat([m.lng, m.lat])
          .addTo(map);
        entry = {
          marker,
          root,
          iconWrap,
          labelEl,
          lastPosSig: `${m.lng},${m.lat}`,
          lastSvgSig: '',
          lastLabelSig: '',
        };
        trainMarkersRef.current.set(m.scheduleId, entry);
      }

      const posSig = `${m.lng},${m.lat}`;
      if (entry.lastPosSig !== posSig) {
        entry.lastPosSig = posSig;
        entry.marker.setLngLat([m.lng, m.lat]);
      }

      const hideIcon = is3d && hasGlyphStyle;
      const svgSig = hideIcon
        ? 'hidden'
        : `${color}|${isSelected ? 1 : 0}|${m.headingDeg.toFixed(1)}`;
      if (entry.lastSvgSig !== svgSig) {
        entry.lastSvgSig = svgSig;
        entry.root.style.zIndex = isSelected ? '20' : '8';
        entry.iconWrap.style.display = hideIcon ? 'none' : 'inline-block';
        if (!hideIcon) {
          entry.iconWrap.innerHTML = createBulletTrainSvgIcon(color, isSelected, m.headingDeg);
        }
      }

      const nextTitle = `#${m.trainNumber} (${m.originCode}→${m.destinationCode}) • ${m.phase} • ${m.currentSpeedKmh} km/h • ETA ${Math.round(m.etaDestinationMin)}m`;
      if (entry.root.title !== nextTitle) {
        entry.root.title = nextTitle;
      }

      const labelText = isSelected ? `#${m.trainNumber} • ${pct}%` : m.trainNumber;
      const labelSig = showCompactLabel ? `${isSelected ? 1 : 0}|${labelText}` : 'hidden';
      if (entry.lastLabelSig !== labelSig) {
        entry.lastLabelSig = labelSig;
        if (showCompactLabel) {
          entry.labelEl.style.display = 'inline-block';
          entry.labelEl.style.background = isSelected ? '#1e3a8a' : 'rgba(255, 255, 255, 0.94)';
          entry.labelEl.style.color = isSelected ? '#ffffff' : '#0f172a';
          entry.labelEl.style.border = isSelected
            ? '1.5px solid #f59e0b'
            : '1px solid rgba(148,163,184,0.65)';
          entry.labelEl.style.padding = isSelected ? '2px 7px' : '1px 5px';
          entry.labelEl.style.fontSize = isSelected ? '11px' : '9.5px';
          entry.labelEl.style.fontWeight = isSelected ? '800' : '700';
          entry.labelEl.textContent = labelText;
        } else {
          entry.labelEl.style.display = 'none';
        }
      }
    }
  }, [styleLoaded, hasGlyphStyle, is3d, trainMarkers, selectedMarker?.scheduleId, zoomLevel, onSelectSchedule]);

  const handleFitCorridor = () => {
    setCameraMode('overview');
    setFocusedStation(null);
    mapRef.current?.fitBounds(
      [
        [MAHSR_CORRIDOR_BOUNDS[0], MAHSR_CORRIDOR_BOUNDS[1]],
        [MAHSR_CORRIDOR_BOUNDS[2], MAHSR_CORRIDOR_BOUNDS[3]],
      ],
      { padding: { top: 56, right: 56, bottom: 56, left: 56 }, pitch: is3d ? 50 : 0, bearing: is3d ? -8 : 0, duration: 480 }
    );
  };

  const handleFitIndia = () => {
    setCameraMode('overview');
    setFocusedStation(null);
    mapRef.current?.fitBounds(
      [
        [68.0, 7.8],
        [97.2, 35.5],
      ],
      { padding: 32, pitch: is3d ? 25 : 0, bearing: 0, duration: 500 }
    );
  };

  const handleToggle3d = () => {
    const next = !is3d;
    setIs3d(next);
    mapRef.current?.easeTo({
      pitch: next ? (cameraMode === 'chase' ? 66 : 54) : 0,
      bearing: next && followSelected && selectedMarker ? selectedMarker.headingDeg : 0,
      duration: 360,
    });
  };

  const handleTrackSelected = () => {
    if (!selectedMarker || !mapRef.current) return;
    const nextMode = cameraMode === 'follow' ? 'overview' : 'follow';
    setCameraMode(nextMode);
    if (nextMode === 'follow') {
      setFocusedStation(null);
    }
  };

  const handleChaseSelected = () => {
    if (!selectedMarker || !mapRef.current) return;
    const nextMode = cameraMode === 'chase' ? 'overview' : 'chase';
    setCameraMode(nextMode);
    if (nextMode === 'chase') {
      setFocusedStation(null);
    }
  };

  const handleSideSelected = () => {
    if (!selectedMarker || !mapRef.current) return;
    const nextMode = cameraMode === 'side' ? 'overview' : 'side';
    setCameraMode(nextMode);
    if (nextMode === 'side') {
      setFocusedStation(null);
    }
  };

  const handleStationFocusCycle = () => {
    const focusOrder = ['MUM', 'SRT', 'VDD', 'SBR'];
    const currentIdx = focusedStation ? focusOrder.indexOf(focusedStation.code) : -1;
    const nextCode = focusOrder[(currentIdx + 1) % focusOrder.length];
    const st = sortedStations.find((s) => s.code === nextCode) ?? sortedStations[0];
    if (!st || !mapRef.current) return;
    setCameraMode('station');
    setFocusedStation({
      code: st.code,
      name: st.name,
      city: st.city,
      kmFromMumbai: st.kmFromMumbai,
      latitude: st.latitude,
      longitude: st.longitude,
    });
    mapRef.current.jumpTo({
      center: [st.longitude, st.latitude],
      zoom: 14.1,
      pitch: is3d ? 60 : 0,
      bearing: is3d ? -18 : 0,
    });
  };

  const handleZoomIn = () => mapRef.current?.zoomIn({ duration: 240 });
  const handleZoomOut = () => mapRef.current?.zoomOut({ duration: 240 });

  const handleRecenter = () => {
    if (selectedMarker && followSelected) {
      mapRef.current?.flyTo({
        center: [selectedMarker.lng, selectedMarker.lat],
        zoom: Math.max(mapRef.current.getZoom(), 9.4),
        pitch: is3d ? 54 : 0,
        duration: 420,
      });
    } else {
      handleFitCorridor();
    }
  };

  const handleToggleFullscreen = async () => {
    if (!wrapperRef.current) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await wrapperRef.current.requestFullscreen();
      }
    } catch {
      // Fallback cleanly when fullscreen blocked
    }
  };

  if (webglUnavailable) {
    const [minLng, minLat, maxLng, maxLat] = MAHSR_CORRIDOR_BOUNDS;
    const w = 880;
    const h = 460;
    const proj = (lng: number, lat: number) => ({
      x: ((lng - minLng) / (maxLng - minLng)) * w,
      y: h - ((lat - minLat) / (maxLat - minLat)) * h,
    });
    return (
      <div
        style={{
          position: 'relative',
          height: 500,
          borderRadius: 12,
          overflow: 'hidden',
          border: '1px solid var(--border-subtle)',
          background: '#dbeafe',
        }}
      >
        <svg viewBox={`0 0 ${w} ${h}`} width="100%" height="100%" preserveAspectRatio="xMidYMid meet">
          <rect x={0} y={0} width={w} height={h} fill="#dbeafe" />
          <polygon
            points={
              INDIA_LANDMASS_GEOJSON.features[0].geometry.type === 'Polygon'
                ? INDIA_LANDMASS_GEOJSON.features[0].geometry.coordinates[0]
                    .map(([lng, lat]) => {
                      const p = proj(lng, lat);
                      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                    })
                    .join(' ')
                : ''
            }
            fill="#f4f6fa"
            stroke="#94a3b8"
            strokeWidth={1.5}
          />
          {sortedStations.length >= 2 ? (
            <polyline
              fill="none"
              stroke="#333399"
              strokeWidth={4}
              points={sortedStations
                .map((s) => {
                  const p = proj(s.longitude, s.latitude);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(' ')}
            />
          ) : null}
          {selectedRouteSplit.completed.features[0]?.geometry.coordinates.length >= 2 ? (
            <polyline
              fill="none"
              stroke="#10b981"
              strokeWidth={5}
              points={selectedRouteSplit.completed.features[0].geometry.coordinates
                .map(([lng, lat]) => {
                  const p = proj(lng, lat);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(' ')}
            />
          ) : null}
          {selectedRouteSplit.remaining.features[0]?.geometry.coordinates.length >= 2 ? (
            <polyline
              fill="none"
              stroke="#6366f1"
              strokeWidth={3.5}
              strokeDasharray="6 4"
              points={selectedRouteSplit.remaining.features[0].geometry.coordinates
                .map(([lng, lat]) => {
                  const p = proj(lng, lat);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(' ')}
            />
          ) : null}
          {sortedStations.map((s) => {
            const p = proj(s.longitude, s.latitude);
            return (
              <g key={s.code} transform={`translate(${p.x}, ${p.y})`}>
                <circle r={4.5} fill="#ffffff" stroke="#333399" strokeWidth={2} />
                <text x={8} y={3} fontSize={10} fontWeight={700} fill="#0f172a">
                  {s.shortName}
                </text>
              </g>
            );
          })}
          {trainMarkers.map((m) => {
            const p = proj(m.lng, m.lat);
            const isSel = selectedMarker?.scheduleId === m.scheduleId;
            return (
              <g
                key={m.scheduleId}
                transform={`translate(${p.x}, ${p.y})`}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelectSchedule(m.scheduleId)}
              >
                <circle
                  r={isSel ? 8.5 : 6.5}
                  fill={statusColorForTrain(m)}
                  stroke={isSel ? '#f59e0b' : '#ffffff'}
                  strokeWidth={2}
                />
                <text x={10} y={4} fontSize={10} fontWeight={800} fill="#1e293b">
                  #{m.trainNumber}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      style={{
        position: 'relative',
        height: isFullscreen ? '100vh' : 500,
        borderRadius: isFullscreen ? 0 : 12,
        overflow: 'hidden',
        border: '1px solid var(--border-subtle)',
        background: '#0f172a',
      }}
    >
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {/* Consistent Primary Controls Toolbar (top-left) */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          left: 12,
          zIndex: 25,
          display: 'flex',
          gap: 6,
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <button type="button" className="btn btn-secondary btn-sm" onClick={handleFitCorridor}>
          <Maximize2 size={13} /> Fit Corridor
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={handleFitIndia}>
          <Compass size={13} /> India View
        </button>
        <button
          type="button"
          className={`btn ${is3d ? 'btn-primary' : 'btn-secondary'} btn-sm`}
          onClick={handleToggle3d}
        >
          <Layers size={13} /> {is3d ? '3D Terrain' : '2D'}
        </button>
        <button
          type="button"
          className={`btn ${useSatellite ? 'btn-primary' : 'btn-secondary'} btn-sm`}
          onClick={() => setUseSatellite((p) => !p)}
        >
          <Globe size={13} /> {useSatellite ? 'Satellite' : 'Map'}
        </button>
        {selectedMarker ? (
          <>
            <button
              type="button"
              className={`btn ${cameraMode === 'follow' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
              onClick={handleTrackSelected}
            >
              <LocateFixed size={13} /> Follow #{selectedMarker.trainNumber}
            </button>
            <button
              type="button"
              className={`btn ${cameraMode === 'chase' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
              onClick={handleChaseSelected}
            >
              <Video size={13} /> Chase
            </button>
            <button
              type="button"
              className={`btn ${cameraMode === 'side' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
              onClick={handleSideSelected}
            >
              Side
            </button>
          </>
        ) : null}
        <button
          type="button"
          className={`btn ${cameraMode === 'station' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
          onClick={handleStationFocusCycle}
        >
          Station 3D
        </button>
      </div>

      {/* Consistent Zoom / Recenter / Fullscreen Toolbar (top-right) */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          zIndex: 25,
          display: 'flex',
          gap: 6,
          alignItems: 'center',
        }}
      >
        <button type="button" className="btn btn-secondary btn-sm" title="Zoom in" onClick={handleZoomIn}>
          <ZoomIn size={13} />
        </button>
        <button type="button" className="btn btn-secondary btn-sm" title="Zoom out" onClick={handleZoomOut}>
          <ZoomOut size={13} />
        </button>
        <button type="button" className="btn btn-secondary btn-sm" title="Recenter" onClick={handleRecenter}>
          <Crosshair size={13} />
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          onClick={handleToggleFullscreen}
        >
          {isFullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
        </button>
      </div>

      {/* Attribution & Selected Geo Coordinate Pill (bottom) */}
      <div
        style={{
          position: 'absolute',
          bottom: 12,
          left: 12,
          right: 12,
          zIndex: 20,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            background: 'rgba(15, 23, 42, 0.85)',
            color: '#f8fafc',
            padding: '5px 10px',
            borderRadius: 8,
            fontSize: 11,
            fontWeight: 600,
          }}
          title={CORRIDOR_CONSTANTS.corridorGeometryNotice}
        >
          Simulated HSR Corridor (Station Sequence) • {trainMarkers.length} Runs • © Esri / Terrarium DEM / OSM
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', pointerEvents: 'auto' }}>
          {focusedStation ? (
            <button
              type="button"
              onClick={handleFitCorridor}
              style={{
                background: '#1e3a8a',
                color: '#ffffff',
                border: '1px solid #f59e0b',
                padding: '5px 10px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Click to return to Corridor Overview"
            >
              Station Focus: {focusedStation.name} ({focusedStation.code}) • {focusedStation.kmFromMumbai.toFixed(1)} km ×
            </button>
          ) : null}
          {selectedMarker ? (
            <div
              className="mono"
              style={{
                background: 'rgba(255, 255, 255, 0.95)',
                color: '#0f172a',
                border: '1px solid rgba(148, 163, 184, 0.45)',
                padding: '5px 10px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              #{selectedMarker.trainNumber} ({selectedMarker.originCode} → {selectedMarker.destinationCode}) •{' '}
              {selectedMarker.lat.toFixed(4)}°N, {selectedMarker.lng.toFixed(4)}°E • Hdg{' '}
              {Math.round(selectedMarker.headingDeg)}°
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});
