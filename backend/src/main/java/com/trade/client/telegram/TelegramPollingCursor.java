package com.trade.client.telegram;

import java.time.Instant;
import java.util.OptionalLong;

/** The caller owns the durable offset and permits one active consumer per bot. */
public interface TelegramPollingCursor {
    OptionalLong acquirePolling(long botId, String owner, Instant now, Instant until);
    boolean renewPolling(long botId, String owner, Instant now, Instant until);
    boolean advancePolling(long botId, String owner, long nextOffset, Instant now, Instant until);
    void releasePolling(long botId, String owner);
}
