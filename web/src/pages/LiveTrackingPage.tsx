import { CORRIDOR_CONSTANTS } from '@pravaha/contracts';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Radio } from 'lucide-react';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CorridorGeoMap } from '../components/CorridorGeoMap';
import { StatusPill, toneFromSim } from '../components/StatusPill';
import { useOperations } from '../context/OperationsContext';
import { opsApi } from '../services/apiClient';

export const LiveTrackingPage: React.FC = () => {
  const navigate = useNavigate();
  const { stations, lastUpdateAt, isStale, isWsConnected } = useOperations();
  const [selectedScheduleId, setSelectedScheduleId] = useState<number | null>(null);

  const { data, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ['ops', 'trains'],
    queryFn: () => opsApi.getTrains(),
    refetchInterval: isWsConnected ? 15000 : 4000,
  });

  const trains = data?.trains ?? [];
  const clock = data?.clock ?? null;
  const selectedTrain =
    trains.find((t) => t.scheduleId === selectedScheduleId) ?? trains[0] ?? null;

  const formatIstTime = (min?: number) => {
    if (typeof min !== 'number' || !Number.isFinite(min)) return '--:-- IST';
    const c = Math.max(0, Math.min(1439, Math.floor(min)));
    return `${String(Math.floor(c / 60)).padStart(2, '0')}:${String(c % 60).padStart(2, '0')} IST`;
  };

  return (
    <>
      {/* Schematic Disclaimer + Sync Timestamp */}
      <div
        className="card"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          borderColor: isStale ? 'var(--status-delayed-border)' : 'var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Radio size={18} color={isStale ? 'var(--status-delayed)' : 'var(--accent)'} />
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>
              Simulated Geographical HSR Corridor Map (Station-Sequence Alignment)
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              All train positions, speeds, and ETAs are driven strictly by the central backend simulator.
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {isStale ? (
            <StatusPill label="Stale Connection" tone="delayed" />
          ) : (
            <StatusPill label="Synced with Backend" tone="ontime" pulse />
          )}
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Updated: {new Date(lastUpdateAt || dataUpdatedAt || Date.now()).toLocaleTimeString()}
          </span>
        </div>
      </div>

      {/* 12-Station Interactive Corridor Schematic */}
      <div className="card card-elevated">
        <div className="card-header">
          <span className="card-title">
            Mumbai (BKC) ↔ Sabarmati Corridor ({stations.length} Official Stations • {CORRIDOR_CONSTANTS.totalDistanceKm} km)
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Top Track: Northbound (MUM → SBR) • Bottom Track: Southbound (SBR → MUM)
          </span>
        </div>

        {isLoading ? (
          <div className="skeleton" style={{ height: 500 }} />
        ) : error ? (
          <p style={{ color: 'var(--status-cancelled)' }}>{(error as Error).message}</p>
        ) : (
          <CorridorGeoMap
            stations={stations}
            trains={trains}
            selectedScheduleId={selectedTrain?.scheduleId ?? null}
            onSelectSchedule={setSelectedScheduleId}
          />
        )}
      </div>

      {/* Selected Train Telemetry & Fleet Cards */}
      {selectedTrain ? (
        <div className="card">
          <div className="card-header">
            <div>
              <span className="card-title">
                Selected Train Telemetry: #{selectedTrain.trainNumber} • {selectedTrain.trainName}
              </span>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                {selectedTrain.originName} → {selectedTrain.destinationName} ({selectedTrain.direction})
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <StatusPill
                label={selectedTrain.simulation.phase.replace('_', ' ')}
                tone={toneFromSim(
                  selectedTrain.simulation.phase,
                  selectedTrain.simulation.delayMinutes,
                  selectedTrain.simulation.boardingStatus
                )}
                pulse={selectedTrain.simulation.isRunning}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => navigate(`/trains/${selectedTrain.scheduleId}`)}
              >
                Inspect Train <ArrowRight size={14} />
              </button>
            </div>
          </div>

          <div className="kpi-grid">
            <div className="kpi-card">
              <span className="kpi-label">Progress</span>
              <span className="kpi-value mono">{Math.round(selectedTrain.simulation.progressRatio * 100)}%</span>
              <span className="kpi-meta">{selectedTrain.simulation.currentKm.toFixed(1)} km covered</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Live Speed</span>
              <span className="kpi-value mono" style={{ color: 'var(--accent)' }}>
                {selectedTrain.simulation.currentSpeedKmh} km/h
              </span>
              <span className="kpi-meta">{selectedTrain.simulation.speedMultiplier}× Demo Clock</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Current / Next Station</span>
              <span className="kpi-value mono" style={{ fontSize: 20 }}>
                {selectedTrain.simulation.currentStationCode || selectedTrain.originCode} →{' '}
                {selectedTrain.simulation.nextStationCode || selectedTrain.destinationCode}
              </span>
              <span className="kpi-meta">
                Next ETA: {Math.round(selectedTrain.simulation.etaNextStationMin)} min
              </span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Destination ETA & Delay</span>
              <span
                className="kpi-value mono"
                style={{
                  fontSize: 22,
                  color:
                    selectedTrain.simulation.delayMinutes > 0
                      ? 'var(--status-delayed)'
                      : 'var(--status-ontime)',
                }}
              >
                {Math.round(selectedTrain.simulation.etaDestinationMin)} min
              </span>
              <span className="kpi-meta">
                {selectedTrain.simulation.delayMinutes > 0 ? (
                  <span style={{ color: 'var(--status-delayed)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <AlertTriangle size={12} /> +{selectedTrain.simulation.delayMinutes}m delay
                  </span>
                ) : (
                  'Operating on schedule'
                )}
              </span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Simulation Clock</span>
              <span
                className="kpi-value mono"
                style={{
                  fontSize: 20,
                  color:
                    (selectedTrain.simulation.clockIsRunning ?? clock?.isRunning)
                      ? 'var(--status-ontime)'
                      : 'var(--text-primary)',
                }}
              >
                {(selectedTrain.simulation.clockIsRunning ?? clock?.isRunning) ? 'RUNNING' : 'PAUSED'}
              </span>
              <span className="kpi-meta">
                {formatIstTime(clock?.simMinutesSinceMidnight)} •{' '}
                {clock?.activeRunDate ?? selectedTrain.runDate ?? 'LIVE'}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
};
