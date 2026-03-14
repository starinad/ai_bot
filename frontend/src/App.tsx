import { BrowserRouter, Routes, Route, NavLink, Navigate } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  LayoutDashboard, TrendingUp, ShieldAlert, Zap,
  History, Wallet, LineChart, Terminal, BarChart3,
} from 'lucide-react';
import { DashboardPage }   from './pages/Dashboard/index.js';
import { PortfolioPage }   from './pages/Portfolio/index.js';
import { PositionsPage }   from './pages/Positions/index.js';
import { TradesPage }      from './pages/Trades/index.js';
import { StrategiesPage }  from './pages/Strategies/index.js';
import { BacktestingPage } from './pages/Backtesting/index.js';
import { LogsPage }        from './pages/Logs/index.js';
import { RiskPage }        from './pages/Risk/index.js';
import { useWebSocket }    from './hooks/useWebSocket.js';
import { useRiskStore }    from './store/riskStore.js';
import { useSystemStore }  from './store/systemStore.js';
import { StatusBadge }     from './components/common/StatusBadge.js';
import { AlertBanner }     from './components/common/AlertBanner.js';

const NAV_ITEMS = [
  { to: '/',            label: 'Dashboard',   icon: LayoutDashboard },
  { to: '/portfolio',   label: 'Portfolio',   icon: Wallet          },
  { to: '/positions',   label: 'Positions',   icon: TrendingUp      },
  { to: '/trades',      label: 'Trades',      icon: History         },
  { to: '/strategies',  label: 'Strategies',  icon: Zap             },
  { to: '/backtesting', label: 'Backtesting', icon: BarChart3       },
  { to: '/risk',        label: 'Risk Monitor',icon: ShieldAlert     },
  { to: '/logs',        label: 'Logs',        icon: Terminal        },
];

const DEV_TOKEN = localStorage.getItem('token') ?? 'dev-token';

function Layout() {
  const { mode, alerts, dismissAlert } = useRiskStore();
  const { wsConnected, wsReconnecting, health } = useSystemStore();

  return (
    <div className="flex h-screen bg-gray-900 text-white overflow-hidden">
      {/* Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-gray-700/50 bg-gray-800/50">
        {/* Logo */}
        <div className="flex items-center gap-2 border-b border-gray-700/50 px-4 py-4">
          <LineChart className="h-5 w-5 text-blue-400" />
          <div>
            <span className="font-bold text-sm text-white">AlgoTrader</span>
            <p className="text-xs text-gray-500">Binance USDT-M</p>
          </div>
        </div>

        {/* Nav */}
        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) => clsx(
                'flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                isActive
                  ? 'bg-blue-600/20 text-blue-400'
                  : 'text-gray-400 hover:bg-gray-700/50 hover:text-white',
              )}
            >
              <Icon className="h-4 w-4" />
              {label}
            </NavLink>
          ))}
        </nav>

        {/* Status footer */}
        <div className="border-t border-gray-700/50 p-3 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-gray-500">Mode</span>
            <StatusBadge status={mode} size="sm" />
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-gray-500">Feed</span>
            <span className={clsx(
              'flex items-center gap-1',
              wsConnected ? 'text-green-400' : wsReconnecting ? 'text-yellow-400' : 'text-red-400',
            )}>
              <span className={clsx(
                'h-1.5 w-1.5 rounded-full',
                wsConnected ? 'bg-green-400 animate-pulse' : wsReconnecting ? 'bg-yellow-400 animate-pulse' : 'bg-red-400',
              )} />
              {wsConnected ? 'Live' : wsReconnecting ? 'Reconnecting' : 'Offline'}
            </span>
          </div>
          {health && (
            <div className="flex items-center justify-between text-xs">
              <span className="text-gray-500">Memory</span>
              <span className="font-mono text-gray-400">
                {Math.round(health.memory.heapUsed / 1024 / 1024)}MB
              </span>
            </div>
          )}
        </div>
      </aside>

      {/* Main content */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        {/* Global alert bar */}
        {alerts.length > 0 && (
          <div className="border-b border-gray-700/50 px-6 py-2">
            <AlertBanner alerts={alerts.slice(0, 2)} onDismiss={dismissAlert} />
          </div>
        )}

        <main className="flex-1 overflow-y-auto p-6">
          <Routes>
            <Route path="/"            element={<DashboardPage />}   />
            <Route path="/portfolio"   element={<PortfolioPage />}   />
            <Route path="/positions"   element={<PositionsPage />}   />
            <Route path="/trades"      element={<TradesPage />}      />
            <Route path="/strategies"  element={<StrategiesPage />}  />
            <Route path="/backtesting" element={<BacktestingPage />} />
            <Route path="/risk"        element={<RiskPage />}        />
            <Route path="/logs"        element={<LogsPage />}        />
            <Route path="*"            element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export function App() {
  useWebSocket(DEV_TOKEN);

  return (
    <BrowserRouter>
      <Layout />
    </BrowserRouter>
  );
}
