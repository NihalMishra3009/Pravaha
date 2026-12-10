import React, { Component, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  LayoutChangeEvent,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, { Circle, Path, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import * as MapLibreGL from '@maplibre/maplibre-react-native';
import type {
  CameraRef,
  PressEventWithFeatures,
  StyleSpecification,
  ViewStateChangeEvent,
} from '@maplibre/maplibre-react-native';
import {
  buildCorridor3dInfrastructureGeoJson,
  buildDarkDigitalTwinMapStyle,
  buildDigitalTwinBulletTrain3dGeoJson,
  type GeoJsonLngLat,
  splitCorridorRouteAtTrain,
} from '@pravaha/contracts';
import type { NativeSyntheticEvent } from 'react-native';
import type { BookingDetail, SimulationStateSnapshot, Station } from '../types/models';
import {
  resolveMobileLiveGeo,
  type MobileResolvedRoute,
} from '../services/corridorGeoMath';
import {
  CORRIDOR_CONSTANTS,
  INDIA_COASTLINE_RING,
  MAHSR_CORRIDOR_BOUNDS,
  VERIFIED_CORRIDOR_STATIONS,
} from '../services/indiaGeoData';
import { COLORS, RADII, SPACING } from '../theme/tokens';

interface LiveJourneyGeoMapProps {
  booking: BookingDetail;
  sim: SimulationStateSnapshot | null;
  stations: Station[];
  currentKmText: string;
  progressPctText: string;
}

class MapErrorBoundary extends Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch() {
    // Switch cleanly to 2D SVG geographical fallback if MapLibre native throws
  }
  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

const DARK_DIGITAL_TWIN_3D_STYLE = buildDarkDigitalTwinMapStyle({
  includeSatelliteSource: false,
  satelliteVisible: false,
  includeDemTerrain: false,
}) as unknown as StyleSpecification;

const DARK_SATELLITE_3D_STYLE = buildDarkDigitalTwinMapStyle({
  includeSatelliteSource: true,
  satelliteVisible: true,
  includeDemTerrain: false,
}) as unknown as StyleSpecification;

const OFFLINE_INDIA_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    'india-land': {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'Polygon',
              coordinates: [INDIA_COASTLINE_RING],
            },
          },
        ],
      },
    },
  },
  layers: [
    {
      id: 'ocean-bg',
      type: 'background',
      paint: { 'background-color': '#090E1A' },
    },
    {
      id: 'india-land-fill',
      type: 'fill',
      source: 'india-land',
      paint: {
        'fill-color': '#111827',
        'fill-outline-color': '#334155',
      },
    },
  ],
};

function interpolateAngleDeg(fromDeg: number, toDeg: number, t: number): number {
  const diff = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return (fromDeg + diff * t + 360) % 360;
}

