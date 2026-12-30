package com.trade.trading.infrastructure.persistence;

import com.trade.client.okx.OkxApi;
import com.trade.client.okx.dto.CandleResp;
import com.trade.client.okx.dto.OkxResponse;
import com.trade.trading.application.backtest.BacktestService;
import com.trade.trading.application.strategy.ThresholdEventStrategy;
import com.trade.trading.application.strategy.TradingStrategyRegistry;
import com.trade.trading.domain.backtest.BacktestRequest;
import com.trade.trading.domain.backtest.BacktestStatus;
import com.trade.trading.infrastructure.config.TradingProperties;
import com.trade.trading.infrastructure.market.HistoricalCandleService;
import com.trade.trading.port.OkxMarketDataStore;
import com.trade.trading.port.TradingEventPublisher;
import org.h2.jdbcx.JdbcDataSource;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Executes the module's real DDL and mapper SQL offline, preserving business uniqueness and references. */
class TradingAutoIncrementSchemaTest {
    @Test
    void confirmedCandlesSurviveLateBatchUpdatesAndConcurrentInsertFallbacks() throws Exception {
        try (var session = candleFactory(initializedDataSource()).openSession(true)) {
            var mapper = session.getMapper(OkxCandleCacheMapper.class);
            long t = 1710000000000L;
            mapper.upsertBatch(List.of(candle(t, "100", "1"), candle(t + 60000, "101", "0")));
            mapper.updateBatch("BTC-USDT", "1m", List.of(
                    candle(t, "90", "0"), candle(t + 60000, "102", "1")));
            var updated = mapper.findRange("BTC-USDT", "1m", t, t + 60000);
            assertEquals(0, new BigDecimal("100").compareTo(updated.getFirst().getClose()));
            assertEquals("1", updated.getFirst().getConfirm());
            assertEquals(0, new BigDecimal("102").compareTo(updated.getLast().getClose()));

            // A second writer could have inserted either timestamp since the existence check.
            mapper.upsertBatch(List.of(candle(t, "91", null), candle(t + 60000, "103", "1")));
            mapper.upsert(candle(t + 60000, "92", "0"));
            var replayed = mapper.findRange("BTC-USDT", "1m", t, t + 60000);
            assertEquals(0, new BigDecimal("100").compareTo(replayed.getFirst().getClose()));
            assertEquals(0, new BigDecimal("103").compareTo(replayed.getLast().getClose()));
            assertEquals("1", replayed.getLast().getConfirm());
        }
    }

    @Test
    void aFormingCandleCannotDisplaceAConfirmedCloseWithinTheSameBatch() throws Exception {
        try (var session = candleFactory(initializedDataSource()).openSession(true)) {
            var mapper = session.getMapper(OkxCandleCacheMapper.class);
            var store = new MyBatisOkxMarketDataStore(mock(OkxMarketSnapshotMapper.class), mapper, new TradingProperties());
            long t = 1710000000000L;
            var closed = confirmedCandle(Instant.ofEpochMilli(t), "100", "12");
            assertEquals(OkxMarketDataStore.SaveResult.SAVED,
                    store.saveCandlesWithResult("BTC-USDT", "1m", List.of(closed, observation(t, "90"))));

            var saved = mapper.findRange("BTC-USDT", "1m", t, t).getFirst();
            assertEquals("1", saved.getConfirm());
            assertEquals(0, new BigDecimal("100").compareTo(saved.getClose()));
            assertEquals(0, new BigDecimal("12").compareTo(saved.getVol()));
        }
    }

