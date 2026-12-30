import { ArrowUpRight } from "lucide-react";
import { useMemo } from "react";
import type { Candle } from "./lib/types";
import { number, compact } from "./lib/format";
import type { useCandleMarket } from "./useCandleMarket";

export function MarketPanel({
  market,
  chartBar,
  changeBar,
  marketFresh,
  marketStatus,
  clientReady,
}: ReturnType<typeof useCandleMarket> & { clientReady: boolean }) {
  const quoteCcy = market.instrumentId.split("-")[1] || "—";
  const chart = useMemo(() => {
    const items = market.candles
      .slice(-48)
      .map((candle) => ({
        candle,
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close),
      }))
      .filter((item) => [item.open, item.high, item.low, item.close].every(Number.isFinite));
    const fallback = {
      items: [],
      latest: null as Candle | null,
      change: 0,
      max: 1,
      range: 1,
      digits: 1,
      priceScale: [0],
      priceTop: 50,
      times: [] as string[],
      quoteVolume: 0,
    };
    if (!items.length) return fallback;
    const low = Math.min(...items.map((item) => item.low));
    const high = Math.max(...items.map((item) => item.high));
    // A one-unit minimum range flattens pairs quoted in small fractions.
    const range = high > low ? high - low : Math.abs(high) * 0.001 || 1;
    const max = high === low ? high + range / 2 : high;
    const digits = Math.min(12, Math.max(1, Math.ceil(-Math.log10(range / 4)), 5 - Math.floor(Math.log10(max))));
    const latest = items.at(-1)!.candle;
    const firstClose = items[0].close;
    const change = firstClose === 0 ? 0 : ((items.at(-1)!.close - firstClose) / firstClose) * 100;
    const priceScale = Array.from({ length: 5 }, (_, index) => max - (range * index) / 4);
    const priceTop = Math.min(96, Math.max(2, ((max - items.at(-1)!.close) / range) * 100));
    const timeIndexes = [0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round((items.length - 1) * ratio));
    const times = timeIndexes.map((index) =>
      clientReady
        ? new Date(Number(items[index].candle.ts)).toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })
        : "--:--",
    );
    const quoteVolume = items.reduce((sum, item) => sum + Number(item.candle.volCcyQuote ?? 0), 0);
    return { items, latest, change, max, range, digits, priceScale, priceTop, times, quoteVolume };
  }, [market, clientReady]);
  const price = (value?: string | number) => number(value, chart.digits);

  return (
    <section className="panel market-panel">
      <div className="panel-heading market-heading">
        <div className="instrument-title">
          <div className="coin-mark">
            {market.instrumentId.startsWith("BTC-") ? "₿" : market.instrumentId.split("-")[0].slice(0, 1)}
          </div>
          <div>
            <h2>{market.instrumentId.replaceAll("-", " / ")}</h2>
            <p>OKX · {market.bar}</p>
          </div>
        </div>
        <div className="market-price">
          <strong>
            {price(chart.latest?.close)} {quoteCcy}
          </strong>
          <span className={chart.change < 0 ? "market-down" : ""}>
            <ArrowUpRight size={13} /> {chart.change >= 0 ? "+" : ""}
            {chart.change.toFixed(2)}%
          </span>
        </div>
      </div>
      <div className="chart-toolbar">
        <div>
          {["1m", "5m", "15m", "1H", "4H"].map((bar) => (
            <button key={bar} className={chartBar === bar ? "active" : ""} onClick={() => changeBar(bar)}>
              {bar}
            </button>
          ))}
        </div>
        <div className="ohlc">
          <span>O {price(chart.latest?.open)}</span>
          <span>H {price(chart.latest?.high)}</span>
          <span>L {price(chart.latest?.low)}</span>
          <span className="up">C {price(chart.latest?.close)}</span>
        </div>
      </div>
      <div className="chart" aria-label={`${market.instrumentId} ${market.bar} 实时 K 线图`}>
        <div className="chart-grid-lines">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <div className="price-scale">
          {chart.priceScale.map((tick, index) => (
            <span key={index}>{price(tick)}</span>
          ))}
        </div>
        <div className="candles">
          {chart.items.map(({ candle, open, high, low, close }) => {
            const rising = close >= open;
            const wickTop = ((chart.max - high) / chart.range) * 100;
            const wickBottom = ((chart.max - low) / chart.range) * 100;
            const bodyTop = ((chart.max - Math.max(open, close)) / chart.range) * 100;
            const bodyHeight = Math.max(1.4, (Math.abs(close - open) / chart.range) * 100);
            return (
              <span
                key={candle.ts}
                className={`candle ${rising ? "rise" : "fall"}`}
                title={
                  clientReady
                    ? `${new Date(Number(candle.ts)).toLocaleString("zh-CN")} O ${candle.open} H ${candle.high} L ${candle.low} C ${candle.close}`
                    : undefined
                }
                style={
                  {
                    "--wick-top": `${wickTop}%`,
                    "--wick-height": `${Math.max(1, wickBottom - wickTop)}%`,
                    "--body-top": `${bodyTop}%`,
                    "--body-height": `${bodyHeight}%`,
                  } as React.CSSProperties
                }
              />
            );
          })}
        </div>
        {chart.latest && (
          <div className="current-price-line" style={{ top: `${chart.priceTop}%` }}>
            <span>{price(chart.latest.close)}</span>
          </div>
        )}
        <div className="chart-time">
          {chart.times.map((time, index) => (
            <span key={`${time}-${index}`}>{time}</span>
          ))}
        </div>
      </div>
      <div className="market-footer">
        <span>
          <i className={market.source === "DEMO" ? "neutral" : marketFresh ? "healthy" : "warning"} /> {marketStatus}
        </span>
        <span>
          窗口成交额{" "}
          <b>
            {compact(chart.quoteVolume)} {quoteCcy}
          </b>
        </span>
        <span>
          数据源 <b className={marketFresh ? "positive-text" : ""}>{market.source}</b>
        </span>
      </div>
    </section>
  );
}
