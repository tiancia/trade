package com.trade.trading.infrastructure.broker;

import com.trade.client.okx.OkxApi;
import com.trade.client.okx.OkxResponses;
import com.trade.client.okx.dto.*;
import com.trade.trading.port.ExchangeOrderGateway;
import com.trade.trading.infrastructure.config.TradingProperties;
import org.springframework.stereotype.Component;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import java.util.Optional;

@Component
public class OkxOrderGateway implements ExchangeOrderGateway {
    private static final Logger log = LoggerFactory.getLogger(OkxOrderGateway.class);
    private final OkxApi okxApi;
    private final TradingProperties properties;
    public OkxOrderGateway(OkxApi okxApi, TradingProperties properties) {
        this.okxApi = okxApi; this.properties = properties;
    }

    public OrderActionResp placeOrder(PlaceOrderReq req) {
        OkxResponse<OrderActionResp> response = okxApi.placeOrder(req);
        OrderActionResp actionResp = OkxResponses.first(response).orElse(null);
        // An absent acknowledgement, timeout, or system error cannot prove that
        // the exchange rejected a submit. Leave it unresolved so the durable
        // clOrdId is queried and new exposure stays blocked.
        if (response == null || !hasText(response.getCode()) || "2".equals(response.getCode())
                || ambiguousCode(response.getCode())
                || actionResp != null && ambiguousCode(actionResp.getSCode())) {
            throw ambiguousSubmission(response, actionResp);
        }

        if (response.getData() == null || response.getData().isEmpty()) {
            // Envelope-only validation errors are possible. A generic failure
            // without an order result does not prove this order was rejected.
            if (!isErrorCode(response.getCode())) {
                throw ambiguousSubmission(response, actionResp);
            }
            throw new OrderRejectedException("OKX order rejected: " + orderResponseMessage(response, actionResp));
        }

        // Validate rejection identities as well as successful acknowledgements:
        // a different order's error must never release our unresolved-order gate.
        if (actionResp == null || response.getData().size() != 1 || !hasText(actionResp.getSCode())
                || !hasText(req.getClOrdId()) || !req.getClOrdId().equals(actionResp.getClOrdId())) {
            throw ambiguousSubmission(response, actionResp);
        }
        if (!"0".equals(actionResp.getSCode())) {
            boolean hasExchangeId = actionResp.getOrdId() != null && !actionResp.getOrdId().isEmpty();
            boolean failureEnvelope = "1".equals(response.getCode()) || actionResp.getSCode().equals(response.getCode());
            if (hasExchangeId || !failureEnvelope || !isErrorCode(actionResp.getSCode())) {
                throw ambiguousSubmission(response, actionResp);
            }
            throw new OrderRejectedException("OKX order rejected: " + orderResponseMessage(response, actionResp));
        }
        if (!"0".equals(response.getCode()) || !hasText(actionResp.getOrdId())) {
            throw ambiguousSubmission(response, actionResp);
        }
        log.info("OKX order accepted: ordId={}, clOrdId={}", actionResp.getOrdId(), actionResp.getClOrdId());
        return actionResp;
    }

    private static boolean ambiguousCode(String code) {
        String baseCode = code == null ? "" : code.split("_", 2)[0];
        // Duplicate identities and exchange timeouts require reconciliation.
        return "50004".equals(baseCode) || "50026".equals(baseCode)
                || "50001".equals(baseCode) || "50013".equals(baseCode) || "50071".equals(baseCode)
                || "51016".equals(baseCode) || "51149".equals(baseCode);
    }

    private static boolean isErrorCode(String code) {
        return code != null && code.matches("5[0-9]{4}(?:_[0-9]+)?");
    }

    private static IllegalStateException ambiguousSubmission(
            OkxResponse<OrderActionResp> response, OrderActionResp actionResp) {
        return new IllegalStateException("OKX order submission result is ambiguous; reconcile clOrdId. "
                + orderResponseMessage(response, actionResp));
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static String orderResponseMessage(OkxResponse<OrderActionResp> response, OrderActionResp actionResp) {
        return "code=" + (response == null ? null : response.getCode())
                + ", msg=" + (response == null ? null : response.getMsg())
                + ", sCode=" + (actionResp == null ? null : actionResp.getSCode())
                + ", sMsg=" + (actionResp == null ? null : actionResp.getSMsg())
                + ", ordId=" + (actionResp == null ? null : actionResp.getOrdId())
                + ", clOrdId=" + (actionResp == null ? null : actionResp.getClOrdId());
    }

    public Optional<OrderInfoResp> queryOrder(String orderId, String clientOrderId) {
        OrderInfoResp lastObserved = null;
        for (int i = 0; i < properties.getOrderFillQueryAttempts(); i++) {
            OkxResponse<OrderInfoResp> response = okxApi.getOrder(new OrderQueryReq()
                    .setInstId(properties.getInstId())
                    .setOrdId(orderId)
                    .setClOrdId(clientOrderId));
            OkxResponses.requireOk(response, "order query");
            // A query identifies one order. Never settle an arbitrary first row
            // from an ambiguous response and thereby release the unresolved-order gate.
            if (response.getData() == null || response.getData().size() != 1
                    || response.getData().getFirst() == null) {
                throw new IllegalStateException("OKX order query requires exactly one order snapshot");
            }
            lastObserved = response.getData().getFirst();
            String state = lastObserved.getState();
            if ("filled".equalsIgnoreCase(state)
                    || "canceled".equalsIgnoreCase(state)
                    || "mmp_canceled".equalsIgnoreCase(state)) {
                return Optional.of(lastObserved);
            }
            if (i + 1 < properties.getOrderFillQueryAttempts()) {
                sleepBeforeRetry();
            }
        }
        return Optional.ofNullable(lastObserved);
    }

    private void sleepBeforeRetry() {
        if (properties.getOrderFillQueryDelayMs() <= 0) {
            return;
        }
        try {
            Thread.sleep(properties.getOrderFillQueryDelayMs());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
