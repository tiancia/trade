package com.trade.client.okx.dto;

import com.fasterxml.jackson.databind.JavaType;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.trade.client.okx.dto.OkxResponse;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;

class OkxDtoMappingTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void mapsExchangeTimestampsOnOrderPositionAndBalanceSnapshots() throws Exception {
        String json = """
                {"code":"0","data":[{"cTime":"1000","uTime":"3000","fillTime":"2000",
                "details":[{"ccy":"BTC","uTime":"2500"}]}]}
                """;
        OrderInfoResp order = read(json, OrderInfoResp.class).getData().getFirst();
        assertEquals("1000", order.getCTime());
        assertEquals("3000", order.getUTime());
        assertEquals("2000", order.getFillTime());
        PositionResp position = read(json, PositionResp.class).getData().getFirst();
        assertEquals("1000", position.getCTime());
        assertEquals("3000", position.getUTime());
        AccountBalanceResp account = read(json, AccountBalanceResp.class).getData().getFirst();
        assertEquals("3000", account.getUTime());
        assertEquals("2500", account.getDetails().getFirst().getUTime());
    }

    @Test
    void readsLegacyTimestampNamesAndWritesCanonicalExchangeFields() throws Exception {
        var order = objectMapper.readValue("{\"ctime\":\"1000\",\"utime\":\"3000\"}", OrderInfoResp.class);
        var output = objectMapper.valueToTree(order);
        assertEquals("1000", output.path("cTime").asText());
        assertEquals("3000", output.path("uTime").asText());
        assertFalse(output.has("ctime"));
        assertFalse(output.has("utime"));
    }

    @Test
    void mapsCancelAllAfterTimerConfirmation() throws Exception {
        String json = """
                {"code":"0","msg":"","data":[{"triggerTime":"0","ts":"1587971400","tag":""}]}
                """;
        CancelAllAfterResp response = read(json, CancelAllAfterResp.class).getData().getFirst();
        assertEquals("0", response.getTriggerTime());
        assertEquals("1587971400", response.getTs());
        assertEquals("", response.getTag());
    }

    @Test
    void mapsTickerResponse() throws Exception {
        String json = """
                {
                  "code": "0",
                  "msg": "",
                  "data": [{
                    "instType": "SPOT",
                    "instId": "BTC-USDT",
                    "last": "77531.4",
                    "askPx": "77531.5",
                    "bidPx": "77531.3",
                    "ts": "1777103098207"
                  }]
                }
                """;

        OkxResponse<TickerResp> resp = read(json, TickerResp.class);

        assertEquals("0", resp.getCode());
        assertEquals("BTC-USDT", resp.getData().get(0).getInstId());
        assertEquals("77531.4", resp.getData().get(0).getLast());
    }

    @Test
    void mapsOrderBookArrayLevels() throws Exception {
        String json = """
                {
                  "code": "0",
                  "msg": "",
                  "data": [{
                    "asks": [["77531.4", "1.14795564", "0", "18"]],
                    "bids": [["77531.3", "0.66198167", "0", "6"]],
                    "ts": "1777103098654",
                    "seqId": 75530679712
                  }]
                }
                """;

        OkxResponse<OrderBookResp> resp = read(json, OrderBookResp.class);

        OrderBookResp book = resp.getData().get(0);
        assertEquals("77531.4", book.getAsks().get(0).getPx());
        assertEquals("1.14795564", book.getAsks().get(0).getSz());
        assertEquals("6", book.getBids().get(0).getOrders());
    }

    @Test
    void mapsCandleArrayRows() throws Exception {
        String json = """
                {
                  "code": "0",
                  "msg": "",
                  "data": [[
                    "1777103040000",
                    "77533.4",
                    "77540",
                    "77531.3",
                    "77531.3",
                    "1.67774653",
                    "130084.508745623",
                    "130084.508745623",
                    "0"
                  ]]
                }
                """;

        OkxResponse<CandleResp> resp = read(json, CandleResp.class);

        CandleResp candle = resp.getData().get(0);
        assertEquals("1777103040000", candle.getTs());
        assertEquals("77533.4", candle.getOpen());
        assertEquals("0", candle.getConfirm());
    }

    @Test
    void mapsOrderActionResponse() throws Exception {
        String json = """
                {
                  "code": "0",
                  "msg": "",
                  "data": [{
                    "ordId": "1",
                    "clOrdId": "client-1",
                    "sCode": "0",
                    "sMsg": ""
                  }]
                }
                """;

        OkxResponse<OrderActionResp> resp = read(json, OrderActionResp.class);

        assertNotNull(resp.getData());
        assertEquals("1", resp.getData().get(0).getOrdId());
        assertEquals("0", resp.getData().get(0).getSCode());
    }

    @Test
    void mapsOrderActionBusinessFailureResponse() throws Exception {
        String json = """
                {
                  "code": "1",
                  "msg": "Operation failed.",
                  "data": [{
                    "ordId": "",
                    "clOrdId": "client-1",
                    "sCode": "51008",
                    "sMsg": "Order failed. Insufficient balance."
                  }]
                }
                """;

        OkxResponse<OrderActionResp> resp = read(json, OrderActionResp.class);

        assertEquals("1", resp.getCode());
        assertEquals("Operation failed.", resp.getMsg());
        assertNotNull(resp.getData());
        assertEquals("client-1", resp.getData().get(0).getClOrdId());
        assertEquals("51008", resp.getData().get(0).getSCode());
    }

    private <T> OkxResponse<T> read(String json, Class<T> dataClass) throws Exception {
        JavaType javaType = objectMapper.getTypeFactory()
                .constructParametricType(OkxResponse.class, dataClass);
        return objectMapper.readValue(json, javaType);
    }
}
