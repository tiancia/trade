package com.trade.trading.application.backtest;

import com.trade.client.okx.dto.AccountBalanceResp;
import com.trade.client.okx.dto.BalanceDetail;
import com.trade.client.okx.dto.CandleResp;
import com.trade.client.okx.dto.InstrumentInfoResp;
import com.trade.client.okx.dto.TickerResp;
import com.trade.common.support.TradingMath;
import com.trade.trading.application.execution.OrderSizingService;
import com.trade.trading.application.market.CandleFreshness;
import com.trade.trading.application.market.TradingDecisionContext;
import com.trade.trading.application.market.TradingMarketInputs;
import com.trade.trading.application.risk.RiskInputs;
import com.trade.trading.application.strategy.ConfiguredTradingStrategy;
import com.trade.trading.application.strategy.IntradayTechnicalStrategyConfig;
import com.trade.trading.application.strategy.StrategyEvaluationContext;
import com.trade.trading.domain.backtest.BacktestEquityPoint;
import com.trade.trading.domain.backtest.BacktestPolicy;
import com.trade.trading.domain.backtest.BacktestRequest;
import com.trade.trading.domain.backtest.BacktestRun;
import com.trade.trading.domain.backtest.BacktestStatistics;
import com.trade.trading.domain.backtest.BacktestTrade;
import com.trade.trading.domain.backtest.SimulatedPortfolio;
import com.trade.trading.domain.model.OrderSizing;
import com.trade.trading.domain.model.StrategyDecision;
import com.trade.trading.domain.model.TradingAction;
import com.trade.trading.domain.model.TradingRiskState;
import com.trade.trading.domain.model.TradingState;
import com.trade.trading.domain.risk.RiskContext;
import com.trade.trading.domain.risk.RiskPolicy;
import com.trade.trading.domain.risk.RiskRule;
import com.trade.trading.domain.risk.RiskStateTransitions;
import com.trade.trading.infrastructure.config.TradingProperties;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/** Mutable simulation state is private to one queued run. */
final class BacktestReplay {
    private final BacktestRun run;
    private final BacktestRequest request;
    private final ConfiguredTradingStrategy<?> strategy;
    private final TradingProperties properties;
    private final List<RiskRule> riskRules;
    private final RiskPolicy riskPolicy;
    private final RiskStateTransitions transitions;
    private final OrderSizingService sizing;
    private final SimulatedPortfolio portfolio;
    private final String baseCcy;
    private final String quoteCcy;
    private TradingRiskState riskState = new TradingRiskState();

    BacktestReplay(BacktestRun run, ConfiguredTradingStrategy<?> strategy,
                   TradingProperties properties, List<RiskRule> riskRules) {
        this.run = run;
        this.request = run.getRequest();
        this.strategy = strategy;
        this.properties = properties;
        this.riskRules = riskRules;
        this.riskPolicy = RiskInputs.policy(properties.getRisk());
        this.transitions = new RiskStateTransitions(riskPolicy);
        this.sizing = new OrderSizingService(properties);
        this.portfolio = new SimulatedPortfolio(request.getInitialCash(), request.getFeeRate(), request.getSlippageRate());
        String[] pair = request.getInstId().split("-", 2);
        this.baseCcy = pair[0];
        this.quoteCcy = pair[1];
    }

    void play(List<CandleResp> candles) {
        CandleResp first = candles.getFirst();
        CandleResp last = candles.getLast();
        run.setCandleCount(candles.size()).setProcessedCandleCount(1)
                .setFirstCandleAt(candleTime(first)).setLastCandleAt(candleTime(last));

        var curve = new ArrayList<BacktestEquityPoint>(candles.size());
        curve.add(equityPoint(first));
        long interval = BacktestPolicy.barDurationMillis(request.getBar());
        int windowLimit = strategy.config() instanceof IntradayTechnicalStrategyConfig intraday
                ? intraday.warmupCandles() : candles.size();
        for (int i = 1; i < candles.size(); i++) {
            // The immutable view ends at the signal candle. Fills use only the following open.
            var window = candles.subList(Math.max(0, i - windowLimit), i).reversed();
            var evaluatedAt = candleTime(window.getFirst()).plusMillis(interval);
            var market = context(window, evaluatedAt);
            executeSignal(market, evaluatedAt, candles.get(i));
            curve.add(equityPoint(candles.get(i)));
            run.setProcessedCandleCount(i + 1);
        }
        if (request.isForceCloseAtEnd()) {
            portfolio.closePosition(strategy.id(), fillCandle(last), "Forced close at end of backtest");
            curve.set(curve.size() - 1, equityPoint(last));
        }
        publishResults(curve);
    }

