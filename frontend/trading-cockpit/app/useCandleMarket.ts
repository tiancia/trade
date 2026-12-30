import { useState, useEffect, useRef, useCallback } from "react";
import { apiTimestampMillis, marketDataIsFresh } from "./lib/trading-api.mjs";
import type { Candle, CandleSeries, CandleStreamUpdate } from "./lib/types";
import { request, API_BASE } from "./lib/request";
import { demoMarket } from "./lib/demo";

type StreamState = "connecting" | "live" | "polling";

type Observation = { version: number; candle: Candle; observedAt: number };

function canReplace(previous: Candle | undefined, incoming: Candle) {
  return previous?.confirm !== "1" || incoming.confirm === "1";
}

// Keep per-bar observation times. An older bar can be corrected while the current
// price is moving, so a single timestamp for the entire series would drop data.
class CandleHistory {
  private readonly observations = new Map<string, Observation>();
  version = 0;

  push(rows: Candle[], observedAt: number): Candle[] {
    const version = ++this.version;
    const accepted: Candle[] = [];
    for (const candle of rows) {
      const previous = this.observations.get(candle.ts);
      if (previous && (previous.observedAt > observedAt || !canReplace(previous.candle, candle))) continue;
      this.observations.set(candle.ts, { version, observedAt, candle });
      accepted.push(candle);
    }
    this.trim();
    return accepted;
  }

  snapshot(series: CandleSeries, observedAt: number, requestedVersion = this.version): CandleSeries {
    const byTime = new Map(series.candles.map((row) => [row.ts, row]));
    const keep: Candle[] = [];
    for (const { version, candle, observedAt: previousTime } of this.observations.values()) {
      const incoming = byTime.get(candle.ts);
      if (version > requestedVersion || previousTime > observedAt || (incoming && !canReplace(candle, incoming))) {
        if (canReplace(incoming, candle)) keep.push(candle);
      }
    }
    const merged = keep.length
      ? mergeCandles(series, {
          instrumentId: series.instrumentId,
          bar: series.bar,
          candles: keep,
          receivedAt: series.asOf,
          eventId: "snapshot",
        })
      : series;
    const version = ++this.version;
    for (const candle of merged.candles) {
      if (this.observations.get(candle.ts)?.candle !== candle) {
        this.observations.set(candle.ts, { version, candle, observedAt });
      }
    }
    this.trim();
    const latest = merged.candles.at(-1);
    const checkedAt = latest && this.observations.get(latest.ts)?.observedAt;
    return { ...merged, checkedAt };
  }

  private trim() {
    if (this.observations.size <= 300) return;
    const keys = [...this.observations.keys()].sort((a, b) => Number(b) - Number(a));
    for (const key of keys.slice(300)) this.observations.delete(key);
  }
}

export function mergeCandles(current: CandleSeries, update: CandleStreamUpdate): CandleSeries {
  const sameSeries = current.source !== "DEMO" && current.instrumentId === update.instrumentId && current.bar === update.bar;
  const byTimestamp = new Map((sameSeries ? current.candles : []).map((candle) => [candle.ts, candle]));
  for (const candle of update.candles) {
    if (canReplace(byTimestamp.get(candle.ts), candle)) byTimestamp.set(candle.ts, candle);
  }
  const candles = Array.from(byTimestamp.values())
    .sort((left, right) => Number(left.ts) - Number(right.ts))
    .slice(-80);
  // Correcting an older candle does not refresh the displayed price.
  const retainedLatest = sameSeries && current.candles.at(-1) === candles.at(-1);
  return {
    instrumentId: update.instrumentId,
    bar: update.bar,
    source: "SSE",
    asOf: update.receivedAt,
    checkedAt: retainedLatest ? current.checkedAt : update.receivedAt,
    candles,
  };
}

function eventData<T>(event: Event): T {
  return JSON.parse((event as MessageEvent<string>).data) as T;
}

