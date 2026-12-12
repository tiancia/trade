package com.trade.trading.domain.strategy;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class IntradayTechnicalPolicyTest {
    private final IntradayTechnicalPolicy policy = new IntradayTechnicalPolicy();

    @Test void priceProtectionIncludesExactStopAndTargetBoundaries() {
        var config = settings(IntradayTechnicalPolicy.Mode.TREND_PULLBACK);
        assertEquals(IntradayTechnicalPolicy.Action.EXIT, policy.priceProtection(99.4, config, 100).action());
        assertEquals(IntradayTechnicalPolicy.Action.EXIT, policy.priceProtection(101.8, config, 100).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, policy.priceProtection(100, config, 100).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, policy.priceProtection(98, config, 0).action());
    }
    private static IntradayTechnicalPolicy.Settings settings(IntradayTechnicalPolicy.Mode mode) {
        return new IntradayTechnicalPolicy.Settings(mode, 18, 20, 20, 72, 0.8, .001, .03, 2.5, .006, .018, .003);
    }
    private static TechnicalIndicators.Snapshot snapshot(double previousClose, double adx, double rsi, double close,
                                                          double middle, double previousLower, double high) {
        return new TechnicalIndicators.Snapshot(close, previousClose, 100, 99, 100, rsi, rsi - 2, 1,
                adx, middle, middle + 2, middle - 2, previousLower, high, 97, close + 1, close - 1, 1.5);
    }
    private IntradayTechnicalPolicy.Result evaluate(TechnicalIndicators.Snapshot s, IntradayTechnicalPolicy.Mode mode) {
        return policy.evaluate(s, settings(mode), false, 0, .0024, 1.5, .001);
    }

    @Test void independentSetupsEnterInAppropriateRegimes() {
        var trend = snapshot(99.8, 24, 55, 100.5, 102, 98, 102);
        assertEquals(IntradayTechnicalPolicy.Action.ENTER, evaluate(trend, IntradayTechnicalPolicy.Mode.TREND_PULLBACK).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(trend, IntradayTechnicalPolicy.Mode.VOLUME_BREAKOUT).action());
        var breakout = snapshot(100.5, 24, 62, 101, 100, 98, 100.8);
        assertEquals(IntradayTechnicalPolicy.Action.ENTER, evaluate(breakout, IntradayTechnicalPolicy.Mode.VOLUME_BREAKOUT).action());
        var range = snapshot(99, 15, 35, 100, 101.8, 99.1, 103);
        assertEquals(IntradayTechnicalPolicy.Action.ENTER, evaluate(range, IntradayTechnicalPolicy.Mode.RANGE_REVERSION).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(range, IntradayTechnicalPolicy.Mode.TREND_PULLBACK).action());
    }

    @Test void rejectsChasingInsufficientNetRewardAndInappropriateRegime() {
        var s = snapshot(100.5, 24, 62, 101, 100, 98, 100.8);
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, policy.evaluate(s, settings(IntradayTechnicalPolicy.Mode.VOLUME_BREAKOUT), false, 0, .015, 1.5, .001).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(snapshot(99, 25, 35, 100, 101.8, 99.1, 103), IntradayTechnicalPolicy.Mode.RANGE_REVERSION).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(snapshot(99, 15, 35, 100, 100.4, 99.1, 103), IntradayTechnicalPolicy.Mode.RANGE_REVERSION).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(snapshot(100.5, 24, 62, 103, 100, 98, 100.8), IntradayTechnicalPolicy.Mode.VOLUME_BREAKOUT).action());
    }

    @Test void exitsBeforeEntryFiltersAndDoesNotPyramid() {
        var config = settings(IntradayTechnicalPolicy.Mode.VOLUME_BREAKOUT);
        assertEquals(IntradayTechnicalPolicy.Action.EXIT, policy.evaluate(snapshot(100, 24, 62, 99, 100, 98, 100), config, true, 100, .0024, 1.5, .001).action());
        assertEquals(IntradayTechnicalPolicy.Action.EXIT, policy.evaluate(snapshot(100, 24, 62, 102, 100, 98, 100), config, true, 100, .0024, 1.5, .001).action());
        var hold = policy.evaluate(snapshot(100, 24, 62, 101, 100, 98, 100.8), config, true, 100, .0024, 1.5, .001);
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, hold.action());
        assertTrue(hold.reason().contains("no pyramiding"));
    }

    private static TechnicalIndicators.Snapshot rebound(double close, double previousRsi, double low,
                                                        double high, double middle) {
        return new TechnicalIndicators.Snapshot(close, 99, 101, 103, 102, 20, previousRsi, 1, 25,
                middle, middle + 4, middle - 4, middle - 5, 109, 99, high, low, 2);
    }

    @Test void recoveryRequiresFreshRsiCrossAndEnoughRoomToTheRollingMean() {
        var mode = IntradayTechnicalPolicy.Mode.RSI_RECOVERY;
        var crossed = rebound(100, 19, 99, 101, 104);
        var buy = evaluate(crossed, mode);
        assertEquals(IntradayTechnicalPolicy.Action.ENTER, buy.action());
        assertEquals(19.0, buy.metadata().get("previousRsi"));
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(rebound(100, 20, 99, 101, 104), mode).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(rebound(100, 19, 99, 101, 101), mode).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(snapshot(99, 25, 20, 100, 104, 99, 109), mode).action());
    }

    @Test void failedBreakdownRequiresStrictBreachReclaimAndUpperHalfClose() {
        var mode = IntradayTechnicalPolicy.Mode.FAILED_BREAKDOWN;
        var reclaimed = rebound(100, 18, 98, 102, 100.1);
        var buy = evaluate(reclaimed, mode);
        assertEquals(IntradayTechnicalPolicy.Action.ENTER, buy.action());
        assertEquals(104.0, buy.metadata().get("donchianMiddle"));
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(rebound(100, 18, 99, 101, 106), mode).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(rebound(99, 18, 98, 100, 106), mode).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(rebound(100, 18, 98, 103, 106), mode).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD, evaluate(rebound(103, 18, 98, 104, 106), mode).action());
        assertEquals(IntradayTechnicalPolicy.Action.HOLD,
                policy.evaluate(reclaimed, settings(mode), false, 0, .015, 1.5, .001).action());
    }

    @Test void reversionPositionsIgnoreSlowEmaAndExitAtTheirOwnMidpointOrStop() {
        for (var mode : new IntradayTechnicalPolicy.Mode[]{IntradayTechnicalPolicy.Mode.RSI_RECOVERY,
                IntradayTechnicalPolicy.Mode.FAILED_BREAKDOWN}) {
            var held = policy.evaluate(rebound(100, 18, 98, 102, 101), settings(mode), true, 100, .0024, 1.5, .001);
            assertEquals(IntradayTechnicalPolicy.Action.HOLD, held.action());
            var atMean = mode == IntradayTechnicalPolicy.Mode.RSI_RECOVERY
                    ? rebound(100, 18, 98, 102, 100) : rebound(104, 18, 98, 105, 107);
            var exit = policy.evaluate(atMean, settings(mode), true, atMean.close(), .0024, 1.5, .001);
            assertEquals(IntradayTechnicalPolicy.Action.EXIT, exit.action());
            assertTrue(exit.reason().contains("middle"));
            var stop = policy.evaluate(rebound(99, 18, 98, 102, 101), settings(mode), true, 100, .0024, 1.5, .001);
            assertTrue(stop.reason().contains("stop loss"));
        }
    }
}
