import type { Snapshot, Candle, CandleSeries } from "./types";

export const demoSnapshot: Snapshot = {
  runtime: {
    executionMode: "PAPER",
    liveEnabled: false,
    runningStrategyIds: ["threshold-event-default"],
    activeStrategyId: "threshold-event-default",
    activeStrategyRevision: 3,
    activeStrategyChangedAt: new Date(Date.now() - 3_600_000).toISOString(),
    lastDecision: {
      decisionId: "dec-7f4c91",
      strategyId: "threshold-event-default",
      timestamp: new Date(Date.now() - 84_000).toISOString(),
      action: "HOLD",
      reason: "Momentum remains constructive, but expected net edge is still below the execution threshold after fees.",
      confidence: 0.76,
      winProbability: 0.61,
      expectedNetEdgePercent: 1.84,
      lastPrice: 67842.1,
      executionStatus: "SKIPPED",
    },
    lastError: null,
    lastRunStartedAt: new Date(Date.now() - 91_000).toISOString(),
    lastRunCompletedAt: new Date(Date.now() - 84_000).toISOString(),
    marketDataStale: false,
  },
  events: {
    running: true,
    accepting: true,
    queueDepth: 31,
    queueCapacity: 1000,
    handlerCount: 3,
    accepted: 928_413,
    dropped: 0,
    consumed: 928_382,
    failed: 2,
  },
  strategies: [
    {
      id: "threshold-event-default",
      type: "threshold-event",
      enabled: true,
      bar: "1m",
      params: { "price-move-trigger-percent": "0.02", "volume-spike-multiplier": "3" },
    },
    {
      id: "threshold-event-defensive",
      type: "threshold-event",
      enabled: true,
      bar: "5m",
      params: { "price-move-trigger-percent": "0.03", "volume-spike-multiplier": "4" },
    },
    {
      id: "threshold-event-reactive",
      type: "threshold-event",
      enabled: true,
      bar: "1m",
      params: { "price-move-trigger-percent": "0.01", "volume-spike-multiplier": "2" },
    },
  ],
  tasks: [
    {
      id: "trading",
      name: "Trading automation",
      running: true,
      autoStart: false,
      loops: [
        {
          id: "decision",
          initialDelayMs: 30_000,
          fixedDelayMs: 1_800_000,
          nextRunAt: new Date(Date.now() + 24 * 60_000 + 18_000).toISOString(),
          lastRunSuccessful: true,
        },
        {
          id: "event-scan",
          initialDelayMs: 30_000,
          fixedDelayMs: 60_000,
          nextRunAt: new Date(Date.now() + 36_000).toISOString(),
          lastRunSuccessful: true,
        },
      ],
    },
  ],
  backtests: [
    {
      runId: "bt_20260717_01",
      status: "SUCCEEDED",
      request: { strategyId: "threshold-event-default", instId: "BTC-USDT", bar: "1m" },
      createdAt: new Date(Date.now() - 3_900_000).toISOString(),
      totalReturn: 0.1268,
      maxDrawdown: 0.0431,
      winRate: 0.623,
      tradeCount: 42,
      processedCandleCount: 10_000,
      candleCount: 10_000,
    },
    {
      runId: "bt_20260716_04",
      status: "SUCCEEDED",
      request: { strategyId: "threshold-event-defensive", instId: "BTC-USDT", bar: "5m" },
      createdAt: new Date(Date.now() - 86_400_000).toISOString(),
      totalReturn: 0.0842,
      maxDrawdown: 0.0618,
      winRate: 0.571,
      tradeCount: 28,
      processedCandleCount: 4800,
      candleCount: 4800,
    },
  ],
};

const demoCloses = [
  67280, 67335, 67294, 67420, 67515, 67470, 67602, 67740, 67665, 67790, 67855, 67782, 67920, 68010, 67940, 67866, 67972,
  68088, 68142, 68072, 68190, 68238, 68134, 68292, 68345, 68260, 68318, 68412, 68378, 68452,
];

const demoCandles: Candle[] = demoCloses.map((close, index) => {
  const open = index === 0 ? close - 34 : demoCloses[index - 1];
  const spread = 42 + (index % 5) * 11;
  return {
    ts: String(Date.UTC(2026, 6, 21, 12, index)),
    open: String(open),
    high: String(Math.max(open, close) + spread),
    low: String(Math.min(open, close) - spread * 0.8),
    close: String(close),
    vol: String(18 + index * 0.7),
    volCcyQuote: String((18 + index * 0.7) * close),
    confirm: index === demoCloses.length - 1 ? "0" : "1",
  };
});

export const demoMarket: CandleSeries = {
  instrumentId: "BTC-USDT",
  bar: "1m",
  source: "DEMO",
  asOf: new Date().toISOString(),
  candles: demoCandles,
};
