package com.trade.trading.domain.backtest;

import com.trade.trading.domain.model.StrategyDecision;
import com.trade.trading.domain.model.TradingAction;
import org.junit.jupiter.api.Test;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import static org.junit.jupiter.api.Assertions.*;

class SimulatedPortfolioTest {
    @Test
    void aBuyRoundedToZeroCannotDebitCashOrChangeAnExistingPosition() {
        var portfolio = new SimulatedPortfolio(n("100"), n("0.001"), BigDecimal.ZERO);
        var candle = new SimulatedPortfolio.FillCandle("1700000000000", n("100"), n("100"));
        var tinyBuy = StrategyDecision.buy("test", n("0.000000000000000001"), "below precision");

        assertNull(portfolio.execute(tinyBuy, candle));
        assertDecimal("100", portfolio.getCash());
        assertDecimal("0", portfolio.getPositionCost());
        assertDecimal("0", portfolio.getTotalFees());

        var first = portfolio.execute(StrategyDecision.buy("test", n("10"), "entry"), candle);
        assertNull(portfolio.execute(tinyBuy, candle));
        assertEquals(first.cashAfter(), portfolio.getCash());
        assertEquals(first.baseAfter(), portfolio.getBase());
        assertEquals(first.fee(), portfolio.getTotalFees());
    }

    @Test
    void fillsAtOpenAndLiquidatesAtFinalCloseWithRealizedCost() {
        var portfolio = new SimulatedPortfolio(n("1000"), BigDecimal.ZERO, BigDecimal.ZERO);
        var candle = new SimulatedPortfolio.FillCandle("1700000000000", n("100"), n("120"));
        var buy = portfolio.execute(new StrategyDecision().setAction(TradingAction.BUY).setBuyQuoteAmount(n("500")), candle);
        assertEquals(FillPriceSource.OPEN, buy.fillPriceSource());
        assertDecimal("5", portfolio.getBase());
        assertDecimal("1100", portfolio.equity(n("120")));
        var sell = portfolio.closePosition("test", candle, "end");
        assertEquals(FillPriceSource.CLOSE, sell.fillPriceSource());
        assertDecimal("100", portfolio.getRealizedPnl());
        assertDecimal("0", portfolio.getPositionCost());
        assertDecimal("1100", portfolio.getCash());
    }

    @Test
    void feesAndSlippageDoNotAllowOverspending() {
        var portfolio = new SimulatedPortfolio(n("100"), n("0.01"), n("0.02"));
        portfolio.execute(new StrategyDecision().setAction(TradingAction.BUY).setBuyQuoteAmount(n("1000")),
                new SimulatedPortfolio.FillCandle("1700000000000", n("10"), n("10")));
        assertTrue(portfolio.getCash().signum() >= 0);
        assertTrue(portfolio.getBase().compareTo(n("10")) < 0);
        assertTrue(portfolio.getTotalFees().signum() > 0);
        assertDecimal("100", portfolio.getCash().add(portfolio.getPositionCost()));
    }

    @Test
    void fillsSignalOnProvidedNextCandleOpenWithFeeAndSlippage() {
        SimulatedPortfolio broker = new SimulatedPortfolio(new BigDecimal("1000"), new BigDecimal("0.001"), new BigDecimal("0.01"));
        StrategyDecision decision = new StrategyDecision()
                .setStrategyId("backtest")
                .setAction(TradingAction.BUY)
                .setReason("signal")
                .setBuyQuoteAmount(new BigDecimal("100"));

        BacktestTrade trade = broker.execute(decision, candle("2026-05-17T00:01:00Z", "100"));

        assertEquals(0, new BigDecimal("101").compareTo(trade.price()));
        assertEquals(1, broker.trades().size());
        assertEquals(1, broker.getBase().signum());
    }

    @Test
    void allocatesRemainingCostWhenPositionIsSoldInParts() {
        SimulatedPortfolio broker = new SimulatedPortfolio(
                new BigDecimal("1000"),
                BigDecimal.ZERO,
                BigDecimal.ZERO
        );
        broker.execute(
                new StrategyDecision()
                        .setStrategyId("backtest")
                        .setAction(TradingAction.BUY)
                        .setBuyQuoteAmount(new BigDecimal("200")),
                candle("2026-05-17T00:01:00Z", "100")
        );

        BacktestTrade firstSell = broker.execute(
                new StrategyDecision()
                        .setStrategyId("backtest")
                        .setAction(TradingAction.SELL)
                        .setSellBaseAmount(new BigDecimal("0.5")),
                candle("2026-05-17T00:02:00Z", "120")
        );
        BacktestTrade finalSell = broker.execute(
                new StrategyDecision()
                        .setStrategyId("backtest")
                        .setAction(TradingAction.SELL),
                candle("2026-05-17T00:03:00Z", "90")
        );

        assertNotNull(firstSell);
        assertNotNull(finalSell);
        assertEquals(0, new BigDecimal("10").compareTo(firstSell.realizedPnl()));
        assertEquals(0, new BigDecimal("-15").compareTo(finalSell.realizedPnl()));
        assertEquals(0, new BigDecimal("-5").compareTo(broker.getRealizedPnl()));
        assertEquals(0, BigDecimal.ZERO.compareTo(broker.getBase()));
        assertEquals(0, BigDecimal.ZERO.compareTo(broker.getPositionCost()));
    }

    @Test
    void forcedCloseUsesFinalCandleCloseAndRecordsFeesInPnl() {
        SimulatedPortfolio broker = new SimulatedPortfolio(
                new BigDecimal("1000"),
                new BigDecimal("0.01"),
                BigDecimal.ZERO
        );
        broker.execute(
                new StrategyDecision()
                        .setStrategyId("backtest")
                        .setAction(TradingAction.BUY)
                        .setBuyQuoteAmount(new BigDecimal("100")),
                candle("2026-05-17T00:01:00Z", "100", "100")
        );

        BacktestTrade close = broker.closePosition(
                "backtest",
                candle("2026-05-17T00:02:00Z", "105", "110"),
                "end"
        );

        assertNotNull(close);
        assertEquals(0, new BigDecimal("110").compareTo(close.price()));
        assertEquals(FillPriceSource.CLOSE, close.fillPriceSource());
        assertEquals(0, BigDecimal.ZERO.compareTo(broker.getBase()));
        assertEquals(1, broker.getTotalFees().signum());
        assertEquals(1, close.realizedPnl().signum());
    }

    private static SimulatedPortfolio.FillCandle candle(String ts, String open) {
        return candle(ts, open, open);
    }

    private static SimulatedPortfolio.FillCandle candle(String ts, String open, String close) {
        return new SimulatedPortfolio.FillCandle(String.valueOf(Instant.parse(ts).toEpochMilli()), n(open), n(close));
    }

    @Test
    void drawdownUsesRunningPeak() {
        var points = BacktestStatistics.withDrawdowns(List.of(point("100"), point("120"), point("90"), point("110")));
        assertDecimal("0.25", BacktestStatistics.maxDrawdown(points));
        assertDecimal("0", points.get(1).drawdown());
    }

    private static BacktestEquityPoint point(String equity) {
        return new BacktestEquityPoint(Instant.EPOCH, n("1"), n(equity), n("0"), n(equity), n("0"));
    }
    private static BigDecimal n(String value) { return new BigDecimal(value); }
    private static void assertDecimal(String expected, BigDecimal actual) { assertEquals(0, n(expected).compareTo(actual)); }
}
