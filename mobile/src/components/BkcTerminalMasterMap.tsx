import React, { useCallback, useEffect, useState } from 'react';
import * as Haptics from 'expo-haptics';
import {
  Image,
  LayoutChangeEvent,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Line, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  BKC_EXTERIOR_LANDMARKS,
  BKC_MASTER_PLAN_ASPECT_RATIO,
  BKC_MASTER_PLAN_HEIGHT,
  BKC_MASTER_PLAN_WIDTH,
  BKC_SCHEMATIC_INDOOR_LAYOUT,
  BkcEntranceChoice,
  BkcRouteSegment,
  BkcWayfindingStep,
  WayfindingVisualState,
} from '../services/bkcMasterPlanConfig';
import { COLORS, FONT_FAMILIES, RADII, SHADOWS, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { AppIcon } from './AppIcon';

// Static asset requirement per React Native Metro bundler
// eslint-disable-next-line @typescript-eslint/no-require-imports
const BKC_MASTER_PLAN_IMAGE = require('../../assets/images/pravaha-bkc-terminal-master-plan.png');

interface BkcTerminalMasterMapProps {
  steps: BkcWayfindingStep[];
  segments: BkcRouteSegment[];
  activeStepIndex: number;
  entranceChoice: BkcEntranceChoice;
  stepFreeOnly: boolean;
  platformNumber: number;
  gateCode: string;
  coachCode?: string | null;
  hasRestrictedEdges?: boolean;
  onSelectStep: (stepIndex: number) => void;
  onSelectEntrance: (entrance: BkcEntranceChoice) => void;
  onPrevStep?: () => void;
  onNextStep?: () => void;
}

function colorForState(state: WayfindingVisualState): string {
  switch (state) {
    case 'completed':
      return COLORS.success;
    case 'current':
      return COLORS.primary;
    case 'restricted':
      return COLORS.error;
    case 'upcoming':
    default:
      return '#64748B';
  }
}

interface MapCanvasProps {
  steps: BkcWayfindingStep[];
  segments: BkcRouteSegment[];
  activeStepIndex: number;
  entranceChoice: BkcEntranceChoice;
  stepFreeOnly: boolean;
  showLandmarks: boolean;
  onSelectStep: (stepIndex: number) => void;
  onSelectEntrance: (entrance: BkcEntranceChoice) => void;
  externalHeight?: number;
}

const ZoomableMasterPlanCanvas: React.FC<MapCanvasProps> = ({
  steps,
  segments,
  activeStepIndex,
  entranceChoice,
  stepFreeOnly,
  showLandmarks,
  onSelectStep,
  onSelectEntrance,
  externalHeight,
}) => {
  const [boxSize, setBoxSize] = useState<{ width: number; height: number }>({
    width: 340,
    height: 340 / BKC_MASTER_PLAN_ASPECT_RATIO,
  });
  const [zoomUi, setZoomUi] = useState(1);

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);

  const clampTranslations = useCallback(
    (rawX: number, rawY: number, z: number) => {
      'worklet';
      const maxX = Math.max(0, ((z - 1) * boxSize.width) / 2);
      const maxY = Math.max(0, ((z - 1) * boxSize.height) / 2);
      return {
        x: Math.min(maxX, Math.max(-maxX, rawX)),
        y: Math.min(maxY, Math.max(-maxY, rawY)),
      };
    },
    [boxSize.height, boxSize.width]
  );

  const syncZoomLevel = useCallback((z: number) => {
    setZoomUi(Number(z.toFixed(2)));
  }, []);

  const focusStepAnimated = useCallback(
    (step: BkcWayfindingStep, targetZoom: number) => {
      const clampedZoom = Math.min(2.8, Math.max(1, targetZoom));
      const normX = step.x / BKC_MASTER_PLAN_WIDTH - 0.5;
      const normY = step.y / BKC_MASTER_PLAN_HEIGHT - 0.5;
      const desiredX = -normX * boxSize.width * clampedZoom;
      const desiredY = -normY * boxSize.height * clampedZoom;
      const maxX = Math.max(0, ((clampedZoom - 1) * boxSize.width) / 2);
      const maxY = Math.max(0, ((clampedZoom - 1) * boxSize.height) / 2);
      const tx = Math.min(maxX, Math.max(-maxX, desiredX));
      const ty = Math.min(maxY, Math.max(-maxY, desiredY));

      scale.value = withTiming(clampedZoom, { duration: 220 });
      savedScale.value = clampedZoom;
      translateX.value = withTiming(tx, { duration: 220 });
      translateY.value = withTiming(ty, { duration: 220 });
      savedTx.value = tx;
      savedTy.value = ty;
      setZoomUi(Number(clampedZoom.toFixed(2)));
    },
    [boxSize.height, boxSize.width, savedScale, savedTx, savedTy, scale, translateX, translateY]
  );

  const activeStep = steps[Math.min(activeStepIndex, Math.max(0, steps.length - 1))];

  useEffect(() => {
    if (zoomUi > 1.05 && activeStep) {
      focusStepAnimated(activeStep, zoomUi);
    }
    // Re-center only when step selection changes while zoomed in
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStepIndex, entranceChoice]);

  const handleResetZoom = () => {
    scale.value = withTiming(1, { duration: 200 });
    savedScale.value = 1;
    translateX.value = withTiming(0, { duration: 200 });
    translateY.value = withTiming(0, { duration: 200 });
    savedTx.value = 0;
    savedTy.value = 0;
    setZoomUi(1);
  };

  const handleStepZoom = (delta: number) => {
    const next = Math.min(2.8, Math.max(1, Number((zoomUi + delta).toFixed(2))));
    if (next <= 1.02) {
      handleResetZoom();
    } else if (activeStep) {
      focusStepAnimated(activeStep, next);
    }
  };

  const pinchGesture = Gesture.Pinch()
    .onUpdate((e) => {
      const next = Math.min(2.8, Math.max(1, savedScale.value * e.scale));
      scale.value = next;
      const clamped = clampTranslations(savedTx.value, savedTy.value, next);
      translateX.value = clamped.x;
      translateY.value = clamped.y;
    })
    .onEnd(() => {
      savedScale.value = scale.value;
      savedTx.value = translateX.value;
      savedTy.value = translateY.value;
      runOnJS(syncZoomLevel)(scale.value);
    });

  const panGesture = Gesture.Pan()
    .enabled(zoomUi > 1.04)
    .minDistance(6)
    .onUpdate((e) => {
      const clamped = clampTranslations(
        savedTx.value + e.translationX,
        savedTy.value + e.translationY,
        scale.value
      );
      translateX.value = clamped.x;
      translateY.value = clamped.y;
    })
    .onEnd(() => {
      savedTx.value = translateX.value;
      savedTy.value = translateY.value;
    });

  const doubleTapGesture = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (savedScale.value > 1.05) {
        scale.value = withTiming(1, { duration: 200 });
        savedScale.value = 1;
        translateX.value = withTiming(0, { duration: 200 });
        translateY.value = withTiming(0, { duration: 200 });
        savedTx.value = 0;
        savedTy.value = 0;
        runOnJS(syncZoomLevel)(1);
      } else {
        const target = 2;
        scale.value = withTiming(target, { duration: 220 });
        savedScale.value = target;
        runOnJS(syncZoomLevel)(target);
      }
    });

  const composedGesture = Gesture.Simultaneous(pinchGesture, panGesture, doubleTapGesture);

  const animatedCanvasStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  const handleLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    const h = e.nativeEvent.layout.height;
    if (w > 0 && h > 0) {
      setBoxSize({ width: w, height: h });
    }
  };

  const lift = BKC_SCHEMATIC_INDOOR_LAYOUT.liftCore;
  const activeSeg = segments.find((s) => s.state === 'current');

  return (
    <View
      onLayout={handleLayout}
      style={[
        styles.viewport,
        externalHeight
          ? { height: externalHeight, aspectRatio: BKC_MASTER_PLAN_ASPECT_RATIO }
          : { width: '100%', aspectRatio: BKC_MASTER_PLAN_ASPECT_RATIO },
      ]}
    >
      <GestureDetector gesture={composedGesture}>
        <Animated.View style={[styles.canvasLayer, animatedCanvasStyle]}>
          <Image
            source={BKC_MASTER_PLAN_IMAGE}
            style={styles.masterPlanImage}
            resizeMode="contain"
            accessibilityLabel="Bandra Kurla Complex (BKC) High-Speed Rail Terminal Site Master Plan"
          />

          {/* Interactive Route & Landmark SVG Overlay aligned directly to 1122x1402 master plan */}
          <Svg
            viewBox={`0 0 ${BKC_MASTER_PLAN_WIDTH} ${BKC_MASTER_PLAN_HEIGHT}`}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          >
            {/* Exterior approach feed guides anchored to verified master-plan lanes */}
            {entranceChoice === 'NORTH' ? (
              <>
                <Line
                  x1={326}
                  y1={254}
                  x2={561}
                  y2={318}
                  stroke="#0F766E"
                  strokeWidth={4}
                  strokeDasharray="10,8"
                  strokeOpacity={0.75}
                />
                <Line
                  x1={780}
                  y1={254}
                  x2={561}
                  y2={318}
                  stroke="#0F766E"
                  strokeWidth={4}
                  strokeDasharray="10,8"
                  strokeOpacity={0.75}
                />
                <Line
                  x1={561}
                  y1={248}
                  x2={561}
                  y2={318}
                  stroke="#0F766E"
                  strokeWidth={5}
                  strokeDasharray="10,8"
                  strokeOpacity={0.85}
                />
              </>
            ) : (
              <>
                <Polyline
                  points="775,942 745,870 561,798"
                  fill="none"
                  stroke="#0F766E"
                  strokeWidth={5}
                  strokeDasharray="10,8"
                  strokeOpacity={0.85}
                />
                <Line
                  x1={561}
                  y1={1005}
                  x2={561}
                  y2={798}
                  stroke="#0F766E"
                  strokeWidth={4}
                  strokeDasharray="10,8"
                  strokeOpacity={0.7}
                />
              </>
            )}

            {/* Route segments synchronized with wayfinding steps */}
            {segments.map((seg) => {
              const pts = seg.points.map((p) => `${p.x},${p.y}`).join(' ');
              const strokeColor = colorForState(seg.state);
              const isCurrent = seg.state === 'current';
              const isCompleted = seg.state === 'completed';
              const isRestricted = seg.state === 'restricted';

              return (
                <React.Fragment key={`seg-${seg.fromStepIndex}-${seg.toStepIndex}`}>
                  {(isCurrent || isCompleted) && (
                    <Polyline
                      points={pts}
                      fill="none"
                      stroke="#FFFFFF"
                      strokeOpacity={0.92}
                      strokeWidth={isCurrent ? 15 : 12}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  <Polyline
                    points={pts}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={isCurrent ? 10 : isCompleted ? 7 : isRestricted ? 8 : 5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={
                      seg.state === 'upcoming' || isRestricted
                        ? '12,10'
                        : stepFreeOnly && isCurrent
                          ? '14,7'
                          : undefined
                    }
                  />
                </React.Fragment>
              );
            })}

            {/* Highlighted active directional accent dot along active segment */}
            {activeSeg && activeSeg.points.length >= 2 ? (
              <Circle
                cx={activeSeg.points[activeSeg.points.length - 1].x}
                cy={activeSeg.points[activeSeg.points.length - 1].y}
                r={26}
                fill="#00CFE8"
                fillOpacity={0.22}
                stroke="#30229E"
                strokeWidth={3}
                strokeDasharray="6,5"
              />
            ) : null}

            {/* Accessible Step-Free Lift Transfer Node on Concourse B1 -> Platform B2 */}
            {stepFreeOnly ? (
              <React.Fragment>
                <Rect
                  x={lift.x - 74}
                  y={lift.y - 20}
                  width={148}
                  height={34}
                  rx={17}
                  fill="#DBEAFE"
                  stroke="#1D4ED8"
                  strokeWidth={2.5}
                />
                <SvgText
                  x={lift.x}
                  y={lift.y + 3}
                  fill="#1E3A8A"
                  fontSize={18}
                  fontWeight="bold"
                  textAnchor="middle"
                >
                  LIFT B1→B2
                </SvgText>
              </React.Fragment>
            ) : null}
          </Svg>

          {/* Interactive Exterior Master-Plan Landmark Pins (non-blocking & accurately anchored) */}
          {showLandmarks
            ? BKC_EXTERIOR_LANDMARKS.filter((lm) => {
                if (
                  lm.id === 'STATION_BUILDING' ||
                  lm.id === 'BKC_ROAD_NORTH' ||
                  lm.id === 'BKC_ROAD_SOUTH'
                ) {
                  return false;
                }
                if (lm.id === 'NORTH_ENTRANCE' && entranceChoice === 'NORTH') {
                  return false;
                }
                if (lm.id === 'SOUTH_ENTRANCE' && entranceChoice === 'SOUTH') {
                  return false;
                }
                return true;
              }).map((lm) => {
                const isEntrancePin =
                  lm.id === 'NORTH_ENTRANCE' ||
                  lm.id === 'SOUTH_ENTRANCE' ||
                  lm.id === 'PEDESTRIAN_SKYWALK';
                const isSelectedEntrance =
                  (lm.id === 'NORTH_ENTRANCE' && entranceChoice === 'NORTH') ||
                  (lm.id === 'SOUTH_ENTRANCE' && entranceChoice === 'SOUTH');
                const isForecourtMob =
                  lm.id === 'DROP_OFF_LANE' || lm.id === 'TAXI_BAY' || lm.id === 'BUS_BAY';

                return (
                  <Pressable
                    key={lm.id}
                    onPress={() => {
                      if (!isEntrancePin) return;
                      void Haptics.selectionAsync();
                      onSelectEntrance(lm.id === 'NORTH_ENTRANCE' ? 'NORTH' : 'SOUTH');
                      onSelectStep(0);
                    }}
                    style={[
                      styles.landmarkBadge,
                      {
                        left: `${(lm.x / BKC_MASTER_PLAN_WIDTH) * 100}%`,
                        top: `${(lm.y / BKC_MASTER_PLAN_HEIGHT) * 100}%`,
                      },
                      isForecourtMob && styles.landmarkBadgeForecourt,
                      isSelectedEntrance && styles.landmarkBadgeActive,
                    ]}
                    accessibilityRole={isEntrancePin ? 'button' : 'text'}
                    accessibilityLabel={lm.label}
                  >
                    <Text
                      style={[
                        styles.landmarkBadgeText,
                        isSelectedEntrance && styles.landmarkBadgeTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      {lm.shortLabel}
                    </Text>
                  </Pressable>
                );
              })
            : null}

          {/* Tappable Wayfinding Checkpoints (1..8) synchronized with step index */}
          {steps.map((step, idx) => {
            const state: WayfindingVisualState = step.isRestricted
              ? 'restricted'
              : idx < activeStepIndex
                ? 'completed'
                : idx === activeStepIndex
                  ? 'current'
                  : 'upcoming';
            const bgColor = colorForState(state);
            const isCurrent = state === 'current';
            const isCompleted = state === 'completed';

            return (
              <Pressable
                key={step.id}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelectStep(idx);
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityState={{ selected: isCurrent }}
                accessibilityLabel={`Step ${step.stepNumber}: ${step.title}`}
                style={[
                  styles.markerAnchor,
                  {
                    left: `${(step.x / BKC_MASTER_PLAN_WIDTH) * 100}%`,
                    top: `${(step.y / BKC_MASTER_PLAN_HEIGHT) * 100}%`,
                  },
                ]}
              >
                <View
                  style={[
                    styles.markerCircle,
                    {
                      backgroundColor:
                        state === 'upcoming' ? COLORS.background : bgColor,
                      borderColor: isCurrent ? COLORS.white : bgColor,
                      borderWidth: isCurrent ? 2.5 : 2,
                      transform: [{ scale: isCurrent ? 1.18 : 1 }],
                    },
                  ]}
                >
                  {isCompleted ? (
                    <AppIcon name="check" size={11} color={COLORS.white} />
                  ) : (
                    <Text
                      style={[
                        styles.markerNumText,
                        { color: state === 'upcoming' ? '#475569' : COLORS.white },
                      ]}
                    >
                      {step.stepNumber}
                    </Text>
                  )}
                </View>

                {isCurrent ? (
                  <View style={styles.activeMarkerCallout}>
                    <Text style={styles.activeMarkerCalloutText} numberOfLines={1}>
                      {step.stepNumber}. {step.shortLabel}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </Animated.View>
      </GestureDetector>

      {/* Top-Right Compact Zoom Controls (kept outside clipped zoom transform) */}
      <View style={styles.zoomToolbar}>
        <Pressable
          onPress={() => handleStepZoom(0.75)}
          style={({ pressed }) => [styles.zoomBtn, pressed && styles.zoomBtnPressed]}
          accessibilityRole="button"
          accessibilityLabel="Zoom in terminal map"
        >
          <AppIcon name="plus" size={15} color={COLORS.textPrimary} />
        </Pressable>
        <Pressable
          onPress={() => handleStepZoom(-0.75)}
          disabled={zoomUi <= 1.02}
          style={({ pressed }) => [
            styles.zoomBtn,
            pressed && zoomUi > 1.02 && styles.zoomBtnPressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Zoom out terminal map"
        >
          <AppIcon
            name="minus"
            size={15}
            color={zoomUi <= 1.02 ? '#94A3B8' : COLORS.textPrimary}
          />
        </Pressable>
        {zoomUi > 1.02 ? (
          <Pressable
            onPress={handleResetZoom}
            style={({ pressed }) => [styles.zoomPillBtn, pressed && styles.zoomBtnPressed]}
            accessibilityRole="button"
            accessibilityLabel="Reset map zoom"
          >
            <Text style={styles.zoomPillText}>{zoomUi.toFixed(1)}×</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
};

export const BkcTerminalMasterMap: React.FC<BkcTerminalMasterMapProps> = ({
  steps,
  segments,
  activeStepIndex,
  entranceChoice,
  stepFreeOnly,
  platformNumber,
  gateCode,
  coachCode,
  hasRestrictedEdges,
  onSelectStep,
  onSelectEntrance,
  onPrevStep,
  onNextStep,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [showLandmarks, setShowLandmarks] = useState(true);

  const activeStep = steps[Math.min(activeStepIndex, Math.max(0, steps.length - 1))];

  return (
    <View style={styles.wrapper}>
      {/* Map Quick Header Strip: Entrance Toggle + Landmarks + Expand */}
      <View style={styles.topControlsRow}>
        <View style={styles.entranceGroup}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onSelectEntrance('NORTH');
            }}
            style={[
              styles.modeChip,
              entranceChoice === 'NORTH' && styles.modeChipActive,
            ]}
          >
            <Text
              style={[
                styles.modeChipText,
                entranceChoice === 'NORTH' && styles.modeChipTextActive,
              ]}
            >
              North Entry
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              onSelectEntrance('SOUTH');
            }}
            style={[
              styles.modeChip,
              entranceChoice === 'SOUTH' && styles.modeChipActive,
            ]}
          >
            <Text
              style={[
                styles.modeChipText,
                entranceChoice === 'SOUTH' && styles.modeChipTextActive,
              ]}
            >
              South / Skywalk
            </Text>
          </Pressable>
        </View>

        <View style={styles.utilityChips}>
          <Pressable
            onPress={() => setShowLandmarks((v) => !v)}
            style={[styles.modeChip, showLandmarks && styles.modeChipSubtleActive]}
          >
            <Text
              style={[
                styles.modeChipText,
                showLandmarks && styles.modeChipSubtleTextActive,
              ]}
            >
              Pins
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setExpanded(true)}
            style={styles.expandChip}
            accessibilityRole="button"
            accessibilityLabel="Expand BKC terminal map fullscreen"
          >
            <AppIcon name="search" size={13} color={COLORS.primary} />
            <Text style={styles.expandChipText}>Expand</Text>
          </Pressable>
        </View>
      </View>

      {/* Main BKC Terminal Master Plan Map */}
      <ZoomableMasterPlanCanvas
        steps={steps}
        segments={segments}
        activeStepIndex={activeStepIndex}
        entranceChoice={entranceChoice}
        stepFreeOnly={stepFreeOnly}
        showLandmarks={showLandmarks}
        onSelectStep={onSelectStep}
        onSelectEntrance={onSelectEntrance}
      />

      {/* Active Target Pill + Map State Legend */}
      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: COLORS.success }]} />
          <Text style={styles.legendText}>Completed</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: COLORS.primary }]} />
          <Text style={styles.legendText}>Current</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={[styles.legendDot, { backgroundColor: '#64748B' }]} />
          <Text style={styles.legendText}>Upcoming</Text>
        </View>
        {hasRestrictedEdges ? (
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: COLORS.error }]} />
            <Text style={styles.legendText}>Closed</Text>
          </View>
        ) : null}
      </View>

      {/* Landmark Strip + Explicit Schematic Transparency Note */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.landmarkChipStrip}
      >
        {BKC_EXTERIOR_LANDMARKS.map((lm) => (
          <View key={`strip-${lm.id}`} style={styles.landmarkChip}>
            <Text style={styles.landmarkChipText}>{lm.label}</Text>
          </View>
        ))}
      </ScrollView>

      <Text style={styles.accuracyFootnote}>
        Exterior site plan • PF {platformNumber} ({gateCode})
        {coachCode ? ` • Coach ${coachCode}` : ''}. Underground B1/B2 overlays are schematic; pinch
        or tap + to zoom.
      </Text>

      {/* Fullscreen Interactive Zoom/Pan Modal */}
      <Modal
        visible={expanded}
        animationType="slide"
        onRequestClose={() => setExpanded(false)}
      >
        <SafeAreaView style={styles.modalSafe}>
          <View style={styles.modalHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                BKC Terminal Master Plan
              </Text>
              {activeStep ? (
                <Text style={styles.modalSubtitle} numberOfLines={1}>
                  Step {activeStep.stepNumber}/{steps.length}: {activeStep.title}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={() => setExpanded(false)}
              style={styles.closeBtn}
              accessibilityRole="button"
              accessibilityLabel="Close fullscreen map"
            >
              <AppIcon name="x" size={18} color={COLORS.textPrimary} />
            </Pressable>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={styles.modalMapWrap}
            centerContent
          >
            <ZoomableMasterPlanCanvas
              steps={steps}
              segments={segments}
              activeStepIndex={activeStepIndex}
              entranceChoice={entranceChoice}
              stepFreeOnly={stepFreeOnly}
              showLandmarks={showLandmarks}
              onSelectStep={onSelectStep}
              onSelectEntrance={onSelectEntrance}
            />
          </ScrollView>

          {activeStep ? (
            <View style={styles.modalBottomBar}>
              <Text style={styles.modalStepInstruction} numberOfLines={2}>
                {activeStep.instruction}
              </Text>
              <View style={styles.modalActionsRow}>
                <Pressable
                  onPress={onPrevStep}
                  disabled={!onPrevStep || activeStepIndex === 0}
                  style={[
                    styles.modalNavBtn,
                    styles.modalNavBtnSecondary,
                    activeStepIndex === 0 && styles.modalNavBtnDisabled,
                  ]}
                >
                  <Text style={styles.modalNavSecondaryText}>Prev Step</Text>
                </Pressable>
                <Pressable
                  onPress={onNextStep}
                  disabled={!onNextStep || activeStepIndex >= steps.length - 1}
                  style={[
                    styles.modalNavBtn,
                    styles.modalNavBtnPrimary,
                    activeStepIndex >= steps.length - 1 && styles.modalNavBtnDisabled,
                  ]}
                >
                  <Text style={styles.modalNavPrimaryText}>
                    {activeStepIndex >= steps.length - 1 ? 'At Seat ✓' : 'Next Step →'}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </SafeAreaView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    gap: SPACING.xs + 2,
  },
  topControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 5,
    flexWrap: 'wrap',
  },
  entranceGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  utilityChips: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  modeChip: {
    minHeight: 30,
    justifyContent: 'center',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  modeChipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  modeChipSubtleActive: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  modeChipText: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  modeChipTextActive: {
    color: COLORS.white,
  },
  modeChipSubtleTextActive: {
    color: COLORS.primary,
  },
  expandChip: {
    minHeight: 30,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  expandChipText: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 11,
    color: COLORS.primary,
  },
  viewport: {
    overflow: 'hidden',
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: '#F3EFE6',
    position: 'relative',
  },
  canvasLayer: {
    width: '100%',
    height: '100%',
    position: 'relative',
  },
  masterPlanImage: {
    width: '100%',
    height: '100%',
  },
  landmarkBadge: {
    position: 'absolute',
    marginLeft: -32,
    marginTop: -9,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: RADII.sm,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(16, 16, 53, 0.25)',
  },
  landmarkBadgeForecourt: {
    marginTop: -17,
  },
  landmarkBadgeActive: {
    backgroundColor: 'rgba(48, 34, 158, 0.94)',
    borderColor: COLORS.white,
  },
  landmarkBadgeText: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 8,
    color: COLORS.textPrimary,
  },
  landmarkBadgeTextActive: {
    color: COLORS.white,
  },
  markerAnchor: {
    position: 'absolute',
    marginLeft: -11,
    marginTop: -11,
    alignItems: 'center',
    zIndex: 6,
  },
  markerCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    ...SHADOWS.card,
  },
  markerNumText: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 10,
  },
  activeMarkerCallout: {
    marginTop: 2,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.primary,
    borderWidth: 1,
    borderColor: COLORS.white,
  },
  activeMarkerCalloutText: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 9.5,
    color: COLORS.white,
    maxWidth: 112,
  },
  zoomToolbar: {
    position: 'absolute',
    top: 8,
    right: 8,
    gap: 6,
    alignItems: 'flex-end',
    zIndex: 10,
  },
  zoomBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderWidth: 1.5,
    borderColor: COLORS.controlBorder,
    alignItems: 'center',
    justifyContent: 'center',
    ...SHADOWS.card,
  },
  zoomBtnDisabled: {
    opacity: 0.65,
  },
  zoomBtnPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  zoomPillBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.primary,
  },
  zoomPillText: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 10.5,
    color: COLORS.white,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: SPACING.md,
    paddingTop: 2,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  legendText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  landmarkChipStrip: {
    gap: 6,
    paddingVertical: 2,
  },
  landmarkChip: {
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  landmarkChipText: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  accuracyFootnote: {
    ...TYPOGRAPHY.caption,
    fontSize: 11.5,
    color: COLORS.textSecondary,
    lineHeight: 16,
  },
  modalSafe: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm + 2,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: SPACING.md,
  },
  modalTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
  },
  modalSubtitle: {
    ...TYPOGRAPHY.caption,
    color: COLORS.primary,
    marginTop: 2,
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalMapWrap: {
    padding: SPACING.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBottomBar: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.background,
    gap: SPACING.sm,
  },
  modalStepInstruction: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textPrimary,
  },
  modalActionsRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  modalNavBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalNavBtnSecondary: {
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  modalNavBtnPrimary: {
    backgroundColor: COLORS.primary,
  },
  modalNavBtnDisabled: {
    opacity: 0.45,
  },
  modalNavSecondaryText: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  modalNavPrimaryText: {
    ...TYPOGRAPHY.label,
    color: COLORS.white,
  },
});