const AnimatedBulletTrainLayer = memo<{
  targetLat: number;
  targetLng: number;
  targetHeading: number;
  progressRatio: number;
  routeCoords: GeoJsonLngLat[];
  trainNumber: string;
  is3dMode: boolean;
  isRunning: boolean;
  zoomBucket: number;
  canRenderSymbols: boolean;
  followMode: boolean;
  onCameraFollowTick: (lat: number, lng: number, heading: number) => void;
  onPressTrain: () => void;
}>(
  ({
    targetLat,
    targetLng,
    targetHeading,
    progressRatio,
    routeCoords,
    trainNumber,
    is3dMode,
    isRunning,
    zoomBucket,
    canRenderSymbols,
    followMode,
    onCameraFollowTick,
    onPressTrain,
  }) => {
    const [pos, setPos] = useState({
      lat: targetLat,
      lng: targetLng,
      heading: targetHeading,
    });
    const currentRef = useRef(pos);
    const rafRef = useRef<number | null>(null);
    const lastCommitRef = useRef<number>(0);

    useEffect(() => {
      if (!isRunning) {
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
        const locked = { lat: targetLat, lng: targetLng, heading: targetHeading };
        currentRef.current = locked;
        setPos(locked);
        return;
      }

      const start = { ...currentRef.current };
      if (
        Math.abs(start.lat - targetLat) < 1.5e-5 &&
        Math.abs(start.lng - targetLng) < 1.5e-5 &&
        Math.abs(start.heading - targetHeading) < 0.5
      ) {
        return;
      }

      const startTime = Date.now();
      const durationMs = 450;

      const tick = () => {
        const now = Date.now();
        const t = Math.min(1, (now - startTime) / durationMs);
        // Throttle React/Fabric GeoJSON bridge commits to ~9 fps for smooth glide without lag
        if (t < 1 && now - lastCommitRef.current < 110) {
          rafRef.current = requestAnimationFrame(tick);
          return;
        }
        lastCommitRef.current = now;
        const eased = 1 - Math.pow(1 - t, 3);
        const next = {
          lat: start.lat + (targetLat - start.lat) * eased,
          lng: start.lng + (targetLng - start.lng) * eased,
          heading: interpolateAngleDeg(start.heading, targetHeading, eased),
        };
        if (
          t < 1 &&
          Math.abs(next.lat - currentRef.current.lat) < 1e-5 &&
          Math.abs(next.lng - currentRef.current.lng) < 1e-5 &&
          Math.abs(next.heading - currentRef.current.heading) < 0.5
        ) {
          rafRef.current = requestAnimationFrame(tick);
          return;
        }
        currentRef.current = next;
        setPos(next);
        if (t < 1) {
          rafRef.current = requestAnimationFrame(tick);
        }
      };

      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(tick);
      return () => {
        if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      };
    }, [targetLat, targetLng, targetHeading, isRunning]);

    useEffect(() => {
      if (followMode) {
        onCameraFollowTick(targetLat, targetLng, targetHeading);
      }
    }, [followMode, targetLat, targetLng, targetHeading, onCameraFollowTick]);

    const trainBodyGeoJson = useMemo(() => {
      if (!is3dMode) {
        return { type: 'FeatureCollection' as const, features: [] };
      }
      return buildDigitalTwinBulletTrain3dGeoJson(
        pos.lat,
        pos.lng,
        pos.heading,
        zoomBucket,
        routeCoords,
        progressRatio
      );
    }, [is3dMode, pos.lat, pos.lng, pos.heading, zoomBucket, routeCoords, progressRatio]);

    const trainPointGeoJson = useMemo<GeoJSON.FeatureCollection>(
      () => ({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'active-train-point',
            properties: { label: `#${trainNumber}` },
            geometry: { type: 'Point', coordinates: [pos.lng, pos.lat] },
          },
        ],
      }),
      [pos.lng, pos.lat, trainNumber]
    );

    return (
      <>
        <MapLibreGL.GeoJSONSource
          id="mahsr-train-3d-src"
          data={trainBodyGeoJson}
          hitbox={{ top: 22, right: 22, bottom: 22, left: 22 }}
          onPress={onPressTrain}
        >
          {is3dMode ? (
            <MapLibreGL.Layer
              id="mahsr-train-3d"
              type="fill-extrusion"
              paint={{
                'fill-extrusion-color': ['get', 'color'],
                'fill-extrusion-height': ['get', 'height'],
                'fill-extrusion-base': ['get', 'base'],
                'fill-extrusion-opacity': 0.98,
              }}
            />
          ) : (
            <MapLibreGL.Layer
              id="mahsr-train-2d"
              type="fill"
              paint={{
                'fill-color': ['get', 'color'],
                'fill-opacity': 0.96,
              }}
            />
          )}
        </MapLibreGL.GeoJSONSource>

        <MapLibreGL.GeoJSONSource
          id="mahsr-train-pin-src"
          data={trainPointGeoJson}
          hitbox={{ top: 22, right: 22, bottom: 22, left: 22 }}
          onPress={onPressTrain}
        >
          {!is3dMode ? (
            <MapLibreGL.Layer
              id="mahsr-train-halo"
              type="circle"
              paint={{
                'circle-radius': 4.8,
                'circle-color': '#F59E0B',
                'circle-opacity': 0.85,
                'circle-stroke-color': '#FFFFFF',
                'circle-stroke-width': 1.5,
              }}
            />
          ) : null}
          {canRenderSymbols ? (
            <MapLibreGL.Layer
              id="mahsr-train-label"
              type="symbol"
              layout={{
                'text-field': ['get', 'label'],
                'text-font': ['Noto Sans Bold'],
                'text-size': 11.5,
                'text-offset': [0, -2.1],
                'text-anchor': 'bottom',
                'text-allow-overlap': true,
                'symbol-sort-key': 0,
              }}
              paint={{
                'text-color': '#38BDF8',
                'text-halo-color': '#090E1A',
                'text-halo-width': 2.4,
              }}
            />
          ) : null}
        </MapLibreGL.GeoJSONSource>
      </>
    );
  }
);

