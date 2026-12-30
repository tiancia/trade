package com.trade.client.telegram;

import com.trade.client.telegram.dto.TelegramCallbackQuery;
import com.trade.client.telegram.dto.TelegramUpdate;
import com.trade.client.telegram.dto.TelegramUser;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.OptionalLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class TelegramCallbackPollerTest {
    @Test
    void deduplicatesInOrderAndStopsBeforeReplyingIfTheCursorCommitFails() {
        var api = mock(TelegramApi.class);
        var cursor = mock(TelegramPollingCursor.class);
        var now = Instant.parse("2026-10-03T12:00:00Z");
        var until = now.plusSeconds(60);
        var poller = new TelegramCallbackPoller(api, new TelegramClientProperties(), cursor, Clock.fixed(now, ZoneOffset.UTC));
        when(api.getMe()).thenReturn(new TelegramUser(10L, true, "bot", null, null));
        when(cursor.acquirePolling(eq(10L), anyString(), eq(now), eq(until))).thenReturn(OptionalLong.of(20));
        when(cursor.renewPolling(eq(10L), anyString(), eq(now), eq(until))).thenReturn(true);
        when(api.getUpdates(20L, 100, 0, List.of("callback_query")))
                .thenReturn(List.of(update(23), update(22), update(19), update(20), update(20)));
        when(cursor.advancePolling(eq(10L), anyString(), eq(21L), eq(now), eq(until))).thenReturn(true);
        when(cursor.advancePolling(eq(10L), anyString(), eq(23L), eq(now), eq(until))).thenReturn(false);

        var processed = new ArrayList<String>();
        poller.pollOnce((botId, callback) -> {
            processed.add(callback.id());
            return "done";
        });

        assertEquals(List.of("20", "22"), processed);
        var order = inOrder(cursor, api);
        order.verify(cursor).advancePolling(eq(10L), anyString(), eq(21L), eq(now), eq(until));
        order.verify(api).answerCallbackQuery("20", "done", false);
        order.verify(cursor).advancePolling(eq(10L), anyString(), eq(23L), eq(now), eq(until));
        order.verify(cursor).releasePolling(eq(10L), anyString());
        verify(api, never()).answerCallbackQuery("22", "done", false);
    }

    private static TelegramUpdate update(long id) {
        return new TelegramUpdate(id, null, new TelegramCallbackQuery(Long.toString(id), null, null, null, null, null));
    }
}
