import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV:                z.enum(['development', 'production', 'test']).default('development'),
  TRADING_MODE:            z.enum(['LIVE', 'PAPER', 'HALTED']).default('PAPER'),

  BINANCE_API_KEY:         z.string().min(1),
  BINANCE_API_SECRET:      z.string().min(1),
  BINANCE_TESTNET:         z.string().transform(v => v === 'true').default('true'),
  BINANCE_BASE_URL:        z.string().url().optional(),
  BINANCE_WS_BASE_URL:     z.string().optional(),

  DATABASE_URL:            z.string().min(1).default('postgresql://trader:password@localhost:5432/trading_platform'),
  REDIS_URL:               z.string().min(1).default('redis://localhost:6379'),

  API_PORT:                z.string().transform(Number).default('3001'),
  API_HOST:                z.string().default('0.0.0.0'),
  JWT_SECRET:              z.string().min(32),
  JWT_EXPIRES_IN:          z.string().default('24h'),
  CORS_ORIGIN:             z.string().default('http://localhost:5173'),

  LOG_LEVEL:               z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  LOG_FORMAT:              z.enum(['json', 'pretty']).default('pretty'),

  TELEGRAM_BOT_TOKEN:      z.string().optional(),
  TELEGRAM_CHAT_ID:        z.string().optional(),
  ALERT_WEBHOOK_URL:       z.string().url().optional(),
});

function loadConfig() {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const missing = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${missing}`);
  }
  return result.data;
}

export const config = loadConfig();

export type Config = typeof config;

// Binance endpoint resolution
export function getBinanceRestUrl(): string {
  if (config.BINANCE_BASE_URL) return config.BINANCE_BASE_URL;
  return config.BINANCE_TESTNET
    ? 'https://testnet.binancefuture.com'
    : 'https://fapi.binance.com';
}

export function getBinanceWsUrl(): string {
  if (config.BINANCE_WS_BASE_URL) return config.BINANCE_WS_BASE_URL;
  return config.BINANCE_TESTNET
    ? 'wss://stream.binancefuture.com'
    : 'wss://fstream.binance.com';
}