    @Test
    void candleUpsertsKeepOneGeneratedIdPerInstrumentBarAndTimestamp() throws Exception {
        var dataSource = initializedDataSource();
        try (var connection = dataSource.getConnection()) {
            var jdbc = new JdbcTemplate(dataSource);
            try (var session = candleFactory(dataSource).openSession(true)) {
                var mapper = session.getMapper(OkxCandleCacheMapper.class);
                long timestamp = 1710000000000L;
                mapper.upsert(candle(timestamp, "65000", "0"));
                Long firstId = jdbc.queryForObject("SELECT id FROM okx_candle_cache", Long.class);
                assertTrue(firstId > 0);

                mapper.upsert(candle(timestamp, "65001", "1"));
                assertEquals(firstId, jdbc.queryForObject("SELECT id FROM okx_candle_cache", Long.class));
                mapper.upsertBatch(List.of(
                        candle(timestamp, "65002", "1"),
                        candle(timestamp + 60000, "65003", "1")));

                assertEquals(2, jdbc.queryForObject("SELECT COUNT(*) FROM okx_candle_cache", Integer.class));
                assertEquals(firstId, jdbc.queryForObject(
                        "SELECT id FROM okx_candle_cache WHERE ts = ?", Long.class, timestamp));
                assertTrue(jdbc.queryForObject(
                        "SELECT id FROM okx_candle_cache WHERE ts = ?", Long.class, timestamp + 60000) > firstId);
                var rows = mapper.findRange("BTC-USDT", "1m", timestamp, timestamp + 60000);
                assertEquals(2, rows.size());
                assertEquals(0, new BigDecimal("65002").compareTo(rows.getFirst().getClose()));
                assertEquals("1", rows.getFirst().getConfirm());
            }
        }
    }

    @Test
    void repeatedCandleUpdatesPreserveIdsAndDoNotAdvanceTheInsertSequence() throws Exception {
        var dataSource = initializedDataSource();
        var jdbc = new JdbcTemplate(dataSource);
        try (var session = candleFactory(dataSource).openSession(true)) {
            var mapper = session.getMapper(OkxCandleCacheMapper.class);
            var store = new MyBatisOkxMarketDataStore(mock(OkxMarketSnapshotMapper.class), mapper,
                    new TradingProperties());
            long timestamp = 1710000000000L;
            CandleResp first = observation(timestamp, "65000");
            CandleResp second = observation(timestamp + 60000, "65001");
            assertEquals(OkxMarketDataStore.SaveResult.SAVED,
                    store.saveCandlesWithResult("BTC-USDT", "1m", List.of(first, second)));
            long firstId = jdbc.queryForObject("SELECT id FROM okx_candle_cache WHERE ts = ?", Long.class, timestamp);
            mapper.upsert(candle(timestamp, "123", "1").setBar("5m"));
            mapper.upsert(candle(timestamp, "456", "1").setInstId("ETH-USDT"));
            long lastId = jdbc.queryForObject("SELECT MAX(id) FROM okx_candle_cache", Long.class);

            for (int i = 0; i < 25; i++) {
                first.setClose("65002");
                first.setHigh("65005");
                first.setVol("3");
                first.setVolCcy("4");
                first.setVolCcyQuote("5");
                first.setConfirm("1");
                second.setClose("65003");
                assertEquals(OkxMarketDataStore.SaveResult.SAVED,
                        store.saveCandlesWithResult("BTC-USDT", "1m", List.of(first, second)));
            }
            // Repeat unchanged observations as well; an affected-row count of zero is not a missing row.
            store.saveCandlesWithResult("BTC-USDT", "1m", List.of(first, second));
            CandleResp third = observation(timestamp + 120000, "65004");
            store.saveCandlesWithResult("BTC-USDT", "1m", List.of(first, third, third));

            assertEquals(5, jdbc.queryForObject("SELECT COUNT(*) FROM okx_candle_cache", Integer.class));
            assertEquals(lastId + 1, jdbc.queryForObject("SELECT MAX(id) FROM okx_candle_cache", Long.class));
            assertEquals(firstId, jdbc.queryForObject(
                    "SELECT id FROM okx_candle_cache WHERE inst_id = 'BTC-USDT' AND bar = '1m' AND ts = ?",
                    Long.class, timestamp));
            var rows = mapper.findRange("BTC-USDT", "1m", timestamp, timestamp + 120000);
            assertEquals(3, rows.size());
            assertEquals(0, new BigDecimal("65002").compareTo(rows.getFirst().getClose()));
            assertEquals(0, new BigDecimal("65005").compareTo(rows.getFirst().getHigh()));
            assertEquals(0, new BigDecimal("3").compareTo(rows.getFirst().getVol()));
            assertEquals(0, new BigDecimal("4").compareTo(rows.getFirst().getVolCcy()));
            assertEquals(0, new BigDecimal("5").compareTo(rows.getFirst().getVolCcyQuote()));
            assertEquals("1", rows.getFirst().getConfirm());
            assertEquals(0, new BigDecimal("65003").compareTo(rows.get(1).getClose()));
            assertEquals(0, new BigDecimal("123").compareTo(
                    mapper.findRange("BTC-USDT", "5m", timestamp, timestamp).getFirst().getClose()));
            assertEquals(0, new BigDecimal("456").compareTo(
                    mapper.findRange("ETH-USDT", "1m", timestamp, timestamp).getFirst().getClose()));
        }
    }