const CorridorSvgFallbackMap: React.FC<{
  route: MobileResolvedRoute;
  trainNumber: string;
  smoothLat: number;
  smoothLng: number;
  smoothHeading: number;
  progressRatio: number;
  phase?: string;
  followTrain: boolean;
  onPressTrain: () => void;
}> = ({
  route,
  trainNumber,
  smoothLat,
  smoothLng,
  smoothHeading,
  progressRatio,
  phase,
  followTrain,
  onPressTrain,
}) => {
  const [size, setSize] = useState({ width: 320, height: 268 });

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 20 && height > 20) {
      setSize({ width, height });
    }
  };

  const viewBoxBounds = useMemo(() => {
    if (!followTrain) {
      return {
        minLng: MAHSR_CORRIDOR_BOUNDS[0],
        minLat: MAHSR_CORRIDOR_BOUNDS[1],
        maxLng: MAHSR_CORRIDOR_BOUNDS[2],
        maxLat: MAHSR_CORRIDOR_BOUNDS[3],
      };
    }
    return {
      minLng: smoothLng - 0.55,
      maxLng: smoothLng + 0.55,
      minLat: smoothLat - 0.85,
      maxLat: smoothLat + 0.85,
    };
  }, [followTrain, smoothLat, smoothLng]);

  const project = (lng: number, lat: number) => ({
    x:
      ((lng - viewBoxBounds.minLng) /
        Math.max(0.01, viewBoxBounds.maxLng - viewBoxBounds.minLng)) *
      size.width,
    y:
      size.height -
      ((lat - viewBoxBounds.minLat) /
        Math.max(0.01, viewBoxBounds.maxLat - viewBoxBounds.minLat)) *
        size.height,
  });

  const landPoints = useMemo(
    () =>
      INDIA_COASTLINE_RING.map(([lng, lat]) => {
        const p = project(lng, lat);
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      }).join(' '),
    [viewBoxBounds, size]
  );

  const routePath = useMemo(() => {
    if (route.orderedStations.length < 2) return '';
    return route.orderedStations
      .map((s, idx) => {
        const p = project(s.longitude, s.latitude);
        return `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ');
  }, [route.orderedStations, viewBoxBounds, size]);

  const svgSplit = useMemo(
    () =>
      splitCorridorRouteAtTrain({
        stations: route.orderedStations,
        currentLatitude: smoothLat,
        currentLongitude: smoothLng,
        progressRatio,
        phase,
      }),
    [route.orderedStations, smoothLat, smoothLng, progressRatio, phase]
  );

  const completedSvgPath = useMemo(() => {
    const coords = svgSplit.completed.features[0]?.geometry.coordinates;
    if (!coords || coords.length < 2) return '';
    return coords
      .map(([lng, lat], idx) => {
        const p = project(lng, lat);
        return `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ');
  }, [svgSplit.completed, viewBoxBounds, size]);

  const remainingSvgPath = useMemo(() => {
    const coords = svgSplit.remaining.features[0]?.geometry.coordinates;
    if (!coords || coords.length < 2) return '';
    return coords
      .map(([lng, lat], idx) => {
        const p = project(lng, lat);
        return `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ');
  }, [svgSplit.remaining, viewBoxBounds, size]);

  const trainPos = project(smoothLng, smoothLat);

  return (
    <TouchableOpacity activeOpacity={0.95} style={styles.svgFallbackWrap} onPress={onPressTrain} onLayout={onLayout}>
      <Svg width={size.width} height={size.height}>
        <Rect x={0} y={0} width={size.width} height={size.height} fill="#090E1A" />
        <Polygon points={landPoints} fill="#111827" stroke="#334155" strokeWidth={1.2} />
        <SvgText x={14} y={size.height - 28} fontSize={9} fontWeight="700" fill="#64748B">
          ARABIAN SEA
        </SvgText>
        <SvgText x={size.width - 70} y={36} fontSize={9} fontWeight="700" fill="#64748B">
          GUJARAT
        </SvgText>
        {routePath ? (
          <>
            <Path d={routePath} stroke="#0F172A" strokeWidth={6} fill="none" strokeLinecap="round" />
            <Path d={routePath} stroke="#475569" strokeWidth={3} fill="none" strokeLinecap="round" />
          </>
        ) : null}
        {remainingSvgPath ? (
          <Path
            d={remainingSvgPath}
            stroke="#38BDF8"
            strokeWidth={3}
            strokeDasharray="5,4"
            fill="none"
            strokeLinecap="round"
          />
        ) : null}
        {completedSvgPath ? (
          <Path d={completedSvgPath} stroke="#2563EB" strokeWidth={4} fill="none" strokeLinecap="round" />
        ) : null}
        {route.orderedStations.map((st, idx) => {
          const pt = project(st.longitude, st.latitude);
          const isEndpoint = idx === 0 || idx === route.orderedStations.length - 1;
          return (
            <React.Fragment key={st.code}>
              <Circle
                cx={pt.x}
                cy={pt.y}
                r={isEndpoint ? 5 : 3}
                fill={idx === 0 ? '#059669' : isEndpoint ? '#DC2626' : '#FFFFFF'}
                stroke="#333399"
                strokeWidth={1.6}
              />
              {isEndpoint || idx % 2 === 0 || followTrain ? (
                <SvgText
                  x={pt.x + 6}
                  y={pt.y + 3}
                  fontSize={isEndpoint ? 9.5 : 8}
                  fontWeight={isEndpoint ? '700' : '600'}
                  fill="#0F172A"
                >
                  {st.shortName}
                </SvgText>
              ) : null}
            </React.Fragment>
          );
        })}
        <Polygon
          points="0,-11 6,5 0,9 -6,5"
          fill="#F59E0B"
          stroke="#1E3A8A"
          strokeWidth={1.8}
          transform={`translate(${trainPos.x.toFixed(1)}, ${trainPos.y.toFixed(1)}) rotate(${smoothHeading.toFixed(1)})`}
        />
        <SvgText
          x={trainPos.x + 10}
          y={trainPos.y + 4}
          fontSize={10}
          fontWeight="800"
          fill="#1E3A8A"
        >
          #{trainNumber}
        </SvgText>
      </Svg>
    </TouchableOpacity>
  );
};

export const LiveJourneyGeoMap: React.FC<LiveJourneyGeoMapProps> = memo(({
  booking,
  sim,
  stations,
  currentKmText,
  progressPctText,
}) => {
  const cameraRef = useRef<CameraRef | null>(null);
  const mountedAtRef = useRef<number>(Date.now());
  const [isAppActive, setIsAppActive] = useState<boolean>(AppState.currentState === 'active');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setIsAppActive(nextState === 'active');
    });
    return () => sub.remove();
  }, []);

  const resolved = useMemo(
    () => resolveMobileLiveGeo(booking, sim, stations),
    [booking, sim, stations]
  );

  // Dark 3D Digital Twin Vector basemap default starting in urban oblique 3D Follow view
  const [cameraMode, setCameraMode] = useState<'overview' | 'follow' | 'chase' | 'side' | 'station' | 'explore'>('follow');
  const followMode = cameraMode === 'follow' || cameraMode === 'chase' || cameraMode === 'side';
  const [is3dMode, setIs3dMode] = useState<boolean>(true);
  const [useSatellite, setUseSatellite] = useState<boolean>(false);
  const [useOfflineStyle, setUseOfflineStyle] = useState<boolean>(false);
  const [zoomBucket, setZoomBucket] = useState<number>(13.5);
  const [nativeFailed, setNativeFailed] = useState<boolean>(false);
  const [showTrainCard, setShowTrainCard] = useState<boolean>(false);
  const [focusedStation, setFocusedStation] = useState<{
    code: string;
    name: string;
    kmFromMumbai: number;
  } | null>(null);

  const routeBounds = useMemo<[number, number, number, number]>(() => {
    const pts = resolved.orderedStations.length >= 2 ? resolved.orderedStations : VERIFIED_CORRIDOR_STATIONS;
    let minLng = pts[0].longitude;
    let maxLng = pts[0].longitude;
    let minLat = pts[0].latitude;
    let maxLat = pts[0].latitude;
    for (const p of pts) {
      if (p.longitude < minLng) minLng = p.longitude;
      if (p.longitude > maxLng) maxLng = p.longitude;
      if (p.latitude < minLat) minLat = p.latitude;
      if (p.latitude > maxLat) maxLat = p.latitude;
    }
    return [minLng - 0.35, minLat - 0.25, maxLng + 0.35, maxLat + 0.25];
  }, [resolved.orderedStations]);

  const fullCorridorGeoJson = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'mahsr-full-alignment',
          properties: { role: 'base-corridor' },
          geometry: {
            type: 'LineString',
            coordinates: VERIFIED_CORRIDOR_STATIONS.map((s) => [s.longitude, s.latitude]),
          },
        },
      ],
    }),
    []
  );

  const bookedRouteGeoJson = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features:
        resolved.orderedStations.length >= 2
          ? [
              {
                type: 'Feature',
                id: 'mahsr-booked-segment',
                properties: { role: 'active-route' },
                geometry: {
                  type: 'LineString',
                  coordinates: resolved.orderedStations.map((s) => [s.longitude, s.latitude]),
                },
              },
            ]
          : [],
    }),
    [resolved.orderedStations]
  );

  const routeSplit = useMemo(
    () =>
      splitCorridorRouteAtTrain({
        stations: resolved.orderedStations,
        currentLatitude: resolved.currentLatitude,
        currentLongitude: resolved.currentLongitude,
        progressRatio: sim?.progressRatio ?? 0,
        phase: sim?.phase,
      }),
    [
      resolved.orderedStations,
      resolved.currentLatitude,
      resolved.currentLongitude,
      sim?.progressRatio,
      sim?.phase,
    ]
  );

  const quantizedTrainLat = Math.round(resolved.currentLatitude * 50) / 50;
  const quantizedTrainLng = Math.round(resolved.currentLongitude * 50) / 50;
  const quantizedHeading = Math.round(resolved.headingDeg / 15) * 15;
  const infra3dGeoJson = useMemo(
    () =>
      buildCorridor3dInfrastructureGeoJson(VERIFIED_CORRIDOR_STATIONS, {
        latitude: quantizedTrainLat,
        longitude: quantizedTrainLng,
        headingDeg: quantizedHeading,
      }),
    [quantizedTrainLat, quantizedTrainLng, quantizedHeading]
  );

  const currentStationCode = sim?.currentStationCode ?? resolved.originCode;
  const nextStationCode = sim?.nextStationCode ?? resolved.destinationCode;

  const stationsGeoJson = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: VERIFIED_CORRIDOR_STATIONS.map((st, idx) => {
        const isOrigin = st.code === resolved.originCode;
        const isDestination = st.code === resolved.destinationCode;
        const isNext = !isOrigin && !isDestination && st.code === nextStationCode;
        const isCurrent = !isOrigin && !isDestination && st.code === currentStationCode;
        const isEndpoint = isOrigin || isDestination;
        const isPriority = isEndpoint || isNext || isCurrent;
        return {
          type: 'Feature',
          id: `station-${st.code}`,
          properties: {
            code: st.code,
            shortName: isEndpoint ? `${st.shortName} (${st.code})` : st.shortName,
            role: isOrigin
              ? 'origin'
              : isDestination
                ? 'destination'
                : isNext
                  ? 'next'
                  : isCurrent
                    ? 'current'
                    : 'intermediate',
            isPriority,
            sortKey: isEndpoint ? 1 : isNext ? 2 : isCurrent ? 3 : 10 + idx,
            dotColor: isOrigin
              ? '#059669'
              : isDestination
                ? '#DC2626'
                : isNext
                  ? '#38BDF8'
                  : isCurrent
                    ? '#4F46E5'
                    : '#FFFFFF',
            dotRadius: isEndpoint ? 6.5 : isNext || isCurrent ? 5.5 : 3.8,
          },
          geometry: {
            type: 'Point',
            coordinates: [st.longitude, st.latitude],
          },
        };
      }),
    }),
    [resolved.originCode, resolved.destinationCode, currentStationCode, nextStationCode]
  );

  const lastCameraFollowAtRef = useRef<number>(0);
  const lastCameraFollowTargetRef = useRef<{ lat: number; lng: number; heading: number } | null>(
    null
  );
  const handleCameraFollowTick = useCallback(
    (lat: number, lng: number, heading: number) => {
      const now = Date.now();
      if (now - lastCameraFollowAtRef.current < 900) return;
      const prev = lastCameraFollowTargetRef.current;
      if (
        prev &&
        Math.abs(prev.lat - lat) < 0.0003 &&
        Math.abs(prev.lng - lng) < 0.0003 &&
        Math.abs(prev.heading - heading) < 3
      ) {
        return;
      }
      lastCameraFollowAtRef.current = now;
      lastCameraFollowTargetRef.current = { lat, lng, heading };
      const isChase = cameraMode === 'chase';
      const isSide = cameraMode === 'side';
      cameraRef.current?.easeTo({
        center: [lng, lat],
        zoom: isChase ? 14.5 : isSide ? 14.3 : 13.7,
        pitch: is3dMode ? (isChase ? 66 : isSide ? 68 : 58) : 0,
        bearing: is3dMode ? (isChase ? heading : isSide ? heading + 78 : heading - 26) : 0,
        duration: 700,
        easing: 'ease',
      });
    },
    [is3dMode, cameraMode]
  );

  const orderedRouteCoords = useMemo<GeoJsonLngLat[]>(
    () => resolved.orderedStations.map((s) => [s.longitude, s.latitude]),
    [resolved.orderedStations]
  );

  const handleToggleTrainCard = useCallback(() => {
    setShowTrainCard((prev) => !prev);
  }, []);

  const handleFitCorridor = () => {
    setCameraMode('overview');
    setFocusedStation(null);
    cameraRef.current?.fitBounds(routeBounds, {
      pitch: is3dMode ? 48 : 0,
      bearing: is3dMode ? -6 : 0,
      padding: { top: 52, right: 34, bottom: 64, left: 34 },
      duration: 500,
    });
  };

  const handleTrackTrain = () => {
    const nextMode = cameraMode === 'follow' ? 'overview' : 'follow';
    setCameraMode(nextMode);
    if (nextMode === 'follow') {
      lastCameraFollowAtRef.current = 0;
      setFocusedStation(null);
    }
  };

  const handleChaseTrain = () => {
    const nextMode = cameraMode === 'chase' ? 'overview' : 'chase';
    setCameraMode(nextMode);
    if (nextMode === 'chase') {
      lastCameraFollowAtRef.current = 0;
      setFocusedStation(null);
    }
  };

  const handleSideTrain = () => {
    const nextMode = cameraMode === 'side' ? 'overview' : 'side';
    setCameraMode(nextMode);
    if (nextMode === 'side') {
      lastCameraFollowAtRef.current = 0;
      setFocusedStation(null);
    }
  };

  const handleToggle3dMode = () => {
    const next3d = !is3dMode;
    setIs3dMode(next3d);
    cameraRef.current?.easeTo({
      center: [resolved.currentLongitude, resolved.currentLatitude],
      zoom: followMode ? (cameraMode === 'chase' ? 14.5 : 13.7) : 7.3,
      pitch: next3d ? (cameraMode === 'chase' ? 66 : 52) : 0,
      bearing: next3d ? (followMode ? resolved.headingDeg : -8) : 0,
      duration: 360,
    });
  };

  const handleRecenterEndpoint = (which: 'origin' | 'destination') => {
    setCameraMode('station');
    const pts = resolved.orderedStations;
    const st = which === 'origin' ? pts[0] : pts[pts.length - 1];
    if (!st) return;
    setFocusedStation({ code: st.code, name: st.name, kmFromMumbai: st.kmFromMumbai });
    cameraRef.current?.flyTo({
      center: [st.longitude, st.latitude],
      zoom: 14.3,
      pitch: is3dMode ? 60 : 0,
      bearing: -16,
      duration: 540,
    });
  };

  const handleStationPress = useCallback(
    (event: NativeSyntheticEvent<PressEventWithFeatures>) => {
      const feature = event.nativeEvent?.features?.[0];
      const code = String(feature?.properties?.code || '');
      const st = VERIFIED_CORRIDOR_STATIONS.find((s) => s.code === code);
      if (!st) return;
      setCameraMode('station');
      setFocusedStation({ code: st.code, name: st.name, kmFromMumbai: st.kmFromMumbai });
      cameraRef.current?.flyTo({
        center: [st.longitude, st.latitude],
        zoom: 14.3,
        pitch: is3dMode ? 60 : 0,
        bearing: -16,
        duration: 540,
      });
    },
    [is3dMode]
  );

  const handleRegionChange = (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
    if (event.nativeEvent?.userInteraction && Date.now() - mountedAtRef.current > 1800) {
      setCameraMode('explore');
    }
  };

  const handleRegionDidChange = (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
    const z = event.nativeEvent?.zoom;
    if (typeof z === 'number' && Number.isFinite(z)) {
      const snapped = Math.round(z * 2) / 2;
      setZoomBucket((prev) => (Math.abs(prev - snapped) >= 0.5 ? snapped : prev));
    }
  };

  const handleMapLoadError = () => {
    if (!useOfflineStyle) {
      setUseOfflineStyle(true);
    } else {
      setNativeFailed(true);
    }
  };

  const hasNativeMap =
    !nativeFailed &&
    Boolean(MapLibreGL?.Map) &&
    Boolean(MapLibreGL?.Camera);

  const activeMapStyle = useOfflineStyle
    ? OFFLINE_INDIA_STYLE
    : useSatellite
      ? DARK_SATELLITE_3D_STYLE
      : DARK_DIGITAL_TWIN_3D_STYLE;

  const fallbackNode = (
    <CorridorSvgFallbackMap
      route={resolved}
      trainNumber={booking.trainNumber}
      smoothLat={resolved.currentLatitude}
      smoothLng={resolved.currentLongitude}
      smoothHeading={resolved.headingDeg}
      progressRatio={sim?.progressRatio ?? 0}
      phase={sim?.phase}
      followTrain={followMode}
      onPressTrain={handleToggleTrainCard}
    />
  );

  return (
    <View style={styles.container}>
      <View style={styles.mapLabelsRow}>
        <Text style={styles.endpointText}>{resolved.originCode}</Text>
        <Text style={styles.midSummaryText}>
          {currentKmText} • {progressPctText}
        </Text>
        <Text style={styles.endpointText}>{resolved.destinationCode}</Text>
      </View>

      <View style={styles.mapFrame}>
        {hasNativeMap ? (
          <MapErrorBoundary fallback={fallbackNode}>
            <MapLibreGL.Map
              style={StyleSheet.absoluteFill}
              mapStyle={activeMapStyle}
              androidView="texture"
              light={{ anchor: 'viewport', color: '#E2E8F0', intensity: 0.65, position: [1.5, 210, 35] }}
              attribution={false}
              logo={false}
              compass
              compassPosition={{ bottom: 10, right: 10 }}
              onRegionWillChange={handleRegionChange}
              onRegionDidChange={handleRegionDidChange}
              onDidFailLoadingMap={handleMapLoadError}
            >
              <MapLibreGL.Camera
                ref={cameraRef}
                initialViewState={{
                  center: [resolved.currentLongitude, resolved.currentLatitude],
                  zoom: 13.7,
                  pitch: is3dMode ? 60 : 0,
                  bearing: is3dMode ? resolved.headingDeg - 26 : 0,
                }}
                minZoom={4.1}
                maxZoom={16.5}
              />

              {/* Full corridor context + Twin Metallic Parallel Steel Rails + Sleepers */}
              <MapLibreGL.GeoJSONSource id="mahsr-full-src" data={fullCorridorGeoJson}>
                <MapLibreGL.Layer
                  id="mahsr-full-line"
                  type="line"
                  paint={{
                    'line-color': '#334155',
                    'line-width': 3,
                    'line-opacity': 0.8,
                  }}
                />
              </MapLibreGL.GeoJSONSource>

              {/* Completed & Remaining Route Guides (subtle ground glow beneath physical twin rails) */}
              <MapLibreGL.GeoJSONSource
                id="mahsr-remaining-src"
                data={routeSplit.remaining as unknown as GeoJSON.FeatureCollection}
              >
                <MapLibreGL.Layer
                  id="mahsr-remaining-line"
                  type="line"
                  paint={{
                    'line-color': '#38BDF8',
                    'line-width': 3.2,
                    'line-opacity': 0.45,
                    'line-dasharray': [2.2, 1.5],
                  }}
                />
              </MapLibreGL.GeoJSONSource>

              <MapLibreGL.GeoJSONSource
                id="mahsr-completed-src"
                data={routeSplit.completed as unknown as GeoJSON.FeatureCollection}
              >
                <MapLibreGL.Layer
                  id="mahsr-completed-line"
                  type="line"
                  paint={{
                    'line-color': '#1D4ED8',
                    'line-width': 3.6,
                    'line-opacity': 0.48,
                  }}
                />
              </MapLibreGL.GeoJSONSource>

              {/* Double-Track Ballast, Sleepers, & Parallel Metallic Steel Rails ON TOP of guide */}
              <MapLibreGL.GeoJSONSource id="mahsr-route-src" data={bookedRouteGeoJson}>
                <MapLibreGL.Layer
                  id="mahsr-route-ballast"
                  type="line"
                  paint={{ 'line-color': '#1E293B', 'line-width': 11, 'line-opacity': 0.92 }}
                />
                <MapLibreGL.Layer
                  id="mahsr-route-sleepers"
                  type="line"
                  paint={{
                    'line-color': '#94A3B8',
                    'line-width': 8.2,
                    'line-dasharray': [0.55, 1.05],
                  }}
                />
                <MapLibreGL.Layer
                  id="mahsr-rail-left"
                  type="line"
                  paint={{
                    'line-color': '#F8FAFC',
                    'line-width': 1.6,
                    'line-offset': -2.5,
                  }}
                />
                <MapLibreGL.Layer
                  id="mahsr-rail-right"
                  type="line"
                  paint={{
                    'line-color': '#F8FAFC',
                    'line-width': 1.6,
                    'line-offset': 2.5,
                  }}
                />
              </MapLibreGL.GeoJSONSource>

              {/* Physical 3D Viaducts, Piers, Ballast, Sleepers, Twin Steel Rails, Tunnel Portals & Station Canopies */}
              {is3dMode ? (
                <MapLibreGL.GeoJSONSource id="mahsr-infra-3d-src" data={infra3dGeoJson}>
                  <MapLibreGL.Layer
                    id="mahsr-infra-3d"
                    type="fill-extrusion"
                    paint={{
                      'fill-extrusion-color': ['get', 'color'],
                      'fill-extrusion-base': ['get', 'base'],
                      'fill-extrusion-height': ['get', 'height'],
                      'fill-extrusion-opacity': 0.92,
                    }}
                  />
                </MapLibreGL.GeoJSONSource>
              ) : null}

              {/* All 12 MAHSR Stations with readable halo labels & tap-to-focus */}
              <MapLibreGL.GeoJSONSource
                id="mahsr-station-dots-src"
                data={stationsGeoJson}
                hitbox={{ top: 18, right: 18, bottom: 18, left: 18 }}
                onPress={handleStationPress}
              >
                <MapLibreGL.Layer
                  id="mahsr-station-dots"
                  type="circle"
                  paint={{
                    'circle-radius': ['get', 'dotRadius'],
                    'circle-color': ['get', 'dotColor'],
                    'circle-stroke-color': '#1E3A8A',
                    'circle-stroke-width': 2,
                  }}
                />
                {!useOfflineStyle ? (
                  <MapLibreGL.Layer
                    id="mahsr-station-labels"
                    type="symbol"
                    layout={{
                      'text-field': ['get', 'shortName'],
                      'text-font': ['Noto Sans Bold'],
                      'text-size': ['case', ['get', 'isPriority'], 11.5, 9.5],
                      'text-anchor': 'left',
                      'text-offset': [0.85, 0],
                      'text-padding': 6,
                      'text-allow-overlap': false,
                      'text-optional': true,
                      'symbol-sort-key': ['get', 'sortKey'],
                    }}
                    paint={{
                      'text-color': '#F8FAFC',
                      'text-halo-color': '#090E1A',
                      'text-halo-width': 2.2,
                    }}
                  />
                ) : null}
              </MapLibreGL.GeoJSONSource>

              {/* Isolated dynamic 3D bullet train consist */}
              <AnimatedBulletTrainLayer
                targetLat={resolved.currentLatitude}
                targetLng={resolved.currentLongitude}
                targetHeading={resolved.headingDeg}
                progressRatio={sim?.progressRatio ?? 0}
                routeCoords={orderedRouteCoords}
                trainNumber={booking.trainNumber}
                is3dMode={is3dMode}
                isRunning={isAppActive && Boolean(sim?.isRunning && sim?.phase !== 'ARRIVED')}
                zoomBucket={zoomBucket}
                canRenderSymbols={!useOfflineStyle}
                followMode={followMode}
                onCameraFollowTick={handleCameraFollowTick}
                onPressTrain={handleToggleTrainCard}
              />
            </MapLibreGL.Map>
          </MapErrorBoundary>
        ) : (
          fallbackNode
        )}

        {/* Compact Camera & Layer Controls (All 5 Digital Twin Modes) */}
        <View style={styles.controlsOverlay}>
          <TouchableOpacity
            onPress={handleFitCorridor}
            style={[styles.ctrlChip, cameraMode === 'overview' && styles.ctrlChipActive]}
          >
            <Text style={[styles.ctrlChipText, cameraMode === 'overview' && styles.ctrlChipTextActive]}>
              Route
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleTrackTrain}
            style={[styles.ctrlChip, cameraMode === 'follow' && styles.ctrlChipActive]}
          >
            <Text style={[styles.ctrlChipText, cameraMode === 'follow' && styles.ctrlChipTextActive]}>
              Follow
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleChaseTrain}
            style={[styles.ctrlChip, cameraMode === 'chase' && styles.ctrlChipActive]}
          >
            <Text style={[styles.ctrlChipText, cameraMode === 'chase' && styles.ctrlChipTextActive]}>
              Chase
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleSideTrain}
            style={[styles.ctrlChip, cameraMode === 'side' && styles.ctrlChipActive]}
          >
            <Text style={[styles.ctrlChipText, cameraMode === 'side' && styles.ctrlChipTextActive]}>
              Side
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleToggle3dMode}
            style={[styles.ctrlChip, is3dMode && styles.ctrlChipActive]}
          >
            <Text style={[styles.ctrlChipText, is3dMode && styles.ctrlChipTextActive]}>
              {is3dMode ? '3D' : '2D'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setUseSatellite((p) => !p)}
            style={[styles.ctrlChip, useSatellite && styles.ctrlChipActive]}
          >
            <Text style={[styles.ctrlChipText, useSatellite && styles.ctrlChipTextActive]}>
              {useSatellite ? 'Sat' : 'Dark'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => handleRecenterEndpoint('origin')}
            style={styles.ctrlChip}
          >
            <Text style={styles.ctrlChipText}>{resolved.originCode}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => handleRecenterEndpoint('destination')}
            style={styles.ctrlChip}
          >
            <Text style={styles.ctrlChipText}>{resolved.destinationCode}</Text>
          </TouchableOpacity>
        </View>

        {/* Tappable Train Callout */}
        {showTrainCard ? (
          <View style={styles.trainCalloutCard}>
            <View style={styles.calloutHeader}>
              <Text style={styles.calloutTitle}>
                Train #{booking.trainNumber} • {resolved.direction}
              </Text>
              <TouchableOpacity onPress={handleToggleTrainCard}>
                <Text style={styles.calloutClose}>✕</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.calloutBody}>
              Station: {sim?.currentStationCode ?? resolved.originCode} → Next:{' '}
              {sim?.nextStationCode ?? resolved.destinationCode}
            </Text>
            <Text style={styles.calloutBody}>
              Speed: {sim?.currentSpeedKmh ?? 0} km/h • ETA: {Math.round(sim?.etaDestinationMin ?? 0)} min •{' '}
              {progressPctText}
            </Text>
          </View>
        ) : null}

        {focusedStation ? (
          <TouchableOpacity onPress={handleFitCorridor} style={styles.stationFocusBadge}>
            <Text style={styles.stationFocusText}>
              Focus: {focusedStation.name} ({focusedStation.code}) • {focusedStation.kmFromMumbai} km ✕
            </Text>
          </TouchableOpacity>
        ) : null}

        <View
          style={styles.geoFooterOverlay}
          pointerEvents="none"
          accessibilityLabel={CORRIDOR_CONSTANTS.corridorGeometryNotice}
        >
          <Text style={styles.geoCoordText}>
            Simulated 3D HSR • {resolved.currentLatitude.toFixed(3)}°N, {resolved.currentLongitude.toFixed(3)}°E •{' '}
            {Math.round(resolved.headingDeg)}°
          </Text>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    marginBottom: SPACING.md,
  },
  mapLabelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  endpointText: {
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.primary,
  },
  midSummaryText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '700',
  },
  mapFrame: {
    height: 278,
    borderRadius: RADII.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: '#0C2D48',
    position: 'relative',
  },
  svgFallbackWrap: {
    flex: 1,
  },
  controlsOverlay: {
    position: 'absolute',
    top: 8,
    left: 6,
    right: 6,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  ctrlChip: {
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.35)',
    paddingHorizontal: 6.5,
    paddingVertical: 3.5,
    borderRadius: RADII.pill,
  },
  ctrlChipActive: {
    backgroundColor: '#0284C7',
    borderColor: '#38BDF8',
  },
  ctrlChipText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: '#E2E8F0',
  },
  ctrlChipTextActive: {
    color: COLORS.white,
  },
  trainCalloutCard: {
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 30,
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.primary,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  calloutHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  calloutTitle: {
    fontSize: 11.5,
    fontWeight: '800',
    color: COLORS.primary,
  },
  calloutClose: {
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.textSecondary,
    paddingHorizontal: 4,
  },
  calloutBody: {
    fontSize: 10.5,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  geoFooterOverlay: {
    position: 'absolute',
    bottom: 6,
    left: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.84)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  stationFocusBadge: {
    position: 'absolute',
    bottom: 30,
    left: 8,
    backgroundColor: 'rgba(30, 58, 138, 0.94)',
    borderWidth: 1,
    borderColor: '#F59E0B',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
  },
  stationFocusText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.white,
  },
  geoCoordText: {
    fontSize: 9.5,
    fontWeight: '700',
    color: COLORS.white,
  },
});
