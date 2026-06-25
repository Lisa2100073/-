"""共用運費 Rate Card（單一真相 SSOT）。

upgrade_cost = 基礎運費(依運送方式) × 區域係數 × ratio。

原本此表在 optimizer.py / model_pipeline.py / explainer.py 各複製一份（值相同），
現收斂為這一份，三處共用，避免日後改一處漏改其他處。

區域係數說明：僅下列區域有非 1.0 係數；其餘區域（亞洲/非洲/北美各分區、Caribbean、
Southern Europe 等）**刻意**採預設 1.0（不額外調整運費）。若要為更多區域設定係數，
於 REGION_MULTIPLIERS 增列即可（注意：增列會改變 upgrade_cost，需重生 predictions /
decision_dataset 以維持一致）。
已移除原先對不上實際資料區域名稱的死 key：'North America'、'East Asia'
（實際資料為 'East of USA' / 'Eastern Asia' 等，這兩個 key 從未命中，移除不影響任何數值）。
"""

SHIPPING_BASE_COSTS = {
    "Standard Class": 50.0,
    "Second Class": 80.0,
    "First Class": 120.0,
    "Same Day": 180.0,
}

REGION_MULTIPLIERS = {
    "Western Europe": 1.1,
    "Central America": 0.9,
    "South America": 0.95,
    "Northern Europe": 1.25,
    "Eastern Europe": 1.05,
    "Oceania": 1.3,
}

DEFAULT_BASE_COST = 80.0
DEFAULT_REGION_MULT = 1.0


def dynamic_upgrade_cost(shipping_mode, order_region, ratio: float = 1.0) -> float:
    """計算單筆訂單的升級（運送加速）成本。未列出的區域採預設係數 1.0。"""
    base = SHIPPING_BASE_COSTS.get(shipping_mode, DEFAULT_BASE_COST)
    mult = REGION_MULTIPLIERS.get(order_region, DEFAULT_REGION_MULT)
    return round(base * mult * ratio, 2)
