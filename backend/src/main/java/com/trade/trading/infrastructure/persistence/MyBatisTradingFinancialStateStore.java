package com.trade.trading.infrastructure.persistence;

import com.trade.common.support.CommittedKeys;
import com.trade.trading.domain.order.PositionAccounting;
import com.trade.trading.port.TradingFinancialStateStore;
import com.trade.trading.domain.model.TradingPositionState;
import com.trade.trading.domain.model.TradingRiskState;
import com.trade.trading.domain.order.SpotFillApplication;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.function.UnaryOperator;

/**
 * MySQL-backed financial state store.
 *
 * <p>Position updates and cumulative fill checkpoints are locked and committed
 * in one transaction. Replaying the same exchange snapshot therefore cannot
 * add the same fill to the position twice.</p>
 */
@Component
public class MyBatisTradingFinancialStateStore implements TradingFinancialStateStore {
    private static final String NET_POSITION = "net";

    private final CommittedKeys<Long> fillKeys = new CommittedKeys<>();
    private final CommittedKeys<List<String>> positionKeys = new CommittedKeys<>();
    private final CommittedKeys<String> riskKeys = new CommittedKeys<>();
    private final TradingFinancialStateMapper mapper;

    public MyBatisTradingFinancialStateStore(TradingFinancialStateMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    @Transactional
    public TradingPositionState getOrCreatePosition(
            String accountScope,
            String instId,
            BigDecimal seedQuantity,
            BigDecimal seedAverageCost
    ) {
        return toPositionState(lockPosition(accountScope, instId, seedQuantity, seedAverageCost));
    }

    @Override
    @Transactional
    public TradingPositionState recordBuy(
            String accountScope,
            String instId,
            BigDecimal quantity,
            BigDecimal averageCost
    ) {
        requirePositive(quantity, "buy quantity");
        requirePositive(averageCost, "buy average cost");
        TradingPositionRow row = lockPosition(accountScope, instId);
        applyBuy(row, quantity, quantity.multiply(averageCost));
        updatePosition(row);
        return toPositionState(row);
    }

    @Override
    @Transactional
    public TradingPositionState recordSell(
            String accountScope,
            String instId,
            BigDecimal quantity
    ) {
        requirePositive(quantity, "sell quantity");
        TradingPositionRow row = lockPosition(accountScope, instId);
        applySell(row, quantity, false);
        updatePosition(row);
        return toPositionState(row);
    }

    @Override
    @Transactional
    public TradingPositionState recordExchangePosition(
            String accountScope,
            String instId,
            BigDecimal exchangeQuantity,
            BigDecimal authoritativeQuantity,
            BigDecimal authoritativeAverageCost,
            Instant reconciledAt
    ) {
        TradingPositionRow row = lockPosition(accountScope, instId);
        applyPosition(row, toPositionState(row).reconcile(exchangeQuantity, authoritativeQuantity,
                authoritativeAverageCost, reconciledAt == null ? Instant.now() : reconciledAt));
        updatePosition(row);
        return toPositionState(row);
    }

    @Override
    @Transactional
    public TradingRiskState getOrCreateRiskState(String accountScope, TradingRiskState seed) {
        return toRiskState(lockRiskState(accountScope, seed));
    }

    @Override
    @Transactional
    public TradingRiskState saveRiskState(String accountScope, TradingRiskState riskState) {
        return saveRiskState(lockRiskState(accountScope, riskState), riskState);
    }

    @Override
    @Transactional
    public TradingRiskState updateRiskState(String accountScope, UnaryOperator<TradingRiskState> transition) {
        TradingRiskStateRow row = lockRiskState(accountScope, null);
        return saveRiskState(row, transition.apply(toRiskState(row)));
    }

    private TradingRiskState saveRiskState(TradingRiskStateRow row, TradingRiskState riskState) {
        Instant committedTradeTime = row.getLastTradeTime();
        copyRiskControlState(Objects.requireNonNull(riskState), row);
        if (committedTradeTime != null && (row.getLastTradeTime() == null
                || committedTradeTime.isAfter(row.getLastTradeTime()))) {
            row.setLastTradeTime(committedTradeTime);
        }
        row.setVersion(row.getVersion() + 1)
                .setUpdatedAt(Instant.now());
        if (mapper.updateRiskState(row) != 1) {
            throw new IllegalStateException("Trading risk state update lost: " + row.getAccountScope());
        }
        return toRiskState(row);
    }

    @Override
    @Transactional
    public TradingRiskState recordReconciliationSuccess(String accountScope, Instant reconciledAt) {
        lockRiskState(accountScope, null);
        Instant now = Instant.now();
        if (mapper.recordReconciliationSuccess(
                accountScope,
                reconciledAt == null ? now : reconciledAt,
                now
        ) != 1) {
            throw new IllegalStateException("Trading reconciliation state update lost: " + accountScope);
        }
        return requiredRiskState(accountScope);
    }

    @Override
    @Transactional
    public TradingRiskState recordReconciliationFailure(
            String accountScope,
            Instant reconciledAt,
            String error
    ) {
        lockRiskState(accountScope, null);
        Instant now = Instant.now();
        if (mapper.recordReconciliationFailure(
                accountScope,
                reconciledAt == null ? now : reconciledAt,
                error,
                now
        ) != 1) {
            throw new IllegalStateException("Trading reconciliation failure update lost: " + accountScope);
        }
        return requiredRiskState(accountScope);
    }

    @Override
    @Transactional
    public SpotFillApplication applyCumulativeSpotFill(
            long orderId,
            String accountScope,
            String instId,
            String side,
            BigDecimal cumulativeFilledSize,
            BigDecimal cumulativePositionQuantity,
            BigDecimal cumulativeQuoteCost,
            BigDecimal averageFillPrice,
            BigDecimal fee,
            String feeCcy,
            String exchangeState,
            Instant exchangeUpdatedAt,
            Instant filledAt
    ) {
        BigDecimal observedFill = zeroIfNull(cumulativeFilledSize);
        BigDecimal observedPosition = zeroIfNull(cumulativePositionQuantity);
        BigDecimal observedQuoteCost = zeroIfNull(cumulativeQuoteCost);
        if (observedFill.signum() <= 0) {
            return SpotFillApplication.unchanged();
        }
        if (observedPosition.signum() <= 0) {
            throw new IllegalStateException("A positive cumulative fill requires a positive net position quantity");
        }
        String normalizedSide = normalizeSide(side);

        OrderFillLedgerRow ledger = lockFillLedger(orderId, normalizedSide);
        if (!normalizedSide.equalsIgnoreCase(ledger.getSide())) {
            throw new IllegalStateException("Order side changed during reconciliation: orderId=" + orderId);
        }

        BigDecimal appliedFill = zeroIfNull(ledger.getCumulativeFilledSize());
        BigDecimal appliedPosition = zeroIfNull(ledger.getAppliedPositionQuantity());
        BigDecimal appliedQuoteCost = zeroIfNull(ledger.getAppliedQuoteCost());
        var delta = PositionAccounting.cumulativeDelta(observedFill, observedPosition, observedQuoteCost,
                appliedFill, appliedPosition, appliedQuoteCost);
        if (!delta.changed()) { return SpotFillApplication.unchanged(); }
        BigDecimal positionDelta = delta.quantity();
        BigDecimal quoteCostDelta = delta.quoteCost();
        TradingPositionRow position = lockPosition(accountScope, instId);
        boolean openedPosition = "buy".equals(normalizedSide) && zeroIfNull(position.getQuantity()).signum() == 0;
        BigDecimal realizedPnlDelta = "sell".equals(normalizedSide)
                ? quoteCostDelta.subtract(positionDelta.multiply(zeroIfNull(position.getAverageCost()))) : BigDecimal.ZERO;
        boolean firstApplication = appliedPosition.signum() == 0;
        PositionAccounting.requireMonotonicDelta(normalizedSide, positionDelta, quoteCostDelta);
        if ("buy".equals(normalizedSide)) {
            applyBuy(position, positionDelta, quoteCostDelta);
        } else {
            // A live ledger may not reduce more managed quantity than it owns.
            // Failing the transaction is safer than silently hiding a drift.
            applySell(position, positionDelta, true);
        }
        updatePosition(position);

        // Trade time is a capital fact, independent of optional risk counters.
        // Commit every advancing partial fill with its position and checkpoint.
        lockRiskState(accountScope, null);
        Instant now = Instant.now();
        if (mapper.recordTradeTime(accountScope, filledAt, now) != 1) {
            throw new IllegalStateException("Trading last-trade time update lost: " + accountScope);
        }

        ledger.setCumulativeFilledSize(observedFill)
                .setAppliedPositionQuantity(observedPosition)
                .setAppliedQuoteCost(observedQuoteCost)
                .setAverageFillPrice(zeroIfNull(averageFillPrice))
                .setFee(zeroIfNull(fee))
                .setFeeCcy(feeCcy)
                .setExchangeState(exchangeState)
                .setExchangeUpdatedAt(exchangeUpdatedAt)
                .setVersion(ledger.getVersion() + 1)
                .setUpdatedAt(Instant.now());
        if (mapper.updateFillLedger(ledger) != 1) {
            throw new IllegalStateException("Order fill ledger update lost: " + orderId);
        }
        return new SpotFillApplication(true, firstApplication, positionDelta, openedPosition,
                "sell".equals(normalizedSide) && zeroIfNull(position.getQuantity()).signum() == 0, realizedPnlDelta);
    }

    private OrderFillLedgerRow lockFillLedger(long orderId, String side) {
        OrderFillLedgerRow ledger = fillKeys.lookup(orderId, () -> mapper.lockFillLedger(orderId));
        if (ledger == null) {
            Instant now = Instant.now();
            mapper.insertFillLedgerIfAbsent(new OrderFillLedgerRow()
                    .setOrderId(orderId)
                    .setSide(side)
                    .setCumulativeFilledSize(BigDecimal.ZERO)
                    .setAppliedPositionQuantity(BigDecimal.ZERO)
                    .setAppliedQuoteCost(BigDecimal.ZERO)
                    .setVersion(0)
                    .setCreatedAt(now)
                    .setUpdatedAt(now));
            fillKeys.remember(orderId);
            ledger = mapper.lockFillLedger(orderId);
        }
        if (ledger == null) {
            throw new IllegalStateException("Order fill ledger cannot be locked: " + orderId);
        }
        return ledger;
    }

    private TradingPositionRow lockPosition(String accountScope, String instId) {
        return lockPosition(accountScope, instId, BigDecimal.ZERO, BigDecimal.ZERO);
    }

    private TradingPositionRow lockPosition(
            String accountScope,
            String instId,
            BigDecimal seedQuantity,
            BigDecimal seedAverageCost
    ) {
        var seed = TradingPositionState.seed(accountScope, instId, seedQuantity, seedAverageCost);
        var key = List.of(accountScope, instId);
        TradingPositionRow row = positionKeys.lookup(key, () -> mapper.lockPosition(accountScope, instId));
        if (row == null) {
            Instant now = Instant.now();
            mapper.insertPositionIfAbsent(new TradingPositionRow()
                    .setAccountScope(accountScope)
                    .setInstId(instId)
                    .setPositionSide(NET_POSITION)
                    .setQuantity(seed.getQuantity())
                    .setAverageCost(seed.getAverageCost())
                    .setVersion(0)
                    .setCreatedAt(now)
                    .setUpdatedAt(now));
            positionKeys.remember(key);
            row = mapper.lockPosition(accountScope, instId);
        }
        if (row == null) {
            throw new IllegalStateException("Trading position cannot be locked: " + accountScope + "/" + instId);
        }
        return row;
    }

    private TradingRiskStateRow lockRiskState(String accountScope, TradingRiskState seed) {
        TradingRiskStateRow row = riskKeys.lookup(accountScope, () -> mapper.lockRiskState(accountScope));
        if (row == null) {
            TradingRiskState safe = seed == null ? new TradingRiskState() : seed;
            Instant now = Instant.now();
            TradingRiskStateRow initial = new TradingRiskStateRow()
                    .setAccountScope(accountScope)
                    .setVersion(0)
                    .setCreatedAt(now)
                    .setUpdatedAt(now)
                    .setConsecutiveReconciliationFailures(safe.getConsecutiveReconciliationFailures())
                    .setLastReconciliationAt(parseInstant(safe.getLastReconciliationAt()))
                    .setLastReconciliationError(safe.getLastReconciliationError());
            copyRiskControlState(safe, initial);
            mapper.insertRiskStateIfAbsent(initial);
            riskKeys.remember(accountScope);
            row = mapper.lockRiskState(accountScope);
        }
        if (row == null) {
            throw new IllegalStateException("Trading risk state cannot be locked: " + accountScope);
        }
        return row;
    }

    private void updatePosition(TradingPositionRow row) {
        row.setUpdatedAt(Instant.now());
        if (mapper.updatePosition(row) != 1) {
            throw new IllegalStateException(
                    "Trading position update lost: " + row.getAccountScope() + "/" + row.getInstId()
            );
        }
    }

    private static void applyBuy(TradingPositionRow row, BigDecimal quantityDelta, BigDecimal quoteCostDelta) {
        applyPosition(row, toPositionState(row).buy(quantityDelta, quoteCostDelta));
    }

    private static void applySell(TradingPositionRow row, BigDecimal quantityDelta, boolean strict) {
        var current = toPositionState(row);
        applyPosition(row, strict ? current.applySellFill(quantityDelta) : current.sell(quantityDelta));
    }

    private static TradingPositionState toPositionState(TradingPositionRow row) {
        return TradingPositionState.restore(row.getAccountScope(), row.getInstId(), row.getPositionSide(),
                row.getQuantity(), row.getAverageCost(), row.getExchangeQuantity(), row.getLastReconciledAt(), row.getVersion());
    }

    private static void applyPosition(TradingPositionRow row, TradingPositionState next) {
        row.setQuantity(next.getQuantity()).setAverageCost(next.getAverageCost())
                .setExchangeQuantity(next.getExchangeQuantity()).setLastReconciledAt(next.getLastReconciledAt())
                .setVersion(next.getVersion());
    }

    private TradingRiskState requiredRiskState(String accountScope) {
        TradingRiskStateRow row = mapper.findRiskState(accountScope);
        if (row == null) {
            throw new IllegalStateException("Trading risk state not found: " + accountScope);
        }
        return toRiskState(row);
    }

    private static void copyRiskControlState(TradingRiskState safe, TradingRiskStateRow target) {
        target.setCurrentEquity(zeroIfNull(safe.getCurrentEquity()))
                .setEquityHighWatermark(zeroIfNull(safe.getEquityHighWatermark()))
                .setDayStartEquity(zeroIfNull(safe.getDayStartEquity()))
                .setDayStartDate(safe.getDayStartDate())
                .setConsecutiveLosses(safe.getConsecutiveLosses())
                .setOpenTradeRealizedPnl(safe.getOpenTradeRealizedPnl())
                .setClosedTradeAccountingVersion(safe.getClosedTradeAccountingVersion())
                .setLossCooldownUntil(parseInstant(safe.getLossCooldownUntil()))
                .setLastTradeTime(parseInstant(safe.getLastTradeTime()))
                .setConsecutiveOpenActions(safe.getConsecutiveOpenActions())
                .setLastRiskReason(safe.getLastRiskReason());
    }

    private static TradingRiskState toRiskState(TradingRiskStateRow row) {
        return new TradingRiskState()
                .setCurrentEquity(zeroIfNull(row.getCurrentEquity()))
                .setEquityHighWatermark(zeroIfNull(row.getEquityHighWatermark()))
                .setDayStartEquity(zeroIfNull(row.getDayStartEquity()))
                .setDayStartDate(row.getDayStartDate())
                .setConsecutiveLosses(row.getConsecutiveLosses())
                .setOpenTradeRealizedPnl(row.getOpenTradeRealizedPnl())
                .setClosedTradeAccountingVersion(row.getClosedTradeAccountingVersion())
                .setLossCooldownUntil(formatInstant(row.getLossCooldownUntil()))
                .setLastTradeTime(formatInstant(row.getLastTradeTime()))
                .setConsecutiveOpenActions(row.getConsecutiveOpenActions())
                .setLastRiskReason(row.getLastRiskReason())
                .setConsecutiveReconciliationFailures(row.getConsecutiveReconciliationFailures())
                .setLastReconciliationAt(formatInstant(row.getLastReconciliationAt()))
                .setLastReconciliationError(row.getLastReconciliationError());
    }

    private static String normalizeSide(String side) {
        if ("buy".equalsIgnoreCase(side)) {
            return "buy";
        }
        if ("sell".equalsIgnoreCase(side)) {
            return "sell";
        }
        throw new IllegalArgumentException("Unsupported spot order side: " + side);
    }

    private static void requirePositive(BigDecimal value, String name) {
        if (value == null || value.signum() <= 0) {
            throw new IllegalArgumentException(name + " must be positive");
        }
    }

    private static BigDecimal zeroIfNull(BigDecimal value) {
        return value == null ? BigDecimal.ZERO : value;
    }

    private static Instant parseInstant(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return Instant.parse(value);
    }

    private static String formatInstant(Instant value) {
        return value == null ? null : value.toString();
    }
}
