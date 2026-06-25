// ==========================================
// roi_bubble.js — 風險訂單頁 Manager 專屬：訂單級風險泡泡圖
// 總覽聚合泡泡 → 點泡泡鑽取個別訂單 → 點訂單跳 LIME 彈窗（複用 openExplainModal）；可滾輪/框選縮放。
// 防 overflow：每次重畫先 destroy；無遞迴；點數封頂由後端負責。
// ==========================================

let _riskBubbleChart = null;
let _bubbleBy = 'segment';

function _bubblePenalty() { return 250; }   // 此頁無罰金面板，用預設 250（與 ROI 預設一致）

async function initRiskBubble() {
  const role = window.edisState?.currentRole || 'viewer';
  const isMgr = role === 'manager' || role === 'engineer';
  const panel = document.getElementById('riskBubblePanel');
  if (!panel) return;
  panel.classList.toggle('hidden', !isMgr);   // Manager 專屬
  if (isMgr) loadRiskBubble();
}

async function loadRiskBubble() {
  _bubbleBy = document.getElementById('bubbleBy')?.value || 'segment';
  const back = document.getElementById('bubbleBackBtn');
  if (back) back.classList.add('hidden');
  try {
    const d = await fetch(`${API_BASE}/api/roi/bubble?by=${_bubbleBy}&penalty=${_bubblePenalty()}`).then(r => r.json());
    renderBubbleOverview(d);
    const note = document.getElementById('riskBubbleNote');
    if (note) note.textContent = d.note || '';
  } catch (e) { console.error('risk bubble', e); }
}

// 假性賺錢比例 0..1 → 藍(低)→紅(高)
function _fpColor(t) {
  t = Math.max(0, Math.min(1, t));
  const r = Math.round(67 + (192 - 67) * t), g = Math.round(112 + (57 - 112) * t), b = Math.round(150 + (43 - 150) * t);
  return `rgba(${r},${g},${b},0.65)`;
}

const _ZOOM_OPTS = {
  zoom: { wheel: { enabled: true }, drag: { enabled: true, backgroundColor: 'rgba(67,112,150,0.15)' }, mode: 'xy' },
  pan: { enabled: true, mode: 'xy' },
};

function renderBubbleOverview(d) {
  const canvas = document.getElementById('riskBubbleChart');
  if (!window.Chart || !canvas) return;
  const groups = d.groups || [];
  const maxOrders = Math.max(...groups.map(g => g.orders), 1);
  const pts = groups.map(g => ({
    x: g.avg_p_late, y: g.avg_net_of_service,
    r: 8 + 34 * Math.sqrt(g.orders / maxOrders),
    _g: g,
  }));
  const colors = groups.map(g => _fpColor(g.fp_rate));
  if (_riskBubbleChart) { _riskBubbleChart.destroy(); _riskBubbleChart = null; }
  _riskBubbleChart = new Chart(canvas.getContext('2d'), {
    type: 'bubble',
    data: { datasets: [{ data: pts, backgroundColor: colors, borderColor: 'rgba(0,0,0,0.15)' }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (c) => {
              const g = c.raw._g;
              return `${g.key}： ${g.orders.toLocaleString()} 單 · 平均P(late) ${(g.avg_p_late * 100).toFixed(0)}% · 平均真價值 ${_fmtMoney(g.avg_net_of_service)} · 假性賺錢 ${(g.fp_rate * 100).toFixed(0)}%（點泡泡鑽取）`;
            },
          },
        },
        zoom: _ZOOM_OPTS,
      },
      scales: {
        x: { title: { display: true, text: '平均延遲機率 P(late) →（越右越高風險）' } },
        y: { title: { display: true, text: '平均真價值 Net-of-Service $（越下越賠）' } },
      },
      onClick: (evt, els) => {
        if (!els || !els.length) return;
        const g = pts[els[0].index]._g;
        drillBubble(g.key);
      },
    },
  });
}

async function drillBubble(key) {
  const back = document.getElementById('bubbleBackBtn');
  if (back) back.classList.remove('hidden');
  const qs = new URLSearchParams({ penalty: _bubblePenalty(), max_points: 800 });
  qs.set(_bubbleBy === 'segment' ? 'segment' : 'region', key);
  try {
    const d = await fetch(`${API_BASE}/api/roi/portfolio?${qs.toString()}`).then(r => r.json());
    renderBubbleDrill(d, key);
    const note = document.getElementById('riskBubbleNote');
    if (note) note.textContent = `${key}：顯示 ${(d.points || []).length.toLocaleString()} 筆個別訂單（紅＝假性賺錢；點任一筆看 LIME 延遲診斷）。`;
  } catch (e) { console.error('bubble drill', e); }
}

