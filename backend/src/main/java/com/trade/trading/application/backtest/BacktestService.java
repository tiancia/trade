package com.trade.trading.application.backtest;

import com.trade.trading.application.strategy.ConfiguredTradingStrategy;
import com.trade.trading.application.strategy.IntradayTechnicalStrategy;
import com.trade.trading.application.strategy.TradingStrategyRegistry;
import com.trade.trading.domain.backtest.BacktestEquityPoint;
import com.trade.trading.domain.backtest.BacktestPolicy;
import com.trade.trading.domain.backtest.BacktestRequest;
import com.trade.trading.domain.backtest.BacktestRun;
import com.trade.trading.domain.backtest.BacktestStatus;
import com.trade.trading.domain.backtest.BacktestTrade;
import com.trade.trading.domain.risk.RiskRule;
import com.trade.trading.infrastructure.config.TradingProperties;
import com.trade.trading.port.HistoricalCandleSource;

import java.time.Instant;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;

@Component
public class BacktestService {
    private static final int MAX_PAGE_SIZE = 1_000;
    private static final int MAX_RETAINED_RUNS = 1_000;

    private final HistoricalCandleSource historicalCandleService;
    private final TradingStrategyRegistry strategyRegistry;
    private final TradingProperties properties;
    private final Executor executor;
    private final List<RiskRule> riskRules;
    private final ConcurrentMap<String, BacktestRun> runs = new ConcurrentHashMap<>();

    public BacktestService(
            HistoricalCandleSource historicalCandleService,
            TradingStrategyRegistry strategyRegistry,
            TradingProperties properties,
            @Qualifier("backtestExecutor") Executor executor
    ) {
        this(historicalCandleService, strategyRegistry, properties, executor, RiskRule.standardRules());
    }

    @Autowired
    public BacktestService(HistoricalCandleSource historicalCandleService, TradingStrategyRegistry strategyRegistry,
                           TradingProperties properties, @Qualifier("backtestExecutor") Executor executor,
                           @Qualifier("tradingRiskRules") List<RiskRule> riskRules) {
        this.historicalCandleService = historicalCandleService;
        this.strategyRegistry = strategyRegistry;
        this.properties = properties;
        this.executor = executor;
        this.riskRules = List.copyOf(riskRules);
    }

    public BacktestRun start(BacktestRequest request) {
        PreparedBacktest prepared = prepare(request);
        BacktestRun run = new BacktestRun()
                .setRunId(UUID.randomUUID().toString())
                .setRequest(prepared.request())
                .setStrategyConfigVersion(prepared.strategy().configuration().version())
                .setStrategyConfigSnapshot(prepared.strategy().configuration().params());
        retainRun(run);
        try {
            executor.execute(() -> execute(run, prepared.strategy()));
        } catch (RejectedExecutionException e) {
            fail(run, "Backtest queue is full; retry later");
        }
        return run;
    }

    public BacktestRun get(String runId) {
        BacktestRun run = runs.get(runId);
        if (run == null) {
            throw new IllegalArgumentException("Unknown backtest run: " + runId);
        }
        return run;
    }

    public List<BacktestRun> list(int offset, int limit) {
        List<BacktestRun> ordered = runs.values().stream()
                .sorted(Comparator.comparing(BacktestRun::getCreatedAt).reversed())
                .toList();
        return page(ordered, offset, limit);
    }

    public List<BacktestTrade> trades(String runId, int offset, int limit) {
        return page(get(runId).getTrades(), offset, limit);
    }

    public List<BacktestEquityPoint> equityCurve(String runId, int offset, int limit) {
        return page(get(runId).getEquityCurve(), offset, limit);
    }

    private void execute(BacktestRun run, ConfiguredTradingStrategy<?> configured) {
        run.setStartedAt(Instant.now()).setStatus(BacktestStatus.RUNNING);
        try {
            var candles = BacktestCandles.load(historicalCandleService, run.getRequest());
            new BacktestReplay(run, configured, properties, riskRules).play(candles);
            run.setCompletedAt(Instant.now()).setStatus(BacktestStatus.SUCCEEDED);
        } catch (Exception e) {
            fail(run, message(e));
        }
    }

    private PreparedBacktest prepare(BacktestRequest source) {
        String strategyId = BacktestPolicy.requireSelection(source, properties.isSpotInstrument());
        Map<String, Object> overrides = source.getParameterOverrides() == null ? Map.of()
                : Collections.unmodifiableMap(new LinkedHashMap<>(source.getParameterOverrides()));
        ConfiguredTradingStrategy<?> configured = strategyRegistry.configuredStrategy(strategyId, overrides);
        BacktestRequest normalized = BacktestPolicy.normalize(source, strategyId, properties.getInstId(), configured.bar(), overrides);
        if (IntradayTechnicalStrategy.TYPE.equals(configured.type())) {
            if (!"15m".equals(normalized.getBar())) {
                throw new IllegalArgumentException("Intraday technical backtests require bar=15m");
            }
            if (normalized.isIncludeUnconfirmed()) {
                throw new IllegalArgumentException("Intraday technical backtests require includeUnconfirmed=false");
            }
        }
        return new PreparedBacktest(normalized, configured);
    }

    private static <T> List<T> page(List<T> source, int offset, int limit) {
        int safeOffset = Math.max(offset, 0);
        int safeLimit = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);
        if (safeOffset >= source.size()) {
            return List.of();
        }
        int toIndex = Math.min(source.size(), safeOffset + safeLimit);
        return List.copyOf(source.subList(safeOffset, toIndex));
    }

    private static String message(Exception e) {
        return e.getMessage() == null || e.getMessage().isBlank()
                ? e.getClass().getSimpleName()
                : e.getMessage();
    }

    private void fail(BacktestRun run, String error) {
        run.setError(error)
                .setCompletedAt(Instant.now())
                .setStatus(BacktestStatus.FAILED);
    }

    private synchronized void retainRun(BacktestRun run) {
        int removeCount = runs.size() - MAX_RETAINED_RUNS + 1;
        if (removeCount > 0) {
            runs.values().stream()
                    .filter(existing -> existing.getStatus() == BacktestStatus.SUCCEEDED
                            || existing.getStatus() == BacktestStatus.FAILED)
                    .sorted(Comparator.comparing(BacktestRun::getCreatedAt))
                    .limit(removeCount)
                    .forEach(existing -> runs.remove(existing.getRunId(), existing));
        }
        if (runs.size() >= MAX_RETAINED_RUNS) {
            throw new IllegalArgumentException("Backtest capacity is full with active runs; retry later");
        }
        runs.put(run.getRunId(), run);
    }

    private record PreparedBacktest(
            BacktestRequest request,
            ConfiguredTradingStrategy<?> strategy
    ) {
    }

}
