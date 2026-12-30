package com.trade.trading.application.backtest;

import com.trade.client.okx.dto.CandleResp;
import com.trade.common.support.TradingMath;
import com.trade.trading.application.market.CandleFreshness;
import com.trade.trading.domain.backtest.BacktestPolicy;
import com.trade.trading.domain.backtest.BacktestRequest;
import com.trade.trading.port.HistoricalCandleSource;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.TreeMap;

/** Load a chronological, gap-free series before the first simulated order. */
final class BacktestCandles {
    private BacktestCandles() {}

    static List<CandleResp> load(HistoricalCandleSource history, BacktestRequest request) {
        long interval = BacktestPolicy.barDurationMillis(request.getBar());
        long firstTimestamp = BacktestPolicy.firstCandleTimestamp(request);
        long endExclusive = BacktestPolicy.endCandleTimestampExclusive(request);
        long expectedCount = BacktestPolicy.expectedCandleCount(request);
        var source = history.historyCandles(request.getInstId(), request.getBar(),
                Instant.ofEpochMilli(firstTimestamp), Instant.ofEpochMilli(endExclusive), request.getMaxCandles());

        // Some sources also return the exclusive upper boundary. A forming
        // candle must never displace a confirmed observation of the same bar.
        var unique = new TreeMap<Long, CandleResp>();
        if (source != null) {
            for (CandleResp candle : source) {
                long timestamp = CandleFreshness.timestampMillis(candle);
                if (timestamp == 0 || timestamp < firstTimestamp || timestamp >= endExclusive) continue;
                if (request.isIncludeUnconfirmed() || "1".equals(candle.getConfirm())) {
                    unique.merge(timestamp, candle, CandleFreshness::preferLatest);
                }
            }
        }
        List<CandleResp> candles = List.copyOf(unique.values());
        if (candles.size() < 2) {
            throw new IllegalArgumentException("Backtest requires at least two usable candles");
        }
        if (candles.size() > request.getMaxCandles()) {
            throw new IllegalArgumentException(
                    "Backtest returned more candles than maxCandles=" + request.getMaxCandles()
            );
        }
        if (candles.size() != expectedCount) {
            throw new IllegalArgumentException("Historical data is incomplete or contains gaps for the requested range; expected "
                    + expectedCount + " usable candles but received " + candles.size());
        }
        for (int i = 0; i < candles.size(); i++) {
            CandleResp candle = candles.get(i);
            if (CandleFreshness.timestampMillis(candle) != firstTimestamp + i * interval) {
                throw new IllegalArgumentException("Historical data contains gaps or misaligned " + request.getBar()
                        + " candles; next-open fills cannot be simulated");
            }
            requirePrice(candle.getOpen(), "open", candle);
            requirePrice(candle.getClose(), "close", candle);
        }
        return candles;
    }

    private static void requirePrice(String value, String field, CandleResp candle) {
        BigDecimal price = TradingMath.decimal(value);
        if (price.signum() <= 0) {
            throw new IllegalArgumentException(
                    "Candle " + field + " must be positive at ts=" + candle.getTs()
            );
        }
    }
}