    private void executeSignal(TradingDecisionContext market, Instant evaluatedAt, CandleResp nextCandle) {
        // Sample equity even on HOLD to preserve peaks and daily loss references.
        riskState = transitions.refresh(riskState, TradingMarketInputs.estimatedEquity(market), evaluatedAt);
        market.getTradingState().setRiskState(riskState);
        StrategyDecision decision = strategy.evaluate(new StrategyEvaluationContext()
                .setStrategyId(strategy.id()).setBar(request.getBar())
                .setMarketContext(market).setProperties(properties)
                .setEvaluationFeeRate(request.getFeeRate())
                .setEvaluationSlippageRate(request.getSlippageRate())
                .setEvaluatedAt(evaluatedAt));
        if (decision.isHold() || blocked(decision, market, evaluatedAt)) return;

        StrategyDecision order = sizedOrder(decision, market);
        if (order == null) return;
        boolean wasFlat = portfolio.getBase().signum() == 0;
        BacktestTrade trade = portfolio.execute(order, fillCandle(nextCandle));
        if (trade != null) {
            riskState = transitions.filled(riskState, trade.action(), portfolio.equity(trade.price()),
                    trade.action() == TradingAction.BUY && wasFlat,
                    trade.action() == TradingAction.SELL && portfolio.getBase().signum() == 0,
                    trade.realizedPnl(), trade.timestamp(), true);
        }
    }

    private boolean blocked(StrategyDecision decision, TradingDecisionContext market, Instant evaluatedAt) {
        if (!riskPolicy.isEnabled()) return false;
        RiskContext risk = new RiskContext().setDecision(decision)
                .setPolicy(riskPolicy).setRiskState(riskState)
                .setSpotInstrument(true).setCurrentEquity(riskState.getCurrentEquity())
                .setLastPrice(TradingMarketInputs.lastPrice(market)).setNow(evaluatedAt);
        return riskRules.stream().anyMatch(rule -> rule.evaluate(risk).isPresent());
    }

    private StrategyDecision sizedOrder(StrategyDecision decision, TradingDecisionContext market) {
        OrderSizing size = switch (decision.getAction()) {
            case BUY -> sizing.buySize(decision, market);
            case SELL -> sizing.sellSize(decision, market, portfolio.getBase());
            default -> null;
        };
        if (size == null || !size.isExecutable()) return null;
        BigDecimal amount = new BigDecimal(size.getSize());
        return decision.getAction() == TradingAction.BUY
                ? StrategyDecision.buy(decision.getStrategyId(), amount, decision.getReason())
                : StrategyDecision.sell(decision.getStrategyId(), amount, decision.getReason());
    }

    private void publishResults(List<BacktestEquityPoint> curve) {
        List<BacktestTrade> trades = portfolio.trades().stream().map(trade -> trade.withRunId(run.getRunId())).toList();
        var completedCurve = BacktestStatistics.withDrawdowns(curve);
        var statistics = BacktestStatistics.statistics(trades);
        BigDecimal finalMark = curve.getLast().markPrice();
        BigDecimal finalEquity = portfolio.equity(finalMark);

        run.setTrades(trades)
                .setEquityCurve(completedCurve)
                .setTradeCount(trades.size())
                .setClosedTradeCount(statistics.closedTrades())
                .setClosedTradesPerDay(closedTradesPerDay(statistics.closedTrades(), request))
                .setWinningTradeCount(statistics.wins())
                .setLosingTradeCount(statistics.losses())
                .setFinalEquity(finalEquity)
                .setFinalCash(portfolio.getCash())
                .setFinalBaseAmount(portfolio.getBase())
                .setTotalReturn(TradingMath.percentChange(finalEquity, request.getInitialCash()))
                .setBenchmarkReturn(TradingMath.percentChange(
                        finalMark,
                        curve.getFirst().markPrice()
                ))
                .setMaxDrawdown(BacktestStatistics.maxDrawdown(completedCurve))
                .setWinRate(statistics.winRate())
                .setProfitFactor(statistics.profitFactor())
                .setTotalFees(portfolio.getTotalFees())
                .setRealizedPnl(portfolio.getRealizedPnl())
                .setUnrealizedPnl(portfolio.unrealizedPnl(finalMark));
    }

