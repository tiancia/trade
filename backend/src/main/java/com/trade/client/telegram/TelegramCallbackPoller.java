package com.trade.client.telegram;

import com.trade.client.telegram.dto.TelegramCallbackQuery;
import com.trade.client.telegram.dto.TelegramUpdate;
import com.trade.client.telegram.dto.TelegramUser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Comparator;
import java.util.List;
import java.util.OptionalLong;
import java.util.UUID;
import java.util.function.BiFunction;

/** One explicitly requested batch. The caller controls scheduling and commits each decision. */
public final class TelegramCallbackPoller {
    private static final Logger log = LoggerFactory.getLogger(TelegramCallbackPoller.class);

    private final TelegramApi api;
    private final TelegramClientProperties client;
    private final TelegramPollingCursor cursor;
    private final Clock clock;
    private Long botId;

    public TelegramCallbackPoller(TelegramApi api, TelegramClientProperties client, TelegramPollingCursor cursor, Clock clock) {
        this.api = api;
        this.client = client;
        this.cursor = cursor;
        this.clock = clock;
    }

    public synchronized long identity() {
        if (botId == null) {
            TelegramUser bot = api.getMe();
            if (!bot.isBot() || bot.id() == null || bot.id() <= 0) {
                throw new IllegalStateException("Telegram review requires a bot identity");
            }
            botId = bot.id();
        }
        return botId;
    }

    public void pollOnce(BiFunction<Long, TelegramCallbackQuery, String> handle) {
        long identity = identity();
        // Concurrent calls in one JVM must compete for the lease too.
        String owner = UUID.randomUUID().toString();
        Instant started = now();
        OptionalLong acquired = cursor.acquirePolling(identity, owner, started, leaseUntil(started));
        if (acquired.isEmpty()) return;
        try {
            long offset = acquired.getAsLong();
            List<TelegramUpdate> batch = api.getUpdates(offset, 100, 0, List.of("callback_query"));
            for (TelegramUpdate update : batch.stream().sorted(Comparator.comparingLong(TelegramUpdate::updateId)).toList()) {
                long id = update.updateId();
                if (id < offset) continue;
                if (id == Long.MAX_VALUE) throw new IllegalStateException("Invalid Telegram update id");

                Instant current = now();
                if (!cursor.renewPolling(identity, owner, current, leaseUntil(current))) return;
                TelegramCallbackQuery callback = update.callbackQuery();
                String response = callback == null ? null : handle.apply(identity, callback);
                current = now();
                offset = id + 1;
                if (!cursor.advancePolling(identity, owner, offset, current, leaseUntil(current))) return;
                answer(callback, response);
            }
        } finally {
            cursor.releasePolling(identity, owner);
        }
    }

    private void answer(TelegramCallbackQuery callback, String response) {
        if (callback == null || callback.id() == null || callback.id().isBlank() || response == null) return;
        // A failed UI acknowledgement must not replay an already committed decision.
        try {
            api.answerCallbackQuery(callback.id(), response, false);
        } catch (RuntimeException ignored) {
            log.debug("Telegram review callback answer unavailable");
        }
    }

    private Instant now() {
        return clock.instant().truncatedTo(ChronoUnit.MICROS);
    }

    private Instant leaseUntil(Instant time) {
        return time.plusSeconds(Math.max(60L, (long) client.getRequestTimeoutSeconds() + 10));
    }
}
