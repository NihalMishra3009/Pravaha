import { CORRIDOR_CONSTANTS } from '@pravaha/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BrowserQRCodeReader } from '@zxing/browser';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldX,
  Train,
  XCircle,
  Zap,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusPill } from '../components/StatusPill';
import { useOperations } from '../context/OperationsContext';
import { ApiError, opsApi } from '../services/apiClient';
import { GateScanResponse } from '../types/operations';

interface ScanHistoryEntry {
  id: string;
  input: string;
  code: string;
  valid: boolean;
  message: string;
  timestamp: string;
}

interface CameraOption {
  deviceId: string;
  label: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

const OUTCOME_META: Record<
  string,
  { title: string; tone: 'ontime' | 'delayed' | 'cancelled' }
> = {
  VALID_TICKET: { title: 'Valid Ticket — Passenger Boarded', tone: 'ontime' },
  TAMPERED_TICKET: { title: 'Tampered Ticket Rejected', tone: 'cancelled' },
  INVALID_TICKET: { title: 'Invalid Ticket Rejected', tone: 'cancelled' },
  WRONG_TRAIN: { title: 'Wrong Train — Boarding Denied', tone: 'delayed' },
  ALREADY_BOARDED: { title: 'Already Boarded — Duplicate Blocked', tone: 'delayed' },
  CANCELLED_BOOKING: { title: 'Cancelled Booking Rejected', tone: 'cancelled' },
  NOT_ELIGIBLE_FOR_BOARDING: { title: 'Boarding Not Open', tone: 'delayed' },
};

function describeCameraError(err: unknown): string {
  const e = err as DOMException | Error;
  const name = (e as DOMException)?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was denied. Allow camera access in your browser address bar, then click "Enable Camera Scanner".';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera device was detected on this machine. Connect a webcam or use the manual validation fallback below.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently busy in another application. Close other camera apps and try again.';
  }
  if (name === 'OverconstrainedError') {
    return 'Selected camera could not satisfy video constraints. Try switching cameras or retry.';
  }
  return `Camera unavailable (${e?.message || 'Unknown error'}). Use the manual ticket validation fallback below.`;
}