    private TradingDecisionContext context(List<CandleResp> windowNewestFirst, Instant evaluatedAt) {
        String bar = request.getBar();
        BigDecimal close = TradingMath.decimal(windowNewestFirst.getFirst().getClose());
        TickerResp ticker = new TickerResp();
        ticker.setInstId(request.getInstId());
        ticker.setInstType("SPOT");
        ticker.setLast(TradingMath.plain(close));

        // History has no product limits. Only use the requested pair and application caps.
        InstrumentInfoResp instrument = new InstrumentInfoResp();
        instrument.setInstId(request.getInstId());
        instrument.setInstType("SPOT");
        instrument.setBaseCcy(baseCcy);
        instrument.setQuoteCcy(quoteCcy);

        BalanceDetail base = new BalanceDetail();
        base.setCcy(baseCcy);
        base.setAvailBal(TradingMath.plain(portfolio.getBase()));

        BalanceDetail quote = new BalanceDetail();
        quote.setCcy(quoteCcy);
        quote.setAvailBal(TradingMath.plain(portfolio.getCash()));

        AccountBalanceResp account = new AccountBalanceResp();
        account.setTotalEq(TradingMath.plain(portfolio.equity(close)));

        TradingState state = new TradingState()
                .setTrackedBaseAmount(portfolio.getBase())
                .setAverageCost(portfolio.getAverageCost())
                .setUpdatedAt(evaluatedAt.toString());

        return new TradingDecisionContext()
                .setTicker(ticker)
                .setAccountBalance(account)
                .setBaseBalance(base)
                .setQuoteBalance(quote)
                .setInstrument(instrument)
                .setOneMinuteCandles("1m".equalsIgnoreCase(bar) ? windowNewestFirst : List.of())
                .setFiveMinuteCandles("5m".equalsIgnoreCase(bar) ? windowNewestFirst : List.of())
                .setFifteenMinuteCandles("15m".equalsIgnoreCase(bar) ? windowNewestFirst : List.of())
                .setTradingState(state);
    }

    private static BigDecimal closedTradesPerDay(int closedTrades, BacktestRequest request) {
        Duration duration = Duration.between(request.getFrom(), request.getTo());
        BigDecimal seconds = BigDecimal.valueOf(duration.getSeconds())
                .add(BigDecimal.valueOf(duration.getNano(), 9));
        return BigDecimal.valueOf(closedTrades).multiply(BigDecimal.valueOf(86_400))
                .divide(seconds, 10, RoundingMode.HALF_UP);
    }

    private static SimulatedPortfolio.FillCandle fillCandle(CandleResp candle) {
        return new SimulatedPortfolio.FillCandle(candle.getTs(),
                TradingMath.decimal(candle.getOpen()), TradingMath.decimal(candle.getClose()));
    }

    private BacktestEquityPoint equityPoint(CandleResp candle) {
        BigDecimal mark = TradingMath.decimal(candle.getClose());
        return new BacktestEquityPoint(
                candleTime(candle),
                mark,
                portfolio.getCash(),
                portfolio.getBase(),
                portfolio.equity(mark),
                BigDecimal.ZERO
        );
    }

    private static Instant candleTime(CandleResp candle) {
        return Instant.ofEpochMilli(CandleFreshness.timestampMillis(candle));
    }
}
