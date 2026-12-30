package com.trade.trading.domain.backtest;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;

/** Request eligibility and financial assumptions for reproducible simulations. */
public final class BacktestPolicy {
    private static final int MAX_REQUEST_CANDLES = 50_000;

    private BacktestPolicy() {}

    public static String requireSelection(BacktestRequest source, boolean spotInstrument) {
        if (source == null) {
            throw new IllegalArgumentException("Backtest request is required");
        }
        String strategyId = trim(source.getStrategyId());
        if (strategyId == null) {
            throw new IllegalArgumentException("strategyId is required");
        }
        if (source.getFrom() == null || source.getTo() == null || !source.getFrom().isBefore(source.getTo())) {
            throw new IllegalArgumentException("from must be before to");
        }
        if (!spotInstrument) {
            throw new IllegalArgumentException(
                    "Backtesting supports SPOT only; derivative contract value and margin are not modeled"
            );
        }

        return strategyId;
    }

    public static BacktestRequest normalize(BacktestRequest source, String strategyId, String defaultInstrument,
                                            String defaultBar, Map<String, Object> overrides) {
        BigDecimal initialCash = source.getInitialCash() == null
                ? new BigDecimal("1000")
                : source.getInitialCash();
        BigDecimal feeRate = source.getFeeRate() == null
                ? new BigDecimal("0.001")
                : source.getFeeRate();
        BigDecimal slippageRate = source.getSlippageRate() == null
                ? BigDecimal.ZERO
                : source.getSlippageRate();
        requirePositive(initialCash, "initialCash");
        requireRate(feeRate, "feeRate");
        requireRate(slippageRate, "slippageRate");
        if (source.getMaxCandles() < 2 || source.getMaxCandles() > MAX_REQUEST_CANDLES) {
            throw new IllegalArgumentException("maxCandles must be between 2 and " + MAX_REQUEST_CANDLES);
        }

        String instId = trim(defaultIfBlank(source.getInstId(), defaultInstrument));
        String bar = defaultIfBlank(source.getBar(), defaultBar);
        if (instId == null || !instId.matches("[^\\s-]+-[^\\s-]+")) {
            throw new IllegalArgumentException("instId must be a SPOT pair such as BTC-USDT");
        }
        if (trim(bar) == null) {
            throw new IllegalArgumentException("bar is required");
        }
        barDurationMillis(bar);

        BacktestRequest normalized = new BacktestRequest()
                .setStrategyId(strategyId)
                .setInstId(instId.toUpperCase(Locale.ROOT))
                .setBar(bar)
                .setFrom(source.getFrom())
                .setTo(source.getTo())
                .setInitialCash(initialCash)
                .setFeeRate(feeRate)
                .setSlippageRate(slippageRate)
                .setForceCloseAtEnd(source.isForceCloseAtEnd())
                .setIncludeUnconfirmed(source.isIncludeUnconfirmed())
                .setMaxCandles(source.getMaxCandles())
                .setParameterOverrides(overrides);
        long expectedCandles = expectedCandleCount(normalized);
        if (expectedCandles < 2) {
            throw new IllegalArgumentException("Backtest range must include at least two usable candle intervals");
        }
        if (expectedCandles > normalized.getMaxCandles()) {
            throw new IllegalArgumentException("Backtest range requires " + expectedCandles
                    + " candles, exceeding maxCandles=" + normalized.getMaxCandles());
        }
        return normalized;
    }

    public static long barDurationMillis(String bar) {
        return switch (bar) {
            case "1m" -> 60_000L;
            case "5m" -> 300_000L;
            case "15m" -> 900_000L;
            default -> throw new IllegalArgumentException("bar must be one of 1m, 5m or 15m");
        };
    }

    public static long firstCandleTimestamp(BacktestRequest request) {
        return ceilingBoundary(request.getFrom(), barDurationMillis(request.getBar()));
    }

    public static long endCandleTimestampExclusive(BacktestRequest request) {
        long interval = barDurationMillis(request.getBar());
        return request.isIncludeUnconfirmed()
                ? ceilingBoundary(request.getTo(), interval)
                : Math.floorDiv(request.getTo().toEpochMilli(), interval) * interval;
    }

    public static long expectedCandleCount(BacktestRequest request) {
        long span = endCandleTimestampExclusive(request) - firstCandleTimestamp(request);
        return Math.max(0L, span / barDurationMillis(request.getBar()));
    }

    private static long ceilingBoundary(Instant time, long interval) {
        long floor = Math.floorDiv(time.toEpochMilli(), interval) * interval;
        return time.equals(Instant.ofEpochMilli(floor)) ? floor : floor + interval;
    }
    private static void requirePositive(BigDecimal value, String field) {
        if (value.signum() <= 0) {
            throw new IllegalArgumentException(field + " must be positive");
        }
    }
    private static void requireRate(BigDecimal value, String field) {
        if (value.signum() < 0 || value.compareTo(BigDecimal.ONE) >= 0) {
            throw new IllegalArgumentException(field + " must be greater than or equal to 0 and less than 1");
        }
    }
    private static String defaultIfBlank(String value, String fallback) {
        String normalized = trim(value);
        return normalized == null ? fallback : normalized;
    }
    private static String trim(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return value.trim();
    }
}