function renderBubbleDrill(d, key) {
  const canvas = document.getElementById('riskBubbleChart');
  if (!window.Chart || !canvas) return;
  const pts = (d.points || []).map(p => ({ x: p.risk, y: p.value, _p: p }));
  const colors = (d.points || []).map(p => p.fp ? 'rgba(192,57,43,0.6)' : 'rgba(67,112,150,0.5)');
  if (_riskBubbleChart) { _riskBubbleChart.destroy(); _riskBubbleChart = null; }
  _riskBubbleChart = new Chart(canvas.getContext('2d'), {
    type: 'scatter',
    data: { datasets: [{ data: pts, backgroundColor: colors, pointRadius: 4, pointHoverRadius: 7 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (c) => { const p = c.raw._p; return `${p.id} · 真價值 ${_fmtMoney(p.value)} · P(late) ${(p.risk * 100).toFixed(0)}%（點看 LIME）`; } } },
        zoom: _ZOOM_OPTS,
      },
      scales: {
        x: { title: { display: true, text: `${key} — 延遲機率 P(late)` } },
        y: { title: { display: true, text: '真價值 Net-of-Service $' } },
      },
      onClick: (evt, els) => {
        if (!els || !els.length) return;
        openDecisionCard(pts[els[0].index]._p);   // 價值×風險決策卡（不是純延遲原因）
      },
    },
  });
}

// 價值×風險「救不救」決策卡：權衡在上 → 延遲原因(LIME)在下 → 加入計畫
async function openDecisionCard(p) {
  if (!p || !p.order_id_hash) return;
  const title = `訂單 ${p.id} · 救不救決策`;
  if (window.openRoiInfo) openRoiInfo(null, title, '<div style="padding:10px 0;color:var(--muted);">載入中…</div>');
  try {
    const d = await fetch(`${API_BASE}/api/explain/${p.order_id_hash}`).then(r => r.json());
    const pLate = (d.p_late != null) ? d.p_late : p.risk;
    const upg = d.upgrade_cost || 0;
    const nb = d.net_benefit || 0;            // 升級淨效益（救起來划不划算）
    const value = p.value, epar = p.epar;
    const highRisk = pLate >= 0.5;
    const worth = nb > 0;
    const verdict = !highRisk ? '🟢 延遲風險低 — 觀察即可'
      : (worth ? '✅ 高在險且救起來划算 — 建議優先救' : '⚠️ 救起來不划算 — 可放/重議');
    const vcolor = !highRisk ? '#15803d' : (worth ? '#15803d' : '#b91c1c');
    const factors = (d.top_x_factors || []).slice(0, 4).map(f => `<li>${f.label || f.feature}：<span style="color:var(--muted);">${f.evidence || ''}</span></li>`).join('');
    const html = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;font-size:13px;margin-bottom:10px;">
        <div>真價值：<b>${_fmtMoney(value)}</b></div><div>延遲機率：<b>${_fmtPct(pLate)}</b></div>
        <div>在險利潤 EPAR：<b>${_fmtMoney(epar)}</b></div><div>升級成本：<b>${_fmtMoney(upg)}</b></div>
      </div>
      <div style="padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid var(--border);font-weight:700;color:${vcolor};margin-bottom:12px;">
        ${verdict}<div style="font-weight:400;color:var(--muted);font-size:12px;margin-top:3px;">升級淨效益 ${_fmtMoney(nb)}（＝避免的延遲罰金 − 升級成本）</div>
      </div>
      <div style="font-size:12px;color:var(--muted);margin-bottom:4px;">若要救，為什麼會延遲（怎麼救的依據）：</div>
      <ul style="font-size:12px;line-height:1.7;margin:0 0 14px 18px;">${factors || '<li>無因子資料</li>'}</ul>
      <button onclick="if(window.addToPlan){addToPlan('${p.order_id_hash}','${p.id}',${epar || 0},${(epar || 0) - upg},${upg});} if(window.closeRoiInfo){closeRoiInfo();}"
        style="padding:8px 16px;border:1px solid var(--success);color:var(--success);background:white;border-radius:6px;cursor:pointer;font-weight:700;">＋加入升級計畫</button>`;
    if (window.openRoiInfo) openRoiInfo(null, title, html);
  } catch (e) { if (window.openRoiInfo) openRoiInfo(null, title, '載入失敗：' + e.message); }
}

// 地圖↔泡泡聯動：點區域 → 泡泡以「區域」鑽取該區（只在風險訂單頁有泡泡時作用）
function drillBubbleFromMap(region) {
  if (!region || !document.getElementById('riskBubbleChart')) return;
  _bubbleBy = 'region';
  const sel = document.getElementById('bubbleBy'); if (sel) sel.value = 'region';
  drillBubble(region);
}

function bubbleBackToOverview() { loadRiskBubble(); }
function resetBubbleZoom() { if (_riskBubbleChart && _riskBubbleChart.resetZoom) _riskBubbleChart.resetZoom(); }

window.initRiskBubble = initRiskBubble;
window.loadRiskBubble = loadRiskBubble;
window.drillBubbleFromMap = drillBubbleFromMap;
window.openDecisionCard = openDecisionCard;
window.bubbleBackToOverview = bubbleBackToOverview;
window.resetBubbleZoom = resetBubbleZoom;