export function useCandleMarket(marketInstrument: string, clock: Date | null, dataMode: "live" | "demo") {
  const [chartBar, setChartBar] = useState("1m");
  const [series, setMarket] = useState<CandleSeries>(demoMarket);
  const marketRequest = useRef(0);
  const history = useRef(new CandleHistory());
  const marketPending = useRef<{ instId: string; bar: string; signal: AbortSignal; requestId: number } | null>(null);
  const [streamState, setStreamState] = useState<StreamState>("connecting");
  const loadMarket = useCallback(
    async (bar: string, signal: AbortSignal) => {
      if (
        marketPending.current?.instId === marketInstrument &&
        marketPending.current.bar === bar &&
        !marketPending.current.signal.aborted
      )
        return null;
      const requestId = ++marketRequest.current;
      const streamVersion = history.current.version;
      const requestedAt = Date.now();
      marketPending.current = { instId: marketInstrument, bar, signal, requestId };
      try {
        const series = await request<CandleSeries>(
          `/api/trading/market/candles?instId=${encodeURIComponent(marketInstrument)}&bar=${encodeURIComponent(bar)}&limit=80`,
          { signal, cache: "no-store" },
        );
        // A newer interval or poll owns the visible chart. Stream updates are
        // merged over the response so frequent pushes cannot starve history loading.
        if (signal.aborted || requestId !== marketRequest.current) return null;
        const observedAt = apiTimestampMillis(series.checkedAt) ?? requestedAt;
        setMarket(history.current.snapshot(series, observedAt, streamVersion));
        setStreamState((current) => (current === "live" ? current : "polling"));
        return true;
      } catch {
        if (signal.aborted || requestId !== marketRequest.current) return null;
        if (streamVersion !== history.current.version) return null;
        setStreamState("polling");
        return false;
      } finally {
        if (marketPending.current?.requestId === requestId) marketPending.current = null;
      }
    },
    [marketInstrument],
  );

  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    history.current = new CandleHistory();
    const initialMarket = window.setTimeout(() => {
      void loadMarket(chartBar, abort.signal);
    }, 0);

    const streamUrl = `${API_BASE}/api/trading/market/candles/stream?instId=${encodeURIComponent(marketInstrument)}&bar=${encodeURIComponent(chartBar)}&limit=80`;
    const source = new EventSource(streamUrl);
    source.addEventListener("snapshot", (event) => {
      if (!active) return;
      const series = eventData<CandleSeries>(event);
      const observedAt = apiTimestampMillis(series.checkedAt) ?? 0;
      setMarket(history.current.snapshot(series, observedAt));
      setStreamState("live");
    });
    source.addEventListener("candle", (event) => {
      if (!active) return;
      const update = eventData<CandleStreamUpdate>(event);
      const receivedAt = apiTimestampMillis(update.receivedAt) ?? 0;
      const now = Date.now();
      // A delayed queue event must not overwrite newer prices or revive freshness.
      if (receivedAt <= 0 || now - receivedAt > 30_000 || receivedAt > now + 1_000) return;
      const candles = history.current.push(update.candles, receivedAt);
      if (!candles.length) return;
      setMarket((current) => mergeCandles(current, { ...update, candles }));
      setStreamState("live");
    });
    source.onopen = () => active && setStreamState("live");
    source.onerror = () => active && setStreamState("polling");

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadMarket(chartBar, abort.signal);
    }, 15_000);
    return () => {
      active = false;
      abort.abort();
      window.clearTimeout(initialMarket);
      source.close();
      window.clearInterval(pollTimer);
    };
  }, [chartBar, loadMarket, marketInstrument]);

  // Never relabel an old interval or a demo history as the current live chart.
  const matches = series.instrumentId === marketInstrument && series.bar === chartBar;
  const market: CandleSeries =
    matches && (series.source !== "DEMO" || dataMode === "demo")
      ? series
      : { instrumentId: marketInstrument, bar: chartBar, source: "UNAVAILABLE", candles: [], asOf: 0 };
  const marketFresh =
    market.source !== "DEMO" &&
    marketDataIsFresh(market.candles, market.bar, apiTimestampMillis(market.checkedAt) ?? 0, clock?.getTime() ?? 0);
  const marketStatus =
    market.source === "DEMO"
      ? "安全演示 K 线"
      : !marketFresh
        ? "行情已过期 · 15 秒重试"
        : streamState === "live"
          ? "行情正常 · 推送已连接"
          : "行情正常 · 15 秒轮询";

  const changeBar = (bar: string) => {
    if (bar === chartBar) return;
    setStreamState("connecting");
    setChartBar(bar);
  };
  return { market, chartBar, changeBar, marketFresh, marketStatus };
}
