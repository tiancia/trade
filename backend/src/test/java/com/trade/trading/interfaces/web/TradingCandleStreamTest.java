package com.trade.trading.interfaces.web;

import com.trade.client.okx.dto.CandleResp;
import com.trade.trading.application.event.TradingEvent;
import com.trade.trading.application.event.TradingEventHandlingResult;
import com.trade.trading.application.event.TradingEventSource;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TradingCandleStreamTest {
    @Test
    void onlyCurrentMarketObservationsAreEligibleForBrowserUpdates() {
        var stream = new TradingCandleStream(new SimpleMeterRegistry());
        try {
            var history = batch(TradingEventSource.OKX_REST_HISTORY);
            assertFalse(stream.supports(history));
            assertEquals(TradingEventHandlingResult.SKIPPED, stream.handle(history));
            assertTrue(stream.supports(batch(TradingEventSource.OKX_WEBSOCKET)));
            assertTrue(stream.supports(batch(TradingEventSource.OKX_REST_DECISION)));
            assertTrue(stream.supports(batch(TradingEventSource.OKX_REST_EVENT_FALLBACK)));
        } finally {
            stream.destroy();
        }
    }

    private static TradingEvent batch(TradingEventSource source) {
        return TradingEvent.candleBatch("BTC-USDT", source, null, "1m", List.of(new CandleResp()));
    }
}
