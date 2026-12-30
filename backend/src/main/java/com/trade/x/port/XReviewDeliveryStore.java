package com.trade.x.port;

import com.trade.client.telegram.TelegramPollingCursor;
import com.trade.x.domain.model.XReviewDelivery;

import java.time.Instant;
import java.util.Optional;

/** Durable delivery identities, decisions, and one polling cursor/lease per bot. */
public interface XReviewDeliveryStore extends TelegramPollingCursor {
    boolean reserve(XReviewDelivery delivery);
    Optional<XReviewDelivery> find(long botId, String id);
    Optional<XReviewDelivery> findForPost(long botId, String postId, int version);
    boolean markSent(long botId, String id, long messageId);
    void markUnknown(long botId, String id);
    boolean recordDecision(long botId, String id, String callbackId, boolean approved, String reviewer, Instant decidedAt);
    void finishDecision(long botId, String id, boolean applied);
}
