package com.trade.weibo.port;

import com.trade.client.telegram.TelegramPollingCursor;
import com.trade.weibo.domain.model.WeiboReviewDelivery;

import java.time.Instant;
import java.util.Optional;

/** Durable delivery identities, decisions, and one polling cursor/lease per bot. */
public interface WeiboReviewDeliveryStore extends TelegramPollingCursor {
    boolean reserve(WeiboReviewDelivery delivery);
    Optional<WeiboReviewDelivery> find(long botId, String id);
    Optional<WeiboReviewDelivery> findForPost(long botId, String postId, int version);
    boolean markSent(long botId, String id, long messageId);
    void markUnknown(long botId, String id);
    boolean recordDecision(long botId, String id, String callbackId, boolean approved, String reviewer, Instant decidedAt);
    void finishDecision(long botId, String id, boolean applied);
}