    @ParameterizedTest
    @CsvSource(value = {
            "missing, missing, 0",
            "'', missing, 0",
            "invalid, missing, 0",
            "0.000, 0, 1",
            "' 100.25 ', 100.25, 0"
    }, nullValues = "missing")
    void cachedCandleVolumesProduceTheSameBacktestTradesAsFreshVolumes(
            String firstVolume, String expectedVolume, int expectedTrades) throws Exception {
        Instant from = Instant.parse("2026-05-17T00:00:00Z");
        var candles = List.of(
                confirmedCandle(from, "100", firstVolume),
                confirmedCandle(from.plusSeconds(60), "100", "100"),
                confirmedCandle(from.plusSeconds(120), "105", "160"),
                confirmedCandle(from.plusSeconds(180), "106", "100"));
        var properties = new TradingProperties();
        var threshold = new TradingProperties.StrategyInstanceProperties();
        threshold.setType(ThresholdEventStrategy.TYPE);
        threshold.setParams(Map.of("price-move-window-candles", 2, "volume-lookback-candles", 2));
        properties.setStrategies(List.of(threshold));
        var registry = new TradingStrategyRegistry(List.of(new ThresholdEventStrategy()), properties);
        var request = new BacktestRequest().setStrategyId(ThresholdEventStrategy.TYPE).setInstId("BTC-USDT")
                .setBar("1m").setFrom(from).setTo(from.plusSeconds(240)).setForceCloseAtEnd(false);

        try (var session = candleFactory(initializedDataSource()).openSession(true)) {
            var mapper = session.getMapper(OkxCandleCacheMapper.class);
            var api = mock(OkxApi.class);
            when(api.getHistoryCandles(any())).thenReturn(OkxResponse.success(candles))
                    .thenReturn(OkxResponse.success(List.of()));
            var history = new HistoricalCandleService(api, mapper, mock(TradingEventPublisher.class));
            var backtests = new BacktestService(history, registry, properties, Runnable::run);
            var fresh = backtests.start(request);
            assertEquals(BacktestStatus.SUCCEEDED, fresh.getStatus(), fresh.getError());
            assertEquals(expectedTrades, fresh.getTradeCount());

            var store = new MyBatisOkxMarketDataStore(mock(OkxMarketSnapshotMapper.class), mapper, properties);
            assertEquals(OkxMarketDataStore.SaveResult.SAVED, store.saveCandlesWithResult("BTC-USDT", "1m", candles));
            var cached = backtests.start(request);
            assertEquals(BacktestStatus.SUCCEEDED, cached.getStatus(), cached.getError());
            assertEquals(fresh.getTradeCount(), cached.getTradeCount());

            var first = history.historyCandles("BTC-USDT", "1m", from, from.plusSeconds(60)).getFirst();
            assertEquals(expectedVolume, first.getVol());
            assertEquals(expectedVolume, first.getVolCcy());
            assertEquals(expectedVolume, first.getVolCcyQuote());
        }
    }

    private static CandleResp confirmedCandle(Instant at, String price, String volume) {
        CandleResp candle = observation(at.toEpochMilli(), price);
        candle.setVol(volume);
        candle.setVolCcy(volume);
        candle.setVolCcyQuote(volume);
        candle.setConfirm("1");
        return candle;
    }

