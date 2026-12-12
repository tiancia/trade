package com.trade.trading.domain.strategy;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.OptionalDouble;

/** Deterministic long-only setups; stops and targets are evaluated at candle close. */
public final class IntradayTechnicalPolicy {
    public enum Mode { TREND_PULLBACK, VOLUME_BREAKOUT, RANGE_REVERSION, RSI_RECOVERY, FAILED_BREAKDOWN }
    public enum Action { ENTER, EXIT, HOLD }
    public record Settings(Mode mode, double trendMinAdx, double rangeMaxAdx, double entryRsiMin,
                           double entryRsiMax, double minVolumeRatio, double minAtrPercent,
                           double maxAtrPercent, double maxEntryExtensionAtr, double stopLossPercent,
                           double takeProfitPercent, double minNetRewardPercent) {}
    public record Result(Action action, String reason, Map<String, Object> metadata) {}

    public Result evaluate(TechnicalIndicators.Snapshot s, Settings c, boolean hasPosition,
                           double averageCost, double roundTripCost, double minRewardRisk,
                           double minimumNetEdge) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("mode", c.mode().name());
        m.put("close", s.close());
        m.put("emaFast", s.fastEma());
        m.put("emaSlow", s.slowEma());
        m.put("rsi", s.rsi());
        m.put("atr", s.atr());
        m.put("atrPercent", s.atr() / s.close());
        m.put("adx", s.adx());
        m.put("bollingerMiddle", s.bollingerMiddle());
        m.put("bollingerUpper", s.bollingerUpper());
        m.put("bollingerLower", s.bollingerLower());
        m.put("donchianHigh", s.donchianHigh());
        m.put("volumeRatio", s.volumeRatio());
        m.put("estimatedRoundTripCostPercent", roundTripCost);
        if (c.mode() == Mode.RSI_RECOVERY) {
            m.put("previousRsi", s.previousRsi());
            m.put("entryRsiMin", c.entryRsiMin());
        } else if (c.mode() == Mode.FAILED_BREAKDOWN) {
            m.put("signalLow", s.low());
            m.put("signalHigh", s.high());
            m.put("donchianLow", s.donchianLow());
            m.put("donchianMiddle", s.donchianMiddle());
        }
        // Use the same rolling reference for the entry's available upside and the exit.
        OptionalDouble reversionTarget = switch (c.mode()) {
            case RANGE_REVERSION, RSI_RECOVERY -> OptionalDouble.of(s.bollingerMiddle());
            case FAILED_BREAKDOWN -> OptionalDouble.of(s.donchianMiddle());
            case TREND_PULLBACK, VOLUME_BREAKOUT -> OptionalDouble.empty();
        };
        if (hasPosition) {
            if (!(averageCost > 0) || !Double.isFinite(averageCost)) {
                return result(Action.HOLD, "Managed position cost is unavailable", m);
            }
            Result protection = priceProtection(s.close(), c, averageCost);
            m.putAll(protection.metadata());
            if (protection.action() == Action.EXIT) return result(Action.EXIT, protection.reason(), m);
            if (reversionTarget.isPresent() && s.close() >= reversionTarget.getAsDouble()) {
                return result(Action.EXIT, c.mode() == Mode.FAILED_BREAKDOWN
                        ? "Price reclaimed Donchian middle" : "Price reverted to Bollinger middle", m);
            }
            if (reversionTarget.isEmpty() && s.close() < s.slowEma()) {
                return result(Action.EXIT, "Price closed below slow EMA", m);
            }
            return result(Action.HOLD, "Managed position open; no pyramiding", m);
        }

        double atrPercent = s.atr() / s.close();
        if (atrPercent < c.minAtrPercent() || atrPercent > c.maxAtrPercent()) {
            return result(Action.HOLD, "ATR volatility outside entry range", m);
        }
        if (s.volumeRatio() < c.minVolumeRatio()) return result(Action.HOLD, "Volume confirmation not met", m);
        if (s.rsi() < c.entryRsiMin() || s.rsi() > c.entryRsiMax()) {
            return result(Action.HOLD, "RSI outside entry range", m);
        }
        boolean signal = switch (c.mode()) {
            case TREND_PULLBACK -> s.fastEma() > s.slowEma() && s.adx() >= c.trendMinAdx()
                    && s.previousClose() <= s.previousFastEma() && s.close() > s.fastEma()
                    && s.rsi() > s.previousRsi();
            case VOLUME_BREAKOUT -> s.fastEma() > s.slowEma() && s.adx() >= c.trendMinAdx()
                    && s.close() > s.donchianHigh();
            case RANGE_REVERSION -> s.adx() <= c.rangeMaxAdx()
                    && s.previousClose() <= s.previousBollingerLower() && s.close() > s.bollingerLower()
                    && s.close() < s.bollingerMiddle() && s.rsi() > s.previousRsi();
            // Current RSI already passed the inclusive entry range. Require a fresh cross from below.
            case RSI_RECOVERY -> s.fastEma() < s.slowEma() && s.adx() >= c.trendMinAdx()
                    && s.previousRsi() < c.entryRsiMin() && s.close() < s.bollingerMiddle();
            case FAILED_BREAKDOWN -> s.low() < s.donchianLow() && s.close() > s.donchianLow()
                    && s.close() - s.low() >= s.high() - s.close() && s.close() < s.donchianMiddle();
        };
        if (!signal) return result(Action.HOLD, "Setup confirmation not met: " + c.mode(), m);
        if (reversionTarget.isEmpty() && s.close() - s.fastEma() > c.maxEntryExtensionAtr() * s.atr()) {
            return result(Action.HOLD, "Price too extended from fast EMA", m);
        }
        double reward = c.takeProfitPercent();
        if (reversionTarget.isPresent()) reward = Math.min(reward, reversionTarget.getAsDouble() / s.close() - 1);
        double netReward = reward - roundTripCost;
        double rewardRisk = netReward / (c.stopLossPercent() + roundTripCost);
        m.put("plannedGrossRewardPercent", reward);
        m.put("plannedNetRewardPercent", netReward);
        m.put("plannedNetRewardRiskRatio", rewardRisk);
        if (netReward < Math.max(c.minNetRewardPercent(), minimumNetEdge) || rewardRisk < minRewardRisk) {
            return result(Action.HOLD, "Planned reward insufficient after estimated fees and slippage", m);
        }
        return result(Action.ENTER, "Confirmed " + c.mode() + " setup", m);
    }

    /** Fixed price exits need a fresh confirmed close, independently of indicator warmup. */
    public Result priceProtection(double close, Settings c, double averageCost) {
        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("mode", c.mode().name());
        metadata.put("close", close);
        if (!(close > 0) || !Double.isFinite(close) || !(averageCost > 0) || !Double.isFinite(averageCost)) {
            return result(Action.HOLD, "Managed position cost or close is unavailable", metadata);
        }
        double stop = averageCost * (1 - c.stopLossPercent());
        double target = averageCost * (1 + c.takeProfitPercent());
        metadata.put("positionReturnPercent", close / averageCost - 1);
        metadata.put("stopPrice", stop);
        metadata.put("takeProfitPrice", target);
        // Compare prices so an exact stop/target is not missed through ratio rounding.
        if (close <= stop) return result(Action.EXIT, "Closed-candle stop loss reached", metadata);
        if (close >= target) return result(Action.EXIT, "Closed-candle profit target reached", metadata);
        return result(Action.HOLD, "Closed-candle price protection not reached", metadata);
    }

    private static Result result(Action action, String reason, Map<String, Object> metadata) {
        return new Result(action, reason, Map.copyOf(metadata));
    }
}
