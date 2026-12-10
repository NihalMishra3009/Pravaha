import {
  evaluateRoutePositionAtGeoPoint,
  type GeoJsonLngLat,
} from '@pravaha/contracts';
import * as maplibregl from 'maplibre-gl';
import * as THREE from 'three';

export interface ThreeStationPoint {
  code: string;
  latitude: number;
  longitude: number;
  isUnderground?: boolean;
}

export interface ThreeTrainInput {
  scheduleId: number;
  trainNumber: string;
  lat: number;
  lng: number;
  headingDeg: number;
  progressRatio: number;
  routeCoords: GeoJsonLngLat[];
  isSelected: boolean;
  isRunning: boolean;
  phase: string;
}

interface TrainVisualState {
  root: THREE.Group;
  leadGroup: THREE.Group;
  coachGroups: THREE.Group[];
  haloMesh: THREE.Mesh;
  fromProgress: number;
  targetProgress: number;
  fromLat: number;
  fromLng: number;
  fromHeading: number;
  targetLat: number;
  targetLng: number;
  targetHeading: number;
  routeCoords: GeoJsonLngLat[];
  animStartMs: number;
  animDurationMs: number;
  isSelected: boolean;
  isRunning: boolean;
  phase: string;
  lastRenderSig?: string;
}

const ORIGIN_LNG = 72.85;
const ORIGIN_LAT = 21.1;
const DEG_TO_RAD = Math.PI / 180;

function interpolateAngleDeg(fromDeg: number, toDeg: number, t: number): number {
  const diff = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return (fromDeg + diff * t + 360) % 360;
}

/**
 * Builds a continuous miter-joined extruded ribbon BufferGeometry along ordered local-meter vertices
 * so curved tracks, double rails, ballast, and viaduct decks join smoothly without gaps or overlaps.
 */
function buildContinuousRibbonGeometry(
  points: THREE.Vector3[],
  widthM: number,
  baseZ: number,
  topZ: number,
  lateralOffsetM = 0
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  if (points.length < 2) return geo;

  const halfW = widthM * 0.5;
  const leftVerts: Array<{ x: number; y: number }> = [];
  const rightVerts: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < points.length; i += 1) {
    const pPrev = points[Math.max(0, i - 1)];
    const pCurr = points[i];
    const pNext = points[Math.min(points.length - 1, i + 1)];

    let tx = pNext.x - pPrev.x;
    let ty = pNext.y - pPrev.y;
    if (i > 0 && i < points.length - 1) {
      const dx1 = pCurr.x - pPrev.x;
      const dy1 = pCurr.y - pPrev.y;
      const len1 = Math.hypot(dx1, dy1) || 1;
      const dx2 = pNext.x - pCurr.x;
      const dy2 = pNext.y - pCurr.y;
      const len2 = Math.hypot(dx2, dy2) || 1;
      tx = dx1 / len1 + dx2 / len2;
      ty = dy1 / len1 + dy2 / len2;
    }
    const tLen = Math.hypot(tx, ty) || 1;
    tx /= tLen;
    ty /= tLen;

    // Right-hand perpendicular in MapLibre (+X East, +Y South) local frame
    const nx = -ty;
    const ny = tx;

    leftVerts.push({
      x: pCurr.x + nx * (lateralOffsetM - halfW),
      y: pCurr.y + ny * (lateralOffsetM - halfW),
    });
    rightVerts.push({
      x: pCurr.x + nx * (lateralOffsetM + halfW),
      y: pCurr.y + ny * (lateralOffsetM + halfW),
    });
  }

  const positions: number[] = [];
  const addQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    positions.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
  };

  for (let i = 0; i < points.length - 1; i += 1) {
    const l0 = leftVerts[i];
    const r0 = rightVerts[i];
    const l1 = leftVerts[i + 1];
    const r1 = rightVerts[i + 1];

    // Top deck face (+Z normal)
    addQuad(l0.x, l0.y, topZ, r0.x, r0.y, topZ, r1.x, r1.y, topZ, l1.x, l1.y, topZ);
    // Left side wall
    addQuad(l0.x, l0.y, baseZ, l0.x, l0.y, topZ, l1.x, l1.y, topZ, l1.x, l1.y, baseZ);
    // Right side wall
    addQuad(r0.x, r0.y, topZ, r0.x, r0.y, baseZ, r1.x, r1.y, baseZ, r1.x, r1.y, topZ);
  }

  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function createHolographicCarriageMaterials(
  disposables: Array<{ dispose: () => void }>
) {
  const whiteHullMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.22,
    metalness: 0.28,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.12,
  });
  const blueStripeMat = new THREE.MeshStandardMaterial({
    color: 0x0284c7,
    roughness: 0.2,
    metalness: 0.45,
    emissive: 0x0284c7,
    emissiveIntensity: 0.35,
  });
  const cyanHoloEdgeMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.92,
  });
  const holoShellMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const darkBogieMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.72,
    metalness: 0.4,
  });
  const windshieldMat = new THREE.MeshStandardMaterial({
    color: 0x0c4a6e,
    roughness: 0.1,
    metalness: 0.9,
    emissive: 0x0369a1,
    emissiveIntensity: 0.3,
  });
  const roofMetalMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    roughness: 0.3,
    metalness: 0.75,
  });
  const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const railBeamMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  disposables.push(
    whiteHullMat,
    blueStripeMat,
    cyanHoloEdgeMat,
    holoShellMat,
    darkBogieMat,
    windshieldMat,
    roofMetalMat,
    headlightMat,
    railBeamMat
  );

  return {
    whiteHullMat,
    blueStripeMat,
    cyanHoloEdgeMat,
    holoShellMat,
    darkBogieMat,
    windshieldMat,
    roofMetalMat,
    headlightMat,
    railBeamMat,
  };
}

