export type OrderSide     = 'BUY' | 'SELL';
export type OrderType     = 'LIMIT' | 'MARKET' | 'STOP' | 'STOP_MARKET' | 'TAKE_PROFIT' | 'TAKE_PROFIT_MARKET' | 'TRAILING_STOP_MARKET';
export type TimeInForce   = 'GTC' | 'IOC' | 'FOK' | 'GTX';
export type OrderStatus   = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED' | 'EXPIRED';
export type WorkingType   = 'MARK_PRICE' | 'CONTRACT_PRICE';
export type PositionSide  = 'BOTH' | 'LONG' | 'SHORT';

export interface OrderRequest {
  id:                 string;       // Internal correlation ID
  signalId:           string;
  strategyId:         string;
  symbol:             string;
  side:               OrderSide;
  positionSide:       PositionSide;
  type:               OrderType;
  qty:                string;
  price?:             string;       // LIMIT, STOP, TAKE_PROFIT
  stopPrice?:         string;       // STOP, STOP_MARKET, TAKE_PROFIT, TAKE_PROFIT_MARKET
  activationPrice?:   string;       // TRAILING_STOP_MARKET: optional activation threshold
  callbackRate?:      string;       // TRAILING_STOP_MARKET: trailing % (0.1 – 5.0)
  timeInForce?:       TimeInForce;
  reduceOnly:         boolean;
  postOnly:           boolean;
  closePosition?:     boolean;      // Close the entire position (ignores qty)
  priceProtect?:      boolean;      // Reject fill if price deviates beyond threshold
  workingType?:       WorkingType;
  newClientOrderId?:  string;
  timestamp:          number;
}

export interface Order {
  id:             string;
  clientOrderId:  string;
  binanceOrderId: number;
  signalId:       string;
  strategyId:     string;
  symbol:         string;
  side:           OrderSide;
  positionSide:   PositionSide;
  type:           OrderType;
  status:         OrderStatus;
  origQty:        string;
  executedQty:    string;
  avgPrice:       string;
  price:          string;
  stopPrice:      string;
  activationPrice?: string;
  callbackRate?:  string;
  timeInForce:    TimeInForce;
  reduceOnly:     boolean;
  workingType:    WorkingType;
  createdAt:      number;
  updatedAt:      number;
}

export interface Fill {
  orderId:        string;
  binanceOrderId: number;
  clientOrderId:  string;
  symbol:         string;
  side:           OrderSide;
  positionSide:   PositionSide;
  filledQty:      string;
  avgPrice:       string;
  fee:            string;
  feeCurrency:    string;
  realizedPnl:    string;
  isMaker:        boolean;
  timestamp:      number;
}

export interface CancelRequest {
  symbol:           string;
  orderId:          string;
  binanceOrderId?:  number;
  clientOrderId?:   string;
  reason:           string;
}
