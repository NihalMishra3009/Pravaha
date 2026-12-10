import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { BrandLogo } from './components/BrandLogo';
import { ShellLayout } from './components/ShellLayout';
import { OperationsProvider, useOperations } from './context/OperationsContext';

function lazyPage<K extends string>(
  loader: () => Promise<Record<K, React.ComponentType<Record<string, never>>>>,
  exportName: K
): React.LazyExoticComponent<React.ComponentType<Record<string, never>>> {
  return React.lazy(async () => {
    const mod = await loader();
    return { default: mod[exportName] };
  });
}

const AnnouncementsPage = lazyPage(() => import('./pages/AnnouncementsPage'), 'AnnouncementsPage');
const BookingsPage = lazyPage(() => import('./pages/BookingsPage'), 'BookingsPage');
const EventsAuditPage = lazyPage(() => import('./pages/EventsAuditPage'), 'EventsAuditPage');
const LandingPage = lazyPage(() => import('./pages/LandingPage'), 'LandingPage');
const LiveOperationsMonitorPage = lazyPage(() => import('./pages/LiveOperationsMonitorPage'), 'LiveOperationsMonitorPage');
const LiveTrackingPage = lazyPage(() => import('./pages/LiveTrackingPage'), 'LiveTrackingPage');
const LoginPage = lazyPage(() => import('./pages/LoginPage'), 'LoginPage');
const NotFoundPage = lazyPage(() => import('./pages/NotFoundPage'), 'NotFoundPage');
const OperationsReportsPage = lazyPage(() => import('./pages/OperationsReportsPage'), 'OperationsReportsPage');
const OverviewPage = lazyPage(() => import('./pages/OverviewPage'), 'OverviewPage');
const PlatformsPage = lazyPage(() => import('./pages/PlatformsPage'), 'PlatformsPage');
const PublicTrackPage = lazyPage(() => import('./pages/PublicTrackPage'), 'PublicTrackPage');
const QrScannerPage = lazyPage(() => import('./pages/QrScannerPage'), 'QrScannerPage');
const SettingsPage = lazyPage(() => import('./pages/SettingsPage'), 'SettingsPage');
const SimulatorPage = lazyPage(() => import('./pages/SimulatorPage'), 'SimulatorPage');
const TrainDetailPage = lazyPage(() => import('./pages/TrainDetailPage'), 'TrainDetailPage');
const TrainsPage = lazyPage(() => import('./pages/TrainsPage'), 'TrainsPage');

const RouteLoader: React.FC = () => (
  <div className="ops-hydrate-shell" style={{ minHeight: '60vh' }}>
    <div className="ops-hydrate-card">
      <BrandLogo size={42} showWordmark={false} />
      <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Loading module…</div>
    </div>
  </div>
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 3000,
      refetchOnWindowFocus: false,
    },
  },
});

const AppRoutes: React.FC = () => {
  const { isHydrating, token, user, accessDenied } = useOperations();

  if (isHydrating) {
    return (
      <div className="ops-hydrate-shell">
        <div className="ops-hydrate-card">
          <BrandLogo size={54} showWordmark={false} />
          <div className="pravaha-wordmark" style={{ fontSize: 18 }}>
            PRAVAHA
          </div>
          <div style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
            Connecting to PRAVAHA Operations Control…
          </div>
        </div>
      </div>
    );
  }

  if (accessDenied && user) {
    return <LoginPage />;
  }

  if (!token || !user) {
    return (
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route element={<ShellLayout />}>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/trains" element={<TrainsPage />} />
        <Route path="/trains/:scheduleId" element={<TrainDetailPage />} />
        <Route path="/tracking" element={<LiveTrackingPage />} />
        <Route path="/platforms" element={<PlatformsPage />} />
        <Route path="/bookings" element={<BookingsPage />} />
        <Route path="/scanner" element={<QrScannerPage />} />
        <Route path="/announcements" element={<AnnouncementsPage />} />
        <Route path="/monitor" element={<LiveOperationsMonitorPage />} />
        <Route path="/reports" element={<OperationsReportsPage />} />
        <Route path="/simulator" element={<SimulatorPage />} />
        <Route path="/events" element={<EventsAuditPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
};

export const App: React.FC = () => {
  return (
    <QueryClientProvider client={queryClient}>
      <OperationsProvider>
        <BrowserRouter>
          <Suspense fallback={<RouteLoader />}>
            <Routes>
              <Route path="/track/:token" element={<PublicTrackPage />} />
              <Route path="*" element={<AppRoutes />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </OperationsProvider>
    </QueryClientProvider>
  );
};

export default App;