function addHullWithHoloEdges(
  parent: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  edgeMat: THREE.LineBasicMaterial,
  shellMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, 0, rz);
  mesh.scale.set(sx, sy, sz);
  parent.add(mesh);

  const edgeGeo = new THREE.EdgesGeometry(geo, 18);
  disposables.push(edgeGeo);
  const edges = new THREE.LineSegments(edgeGeo, edgeMat);
  edges.position.copy(mesh.position);
  edges.rotation.copy(mesh.rotation);
  edges.scale.set(sx * 1.015, sy * 1.015, sz * 1.015);
  parent.add(edges);

  const shell = new THREE.Mesh(geo, shellMat);
  shell.position.copy(mesh.position);
  shell.rotation.copy(mesh.rotation);
  shell.scale.set(sx * 1.09, sy * 1.04, sz * 1.09);
  parent.add(shell);

  return mesh;
}

function createArticulatedHologramTrain(disposables: Array<{ dispose: () => void }>): {
  root: THREE.Group;
  leadGroup: THREE.Group;
  coachGroups: THREE.Group[];
  haloMesh: THREE.Mesh;
} {
  const root = new THREE.Group();
  const mats = createHolographicCarriageMaterials(disposables);

  const carWidth = 4.3;
  const carLength = 25;
  const bodyHeight = 3.4;

  const coachHullGeo = new THREE.BoxGeometry(carWidth, carLength, bodyHeight);
  const bogieGeo = new THREE.BoxGeometry(carWidth * 0.88, carLength * 0.86, 1.1);
  const stripeGeo = new THREE.BoxGeometry(carWidth + 0.16, carLength * 0.99, 0.78);
  const hvacGeo = new THREE.BoxGeometry(2.0, 6.4, 0.6);
  const underBeamGeo = new THREE.PlaneGeometry(carWidth * 1.65, carLength * 1.15);
  const noseConeGeo = new THREE.ConeGeometry(carWidth * 0.54, 17, 16);
  const noseBodyGeo = new THREE.BoxGeometry(carWidth, 17, bodyHeight);
  const cockpitGeo = new THREE.BoxGeometry(carWidth * 0.72, 5.5, 1.5);
  const lightGeo = new THREE.SphereGeometry(0.55, 8, 8);
  const haloGeo = new THREE.RingGeometry(16, 22, 36);

  disposables.push(
    coachHullGeo,
    bogieGeo,
    stripeGeo,
    hvacGeo,
    underBeamGeo,
    noseConeGeo,
    noseBodyGeo,
    cockpitGeo,
    lightGeo,
    haloGeo
  );

  // Selection ring under lead locomotive
  const haloMesh = new THREE.Mesh(haloGeo, mats.railBeamMat);
  haloMesh.position.set(0, 0, 0.35);
  haloMesh.visible = false;

  // Lead Locomotive Group (Origin at wheel contact Z = 0, facing -Y)
  const leadGroup = new THREE.Group();
  leadGroup.add(haloMesh);

  const leadUnder = new THREE.Mesh(underBeamGeo, mats.railBeamMat);
  leadUnder.position.set(0, -1, 0.2);
  leadGroup.add(leadUnder);

  const leadBogie = new THREE.Mesh(bogieGeo, mats.darkBogieMat);
  leadBogie.scale.set(1, 0.75, 1);
  leadBogie.position.set(0, 2, 0.55);
  leadGroup.add(leadBogie);

  addHullWithHoloEdges(
    leadGroup,
    noseBodyGeo,
    mats.whiteHullMat,
    mats.cyanHoloEdgeMat,
    mats.holoShellMat,
    disposables,
    0,
    2.5,
    2.5
  );

  addHullWithHoloEdges(
    leadGroup,
    noseConeGeo,
    mats.whiteHullMat,
    mats.cyanHoloEdgeMat,
    mats.holoShellMat,
    disposables,
    0,
    -13.5,
    2.2,
    0,
    Math.PI,
    1.0,
    1.0,
    0.78
  );

  const leadStripe = new THREE.Mesh(stripeGeo, mats.blueStripeMat);
  leadStripe.scale.set(1, 0.7, 1);
  leadStripe.position.set(0, 2.5, 2.45);
  leadGroup.add(leadStripe);

  const visor = new THREE.Mesh(cockpitGeo, mats.windshieldMat);
  visor.position.set(0, -6.5, 3.45);
  leadGroup.add(visor);

  [-1.2, 1.2].forEach((lx) => {
    const lamp = new THREE.Mesh(lightGeo, mats.headlightMat);
    lamp.position.set(lx, -18.5, 1.85);
    leadGroup.add(lamp);
  });

  root.add(leadGroup);

  // 3 Connected Passenger Carriages + Tail Unit
  const coachGroups: THREE.Group[] = [];
  for (let idx = 0; idx < 3; idx += 1) {
    const cg = new THREE.Group();

    const uBeam = new THREE.Mesh(underBeamGeo, mats.railBeamMat);
    uBeam.position.set(0, 0, 0.2);
    cg.add(uBeam);

    const bogie = new THREE.Mesh(bogieGeo, mats.darkBogieMat);
    bogie.position.set(0, 0, 0.55);
    cg.add(bogie);

    addHullWithHoloEdges(
      cg,
      coachHullGeo,
      mats.whiteHullMat,
      mats.cyanHoloEdgeMat,
      mats.holoShellMat,
      disposables,
      0,
      0,
      2.5
    );

    const stripe = new THREE.Mesh(stripeGeo, mats.blueStripeMat);
    stripe.position.set(0, 0, 2.45);
    cg.add(stripe);

    const hvac = new THREE.Mesh(hvacGeo, mats.roofMetalMat);
    hvac.position.set(0, 0, 4.4);
    cg.add(hvac);

    root.add(cg);
    coachGroups.push(cg);
  }

  return { root, leadGroup, coachGroups, haloMesh };
}

