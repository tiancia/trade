export type ApiTimestamp = string | number;

export type Strategy = {
  id: string;
  type: string;
  enabled: boolean;
  bar: string;
  params?: Record<string, unknown>;
};

export type RuntimeStatus = {
  instId?: string;
  baseCcy?: string;
  quoteCcy?: string;
  executionMode: "PAPER" | "LIVE" | string;
  liveEnabled: boolean;
  runningStrategyIds: string[];
  activeStrategyId?: string | null;
  activeStrategyRevision?: number;
  activeStrategyChangedAt?: ApiTimestamp | null;
  lastDecision?: {
    decisionId?: string;
    strategyId?: string;
    strategyConfigVersion?: number;
    timestamp?: ApiTimestamp;
    action?: string;
    reason?: string;
    confidence?: number;
    winProbability?: number;
    expectedNetEdgePercent?: number;
    lastPrice?: number;
    executionStatus?: string;
    metadata?: Record<string, unknown>;
  } | null;
  lastError?: string | null;
  lastRunStartedAt?: ApiTimestamp | null;
  lastRunCompletedAt?: ApiTimestamp | null;
  marketDataStale: boolean;
};

export type EventBusStatus = {
  running: boolean;
  accepting: boolean;
  queueDepth: number;
  queueCapacity: number;
  handlerCount: number;
  accepted: number;
  dropped: number;
  consumed: number;
  failed: number;
};

export type AutomationLoop = {
  id: string;
  initialDelayMs: number;
  fixedDelayMs: number;
  nextRunAt?: ApiTimestamp | null;
  lastRunStartedAt?: ApiTimestamp | null;
  lastRunCompletedAt?: ApiTimestamp | null;
  lastRunSuccessful?: boolean | null;
  lastError?: string | null;
};

export type AutomationTask = {
  id: string;
  name: string;
  running: boolean;
  autoStart: boolean;
  loops: AutomationLoop[];
};

export type BacktestRun = {
  runId: string;
  strategyConfigVersion?: number;
  strategyConfigSnapshot?: Record<string, unknown>;
  status: string;
  request: {
    strategyId: string;
    instId: string;
    bar: string;
    initialCash?: number;
    parameterOverrides?: Record<string, unknown>;
  };
  createdAt: ApiTimestamp;
  error?: string | null;
  totalReturn?: number | null;
  maxDrawdown?: number | null;
  winRate?: number | null;
  tradeCount?: number;
  closedTradesPerDay?: number | null;
  processedCandleCount?: number;
  candleCount?: number;
};

export type Snapshot = {
  runtime: RuntimeStatus;
  events: EventBusStatus;
  strategies: Strategy[];
  tasks: AutomationTask[];
  backtests: BacktestRun[];
};

export type Candle = {
  ts: string;
  open: string;
  high: string;
  low: string;
  close: string;
  vol?: string;
  volCcy?: string;
  volCcyQuote?: string;
  confirm?: string;
};

export type CandleSeries = {
  instrumentId: string;
  bar: string;
  source: string;
  asOf: ApiTimestamp;
  checkedAt?: ApiTimestamp;
  candles: Candle[];
};

export type CandleStreamUpdate = {
  eventId: string;
  instrumentId: string;
  bar: string;
  receivedAt: ApiTimestamp;
  candles: Candle[];
};

export type ActiveStrategySelection = {
  strategyId: string;
  revision: number;
  changedAt?: ApiTimestamp | null;
};

export type StrategyConfiguration = {
  strategyId: string;
  type: string;
  bar: string;
  version: number;
  changedAt: ApiTimestamp;
  reason: string;
  params: Record<string, string | number | boolean | null>;
};

export type PaperAccount = {
  id: number;
  sessionId: string;
  instId: string;
  quoteCcy: string;
  status: "ACTIVE" | "ARCHIVED";
  initialCash: number;
  cash: number;
  positionQuantity: number;
  averageCost: number;
  realizedPnl: number;
  totalFeesQuote: number;
  lastPrice: number | null;
  equity: number | null;
  unrealizedPnl: number | null;
  totalReturnPercent: number | null;
  version: number;
  createdAt: ApiTimestamp;
  updatedAt: ApiTimestamp;
  valuationAt: ApiTimestamp | null;
  valuationStale: boolean;
};

export type PaperEquityPoint = {
  id: number;
  sessionId: string;
  timestamp: ApiTimestamp;
  cash: number;
  positionQuantity: number;
  lastPrice: number | null;
  equity: number | null;
  realizedPnl: number;
  unrealizedPnl: number | null;
  strategyId: string | null;
  strategyConfigVersion: number | null;
  kind: "INITIAL" | "MARK" | "FILL";
};

export type PaperFill = {
  id: number;
  sessionId: string;
  decisionId: string;
  strategyId: string;
  strategyConfigVersion: number;
  side: string;
  filledBase: number;
  price: number;
  cashDelta: number;
  feeQuote: number;
  realizedPnl: number;
  cashAfter: number;
  equityAfter: number;
  createdAt: ApiTimestamp;
};