    @Test
    void backtestIdsAreGeneratedWhileRunIdentityAndCascadeReferencesRemainEnforced() throws Exception {
        var dataSource = initializedDataSource();
        try (var connection = dataSource.getConnection()) {
            var jdbc = new JdbcTemplate(dataSource);
            insertBacktestRun(jdbc, "run-one");
            insertBacktestRun(jdbc, "run-two");
            Long firstId = jdbc.queryForObject(
                    "SELECT id FROM okx_backtest_runs WHERE run_id = 'run-one'", Long.class);
            assertTrue(firstId > 0);
            assertTrue(jdbc.queryForObject(
                    "SELECT id FROM okx_backtest_runs WHERE run_id = 'run-two'", Long.class) > firstId);
            assertThrows(DuplicateKeyException.class, () -> insertBacktestRun(jdbc, "run-one"));

            jdbc.update("INSERT INTO okx_backtest_metrics (run_id, trade_count) VALUES ('run-one', 1)");
            jdbc.update("""
                    INSERT INTO okx_backtest_trades (run_id, action, ts)
                    VALUES ('run-one', 'BUY', CURRENT_TIMESTAMP)
                    """);
            assertTrue(jdbc.queryForObject("SELECT id FROM okx_backtest_metrics", Long.class) > 0);
            assertTrue(jdbc.queryForObject("SELECT id FROM okx_backtest_trades", Long.class) > 0);
            assertThrows(DuplicateKeyException.class, () -> jdbc.update(
                    "INSERT INTO okx_backtest_metrics (run_id) VALUES ('run-one')"));
            assertThrows(DataIntegrityViolationException.class, () -> jdbc.update(
                    "INSERT INTO okx_backtest_metrics (run_id) VALUES ('missing-run')"));
            assertThrows(DataIntegrityViolationException.class, () -> jdbc.update("""
                    INSERT INTO okx_backtest_trades (run_id, action, ts)
                    VALUES ('missing-run', 'BUY', CURRENT_TIMESTAMP)
                    """));

            jdbc.update("DELETE FROM okx_backtest_runs WHERE run_id = 'run-one'");
            assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM okx_backtest_metrics", Integer.class));
            assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM okx_backtest_trades", Integer.class));
            assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM okx_backtest_runs", Integer.class));
        }
    }

    private static void insertBacktestRun(JdbcTemplate jdbc, String runId) {
        jdbc.update("""
                INSERT INTO okx_backtest_runs (
                    run_id, created_at, status, strategy_id, inst_id, bar, from_ts, to_ts
                ) VALUES (?, CURRENT_TIMESTAMP, 'COMPLETED', 'threshold', 'BTC-USDT', '1m',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, runId);
    }

    private static OkxCandleCacheRow candle(long timestamp, String close, String confirm) {
        return new OkxCandleCacheRow().setInstId("BTC-USDT").setBar("1m").setTs(timestamp)
                .setClose(new BigDecimal(close)).setConfirm(confirm);
    }

    private static CandleResp observation(long timestamp, String close) {
        CandleResp candle = new CandleResp();
        candle.setTs(String.valueOf(timestamp));
        candle.setOpen(close);
        candle.setHigh(close);
        candle.setLow(close);
        candle.setClose(close);
        candle.setVol("1");
        candle.setConfirm("0");
        return candle;
    }

    private static org.apache.ibatis.session.SqlSessionFactory candleFactory(JdbcDataSource dataSource)
            throws Exception {
        var factory = new SqlSessionFactoryBean();
        factory.setDataSource(dataSource);
        var configuration = new org.apache.ibatis.session.Configuration();
        configuration.setMapUnderscoreToCamelCase(true);
        factory.setConfiguration(configuration);
        factory.setMapperLocations(new ClassPathResource("mapper/trading/OkxCandleCacheMapper.xml"));
        return factory.getObject();
    }

    private static JdbcDataSource initializedDataSource() throws Exception {
        var dataSource = new JdbcDataSource();
        dataSource.setURL("jdbc:h2:mem:trading_ids_" + UUID.randomUUID()
                + ";MODE=MySQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1");
        try (var input = new ClassPathResource("db/schema/trading/schema.sql").getInputStream();
             var connection = dataSource.getConnection()) {
            // Omit only table options that are specific to MySQL; execute the actual module schema.
            String sql = new String(input.readAllBytes(), StandardCharsets.UTF_8)
                    .replaceAll("(?i)\\s+ENGINE=InnoDB\\s+DEFAULT CHARSET=utf8mb4"
                            + "\\s+COLLATE=utf8mb4_unicode_ci(?:\\s+COMMENT='[^']*')?", "");
            ScriptUtils.executeSqlScript(connection, new ByteArrayResource(sql.getBytes(StandardCharsets.UTF_8)));
        }
        return dataSource;
    }
}
