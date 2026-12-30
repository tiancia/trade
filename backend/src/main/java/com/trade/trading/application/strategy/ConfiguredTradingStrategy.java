package com.trade.trading.application.strategy;

import com.trade.trading.domain.model.StrategyConfigurationVersion;
import com.trade.trading.domain.model.StrategyDecision;
import com.trade.trading.infrastructure.config.TradingProperties;

public record ConfiguredTradingStrategy<C extends StrategyConfig>(
        String id,
        String type,
        String bar,
        TradingStrategy<C> strategy,
        C config,
        TradingProperties.StrategyInstanceProperties source,
        StrategyConfigurationVersion configuration
) {
    public StrategyDecision evaluate(StrategyEvaluationContext context) {
        StrategyDecision decision = strategy.evaluate(context, config);
        if (decision == null) return StrategyDecision.hold(id, "Strategy returned null decision");
        if (decision.getStrategyId() == null || decision.getStrategyId().isBlank()) {
            decision.setStrategyId(id);
        }
        return decision;
    }
}
