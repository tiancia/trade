package com.trade.client.okx.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;
import lombok.Getter;

import java.util.List;

@Data
@JsonIgnoreProperties(ignoreUnknown = true)
public class AccountBalanceResp {
    @Getter(onMethod_ = {@JsonProperty("uTime"), @JsonAlias("utime")})
    private String uTime;
    private String totalEq;
    private String isoEq;
    private String adjEq;
    private String ordFroz;
    private String imr;
    private String mmr;
    private String borrowFroz;
    private String mgnRatio;
    private String notionalUsd;
    private String detailsEq;
    private List<BalanceDetail> details;
}