/**
 * Custom MapLibre 3D WebGL Layer rendered with Three.js:
 * - Continuous miter-joined Double-Track Metallic Rails, Concrete Sleepers, Ballast, Elevated Viaduct & Piers
 * - Curve-following Articulated Holographic White & Electric-Blue 3D Shinkansen Bullet Trains
 */
export class DigitalTwinThreeLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'mahsr-three-digital-twin';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private originMerc = maplibregl.MercatorCoordinate.fromLngLat([ORIGIN_LNG, ORIGIN_LAT], 0);
  private originScale = this.originMerc.meterInMercatorCoordinateUnits();
  private localToMapMatrix = new THREE.Matrix4()
    .makeTranslation(this.originMerc.x, this.originMerc.y, this.originMerc.z)
    .scale(new THREE.Vector3(this.originScale, this.originScale, this.originScale));

  private infraGroup = new THREE.Group();
  private infraDisposables: Array<{ dispose: () => void }> = [];
  private trainsGroup = new THREE.Group();
  private trainDisposables: Array<{ dispose: () => void }> = [];
  private trainsMap = new Map<number, TrainVisualState>();
  private lastStations: ThreeStationPoint[] = [];
  private lastStationsSig = '';
  private projMatrix = new THREE.Matrix4();
  private terrainElevCache = new Map<string, number>();

  constructor() {
    const ambient = new THREE.AmbientLight(0xe0f2fe, 1.45);
    const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.85);
    dirLight1.position.set(0.45, -0.55, 0.85).normalize();
    const dirLight2 = new THREE.DirectionalLight(0x38bdf8, 0.9);
    dirLight2.position.set(-0.6, 0.4, 0.5).normalize();
    this.scene.add(ambient, dirLight1, dirLight2, this.infraGroup, this.trainsGroup);
  }

  private lngLatAltToLocal(lng: number, lat: number, altMeters: number): THREE.Vector3 {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], altMeters);
    return new THREE.Vector3(
      (mc.x - this.originMerc.x) / this.originScale,
      (mc.y - this.originMerc.y) / this.originScale,
      (mc.z - this.originMerc.z) / this.originScale
    );
  }

  private setObjectLocalPos(obj: THREE.Object3D, lng: number, lat: number, altMeters: number): void {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], altMeters);
    obj.position.set(
      (mc.x - this.originMerc.x) / this.originScale,
      (mc.y - this.originMerc.y) / this.originScale,
      (mc.z - this.originMerc.z) / this.originScale
    );
  }

  private getCachedTerrainElevation(lng: number, lat: number): number {
    const key = `${lng.toFixed(3)},${lat.toFixed(3)}`;
    const cached = this.terrainElevCache.get(key);
    if (cached !== undefined) return cached;
    const elev = Math.max(0, this.map?.queryTerrainElevation([lng, lat]) ?? 0);
    if (this.terrainElevCache.size > 256) {
      this.terrainElevCache.clear();
    }
    this.terrainElevCache.set(key, elev);
    return elev;
  }

  onAdd(map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl,
      antialias: true,
    });
    this.renderer.autoClear = false;
  }

  onRemove(): void {
    this.lastStationsSig = '';
    this.disposeGroup(this.infraGroup, this.infraDisposables);
    this.disposeGroup(this.trainsGroup, this.trainDisposables);
    this.trainsMap.clear();
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  private disposeGroup(group: THREE.Group, disposables: Array<{ dispose: () => void }>): void {
    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }
    disposables.forEach((d) => {
      try {
        d.dispose();
      } catch {
        // ignore safe double dispose
      }
    });
    disposables.length = 0;
  }

  refreshTerrainElevations(): void {
    this.terrainElevCache.clear();
    this.lastStationsSig = '';
    if (this.lastStations.length >= 2) {
      this.setStationsInfrastructure(this.lastStations);
    }
  }

  setStationsInfrastructure(stations: ThreeStationPoint[]): void {
    const nextSig = stations
      .map((s) => `${s.code}:${s.latitude.toFixed(5)},${s.longitude.toFixed(5)},${s.isUnderground ? 1 : 0}`)
      .join('|');
    if (nextSig === this.lastStationsSig && this.infraGroup.children.length > 0) {
      return;
    }
    this.lastStationsSig = nextSig;
    this.lastStations = stations;
    this.disposeGroup(this.infraGroup, this.infraDisposables);
    if (stations.length < 2) return;

    const viaductMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.65,
      metalness: 0.25,
    });
    const pierMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.8,
      metalness: 0.15,
    });
    const ballastMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.88,
      metalness: 0.08,
    });
    const sleeperMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.68,
      metalness: 0.22,
    });
    const steelRailMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.18,
      metalness: 0.92,
      emissive: 0x94a3b8,
      emissiveIntensity: 0.4,
    });
    const holoGuideMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const portalAccentMat = new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.45,
      roughness: 0.3,
      metalness: 0.5,
    });

    this.infraDisposables.push(
      viaductMat,
      pierMat,
      ballastMat,
      sleeperMat,
      steelRailMat,
      holoGuideMat,
      portalAccentMat
    );

    const localPts = stations.map((s) => this.lngLatAltToLocal(s.longitude, s.latitude, 0));
    const maxGroundZ = stations.reduce((acc, s) => {
      const e = this.map?.queryTerrainElevation([s.longitude, s.latitude]) ?? 0;
      return Math.max(acc, e);
    }, 0);
    const baseDeckZ = Math.min(28, Math.max(0, maxGroundZ * 0.45)) + 11.5;

    // Continuous miter-joined Viaduct Deck, Ballast Prism, Holographic Rail Guide, & 4 Parallel Metallic Double-Track Rails
    const viaductGeo = buildContinuousRibbonGeometry(localPts, 16.5, baseDeckZ - 3.0, baseDeckZ);
    const ballastGeo = buildContinuousRibbonGeometry(localPts, 11.4, baseDeckZ, baseDeckZ + 1.0);
    const holoGuideGeo = buildContinuousRibbonGeometry(localPts, 2.2, baseDeckZ + 1.0, baseDeckZ + 1.4);

    // Double-track 4 continuous metallic rails (+/-4.1m outer, +/-1.7m inner)
    const railOffsetsM = [-4.1, -1.7, 1.7, 4.1];
    const railGeos = railOffsetsM.map((off) =>
      buildContinuousRibbonGeometry(localPts, 1.1, baseDeckZ + 1.0, baseDeckZ + 2.4, off)
    );

    this.infraDisposables.push(viaductGeo, ballastGeo, holoGuideGeo, ...railGeos);
    this.infraGroup.add(
      new THREE.Mesh(viaductGeo, viaductMat),
      new THREE.Mesh(ballastGeo, ballastMat),
      new THREE.Mesh(holoGuideGeo, holoGuideMat),
      ...railGeos.map((g) => new THREE.Mesh(g, steelRailMat))
    );

    // Instanced Concrete Bridge Piers & Concrete Sleepers perpendicular to tangent along every span
    const sleeperTransforms: THREE.Matrix4[] = [];
    const pierTransforms: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (let i = 0; i < stations.length - 1; i += 1) {
      const pA = localPts[i];
      const pB = localPts[i + 1];
      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1) continue;
      const yaw = Math.atan2(dx, -dy);

      const numPiers = Math.max(2, Math.floor(segLen / 650));
      for (let p = 1; p < numPiers; p += 1) {
        const t = p / numPiers;
        dummy.position.set(pA.x + dx * t, pA.y + dy * t, baseDeckZ * 0.5);
        dummy.rotation.set(0, 0, yaw);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        pierTransforms.push(dummy.matrix.clone());
      }

      // Concrete cross-tie sleepers dense near stations and evenly spaced along mainline
      const stationZone = Math.min(1100, segLen * 0.25);
      for (let d = 14; d < segLen - 14; d += d < stationZone || d > segLen - stationZone ? 16 : 160) {
        const t = d / segLen;
        dummy.position.set(pA.x + dx * t, pA.y + dy * t, baseDeckZ + 1.15);
        dummy.rotation.set(0, 0, yaw);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sleeperTransforms.push(dummy.matrix.clone());
      }
    }

    // Tunnel Portal Arches at underground stations
    stations
      .filter((s) => s.isUnderground)
      .forEach((st) => {
        const pSt = this.lngLatAltToLocal(st.longitude, st.latitude, 0);
        const archGeo = new THREE.BoxGeometry(22, 26, baseDeckZ + 4);
        this.infraDisposables.push(archGeo);
        const arch = new THREE.Mesh(archGeo, portalAccentMat);
        arch.position.set(pSt.x, pSt.y, (baseDeckZ + 4) * 0.5);
        this.infraGroup.add(arch);
      });

    if (pierTransforms.length > 0) {
      const pierGeo = new THREE.CylinderGeometry(2.3, 2.8, baseDeckZ, 8);
      pierGeo.rotateX(Math.PI / 2);
      this.infraDisposables.push(pierGeo);
      const instPiers = new THREE.InstancedMesh(pierGeo, pierMat, pierTransforms.length);
      pierTransforms.forEach((m, idx) => instPiers.setMatrixAt(idx, m));
      instPiers.instanceMatrix.needsUpdate = true;
      this.infraGroup.add(instPiers);
    }

    if (sleeperTransforms.length > 0) {
      const sleeperGeo = new THREE.BoxGeometry(10.6, 1.8, 0.55);
      this.infraDisposables.push(sleeperGeo);
      const instSleepers = new THREE.InstancedMesh(
        sleeperGeo,
        sleeperMat,
        sleeperTransforms.length
      );
      sleeperTransforms.forEach((m, idx) => instSleepers.setMatrixAt(idx, m));
      instSleepers.instanceMatrix.needsUpdate = true;
      this.infraGroup.add(instSleepers);
    }

    this.map?.triggerRepaint();
  }

  setTrains(trains: ThreeTrainInput[]): void {
    const now = performance.now();
    const activeIds = new Set(trains.map((t) => t.scheduleId));

    this.trainsMap.forEach((state, id) => {
      if (!activeIds.has(id)) {
        this.trainsGroup.remove(state.root);
        this.trainsMap.delete(id);
      }
    });

    for (const tr of trains) {
      let state = this.trainsMap.get(tr.scheduleId);
      if (!state) {
        const consist = createArticulatedHologramTrain(this.trainDisposables);
        this.trainsGroup.add(consist.root);
        state = {
          root: consist.root,
          leadGroup: consist.leadGroup,
          coachGroups: consist.coachGroups,
          haloMesh: consist.haloMesh,
          fromProgress: tr.progressRatio,
          targetProgress: tr.progressRatio,
          fromLat: tr.lat,
          fromLng: tr.lng,
          fromHeading: tr.headingDeg,
          targetLat: tr.lat,
          targetLng: tr.lng,
          targetHeading: tr.headingDeg,
          routeCoords: tr.routeCoords,
          animStartMs: now,
          animDurationMs: 650,
          isSelected: tr.isSelected,
          isRunning: tr.isRunning,
          phase: tr.phase,
        };
        this.trainsMap.set(tr.scheduleId, state);
      } else {
        const moved =
          Math.abs(state.targetProgress - tr.progressRatio) > 1e-6 ||
          Math.abs(state.targetLat - tr.lat) > 1e-6;
        if (moved && tr.isRunning && tr.phase !== 'ARRIVED') {
          const prevT = Math.min(1, (now - state.animStartMs) / Math.max(1, state.animDurationMs));
          state.fromProgress = state.fromProgress + (state.targetProgress - state.fromProgress) * prevT;
          state.fromLat = state.fromLat + (state.targetLat - state.fromLat) * prevT;
          state.fromLng = state.fromLng + (state.targetLng - state.fromLng) * prevT;
          state.fromHeading = interpolateAngleDeg(state.fromHeading, state.targetHeading, prevT);
          state.targetProgress = tr.progressRatio;
          state.targetLat = tr.lat;
          state.targetLng = tr.lng;
          state.targetHeading = tr.headingDeg;
          state.animStartMs = now;
          state.animDurationMs = 750;
        } else {
          state.fromProgress = tr.progressRatio;
          state.targetProgress = tr.progressRatio;
          state.fromLat = tr.lat;
          state.fromLng = tr.lng;
          state.fromHeading = tr.headingDeg;
          state.targetLat = tr.lat;
          state.targetLng = tr.lng;
          state.targetHeading = tr.headingDeg;
          state.animStartMs = now - state.animDurationMs;
        }
        state.routeCoords = tr.routeCoords;
        state.isSelected = tr.isSelected;
        state.isRunning = tr.isRunning;
        state.phase = tr.phase;
      }
      state.haloMesh.visible = tr.isSelected;
    }

    this.map?.triggerRepaint();
  }

  render(gl: WebGL2RenderingContext, options: maplibregl.CustomRenderMethodInput): void {
    if (!this.renderer || !this.map) return;

    const now = performance.now();
    const zoom = this.map.getZoom();
    const trainScale =
      zoom >= 13.0
        ? 4.6
        : zoom >= 9.5
          ? Math.min(26, Math.pow(1.52, 13.0 - zoom) * 4.6)
          : 28;
    const zScale = Math.min(6.0, Math.max(2.2, trainScale * 0.62));

    let animating = false;
    this.trainsMap.forEach((st) => {
      const t =
        st.isRunning && st.phase !== 'ARRIVED'
          ? Math.min(1, (now - st.animStartMs) / Math.max(1, st.animDurationMs))
          : 1;
      if (t < 1) animating = true;

      const fallbackLat = st.fromLat + (st.targetLat - st.fromLat) * t;
      const fallbackLng = st.fromLng + (st.targetLng - st.fromLng) * t;
      const fallbackHdg = interpolateAngleDeg(st.fromHeading, st.targetHeading, t);
      const renderSig = `${fallbackLat.toFixed(6)},${fallbackLng.toFixed(6)},${fallbackHdg.toFixed(1)},${trainScale.toFixed(2)},${zScale.toFixed(2)}`;
      if (t >= 1 && st.lastRenderSig === renderSig) {
        return;
      }
      st.lastRenderSig = renderSig;
      const groundElev = this.getCachedTerrainElevation(fallbackLng, fallbackLat);
      const railSurfaceZ = groundElev + 13.8;

      const placeCar = (carGroup: THREE.Group, offsetMeters: number) => {
        const scaledOffset = offsetMeters * (trainScale / 1.0);
        const sample =
          st.routeCoords.length >= 2
            ? evaluateRoutePositionAtGeoPoint(st.routeCoords, fallbackLat, fallbackLng, scaledOffset)
            : {
                latitude: fallbackLat,
                longitude: fallbackLng,
                headingDeg: fallbackHdg,
              };
        this.setObjectLocalPos(carGroup, sample.longitude, sample.latitude, railSurfaceZ);
        carGroup.rotation.set(0, 0, sample.headingDeg * DEG_TO_RAD);
        carGroup.scale.set(trainScale, trainScale, zScale);
      };

      // Position lead locomotive & 3 connected carriages strictly along railway alignment curves
      placeCar(st.leadGroup, 42);
      st.coachGroups.forEach((cg, idx) => {
        placeCar(cg, 14 - idx * 27);
      });
    });

    // Clear MapLibre vector tile stencil masks so 3D trains & rails render unobstructed above terrain
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LEQUAL);

    this.projMatrix.fromArray(options.defaultProjectionData.mainMatrix as ArrayLike<number>);
    this.camera.projectionMatrix = this.projMatrix.multiply(this.localToMapMatrix);

    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);

    if (animating) {
      this.map.triggerRepaint();
    }
  }
}
