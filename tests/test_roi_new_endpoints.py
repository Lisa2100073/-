"""
tests/test_roi_new_endpoints.py
新增 ROI/診斷四個後端端點的測試（沿用 test_api_endpoints.py 風格）：
  1. GET  /api/roi/portfolio-customer  客戶層散點
  2. GET  /api/roi/forecast           帳戶前瞻外推
  3. POST /api/roi/leverage           隱藏槓桿分析
  4. GET  /api/diagnose/deterioration 劣化趨勢（新增信賴區間欄位）
conftest.py 已把專案根目錄與 core/ 加入 sys.path；decision_dataset.csv 存在 → 預期 200。
"""
from fastapi.testclient import TestClient
from app import app

client = TestClient(app)


def test_portfolio_customer_basic():
    """客戶層散點：level=customer、points 結構與 CUST- 前綴、at_risk_list/filters 齊全。"""
    resp = client.get("/api/roi/portfolio-customer?max_points=200")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["level"] == "customer"
    for key in ("points", "at_risk_list", "total_filtered", "filters"):
        assert key in data, f"缺少欄位 {key}"
    assert isinstance(data["points"], list)
    assert data["total_filtered"] > 0, "decision_dataset.csv 應有資料"
    assert len(data["points"]) > 0
    for p in data["points"]:
        assert str(p["id"]).startswith("CUST-"), f"id 應以 CUST- 開頭: {p['id']}"
        for k in ("value", "risk", "epar", "orders", "segment"):
            assert k in p, f"point 缺少欄位 {k}"
        assert p["orders"] >= 1
    # filters 含可選清單
    assert "segments" in data["filters"]
    assert "regions" in data["filters"]


def test_portfolio_customer_segment_filter():
    """指定 segment 過濾後仍回 200，且回傳點的 segment 全等於該值（若有資料）。"""
    base = client.get("/api/roi/portfolio-customer").json()
    segments = base["filters"].get("segments") or []
    if not segments:
        return
    target = segments[0]
    resp = client.get(f"/api/roi/portfolio-customer?segment={target}")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    for p in data["points"]:
        assert p["segment"] == target


def test_forecast_basic_structure():
    """前瞻外推：結構齊全、forecast.months 長度==horizon。"""
    resp = client.get("/api/roi/forecast?unit=segment&horizon=3")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    for key in ("unit", "group", "groups", "horizon", "method", "history", "forecast"):
        assert key in data, f"缺少頂層欄位 {key}"
    for key in ("months", "book_profit", "net_of_service", "late_rate", "orders"):
        assert key in data["history"], f"history 缺少 {key}"
    fc = data["forecast"]
    for key in ("months", "net_of_service", "net_of_service_low", "net_of_service_high",
                "book_profit", "late_rate", "late_rate_low", "late_rate_high"):
        assert key in fc, f"forecast 缺少 {key}"
    assert data["horizon"] == 3
    assert len(fc["months"]) == 3


def test_forecast_ci_band_ordering():
    """信賴區間排序：low[i] <= net_of_service[i] <= high[i]。"""
    resp = client.get("/api/roi/forecast?unit=segment&horizon=4")
    assert resp.status_code == 200, resp.text
    fc = resp.json()["forecast"]
    lows = fc["net_of_service_low"]
    mids = fc["net_of_service"]
    highs = fc["net_of_service_high"]
    assert len(lows) == len(mids) == len(highs)
    for lo, mid, hi in zip(lows, mids, highs):
        assert lo <= mid <= hi, f"CI 帶排序錯誤: {lo} <= {mid} <= {hi}"


def test_forecast_late_rate_in_unit_interval():
    """延遲率（含信賴區間）必須落在 [0, 1]。"""
    resp = client.get("/api/roi/forecast?unit=segment&horizon=3")
    assert resp.status_code == 200, resp.text
    fc = resp.json()["forecast"]
    for series_key in ("late_rate", "late_rate_low", "late_rate_high"):
        for v in fc[series_key]:
            assert 0.0 <= v <= 1.0, f"{series_key} 值 {v} 超出 [0,1]"


def test_forecast_horizon_clamped():
    """horizon 應被夾到 <= 12（傳 99 仍只回 12 個月）。"""
    resp = client.get("/api/roi/forecast?unit=segment&horizon=99")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["horizon"] <= 12, f"horizon 未夾住: {data['horizon']}"
    assert len(data["forecast"]["months"]) <= 12


def test_leverage_basic():
    """隱藏槓桿：base 結構、levers 非空且按 impact 降冪、四個預期槓桿都出現。"""
    payload = {
        "customer_segment": "Consumer",
        "order_region": "Western Europe",
        "category_name": "Cleats",
        "market": "Europe",
        "product_price": 59.99,
        "order_item_quantity": 1,
        "days_for_shipment": 4.0,
        "discount_rate": 0.1,
        "penalty": 250.0,
    }
    resp = client.post("/api/roi/leverage", json=payload)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert "base" in data
    for k in ("expected_net", "profit_pred", "p_late"):
        assert k in data["base"], f"base 缺少 {k}"
    levers = data["levers"]
    assert isinstance(levers, list) and len(levers) > 0, "levers 應非空"
    # 每個 lever 結構
    for lv in levers:
        for k in ("lever", "label", "impact", "best_value", "best_net", "cells"):
            assert k in lv, f"lever 缺少 {k}"
    # impact 降冪排序
    impacts = [lv["impact"] for lv in levers]
    assert impacts == sorted(impacts, reverse=True), f"levers 未依 impact 降冪: {impacts}"
    # 四個預期槓桿都出現
    lever_keys = {lv["lever"] for lv in levers}
    for expected in ("discount_rate", "shipping_mode", "days_for_shipment", "order_item_quantity"):
        assert expected in lever_keys, f"缺少預期槓桿 {expected}"


def test_deterioration_forecast_ci_fields():
    """劣化趨勢：series 與 deteriorating 各項皆含 forecast_low/high，且 low<=next<=high；含 forecast_method。"""
    resp = client.get("/api/diagnose/deterioration?unit=segment")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert "forecast_method" in data, "缺少頂層 forecast_method"
    assert isinstance(data["series"], list) and len(data["series"]) > 0
    for s in data["series"]:
        for k in ("forecast_low", "forecast_next", "forecast_high"):
            assert k in s, f"series 項缺少 {k}"
        assert s["forecast_low"] <= s["forecast_next"] <= s["forecast_high"], (
            f"series CI 排序錯誤: {s['forecast_low']} <= {s['forecast_next']} <= {s['forecast_high']}"
        )
    for d in data["deteriorating"]:
        for k in ("forecast_low", "forecast_next", "forecast_high"):
            assert k in d, f"deteriorating 項缺少 {k}"
        assert d["forecast_low"] <= d["forecast_next"] <= d["forecast_high"]
