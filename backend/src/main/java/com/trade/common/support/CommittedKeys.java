package com.trade.common.support;

import org.springframework.cache.Cache;
import org.springframework.cache.concurrent.ConcurrentMapCache;
import org.springframework.cache.transaction.TransactionAwareCacheDecorator;

import java.util.function.Supplier;

/**
 * Per-owner hints for keys that have already been initialized. Only membership
 * survives a call. The caller supplies a fresh lookup in its own transaction.
 */
public final class CommittedKeys<K> {
    private static final int CLEAR_THRESHOLD = 1024;

    private final ConcurrentMapCache keys = new ConcurrentMapCache("committed-keys");
    private final Cache afterCommit = new TransactionAwareCacheDecorator(keys);

    public <T> T lookup(K key, Supplier<T> currentValue) {
        if (keys.get(key) == null) {
            return null;
        }
        T current = currentValue.get();
        if (current == null) {
            // A restore or deletion can invalidate a hint even if this transaction rolls back.
            keys.evictIfPresent(key);
        }
        return current;
    }

    public void remember(K key) {
        if (keys.getNativeCache().size() >= CLEAR_THRESHOLD) {
            afterCommit.clear();
        }
        afterCommit.put(key, Boolean.TRUE);
    }
}
