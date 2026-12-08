package com.trade.client.okx.dto;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.Data;
import lombok.Getter;

@Data
@JsonIgnoreProperties(ignoreUnknown = true)
public class PositionResp {
    private String instType;
    private String instId;
    private String posId;
    private String posSide;
    private String pos;
    private String availPos;
    private String avgPx;
    private String upl;
    private String uplRatio;
    private String lever;
    private String mgnMode;
    private String margin;
    private String liqPx;
    private String markPx;
    private String notionalUsd;
    @Getter(onMethod_ = {@JsonProperty("cTime"), @JsonAlias("ctime")})
    private String cTime;
    @Getter(onMethod_ = {@JsonProperty("uTime"), @JsonAlias("utime")})
    private String uTime;
}