function tryJsQrDecode(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  tryFullAndInvert: boolean
): string | null {
  const { width, height } = canvas;
  if (width < 10 || height < 10) return null;

  const inversionAttempts = tryFullAndInvert ? 'attemptBoth' : 'dontInvert';

  // 1. Center 68% ROI crop (fast path when phone QR is framed inside reticle)
  const cropW = Math.floor(width * 0.68);
  const cropH = Math.floor(height * 0.68);
  const startX = Math.floor((width - cropW) / 2);
  const startY = Math.floor((height - cropH) / 2);
  const roiData = ctx.getImageData(startX, startY, cropW, cropH);
  const roiDecoded = jsQR(roiData.data, roiData.width, roiData.height, {
    inversionAttempts,
  });
  if (roiDecoded?.data) return roiDecoded.data;

  if (!tryFullAndInvert) return null;

  // 2. Full frame fallback (only on periodic deep-scan ticks)
  const fullData = ctx.getImageData(0, 0, width, height);
  const fullDecoded = jsQR(fullData.data, fullData.width, fullData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return fullDecoded?.data ?? null;
}

export const QrScannerPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { pushToast, isWsConnected } = useOperations();

  const [manualInput, setManualInput] = useState('');
  const [expectedScheduleId, setExpectedScheduleId] = useState<string>('');
  const [gateId, setGateId] = useState('');
  const [cameras, setCameras] = useState<CameraOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [cameraStatus, setCameraStatus] = useState<
    'standby' | 'initializing' | 'scanning' | 'holding' | 'error'
  >('standby');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [streamResolution, setStreamResolution] = useState<string>('');
  const [decoderEngine, setDecoderEngine] = useState<string>('');
  const [lastResult, setLastResult] = useState<GateScanResponse | null>(null);
  const [history, setHistory] = useState<ScanHistoryEntry[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const zxReaderRef = useRef<BrowserQRCodeReader | null>(null);
  const barcodeDetectorRef = useRef<BarcodeDetectorLike | null>(null);

  const activeVisiblePayloadRef = useRef<string>('');
  const lastSeenAtRef = useRef<number>(0);
  const isPendingRef = useRef<boolean>(false);
  const scanTickCountRef = useRef<number>(0);

  const trainsQuery = useQuery({
    queryKey: ['ops', 'trains'],
    queryFn: () => opsApi.getTrains(),
    refetchInterval: isWsConnected ? 15000 : 4000,
  });

  const trains = trainsQuery.data?.trains ?? [];
  const selectedTrain = useMemo(
    () => trains.find((t) => String(t.scheduleId) === expectedScheduleId) ?? null,
    [trains, expectedScheduleId]
  );

  const openBoardingMut = useMutation({
    mutationFn: (scheduleId: number) => opsApi.openBoarding(scheduleId),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['ops'] });
      pushToast({
        title: 'Boarding Opened',
        description: `Train #${res.simulation.trainNumber ?? ''} is now open for gate boarding.`,
        variant: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Unable to Open Boarding',
        description: (err as Error).message,
        variant: 'error',
      });
    },
  });

  const scanMutation = useMutation({
    mutationFn: (payload: { qrPayload?: string; bookingRef?: string }) =>
      opsApi.scanGateTicket({
        ...payload,
        expectedScheduleId: expectedScheduleId ? Number(expectedScheduleId) : undefined,
        gateId: gateId.trim() || selectedTrain?.boardingGate || undefined,
      }),
    onSuccess: (res, vars) => {
      setLastResult(res);
      setHistory((prev) => [
        {
          id: `${Date.now()}`,
          input: vars.bookingRef || res.ticket?.bookingRef || 'QR_TICKET',
          code: res.code,
          valid: true,
          message: res.message,
          timestamp: new Date().toLocaleTimeString(),
        },
        ...prev.slice(0, 14),
      ]);
      void queryClient.invalidateQueries({ queryKey: ['ops'] });
      pushToast({
        title: 'VALID TICKET — Passenger Boarded',
        description: res.message,
        variant: 'success',
      });
    },
    onError: (err, vars) => {
      const apiErr = err as ApiError;
      const code = apiErr.code || 'INVALID_TICKET';
      const payload = apiErr.payload || {};
      const resObj: GateScanResponse = {
        valid: false,
        code,
        message: apiErr.message,
        bookingRef: payload.bookingRef as string | undefined,
        trainNumber: payload.trainNumber as string | undefined,
        journeyState: payload.journeyState as GateScanResponse['journeyState'],
      };
      setLastResult(resObj);
      setHistory((prev) => [
        {
          id: `${Date.now()}`,
          input: vars.bookingRef || (payload.bookingRef as string | undefined) || 'QR_SCAN',
          code,
          valid: false,
          message: apiErr.message,
          timestamp: new Date().toLocaleTimeString(),
        },
        ...prev.slice(0, 14),
      ]);
      pushToast({
        title: OUTCOME_META[code]?.title || code.replace(/_/g, ' '),
        description: apiErr.message,
        variant: 'error',
      });
    },
  });

  useEffect(() => {
    isPendingRef.current = scanMutation.isPending;
  }, [scanMutation.isPending]);

  const refreshCameras = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
      setCameras(videoInputs);
      if (videoInputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(videoInputs[0].deviceId);
      }
    } catch {
      // Ignore device enumeration errors prior to permission grant
    }
  }, [selectedDeviceId]);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    activeVisiblePayloadRef.current = '';
    lastSeenAtRef.current = 0;
    setStreamResolution('');
    setDecoderEngine('');
    setCameraStatus('standby');
  }, []);

  useEffect(() => {
    void refreshCameras();
    if (!zxReaderRef.current) {
      zxReaderRef.current = new BrowserQRCodeReader();
    }
    if (typeof window !== 'undefined' && window.BarcodeDetector && !barcodeDetectorRef.current) {
      try {
        barcodeDetectorRef.current = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        barcodeDetectorRef.current = null;
      }
    }
    return () => stopCamera();
  }, [refreshCameras, stopCamera]);

  const decodeFrame = useCallback(
    async (
      video: HTMLVideoElement,
      canvas: HTMLCanvasElement
    ): Promise<string | null> => {
      const tick = scanTickCountRef.current;
      scanTickCountRef.current = (tick + 1) % 60;

      // 1. Native Chromium BarcodeDetector directly on <video> (zero CPU canvas readback)
      if (barcodeDetectorRef.current) {
        try {
          const hits = await barcodeDetectorRef.current.detect(video);
          const raw = hits.find((h) => h.rawValue)?.rawValue;
          if (raw) {
            setDecoderEngine('BarcodeDetector');
            return raw;
          }
        } catch {
          // Fall through to canvas decoders
        }
        // When BarcodeDetector is supported, only run heavier software decoders every 4th tick
        if (tick % 4 !== 0) {
          return null;
        }
      }

      // Downscale scan canvas to <= 640px wide (~4x fewer pixels than 1280x720)
      const scale = Math.min(1, 640 / video.videoWidth);
      const targetW = Math.max(160, Math.round(video.videoWidth * scale));
      const targetH = Math.max(120, Math.round(video.videoHeight * scale));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, targetW, targetH);

      // 2. jsQR fast center ROI (plus periodic full-frame & inverted pass every 3rd tick)
      const deepPass = tick % 3 === 0;
      const jsQrText = tryJsQrDecode(canvas, ctx, deepPass);
      if (jsQrText) {
        setDecoderEngine('jsQR');
        return jsQrText;
      }

      // 3. @zxing/browser fallback on deep-scan ticks
      if (deepPass && zxReaderRef.current) {
        try {
          const res = zxReaderRef.current.decodeFromCanvas(canvas);
          const text = res.getText();
          if (text) {
            setDecoderEngine('ZXing');
            return text;
          }
        } catch {
          // NotFoundException on frames without a QR code is expected
        }
      }

      return null;
    },
    []
  );

  const scheduleScanTick = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    const runTick = async () => {
      if (!streamRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;

      if (video && canvas && video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        const resLabel = `${video.videoWidth}×${video.videoHeight}`;
        setStreamResolution((prev) => (prev === resLabel ? prev : resLabel));

        if (!isPendingRef.current) {
          const decoded = await decodeFrame(video, canvas);

          if (decoded) {
            lastSeenAtRef.current = Date.now();
            if (decoded !== activeVisiblePayloadRef.current) {
              activeVisiblePayloadRef.current = decoded;
              setCameraStatus('holding');
              scanMutation.mutate({ qrPayload: decoded });
            } else {
              setCameraStatus('holding');
            }
          } else if (
            activeVisiblePayloadRef.current &&
            Date.now() - lastSeenAtRef.current > 1500
          ) {
            // Reset hold only after QR leaves camera view for 1.5s
            activeVisiblePayloadRef.current = '';
            setCameraStatus('scanning');
          } else if (!activeVisiblePayloadRef.current) {
            setCameraStatus('scanning');
          }
        }
      }

      if (streamRef.current) {
        const nextDelayMs = isPendingRef.current || activeVisiblePayloadRef.current ? 280 : 140;
        timerRef.current = window.setTimeout(() => {
          void runTick();
        }, nextDelayMs);
      }
    };

    timerRef.current = window.setTimeout(() => {
      void runTick();
    }, 140);
  }, [decodeFrame, scanMutation]);

  const startCamera = useCallback(
    async (overrideDeviceId?: string) => {
      stopCamera();
      setCameraError(null);
      setCameraStatus('initializing');

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera API is unavailable in this browser context (use localhost or HTTPS). Use manual ticket validation below.'
        );
        setCameraStatus('error');
        return;
      }

      const targetDevice = overrideDeviceId ?? selectedDeviceId;

      try {
        const videoConstraints: MediaTrackConstraints = targetDevice
          ? {
              deviceId: { exact: targetDevice },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;

        // Re-enumerate devices now that camera permission has been granted
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = devices
          .filter((d) => d.kind === 'videoinput')
          .map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label || `Camera ${idx + 1}`,
          }));
        setCameras(videoInputs);

        const activeTrack = stream.getVideoTracks()[0];
        const activeDeviceId = activeTrack?.getSettings()?.deviceId;
        if (activeDeviceId) {
          setSelectedDeviceId(activeDeviceId);
        }
        try {
          const caps = activeTrack?.getCapabilities?.() as
            | { focusMode?: string[] }
            | undefined;
          if (caps?.focusMode?.includes('continuous')) {
            await activeTrack.applyConstraints({
              advanced: [{ focusMode: 'continuous' } as unknown as MediaTrackConstraintSet],
            });
          }
        } catch {
          // Camera driver does not expose continuous autofocus constraint
        }

        const videoEl = videoRef.current;
        if (videoEl) {
          videoEl.srcObject = stream;
          await videoEl.play();
        }

        setCameraStatus('scanning');
        scheduleScanTick();
      } catch (err) {
        setCameraError(describeCameraError(err));
        setCameraStatus('error');
      }
    },
    [scheduleScanTick, selectedDeviceId, stopCamera]
  );

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const val = manualInput.trim();
    if (!val) return;
    if (val.startsWith(CORRIDOR_CONSTANTS.qrTicketPrefix)) {
      scanMutation.mutate({ qrPayload: val });
    } else {
      scanMutation.mutate({ bookingRef: val });
    }
  };

  const handleClearHold = () => {
    activeVisiblePayloadRef.current = '';
    lastSeenAtRef.current = 0;
    if (streamRef.current) {
      setCameraStatus('scanning');
    }
  };

  const cameraActive =
    cameraStatus === 'initializing' || cameraStatus === 'scanning' || cameraStatus === 'holding';

  const statusPillMeta = (() => {
    if (scanMutation.isPending) return { label: 'Validating Ticket…', tone: 'boarding' as const, pulse: true };
    if (cameraStatus === 'initializing') return { label: 'Initializing Camera…', tone: 'boarding' as const, pulse: true };
    if (cameraStatus === 'holding') return { label: 'QR Held in Frame', tone: 'ontime' as const, pulse: false };
    if (cameraStatus === 'scanning') return { label: 'Scanning Live', tone: 'ontime' as const, pulse: true };
    if (cameraStatus === 'error') return { label: 'Camera Error', tone: 'cancelled' as const, pulse: false };
    return { label: 'Standby', tone: 'completed' as const, pulse: false };
  })();

  const outcomeMeta = lastResult
    ? OUTCOME_META[lastResult.code] ?? {
        title: lastResult.code.replace(/_/g, ' '),
        tone: lastResult.valid ? ('ontime' as const) : ('cancelled' as const),
      }
    : null;

  return (
    <div className="grid-2">
      {/* Left: Gate Terminal + Camera Preview + Manual Fallback */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div className="card card-elevated">
          <div className="card-header">
            <span className="card-title">Gate Terminal & Camera Scanner</span>
            <StatusPill
              label={statusPillMeta.label}
              tone={statusPillMeta.tone}
              pulse={statusPillMeta.pulse}
            />
          </div>

          <div className="grid-2" style={{ gap: 12, marginBottom: 12 }}>
            <div>
              <label htmlFor="gate-train" className="field-label">
                Selected Train (Gate Enforcement)
              </label>
              <select
                id="gate-train"
                className="select"
                value={expectedScheduleId}
                onChange={(e) => setExpectedScheduleId(e.target.value)}
              >
                <option value="">Any Corridor Train</option>
                {trains.map((t) => (
                  <option key={t.scheduleId} value={t.scheduleId}>
                    #{t.trainNumber} {t.trainName} ({t.originCode}→{t.destinationCode})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="gate-id" className="field-label">
                Gate / Station Context
              </label>
              <input
                id="gate-id"
                className="input"
                placeholder={selectedTrain?.boardingGate ? `Default: ${selectedTrain.boardingGate}` : 'e.g. G-BKC-1'}
                value={gateId}
                onChange={(e) => setGateId(e.target.value)}
              />
            </div>
          </div>

          {/* Selected Train Boarding Status Context */}
          {selectedTrain ? (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border-subtle)',
                marginBottom: 14,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Train size={16} color="var(--accent)" />
                <div style={{ fontSize: 12.5 }}>
                  <div style={{ fontWeight: 700 }}>
                    #{selectedTrain.trainNumber} {selectedTrain.trainName} • {selectedTrain.originCode} →{' '}
                    {selectedTrain.destinationCode}
                  </div>
                  <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                    Dep {selectedTrain.departureTime} • Platform {selectedTrain.simulation.activePlatform} • Gate{' '}
                    {gateId.trim() || selectedTrain.boardingGate || `G-${selectedTrain.simulation.activePlatform}`}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <StatusPill
                  label={`BOARDING: ${selectedTrain.simulation.boardingStatus.replace('_', ' ')}`}
                  tone={
                    selectedTrain.simulation.boardingStatus === 'OPEN'
                      ? 'ontime'
                      : selectedTrain.simulation.boardingStatus === 'COMPLETED'
                      ? 'completed'
                      : 'delayed'
                  }
                  pulse={selectedTrain.simulation.boardingStatus === 'OPEN'}
                />
                {selectedTrain.simulation.boardingStatus === 'NOT_STARTED' ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={openBoardingMut.isPending}
                    onClick={() => openBoardingMut.mutate(selectedTrain.scheduleId)}
                  >
                    <Zap size={13} /> Open Boarding
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div
              style={{
                fontSize: 12,
                color: 'var(--text-secondary)',
                marginBottom: 12,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'var(--bg-secondary)',
              }}
            >
              Tip: Select a train above to enforce wrong-train rejection and verify gate boarding status before scanning.
            </div>
          )}

          {/* Camera Selection Row */}
          {cameras.length > 0 ? (
            <div style={{ marginBottom: 12 }}>
              <label htmlFor="camera-select" className="field-label">
                Camera Device ({cameras.length} detected)
              </label>
              <select
                id="camera-select"
                className="select"
                value={selectedDeviceId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedDeviceId(nextId);
                  if (cameraActive) {
                    void startCamera(nextId);
                  }
                }}
              >
                {cameras.map((cam) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {/* Camera Viewport — <video> stays mounted so srcObject binds reliably */}
          <div
            style={{
              height: 300,
              borderRadius: 12,
              background: '#0f172a',
              border: '1px solid var(--border-strong)',
              position: 'relative',
              overflow: 'hidden',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: cameraActive ? 'block' : 'none',
              }}
            />

            {cameraActive ? (
              <>
                <div
                  style={{
                    position: 'absolute',
                    width: 210,
                    height: 210,
                    border: `2px solid ${cameraStatus === 'holding' ? '#50F5BB' : '#00CFE8'}`,
                    borderRadius: 16,
                    boxShadow: '0 0 0 9999px rgba(16,16,53,0.45)',
                    pointerEvents: 'none',
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    bottom: 10,
                    left: 12,
                    right: 12,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 11.5,
                    color: '#ffffff',
                    background: 'rgba(16,16,53,0.82)',
                    padding: '6px 10px',
                    borderRadius: 8,
                    pointerEvents: 'none',
                  }}
                >
                  <span>
                    {cameraStatus === 'holding'
                      ? 'QR detected — remove ticket or tap "Scan Next"'
                      : 'Align passenger phone QR inside the frame'}
                  </span>
                  <span className="mono" style={{ color: '#50F5BB' }}>
                    {[streamResolution, decoderEngine].filter(Boolean).join(' • ') || 'Active'}
                  </span>
                </div>
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: 22 }}>
                <CameraOff
                  size={34}
                  color={cameraStatus === 'error' ? '#fca5a5' : '#94a3b8'}
                  style={{ marginBottom: 8 }}
                />
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#ffffff' }}>
                  {cameraStatus === 'error' ? 'Camera Access Error' : 'Camera Preview Offline'}
                </div>
                <div
                  style={{
                    fontSize: 12,
                    color: cameraError ? '#fca5a5' : '#cbd5e1',
                    marginTop: 6,
                    maxWidth: 380,
                  }}
                >
                  {cameraError || 'Click "Enable Camera Scanner" and hold the phone QR ticket inside the frame.'}
                </div>
              </div>
            )}
            <canvas ref={canvasRef} style={{ display: 'none' }} />
          </div>

          <div style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
            {cameraActive ? (
              <>
                <button type="button" className="btn btn-danger" onClick={stopCamera}>
                  <CameraOff size={15} /> Stop Camera
                </button>
                {cameraStatus === 'holding' ? (
                  <button type="button" className="btn btn-secondary" onClick={handleClearHold}>
                    <RefreshCw size={15} /> Scan Next Ticket
                  </button>
                ) : null}
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void startCamera()}
              >
                <Camera size={15} /> Enable Camera Scanner
              </button>
            )}
          </div>
        </div>

        {/* Manual QR / Booking Ref Fallback */}
        <div className="card">
          <div className="card-header">
            <span className="card-title">Manual Validation Fallback (QR Payload / Booking Ref)</span>
          </div>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
            Fallback when a camera is unavailable: paste a signed <span className="mono">MAHSR1....</span> payload or enter a booking reference.
          </p>
          <form onSubmit={handleManualSubmit} style={{ display: 'flex', gap: 10 }}>
            <input
              className="input mono"
              placeholder="MAHSR1.... or Booking Ref (e.g. MH8X2K9P)"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-secondary"
              disabled={scanMutation.isPending || !manualInput.trim()}
              style={{ whiteSpace: 'nowrap' }}
            >
              <QrCode size={15} /> {scanMutation.isPending ? 'Validating…' : 'Validate & Board'}
            </button>
          </form>
        </div>
      </div>

      {/* Right: Validation Outcome & Recent Scan History */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div
          className="card card-elevated"
          style={{
            borderColor: lastResult
              ? outcomeMeta?.tone === 'ontime'
                ? 'var(--status-ontime)'
                : outcomeMeta?.tone === 'delayed'
                ? 'var(--status-delayed)'
                : 'var(--status-cancelled)'
              : 'var(--border-subtle)',
          }}
        >
          <div className="card-header">
            <span className="card-title">Gate Validation Result</span>
            {lastResult && outcomeMeta ? (
              <StatusPill label={lastResult.code.replace(/_/g, ' ')} tone={outcomeMeta.tone} />
            ) : null}
          </div>

          {!lastResult ? (
            <div style={{ padding: '26px 0', textAlign: 'center', color: 'var(--text-secondary)' }}>
              <ShieldAlert size={30} color="var(--text-muted)" style={{ marginBottom: 8 }} />
              <div>Ready to validate signed QR tickets against the MAHSR backend registry.</div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {lastResult.valid ? (
                  <CheckCircle2 size={28} color="var(--status-ontime)" />
                ) : outcomeMeta?.tone === 'delayed' ? (
                  <AlertTriangle size={28} color="var(--status-delayed)" />
                ) : lastResult.code === 'TAMPERED_TICKET' ? (
                  <ShieldX size={28} color="var(--status-cancelled)" />
                ) : (
                  <XCircle size={28} color="var(--status-cancelled)" />
                )}
                <div>
                  <div style={{ fontSize: 16, fontWeight: 800 }}>
                    {outcomeMeta?.title}
                  </div>
                  <div style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>
                    {lastResult.message}
                  </div>
                </div>
              </div>

              {!lastResult.valid &&
              lastResult.code === 'NOT_ELIGIBLE_FOR_BOARDING' &&
              selectedTrain &&
              selectedTrain.simulation.boardingStatus === 'NOT_STARTED' ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ alignSelf: 'flex-start' }}
                  disabled={openBoardingMut.isPending}
                  onClick={() => openBoardingMut.mutate(selectedTrain.scheduleId)}
                >
                  <Zap size={14} /> Open Boarding for Train #{selectedTrain.trainNumber}
                </button>
              ) : null}

              {lastResult.ticket ? (
                <div
                  className="sub-surface"
                  style={{
                    fontSize: 13,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div>
                    <strong>Booking Ref:</strong>{' '}
                    <span className="mono">{lastResult.ticket.bookingRef}</span> •{' '}
                    <strong>Train #{lastResult.ticket.trainNumber}</strong> ({lastResult.ticket.trainName})
                  </div>
                  <div>
                    <strong>Route:</strong> {lastResult.ticket.originCode} →{' '}
                    {lastResult.ticket.destinationCode} •{' '}
                    <strong>PF {lastResult.ticket.assignedPlatform}</strong> (Gate{' '}
                    {lastResult.ticket.boardingGate})
                  </div>
                  <div>
                    <strong>Journey State:</strong>{' '}
                    <span className="mono" style={{ color: 'var(--status-ontime)', fontWeight: 700 }}>
                      {lastResult.ticket.journeyState}
                    </span>{' '}
                    (Passenger Journey Mode activated)
                  </div>
                  <div>
                    <strong>Passengers Boarded:</strong>{' '}
                    {lastResult.ticket.passengers
                      .map((p) => `${p.full_name} (${p.coach_code}-${p.seat_number})`)
                      .join(', ')}
                  </div>
                </div>
              ) : lastResult.bookingRef || lastResult.trainNumber ? (
                <div
                  className="sub-surface"
                  style={{
                    fontSize: 12.5,
                    color: 'var(--text-secondary)',
                  }}
                >
                  {lastResult.bookingRef ? `Booking Ref: ${lastResult.bookingRef}` : null}
                  {lastResult.bookingRef && lastResult.trainNumber ? ' • ' : null}
                  {lastResult.trainNumber ? `Train #${lastResult.trainNumber}` : null}
                  {lastResult.journeyState ? ` • State: ${lastResult.journeyState}` : null}
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <span className="card-title">Recent Gate Scans ({history.length})</span>
          </div>
          {history.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              No scans recorded in this operator session yet.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {history.map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border-subtle)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <div>
                    <div className="mono" style={{ fontSize: 12.5, fontWeight: 700 }}>
                      {item.input}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{item.message}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <StatusPill
                      label={item.code.replace(/_/g, ' ')}
                      tone={item.valid ? 'ontime' : OUTCOME_META[item.code]?.tone || 'cancelled'}
                    />
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>
                      {item.timestamp}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
