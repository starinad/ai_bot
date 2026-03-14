# Running AlgoTrader

A Binance USDT-M Futures algorithmic trading platform with a React monitoring dashboard.

---

## Table of Contents

1. [Prerequisites](#1-prerequisites)
2. [First-time Setup](#2-first-time-setup)
3. [Development Mode](#3-development-mode)
4. [Production Mode](#4-production-mode)
5. [Environment Variables Reference](#5-environment-variables-reference)
6. [Architecture Overview](#6-architecture-overview)
7. [API Authentication](#7-api-authentication)
8. [Database Management](#8-database-management)
9. [Monitoring & Logs](#9-monitoring--logs)
10. [Troubleshooting](#10-troubleshooting)
11. [Security Checklist](#11-security-checklist)

---

## 1. Prerequisites

| Tool             | Version | Install |
|------------------|---------|---------|
| Docker           | 24+     | https://docs.docker.com/get-docker/ |
| Docker Compose   | 2.20+   | Bundled with Docker Desktop |
| Node.js          | 20+     | https://nodejs.org (dev-only) |
| npm              | 10+     | Bundled with Node.js |

Verify your install:

```bash
docker --version          # Docker version 24.x.x
docker compose version    # Docker Compose version v2.x.x
node --version            # v20.x.x  (dev only)
```

---

## 2. First-time Setup

### 2.1 Clone and configure environment

```bash
# Clone the repository
git clone <repo-url> algotrader
cd algotrader

# Create your .env from the template
cp .env.example .env
```

### 2.2 Edit `.env`

Open `.env` and set **at minimum** these three values:

```bash
# 1. Binance API credentials (testnet recommended for first run)
BINANCE_API_KEY=your_api_key_here
BINANCE_API_SECRET=your_api_secret_here
BINANCE_TESTNET=true

# 2. JWT secret — generate a strong random value:
#    node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
JWT_SECRET=<paste_64_char_hex_here>

# 3. Trading mode (keep PAPER until you are confident)
TRADING_MODE=PAPER
```

Everything else has sane defaults and works out of the box.

### 2.3 Binance testnet credentials

1. Go to https://testnet.binancefuture.com
2. Sign in with a GitHub account
3. Click **API Management** → generate a new key pair
4. Copy the key and secret into `.env`
5. Testnet accounts start with ~10,000 USDT of virtual funds

---

## 3. Development Mode

In development mode, source code is volume-mounted so changes to `src/` are picked up **without rebuilding images**:

- **Backend**: TypeScript hot-reload via `tsx watch`
- **Frontend**: Vite dev server with full HMR

### 3.1 Start the development stack

```bash
docker compose -f docker-compose.dev.yml up
```

On first run Docker downloads base images and installs npm packages inside the containers (~3–5 minutes). Subsequent starts are fast.

| Service    | URL                        | Notes                      |
|------------|----------------------------|----------------------------|
| Dashboard  | http://localhost:5173      | Vite dev server with HMR   |
| Backend API| http://localhost:3001/api  | tsx watch hot-reload        |
| TimescaleDB| localhost:5432             | credentials: trader/password|
| Redis      | localhost:6379             |                            |

### 3.2 Rebuild after dependency changes

When you add/remove npm packages, you must rebuild the dev image so the new `node_modules` are installed inside the container:

```bash
docker compose -f docker-compose.dev.yml up --build
```

### 3.3 Run backend/frontend outside Docker (fastest iteration)

For the tightest dev loop, run only the infrastructure in Docker and the app services natively on your machine:

```bash
# Start just the database and Redis
docker compose -f docker-compose.dev.yml up timescaledb redis

# In a new terminal — start the backend with hot-reload
cd backend
npm install
npm run dev

# In another terminal — start the frontend
cd frontend
npm install
npm run dev
```

The Vite proxy in `frontend/vite.config.ts` is pre-configured to forward `/api` and `/ws` to `localhost:3001`.

---

## 4. Production Mode

### 4.1 Build and start

```bash
# Build optimised images and start all services
docker compose up -d --build
```

The first build compiles TypeScript and runs `npm ci`, which takes 2–4 minutes. Subsequent builds reuse the npm layer cache and are faster.

### 4.2 Service URLs

| Service    | URL                       | Notes                                 |
|------------|---------------------------|---------------------------------------|
| Dashboard  | http://localhost           | nginx on port 80                      |
| Backend API| http://localhost/api       | proxied through nginx                 |
| WebSocket  | ws://localhost/ws          | proxied through nginx                 |
| TimescaleDB| localhost:5432             | not exposed in production (see §11)   |
| Redis      | localhost:6379             | not exposed in production (see §11)   |

> In a real production deployment, remove the `ports` entries for `timescaledb` and `redis` in `docker-compose.yml`, and put the stack behind a reverse proxy (Traefik, Caddy, or another nginx instance) with TLS.

### 4.3 Useful commands

```bash
# View running containers
docker compose ps

# Tail all logs
docker compose logs -f

# Tail a specific service
docker compose logs -f backend

# Restart a service (e.g. after .env change)
docker compose restart backend

# Stop everything (containers only, data preserved)
docker compose down

# Stop and wipe all volumes (database will be empty on next start)
docker compose down -v

# Pull latest base image updates
docker compose pull
docker compose up -d --build
```

---

## 5. Environment Variables Reference

| Variable               | Required | Default         | Description |
|------------------------|----------|-----------------|-------------|
| `NODE_ENV`             | Yes      | `production`    | `development` / `production` / `test` |
| `TRADING_MODE`         | Yes      | `PAPER`         | `PAPER` / `LIVE` / `HALTED` |
| `BINANCE_API_KEY`      | Yes      | —               | Binance Futures API key |
| `BINANCE_API_SECRET`   | Yes      | —               | Binance Futures API secret |
| `BINANCE_TESTNET`      | No       | `true`          | Use testnet endpoints |
| `DATABASE_URL`         | Yes      | *(docker default)*| PostgreSQL connection string |
| `REDIS_URL`            | Yes      | *(docker default)*| Redis connection string |
| `JWT_SECRET`           | Yes      | —               | Min 32 chars; used to sign dashboard tokens |
| `JWT_EXPIRES_IN`       | No       | `24h`           | Token expiry (e.g. `1h`, `7d`) |
| `API_PORT`             | No       | `3001`          | Backend HTTP port |
| `CORS_ORIGIN`          | No       | `http://localhost:5173` | Allowed dashboard origin |
| `PAPER_INITIAL_BALANCE`| No       | `10000`         | Virtual USDT balance for paper trading |
| `PAPER_TAKER_FEE`      | No       | `0.0004`        | Simulated taker fee rate |
| `PAPER_MAKER_FEE`      | No       | `0.0002`        | Simulated maker fee rate |
| `PAPER_SLIPPAGE_BPS`   | No       | `2`             | Simulated slippage in basis points |
| `LOG_LEVEL`            | No       | `info`          | `error` / `warn` / `info` / `debug` |
| `LOG_FORMAT`           | No       | `json`          | `json` (prod) or `pretty` (dev) |
| `TELEGRAM_BOT_TOKEN`   | No       | —               | Enable Telegram alerts |
| `TELEGRAM_CHAT_ID`     | No       | —               | Telegram chat/channel ID |

---

## 6. Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│  Browser                                                 │
│  React Dashboard (port 80 / 5173)                        │
│    REST  →  /api/*                                       │
│    WS    →  /ws                                          │
└──────────────────────────┬──────────────────────────────┘
                           │ nginx reverse proxy (prod)
                           │ Vite proxy (dev)
┌──────────────────────────▼──────────────────────────────┐
│  Backend  (Node.js / Express — port 3001)                │
│  ┌─────────────────────────────────────────────────────┐ │
│  │ EventBus — connects all internal components         │ │
│  └─────────────────────────────────────────────────────┘ │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────────┐ │
│  │ Strategy │ │   Risk   │ │Execution │ │ Portfolio  │ │
│  │  Engine  │ │ Manager  │ │  Engine  │ │  Manager   │ │
│  └──────────┘ └──────────┘ └──────────┘ └────────────┘ │
│  ┌──────────────────────────┐  ┌───────────────────────┐ │
│  │  Market Data Service     │  │  PaperBroker (PAPER)  │ │
│  │  (Binance WS streams)    │  │  or Binance (LIVE)    │ │
│  └──────────────────────────┘  └───────────────────────┘ │
└──────┬────────────────────────────────┬──────────────────┘
       │                                │
┌──────▼──────┐                 ┌───────▼──────┐
│ TimescaleDB │                 │    Redis     │
│ (postgres)  │                 │  (state)     │
└─────────────┘                 └──────────────┘
```

**Event flow for a trade:**

```
Market candle closes
  → CANDLE_CLOSED
  → StrategyEngine evaluates indicators
  → SIGNAL_GENERATED
  → RiskManager runs 14 checks
  → RISK_APPROVED / RISK_REJECTED
  → ExecutionEngine places order (or PaperBroker fills it)
  → ORDER_FILLED
  → PortfolioManager updates positions
  → POSITION_OPENED
  → Dashboard WebSocket receives all events in real time
```

---

## 7. API Authentication

The dashboard uses **JWT Bearer tokens** for REST requests and a token query parameter for WebSocket.

### 7.1 Generate a token (development)

```bash
node -e "
const jwt = require('jsonwebtoken');
const token = jwt.sign(
  { sub: 'dev-user', role: 'admin' },
  process.env.JWT_SECRET || 'dev-secret',
  { expiresIn: '7d' }
);
console.log(token);
"
```

Or from inside the backend container:

```bash
docker compose exec backend node -e "
const jwt = require('jsonwebtoken');
const token = jwt.sign(
  { sub: 'dev-user', role: 'admin' },
  process.env.JWT_SECRET,
  { expiresIn: '7d' }
);
console.log(token);
"
```

### 7.2 Store in the browser

Open DevTools → Application → Local Storage → `http://localhost`:

```javascript
localStorage.setItem('token', '<your-token-here>');
location.reload();
```

### 7.3 Available roles

| Role       | Access |
|------------|--------|
| `admin`    | Full access — read + write (halt/resume, update risk params, etc.) |
| `readonly` | Read-only — dashboards and metrics only |

### 7.4 REST API endpoints

```
GET    /api/health                  Public
GET    /api/account                 requireAuth
GET    /api/positions               requireAuth
GET    /api/trades                  requireAuth
GET    /api/performance             requireAuth
GET    /api/risk/metrics            requireAuth
GET    /api/risk/parameters         requireAuth
PATCH  /api/risk/parameters         requireAdmin
POST   /api/control/halt            requireAdmin
POST   /api/control/resume          requireAdmin
POST   /api/control/mode            requireAdmin
GET    /api/strategies              requireAuth
GET    /api/strategies/:id          requireAuth
POST   /api/strategies/:id/enable   requireAdmin
POST   /api/strategies/:id/disable  requireAdmin
PATCH  /api/strategies/:id/parameters requireAdmin
GET    /api/backtests               requireAuth
GET    /api/backtests/:runId        requireAuth
DELETE /api/backtests/:runId        requireAdmin
```

---

## 8. Database Management

### 8.1 Migrations

SQL migration files in `backend/src/infrastructure/database/migrations/` are applied:

- **Automatically on first start** — Docker mounts the `migrations/` directory to `/docker-entrypoint-initdb.d/` which PostgreSQL runs on a fresh database.
- **Manually for subsequent runs** — The `MigrationRunner` class runs pending migrations at application startup, tracking applied ones in the `schema_migrations` table.

### 8.2 Connect to the database

```bash
# Via Docker
docker compose exec timescaledb psql -U trader -d trading_platform

# Via local psql (if installed)
psql postgresql://trader:password@localhost:5432/trading_platform
```

### 8.3 Useful queries

```sql
-- Check applied migrations
SELECT * FROM schema_migrations ORDER BY applied_at;

-- Recent trades
SELECT symbol, side, net_pnl, close_time
FROM backtest_trades ORDER BY close_time DESC LIMIT 20;

-- Daily performance
SELECT date, net_pnl, win_rate, total_trades
FROM performance_metrics ORDER BY date DESC LIMIT 30;

-- Open positions
SELECT symbol, side, unrealized_pnl, leverage
FROM positions WHERE status = 'OPEN';
```

### 8.4 Reset the database

```bash
# Wipe data volumes and restart with a fresh database
docker compose down -v
docker compose up -d
```

---

## 9. Monitoring & Logs

### 9.1 Container logs

```bash
# All services
docker compose logs -f

# Single service
docker compose logs -f backend
docker compose logs -f frontend
docker compose logs -f timescaledb

# Last 100 lines
docker compose logs --tail=100 backend
```

### 9.2 Dashboard logs page

The **Logs** page in the dashboard streams all backend events received over WebSocket in real time. Use the level filter (error / warn / info / debug) and the search box to narrow results.

### 9.3 System health endpoint

```bash
curl http://localhost:3001/api/health
```

Returns:

```json
{
  "status": "ok",
  "mode": "PAPER",
  "timestamp": 1710000000000,
  "uptime": 3600,
  "eventBus": { "publishCount": 15234, "errorCount": 0 },
  "memory": { "heapUsed": 85000000, "heapTotal": 120000000 }
}
```

### 9.4 Resource usage

```bash
docker stats
```

---

## 10. Troubleshooting

### Backend fails to start

**Symptom:** `trading_backend` container exits immediately.

```bash
docker compose logs backend
```

Common causes:
- **Missing .env** — ensure `.env` exists in the project root
- **Database not ready** — TimescaleDB health check failed; wait and retry
- **Invalid BINANCE_API_KEY** — connection to exchange fails on startup in LIVE mode (not in PAPER mode)
- **JWT_SECRET too short** — must be at least 32 characters

---

### Database connection refused

**Symptom:** `ECONNREFUSED 127.0.0.1:5432` in backend logs.

In Docker Compose, services communicate by service name, not `localhost`. The `DATABASE_URL` is automatically overridden to `postgresql://trader:password@timescaledb:5432/trading_platform` by the compose file.

If running the backend **outside** Docker, ensure the `.env` uses `localhost`:

```bash
DATABASE_URL=postgresql://trader:password@localhost:5432/trading_platform
```

---

### WebSocket shows "Offline" in dashboard

**Symptom:** The WS feed indicator stays red after page load.

Checks:
1. Backend container is running: `docker compose ps`
2. Backend health endpoint responds: `curl http://localhost:3001/api/health`
3. A valid JWT token is stored: open DevTools → Application → LocalStorage → `token` key must be present

---

### Frontend shows blank page / 404 on refresh

**Symptom:** Direct navigation to `/positions` returns 404.

This is an nginx configuration issue. Ensure `frontend/nginx.conf` has the SPA fallback:

```nginx
location / {
    try_files $uri $uri/ /index.html;
}
```

---

### `npm run build` fails in backend container

**Symptom:** Build stage exits with TypeScript errors.

```bash
# Test the build locally first
cd backend
npm ci
npm run typecheck
npm run build
```

Fix any TypeScript errors, then rebuild:

```bash
docker compose build backend
```

---

### Out of disk space

```bash
# Remove stopped containers, dangling images, and unused build cache
docker system prune -f

# Also remove unused volumes (WARNING: deletes database data if stopped)
docker system prune --volumes -f
```

---

## 11. Security Checklist

Before deploying to a server accessible from the internet:

- [ ] **Change `JWT_SECRET`** — use a cryptographically random 64-char hex string
- [ ] **Set `BINANCE_TESTNET=false` only when ready for live trading**
- [ ] **Set `TRADING_MODE=HALTED`** until you have verified everything works
- [ ] **Remove database ports** from `docker-compose.yml` (lines `- "5432:5432"` and `- "6379:6379"`) so they are not accessible externally
- [ ] **Add TLS** — put the stack behind Caddy or Traefik with automatic HTTPS
- [ ] **Change default DB password** — update `POSTGRES_PASSWORD` and `DATABASE_URL` consistently
- [ ] **Set `CORS_ORIGIN`** — to your actual dashboard domain, not `*`
- [ ] **Enable Telegram alerts** — set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` to receive trade notifications
- [ ] **Start with `PAPER` mode** and run for at least a week before switching to `LIVE`
- [ ] **Review risk parameters** in the Risk Monitor page before enabling live strategies

---

## Project Structure

```
algotrader/
├── .env.example                  # Environment template — copy to .env
├── docker-compose.yml            # Production stack
├── docker-compose.dev.yml        # Development stack (hot-reload)
├── docker/
│   ├── Dockerfile.backend        # Production backend image
│   ├── Dockerfile.backend.dev    # Development backend image (tsx watch)
│   ├── Dockerfile.frontend       # Production frontend image (nginx)
│   ├── Dockerfile.frontend.dev   # Development frontend image (Vite)
│   └── nginx.conf                # Reference nginx config (copy at frontend/nginx.conf)
├── backend/
│   ├── src/
│   │   ├── api/                  # REST routes + WebSocket gateway
│   │   ├── backtest/             # Backtest engine + optimizer
│   │   ├── config/               # Zod-validated env config
│   │   ├── core/                 # EventBus, base types
│   │   ├── data/                 # Market data service (candles, order book)
│   │   ├── events/               # Event type constants + payloads
│   │   ├── exchange/             # Binance REST + WebSocket clients
│   │   ├── execution/            # Order placement + fill tracking
│   │   ├── infrastructure/       # PostgreSQL, Redis, migrations
│   │   ├── paper/                # Paper trading broker simulation
│   │   ├── portfolio/            # Position + PnL tracking
│   │   ├── risk/                 # 14-check risk manager
│   │   ├── services/             # TradingEngine orchestrator
│   │   ├── strategies/           # EMA, RSI, MACD, Bollinger strategies
│   │   └── main.ts               # Application entry point
│   └── package.json
└── frontend/
    ├── nginx.conf                # nginx config co-located for Docker build
    ├── src/
    │   ├── components/           # Reusable UI (charts, gauges, modals)
    │   ├── hooks/                # usePolling, useWebSocket, usePositions
    │   ├── pages/                # Dashboard, Portfolio, Positions, Trades,
    │   │                         #   Strategies, Backtesting, Logs, Risk
    │   ├── services/             # REST + WebSocket clients
    │   ├── store/                # Zustand stores (account, risk, market, …)
    │   └── types/                # Shared TypeScript interfaces
    └── package.json
```
