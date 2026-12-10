# PRAVAHA (`MAHSR Connect`)

**Integrated Passenger Companion, Railway Operations Control Centre & Real-Time 3D Digital Twin for the Mumbai–Ahmedabad High-Speed Rail (MAHSR) Corridor**

> **Illustrative Prototype Notice:** PRAVAHA models India's 12-station, 508.2 km Mumbai (BKC) ↔ Sabarmati high-speed corridor (`MUM`, `THN`, `VIR`, `BSR`, `VAP`, `BLM`, `SRT`, `BRC`, `VDD`, `AND`, `ADI`, `SBR`) using verified station coordinates (`STATION_SEQUENCE_APPROXIMATE`). Train schedules, fares, simulated payments, and kinematics are driven by a PostgreSQL-backed Virtual Railway Engine abstracted behind `IRailwayDataProvider`, so live telemetry feeds can be plugged in without rewriting passenger or operations workflows.

---

## Table of Contents
1. [Problem Statement & Design Goals](#1-problem-statement--design-goals)
2. [System Architecture](#2-system-architecture)
3. [Technology Architecture by Layer](#3-technology-architecture-by-layer)
4. [Real-Time Synchronization & Data Flows](#4-real-time-synchronization--data-flows)
5. [API Surface & Database Architecture](#5-api-surface--database-architecture)
6. [Repository Structure](#6-repository-structure)
7. [Deployment & Release Architecture](#7-deployment--release-architecture)
8. [Local Setup, Testing & Build Commands](#8-local-setup-testing--build-commands)
9. [Security Controls & Known Limitations](#9-security-controls--known-limitations)

---

## 1. Problem Statement & Design Goals

High-speed rail platforms require tight synchronization between passenger mobile apps, concourse gate scanners, and operations control centres. Disconnected systems lead to telemetry drift between control room displays and passenger phones, double-booked seat legs on multi-stop corridors, forged QR boarding passes, missed alerts when mobile apps are closed, and poor station wayfinding.

PRAVAHA solves these with one shared contract & event architecture:
- **Single Source of Truth:** Backend PostgreSQL state + centralized simulation clock (`LIVE` / `SANDBOX`) authoritatively drive both Web Operations (`web/`) and Android Passenger (`mobile/`).
- **Zero-Drift Shared Contracts:** `@pravaha/contracts` compiles to dual CJS/ESM targets consumed by backend, web, and mobile, sharing Zod schemas, domain enums, pricing calculators, and geospatial interpolation math.
- **Transactional Reliability:** Domain state mutations and outbox events commit atomically inside the same PostgreSQL transaction (`enqueueOutboxEvent`), followed by `LISTEN/NOTIFY` + Socket.IO dispatch and `afterSeq` catch-up replay.
- **Synchronized 3D Digital Twin:** WebGL (`MapLibre GL JS` + `Three.js`) and Native (`MapLibre Native`) render the corridor using shared geospatial progression formulas and monotonic `clockVersion` / `eventSeq` event guards.

---

## 2. System Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Applications"]
      MOB["Mobile Passenger App (Android APK)\nReact Native 0.88 + Expo 58\nMapLibre Native 3D + Notifee + FCM"]
      WEB["Operations Control Web Portal\nReact 19 + Vite 6 + Three.js\nMapLibre GL JS + Multi-Engine QR Scanner"]
    end

    CONTRACTS["packages/contracts (@pravaha/contracts)\nDual CJS/ESM: Zod Schemas, DTOs, Enums, Pricing, 3D Geo Math"]

    subgraph CloudExt["External Identity, Push & Tiles"]
      AUTH["Clerk SSO / Email OTP\nGoogle Sign-In / Firebase Auth"]
      FCM["Firebase Cloud Messaging (FCM)\n& Resend / Brevo / SMTP Email"]
      TILES["OpenFreeMap Vector + AWS Terrarium DEM\n(with offline dark fallback styles)"]
    end

    subgraph Backend["Backend Modular Monolith (Node.js + Express + Socket.IO :4000)"]
      EDGE["API Edge & Security\nHelmet, Compression, Rate Limiters, Zod Validation, Swagger/Docs"]
      WS["Authenticated Socket.IO Gateway\nJWT Handshake, perMessageDeflate, Room Isolation"]
      MODS["11 Domain Modules\nIAM | Catalog | Reservation | Ops | Virtual Engine\nLifecycle | Orchestration | Recovery | Navigation | Comm | Share"]
      WORKERS["Background Services\nOutbox Dispatcher | Scheduled Notifications (FCM) | Railway Provider"]
    end

    DB[("PostgreSQL (12 Migrations)\nRow Locks (FOR UPDATE) + Transactional Outbox\nLISTEN/NOTIFY (domain_outbox_channel)")]

    CONTRACTS -.-> MOB
    CONTRACTS -.-> WEB
    CONTRACTS -.-> EDGE

    MOB <-->|"HTTPS REST + Authenticated Socket.IO"| EDGE
    MOB <--> WS
    WEB <-->|"HTTPS REST + Authenticated Socket.IO"| EDGE
    WEB <--> WS

    MOB --- AUTH
    MOB --- TILES
    WEB --- TILES
    EDGE --- AUTH
    WORKERS -->|"Push & OTP Delivery"| FCM

    EDGE --> MODS
    MODS --> DB
    MODS -->|"Atomic Tx + Outbox"| WORKERS
    WORKERS -->|"Post-COMMIT Fanout + Replay"| WS
```

---

## 3. Technology Architecture by Layer

### 3.1 Shared Workspace Contracts (`packages/contracts`)
Built via [`packages/contracts/scripts/build.mjs`](packages/contracts/scripts/build.mjs) into both CommonJS (`dist/cjs`) and ES Modules (`dist/esm`) with TypeScript declarations:
- **Runtime Validation (`schemas.ts`):** Zod schemas shared across Express request validation and frontend payloads (auth, booking creation, seat locks, gate scan, platform assignment, announcements, simulation clock controls, station navigation).
- **Domain Model (`dtos.ts`, `enums.ts`):** Unified booking/journey lifecycle enums, train run snapshots, simulation clock DTOs, standardized API error envelopes.
- **Corridor & Geospatial Engine (`corridor.ts`, `geospatial.ts`, `pricing.ts`):**
  - 12 verified MAHSR station coordinates (`MUM` through `SBR`), inter-station distances (`508.2 km` total), and elevation/viaduct/tunnel corridor builders.
  - Shared route interpolation (`evaluateRoutePositionAtGeoPoint`) so Web and Mobile keep train heading, distance, and station progress locked together.
  - Shared fare & tax engine (`₹45` convenience fee + `5%` GST).

### 3.2 Backend Modular Monolith (`backend/`)
- **Runtime & HTTP Stack:** Node.js (`20+` / `22+`), TypeScript `5.8`, Express `4.21`, `helmet`, `compression` (`>=1024B`), `cors`, custom IP rate limiters (`apiRateLimiter`, `authRateLimiter`), and `zod` input parsing.
- **Controlled Startup Lifecycle ([`backend/src/server.ts`](backend/src/server.ts)):**
  1. `assertSecureProductionConfig()` — refuses production startup (`NODE_ENV=production`) with weak/default `JWT_SECRET` or `QR_SIGNING_SECRET` (`< 32` chars).
  2. `verifyDatabaseConnection()` — verifies PostgreSQL reachability before accepting traffic.
  3. `runMigrations()` — executes ordered SQL migrations `001`–`012`.
  4. `seedDatabase()` — idempotently seeds corridor stations, trains, schedules, concourse navigation graphs, and demo users.
  5. Starts HTTP server (`0.0.0.0:$PORT`, `30s` request timeout / `65s` keep-alive), Socket.IO server, PostgreSQL outbox dispatcher, scheduled notification worker, and `IRailwayDataProvider` ingestion.
- **PostgreSQL Pool & Auto-SSL ([`backend/src/db/pool.ts`](backend/src/db/pool.ts)):** `pg` connection pool with automatic TLS detection (`resolvePgSslConfig`) supporting Railway public TCP proxies (`.rlwy.net`), Neon, Supabase, and plaintext internal links (`.railway.internal`, `localhost`) without manual code edits.
- **11 Backend Domain Modules (`backend/src/modules/`):**
  | Module | Responsibility |
  |---|---|
  | `identity-access` | Register/login (`bcryptjs`), Guest HS256 JWTs, Email OTP (`resend`/`brevo`/`smtp`), Phone OTP (`Twilio`/`MSG91`), Clerk & Firebase/Google Sign-In identity bridging |
  | `corridor-catalog` | Station catalog, corridor GeoJSON, train schedules, and parallelized segment-level seat availability queries |
  | `reservation-ticketing` | Row-locked 5-minute segment locks (`seat_lock_segments`), idempotent bookings (`FOR UPDATE`), `MAHSR1.*` HMAC-SHA256 QR payload generation/verification, cancellations |
  | `railway-operations` | Role-gated (`OPERATIONS_ADMIN`) dispatch, gate QR validation, platform assignments, targeted announcements, operational KPIs, audit logs |
  | `virtual-railway-engine` | Centralized `simulation_clock` (`LIVE` & `SANDBOX`), date-isolated `train_runs`, kinematics tick progression, speed/pause/reset controls |
  | `journey-lifecycle` | Passenger journey state machine (`BOOKED` → `BOARDING` → `ONBOARD` → `ARRIVED` / `MISSED`) synced with train runs |
  | `journey-orchestration` | Proactive travel readiness cards, departure countdown context, station transition prompts |
  | `journey-recovery` | Automated disruption detection & alternate train rebooking offers |
  | `station-navigation` | Concourse & step-free/wheelchair shortest-path routing (`station_navigation_edges`) and BKC terminal waypoint graph |
  | `communication` | Notification inbox persistence, FCM token lifecycle, and background `scheduledNotificationsService` (pre-departure reminders & event pushes) |
  | `journey-sharing` | Expiring SHA-256 token links exposing PII-stripped live train progress via `/api/share/:token` |

### 3.3 Real-Time Eventing & Reliability Architecture (`backend/src/realtime/`)
- **Transactional Outbox (`outbox.ts`):** Every critical mutation writes a record to `domain_outbox_events` in the same DB transaction (`enqueueOutboxEvent`). Events are never emitted on uncommitted writes.
- **Low-Latency Dispatch + Recovery:** PostgreSQL `LISTEN/NOTIFY` (`domain_outbox_channel`) triggers near-instant emission alongside `FOR UPDATE SKIP LOCKED` polling and bounded exponential backoff retries (`1s`, `2s`, ... capped at `60s`).
- **Authenticated Socket.IO Gateway ([`backend/src/realtime/socketServer.ts`](backend/src/realtime/socketServer.ts)):**
  - Dual JWT verification in handshake (Clerk session JWT or PRAVAHA HS256 JWT); `perMessageDeflate` compression (`>=1024B`).
  - Server-enforced room isolation derived strictly from verified token claims (`user:{userId}`, `operations` for `OPERATIONS_ADMIN`, `clock:LIVE`, `clock:SANDBOX`, plus dynamic `schedule:{id}` / `run:{id}` rooms).
  - Monotonic `nextRealtimeSeq()` timestamps (`eventSeq`) + REST catch-up endpoint (`/api/realtime/events?afterSeq=...`) so reconnecting clients recover missed events cleanly.

### 3.4 Web Operations Control Centre (`web/`)
- **Core Stack:** React 19, TypeScript `5.7`, Vite `6.1`, React Router `7.2`, TanStack React Query `5.66`, Recharts `2.15`, `lucide-react`, Socket.IO Client `4.8`.
- **Code Splitting & Bundle Optimization ([`web/vite.config.ts`](web/vite.config.ts) & [`web/src/App.tsx`](web/src/App.tsx)):**
  - All 17 route pages use `React.lazy` + `Suspense`.
  - Rollup `manualChunks` isolates heavy libraries into cacheable chunks (`vendor-three`, `vendor-maplibre`, `vendor-charts`, `vendor-qr`, `vendor-react`, `vendor-app`).
  - Vercel SPA routing rewrite configured in [`web/vercel.json`](web/vercel.json).
- **WebGL 3D Digital Twin (`CorridorGeoMap.tsx`, `DigitalTwinThreeLayer.ts`):**
  - MapLibre GL JS dark vector basemap with extruded 3D urban building footprints and optional Terrarium 3D terrain elevation.
  - Custom Three.js `CustomLayerInterface` synchronized to MapLibre's Mercator projection matrix (`DigitalTwinThreeLayer.ts`), rendering mitered double-track steel rails, sleepers, viaduct piers, tunnel portals, and curve-aligned holographic bullet trains.
- **High-Speed Gate QR Scanner ([`web/src/pages/QrScannerPage.tsx`](web/src/pages/QrScannerPage.tsx)):**
  - 3-tier decoding pipeline: hardware/browser `BarcodeDetector` fast path (`90ms` scan cadence), 1:1 native-resolution center-reticle crop fed to `jsQR` every tick (avoiding full-frame downscale blur on dense `MAHSR1` tickets), and periodic `800px` full-frame `@zxing/browser` fallback, plus manual payload paste.

### 3.5 Mobile Passenger App (`mobile/`)
- **Core Stack:** React Native `0.88.1` (New Architecture enabled, Hermes engine), Expo SDK `~58.1.1`, React Navigation `7`, `react-native-reanimated` `4.7`, `react-native-svg`, `i18next` (`EN`, `हिन्दी`, `ગુજરાતી`, `मराठी`).
- **Authentication & Security:**
  - Multi-provider sign-in (`@clerk/expo`, `@react-native-google-signin/google-signin`, `@react-native-firebase/auth`, plus Guest JWT).
  - Encrypted session persistence via `expo-secure-store`.
  - Strict environment guard in [`mobile/src/config/api.ts`](mobile/src/config/api.ts): throws immediately if a release build points at `localhost`, `127.0.0.1`, or `10.0.2.2`; `usesCleartextTraffic: false` enforced in `mobile/app.json` (`com.mahsrconnect.passenger`, `versionName: "1.0.2"`, `versionCode: 4`).
- **Native 3D Map & Indoor Station Navigation:**
  - `@maplibre/maplibre-react-native` (`LiveJourneyGeoMap.tsx`) rendering the 3D dark corridor, station pins, and backend-driven train position with 6 camera modes.
  - Synchronized BKC Terminal Wayfinding (`BkcTerminalMasterMap.tsx` + `pravaha-bkc-terminal-master-plan.png` + `offlineStationRouter.ts`) featuring an 8-step interactive checkpoint sequence (Entrance → Security → QR → Lounge → Gate → Platform → Coach → Seat) and step-free/wheelchair pathfinding.
- **Native Android Notifications & Offline Wallet:**
  - `@react-native-firebase/messaging` + `@notifee/react-native` for system tray notifications with dedicated Android notification channels when backgrounded or closed, synced to authenticated device tokens in PostgreSQL.
  - User-isolated offline storage (`offlineStore.ts` over `AsyncStorage`) caching active QR tickets (`QrCodeMatrix.tsx`), station maps, and queueing safe mutations while offline.

---

## 4. Real-Time Synchronization & Data Flows

### Segment-Locked Booking, HMAC QR Verification & Live 3D Tracking

```mermaid
sequenceDiagram
    actor Passenger as Passenger App (Android)
    participant API as Express API (:4000)
    participant DB as PostgreSQL + Outbox
    participant WS as Socket.IO + FCM
    actor Operator as Web Gate Scanner

    Passenger->>API: POST /api/bookings/lock-seats (origin..dest, 5m TTL)
    API->>DB: Insert seat_lock_segments (overlap constraint)
    Passenger->>API: POST /api/bookings (idempotencyKey)
    API->>DB: Verify lock -> Issue MAHSR1 HMAC-SHA256 QR -> Enqueue Outbox -> COMMIT
    DB-->>WS: NOTIFY domain_outbox_channel (BOOKING_CONFIRMED)
    WS-->>Passenger: Native Android Push (FCM) + Socket Update -> Active Journey UI

    Operator->>API: POST /api/operations/gate/scan (qrPayload)
    API->>API: Constant-time HMAC-SHA256 verification + run check
    API->>DB: Transition BOOKED/BOARDING -> ONBOARD -> Enqueue PASSENGER_BOARDED
    WS-->>Passenger: Socket user:{id} -> Auto-enter Live Journey Mode

    loop Every SIMULATOR_TICK_MS while clock running
      API-->>WS: TRAIN_POSITION_UPDATED (runId, lat, lng, headingDeg, speedKmh, clockVersion, eventSeq)
      WS-->>Operator: Move 3D Three.js Bullet Train on MapLibre GL JS
      WS-->>Passenger: Move Bullet Train on MapLibre Native (identical corridor math)
    end
```

---

## 5. API Surface & Database Architecture

### Backend Endpoint Groups (`/api/docs` for live interactive specification)
| Prefix | Purpose |
|---|---|
| `GET /health` | PostgreSQL `SELECT 1` liveness/readiness check |
| `/api/auth/*` | Register, Login, Guest JWT, Email/Phone OTP, Clerk/Firebase/Google SSO bridges, `/me`, `/preferences` |
| `/api/stations/*`, `/api/trains/*` | Corridor stations, GeoJSON geometry, step-free concourse routing, segment-aware train search & seat map |
| `/api/bookings/*`, `/api/tickets/*` | Seat segment locking, idempotent ticket creation, HMAC verification, cancellation, passenger ticket wallet |
| `/api/notifications/*` | Inbox listing, read receipts, FCM device token registration & logout cleanup |
| `/api/orchestration*`, `/api/recovery*`, `/api/share*` | Proactive travel readiness, disruption rebooking, public PII-free `/api/share/:token` tracking |
| `/api/operations/*`, `/api/simulator/*` | Admin dispatch, QR gate scan, platform allocation, announcements, reports, audit logs, centralized clock controls |
| `/api/realtime/events` | Ordered Socket.IO event catch-up replay (`afterSeq`) |

### Database Schema Evolution (`backend/src/db/migrations/001`–`012`)
- `001_initial_schema.sql`: Core users, corridor stations, schedules, bookings, overlapping segment uniqueness constraints (`booking_seat_segments`, `seat_lock_segments`), audit logs.
- `002_operations_announcements.sql` – `003_phone_otp.sql`: Targeted operator announcements and phone OTP verification.
- `004_phase2_core_infrastructure.sql` – `005_phase3_journey_intelligence.sql`: `train_runs`, `simulation_clock`, `domain_outbox_events`, concourse navigation graph (`station_navigation_edges`), journey lifecycle, orchestration & recovery tables.
- `006_email_otp_and_google_auth.sql` – `007_clerk_auth.sql`: Multi-provider identity columns and OTP persistence.
- `008_native_push_and_scheduled_notifications.sql`, `009_align_native_push_columns.sql`, `012_reconcile_push_schema.sql`: FCM device tokens, persistent scheduled notification queue, idempotent dispatch keys.
- `010_performance_indexes.sql` – `011_realtime_sim_indexes.sql`: Partial and composite indexes for low-latency schedule/segment search and simulation telemetry queries.

---

## 6. Repository Structure

```text
MAHASR-CONNECT/
├── backend/                     # Express REST API, Socket.IO gateway, Virtual Railway Engine, DB migrations (001–012)
│   └── src/
│       ├── config/              # Environment & production security assertions
│       ├── db/                  # pg pool (auto-SSL), migrator, idempotent corridor seeder
│       ├── middleware/          # JWT/Clerk auth, RBAC, rate limiters, error handler
│       ├── modules/             # 11 cohesive domain modules
│       ├── providers/           # IRailwayDataProvider abstraction
│       ├── realtime/            # Socket.IO server, transactional outbox dispatcher, event bus
│       └── __tests__/           # 17 automated integration/unit test suites
├── web/                         # Operations Control Centre (React 19 + Vite + MapLibre GL JS + Three.js)
│   ├── vercel.json              # SPA fallback rewrite for Vercel deployment
│   └── src/
│       ├── pages/               # 17 lazy-loaded operational & public tracking pages
│       ├── components/          # CorridorGeoMap, DigitalTwinThreeLayer, ShellLayout, ConfirmModal
│       ├── context/             # OperationsContext (JWT, React Query, live Socket state)
│       └── __tests__/           # Web telemetry, clock & contracts tests
├── mobile/                      # Android Passenger App (React Native 0.88 + Expo 58 + MapLibre Native)
│   ├── android/                 # Native Gradle Android project (com.mahsrconnect.passenger, v1.0.2 / code 4)
│   ├── assets/                  # App icons, splash & BKC terminal master plan image
│   └── src/
│       ├── screens/             # 13 passenger screens (Plan, Search, Seats, QR, BKC Nav, Live 3D Journey, Alerts)
│       ├── components/          # LiveJourneyGeoMap, BkcTerminalMasterMap, QrCodeMatrix, UI kit
│       ├── services/            # apiClient, realtimeClient, pushNotifications, offlineStore, offlineStationRouter
│       ├── i18n/                # EN, Hindi, Gujarati, Marathi translations
│       └── __tests__/           # Mobile planning, BKC wayfinding, FCM, localization & sync suites
├── packages/
│   └── contracts/               # @pravaha/contracts (shared CJS/ESM Zod schemas, DTOs, pricing & 3D geo math)
├── assets/brand/                # Shared PRAVAHA brand logos & visual assets
├── docs/                        # PRAVAHA-Technical-Documentation.docx
├── .env.example                 # Root environment variable reference
├── .gitignore
├── package.json                 # Workspace root scripts
└── README.md                    # System & technology architecture guide (this file)
```

---

## 7. Deployment & Release Architecture

| Component | Platform | Build / Start Configuration | Key Environment Variables |
|---|---|---|---|
| **Backend + PostgreSQL** | Railway | Build: `cd backend && npm install && npm run build`<br>Start: `cd backend && npm start` | `NODE_ENV=production`, `DATABASE_URL`, `PORT`, `CORS_ORIGIN`, `JWT_SECRET`, `QR_SIGNING_SECRET`, `SIMULATOR_TICK_MS`, `CLERK_*`, `FIREBASE_PROJECT_ID` |
| **Operations Web Portal** | Vercel | Root Directory: `web`<br>Build: `npm run build` (auto-builds `@pravaha/contracts` + `tsc -b` + `vite build`)<br>Routing: [`web/vercel.json`](web/vercel.json) | `VITE_API_BASE_URL`, `VITE_WS_URL` |
| **Passenger Android APK** | GitHub Releases (`V2.0.1`) | Target ABI: `arm64-v8a`<br>Gradle: `assembleRelease -PreactNativeArchitectures=arm64-v8a`<br>Network: HTTPS-only (`usesCleartextTraffic: false`) | `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_WS_URL`, `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`, `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` |

---

## 8. Local Setup, Testing & Build Commands

### Prerequisites
- **Node.js** `20+` (`22+` recommended) & **npm**
- **PostgreSQL** `15+`
- **JDK 17 & Android SDK** (only required for compiling Android APKs)

### 1. Environment Configuration
```powershell
# Windows PowerShell
Copy-Item backend\.env.example backend\.env
Copy-Item web\.env.example web\.env
Copy-Item mobile\.env.example mobile\.env
```

```bash
# macOS / Linux
cp backend/.env.example backend/.env
cp web/.env.example web/.env
cp mobile/.env.example mobile/.env
```

### 2. Install Dependencies, Build Shared Contracts & Migrate DB
```powershell
npm run build:contracts
npm --prefix backend install
npm --prefix web install
npm --prefix mobile install

psql -U postgres -c "CREATE DATABASE mahsr_connect;"
npm run db:migrate
npm run db:seed
```

### 3. Run Local Development Services
```powershell
npm run dev:backend     # Express API, Socket.IO & Train Simulator -> http://localhost:4000
npm run dev:web         # Operations Control Centre -> http://localhost:5173
npm run start:mobile    # Expo Metro Bundler -> port 8081
```

Demo prototype accounts (local seeded testing only):
- **Operations Admin (`web/`):** `ops.control@mahsr-demo.in` / `OpsAdmin@2026`
- **Passenger (`mobile/`):** `aarav.mehta@mahsr-demo.in` / `DemoPass@2026` (or **Continue as Guest**)

### 4. Typecheck, Test & Production Builds
```powershell
# TypeScript verification across all workspaces
npm run typecheck:contracts
npm run typecheck:backend
npm run typecheck:web
npm run typecheck:mobile

# Automated test suites
npm run test:backend      # Runs all 17 backend test files sequentially
npm --prefix web test     # Runs Web telemetry, clock & contracts tests
npm --prefix mobile test  # Runs Mobile plan, BKC wayfinding, FCM, localization & sync tests

# Production builds
npm run build:contracts
npm run build:backend
npm run build:web         # Outputs static bundle to web/dist/
npm --prefix mobile run build:android
# Output APK: mobile/android/app/build/outputs/apk/release/app-release.apk
```

---

## 9. Security Controls & Known Limitations

- **Production Secret Enforcement:** Backend startup fails fast if `NODE_ENV=production` is paired with default or `<32`-char `JWT_SECRET` or `QR_SIGNING_SECRET`, or if `DATABASE_URL` is missing/points to localhost.
- **Cryptographic Gate Verification:** Passenger QR tickets (`MAHSR1.*`) are signed and validated using constant-time HMAC-SHA256 verification and bound to run/booking state in PostgreSQL.
- **Release Signing Hygiene:** Release Android keystores (`*.keystore`, `*.jks`) and `gradle.properties` signing credentials are strictly gitignored; never commit keystores or `.env` files.
- **Android OS Background Constraints:** Native push delivery uses Firebase Cloud Messaging (FCM) so notifications arrive in the system tray when backgrounded or swiped from recents; however, per Android OS policy, manually **Force Stopping** an app suspends push receivers until the user next opens PRAVAHA.
- **Corridor Geometry & Tile Dependencies:** Official NHSRCL curve CAD files are not bundled locally (`STATION_SEQUENCE_APPROXIMATE` interpolates between the 12 verified station coordinates); 3D basemap extrusions and terrain rely on OpenFreeMap/Terrarium tile endpoints with built-in dark offline fallback styling.
