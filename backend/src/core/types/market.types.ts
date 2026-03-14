export type Interval = '1m' | '3m' | '5m' | '15m' | '30m' | '1h' | '2h' | '4h' | '6h' | '8h' | '12h' | '1d' | '3d' | '1w' | '1M';

export interface Candle {
  symbol: string;
  interval: Interval;
  openTime: number;
  closeTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  quoteVolume: string;
  trades: number;
  isClosed: boolean;
}

export interface Tick {
  symbol: string;
  price: string;
  qty: string;
  side: 'BUY' | 'SELL';
  timestamp: number;
  tradeId: number;
}

export interface OrderBookLevel {
  price: string;
  qty: string;
}

export interface OrderBook {
  symbol: string;
  lastUpdateId: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  timestamp: number;
}

export interface MarkPrice {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  estimatedSettlePrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
  interestRate: string;
  timestamp: number;
}

export interface FundingRate {
  symbol: string;
  rate: string;
  nextFundingTime: number;
  timestamp: number;
}

export interface ExchangeInfo {
  symbol: string;
  pricePrecision: number;
  quantityPrecision: number;
  baseAsset: string;
  quoteAsset: string;
  contractType: string;
  tickSize: string;
  stepSize: string;
  minNotional: string;
  maxLeverage: number;
}
