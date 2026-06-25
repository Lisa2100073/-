// ==========================================
// roi_simulator.js — 最佳化ROI模擬器 頁面邏輯
// 防 overflow：圖表先 destroy 再建；篩選只觸發 loadRoiPortfolio（不遞迴 loadRoiSimulator）。
// ==========================================

let _roiLoaded = false;

const _fmtMoney = (v) => {
  const n = parseFloat(v);
  if (v == null || isNaN(n)) return '—';
  return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString();
};
const _fmtPct = (v) => {
  const n = parseFloat(v);
  if (v == null || isNaN(n)) return '—';
  return (n * 100).toFixed(1) + '%';
};

const ROI_INFO = {
  penalty: ['SLA 延遲罰金', '每筆訂單延遲時估計付出的代價（退費/賠償/商譽）。調整它會即時重算「真價值」與相關 KPI。預設 $250，對齊最佳化調度。'],
  nos: ['真價值 Net-of-Service', '真價值 = 帳載利潤 − 實際延遲 × 罰金。用驗證集的「實際是否延遲」回填，揭露帳面賺錢、實際卻因延遲賠錢的訂單。'],
  fp: ['假性賺錢比例', '帳載利潤為正、但扣掉延遲代價後真價值變負的訂單，占所有帳面賺錢訂單的比例。比例越高代表帳面數字越不可信。'],
  epar: ['預期在險利潤 EPAR', 'EPAR = 帳載利潤 × 延遲機率 P(late)。代表「這筆利潤有多少暴露在延遲風險下」，數字越大越該優先介入。'],
  trust: ['Trust Map 是什麼', '它回答「模型預測可不可信、哪些客群比較可信」。做法：拿模型沒訓練過的「樣本外」資料，分客群比對「預測 vs 實際」。左邊看延遲模型(AUC)、右邊看收益模型(R²)。一句話：延遲軸可信；收益 R² 其實是 margin 公式造成的「帳載重現」，別當成能預測未來收益。點 AUC/R² 旁的 ⓘ 看細節。'],
  trustAuc: ['延遲模型可信度 (AUC)', 'AUC＝模型把「會延遲 vs 準時」排序的能力：0.5＝亂猜、1.0＝完美。這裡約 0.8，代表排序力不錯、可信。每列附「延遲率」(該客群實際延遲比例)、「平均預測」(模型平均給的機率)；兩者接近代表校準良好。算在樣本外驗證集，所以這個可信度是誠實的 → 延遲這條軸可當風險依據。'],
  trustR2: ['收益模型可信度 (R²) — 注意陷阱', 'R²＝解釋收益變異的比例(1=完美、0=等於只猜平均)；MAE/RMSE 是平均誤差金額。⚠️ 這裡 R²≈0.8 不是真的「預測能力」：收益模型吃了毛利率，而「利潤≈毛利率×金額」是個恆等式，就算樣本外也幾乎能還原利潤；把 margin 拿掉 R² 會掉到≈0。所以請讀成「margin 公式重現了帳載利潤」，不是「能預測未來收益」。'],
  netepar: ['淨在險利潤 (Net EPAR)', '淨在險 = EPAR − 升級(救援)成本。EPAR 是「曝險量」（帳載利潤×延遲機率），淨在險再扣掉「救這筆要花的升級成本」，更貼近實際決策：救起來划不划算。'],
  forecast: ['帳戶前瞻預估（趨勢延伸）', '把這個客群／區域「過去每個月的數字」順著趨勢延長到未來幾個月，看大概往上還是往下。要老實說一件事：利潤那條線不是 AI 真的「預測」出來的——利潤幾乎無法被準確預測，所以它只是「過去帳面利潤的趨勢延長」，請當方向參考、別當成「保證會賺多少」。延遲率那條才是模型真的能預測的。圖上的淺色陰影＝估計的誤差範圍（約 95% 信心），越往未來越寬，代表越不確定。'],
  volume: ['未來量倍數', '把未來月份的「金額類」預測（真價值/帳載利潤）乘上這個倍數，模擬「給定未來設定量」的情境（例如下季業務量放大 1.2 倍）。延遲率是比率，不受倍數縮放。'],
  lever: ['隱藏槓桿分析', '固定其他條件，逐一把每個可控槓桿（折扣/運送/天數/數量）在候選值內掃一遍，量測它對「預期淨值」的極差（max−min）。極差越大＝這個槓桿越關鍵。延遲為真預測、利潤為帳載估計。'],
  scenarios: ['預算情境比較怎麼看', '每一列＝「假設給 X 元升級預算」會發生什麼。各欄意思：可升級訂單數＝這筆預算能救幾單；避免延遲罰金＝救了之後少賠多少錢；預估淨效益(ROI)＝避免的罰金減掉升級花費，這欄是真正的賺賠、越大越划算；預算使用比例＝這筆預算用掉多少。用法：找「淨效益」最高、CP 值最好的那一列，點該列的「套用並模擬」，下方求解器就會用那個預算實際算出「該救哪些訂單」。'],
};

function openRoiInfo(key, customTitle, customBody) {
  const modal = document.getElementById('roiInfoModal');
  if (!modal) return;
  if (customTitle) {
    document.getElementById('roiInfoTitle').textContent = customTitle;
    document.getElementById('roiInfoBody').innerHTML = customBody || '';
  } else {
    const info = ROI_INFO[key] || ['說明', ''];
    document.getElementById('roiInfoTitle').textContent = info[0];
    document.getElementById('roiInfoBody').textContent = info[1];
  }
  modal.style.display = 'flex';
}
function closeRoiInfo(e) {
  if (e && e.target && e.target.id && e.target.id !== 'roiInfoModal') return;
  const modal = document.getElementById('roiInfoModal');
  if (modal) modal.style.display = 'none';
}

function _roiPenalty() { return parseFloat(document.getElementById('roiPenalty')?.value) || 250; }

async function loadRoiSimulator() {
  syncRoiSimulatorRole();
  await loadRoiSummary();
  await loadRoiPortfolio();   // 也會在內部填客群/區域下拉
  loadRoiTrustMap();
  populateWhatifRegions();
}

async function loadRoiSummary() {
  try {
    const d = await fetch(`${API_BASE}/api/roi/summary?penalty=${_roiPenalty()}`).then(r => r.json());
    document.getElementById('roiBookProfit').textContent = _fmtMoney(d.book_profit_total);
    const nv = document.getElementById('roiNetValue');
    nv.textContent = _fmtMoney(d.net_of_service_total);
    nv.style.color = d.net_of_service_total < 0 ? 'var(--danger)' : 'var(--success)';
    document.getElementById('roiErosion').textContent = _fmtMoney(d.service_erosion_total);
    document.getElementById('roiFpPct').textContent = _fmtPct(d.false_positive_value_pct);
    document.getElementById('roiEpar').textContent = _fmtMoney(d.epar_total);
    renderRoiHeadline(d);
  } catch (e) { console.error('roi summary', e); }
}

// 親近化：一句白話重點摘要（一眼看懂現況，含好壞色塊）
function renderRoiHeadline(d) {
  const el = document.getElementById('roiHeadline');
  if (!el) return;
  const book = d.book_profit_total || 0, nos = d.net_of_service_total || 0;
  const erosion = d.service_erosion_total || 0, epar = d.epar_total || 0;
  const fp = d.false_positive_value_pct || 0;
  const good = nos >= 0;
  el.style.background = good ? '#f0fdf4' : '#fef2f2';
  el.style.borderColor = good ? '#bbf7d0' : '#fecaca';
  el.innerHTML = `${good ? '🟢' : '🔴'} 帳面看起來賺 <b>${_fmtMoney(book)}</b>，但扣掉延遲代價後<b>真正賺 ${_fmtMoney(nos)}</b>（延遲吃掉約 <b>${_fmtMoney(erosion)}</b>）。目前約 <b>${_fmtMoney(epar)}</b> 的利潤正暴露在延遲風險中；每 100 筆帳面賺錢的單，約有 <b>${Math.round(fp * 100)}</b> 筆其實是賠的。`;
}

// 老闆/高層唯讀建議卡：結論（訂單級數字）＋「為什麼→在險名單」。資料用 scenario-analysis 最佳情境（GET，viewer 可取）
async function loadViewerReco() {
  const body = document.getElementById('viewerRecoBody');
  if (!body) return;
  try {
    const d = await fetchScenarioAnalysis();
    const scs = (d && d.scenarios) || [];
    if (!scs.length) { body.textContent = '目前無可用建議。'; return; }
    const best = scs.reduce((b, s) => (s.expected_total_saving || 0) > (b.expected_total_saving || 0) ? s : b, scs[0]);
    body.innerHTML = `在目前訂單中，<b>最划算的做法</b>是投入約 <b>${_fmtMoney(best.budget)}</b> 物流升級預算，可優先補救約 <b>${Number(best.selected_count || 0).toLocaleString()} 筆</b>高風險訂單，預估為公司<b style="color:#15803d;">省下淨額 ${_fmtMoney(best.expected_total_saving)}</b>。
      <div style="margin-top:10px;">
        <button onclick="document.getElementById('roiAtRiskBody')?.scrollIntoView({behavior:'smooth',block:'center'})" style="padding:6px 14px;font-size:12px;border:1px solid var(--primary);color:var(--primary);background:white;border-radius:6px;cursor:pointer;">為什麼？看「該優先救誰」名單 ↓</button>
      </div>`;
  } catch (e) { body.textContent = '建議載入失敗。'; console.error('viewer reco', e); }
}

function _populateOnce(selectId, values) {
  const sel = document.getElementById(selectId);
  if (!sel || sel.dataset.filled) return;
  values.forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
  sel.dataset.filled = '1';
}

async function loadRoiPortfolio() {
  const seg = document.getElementById('roiSegFilter').value;
  const region = document.getElementById('roiRegionFilter').value;
  const disc = document.getElementById('roiDiscFilter').value;
  const month = document.getElementById('roiMonthFilter')?.value || '';
  // 散點已移除；只取 at_risk_list（後端用 value_axis/risk_axis 預設值即可），max_points 設小以減 payload
  const qs = new URLSearchParams({ penalty: _roiPenalty(), max_points: 1 });
  if (seg) qs.set('segment', seg);
  if (region) qs.set('region', region);
  if (disc) qs.set('discount_band', disc);
  if (month) qs.set('month', month);
  if (window._roiFpOnly) qs.set('fp_only', 'true');   // KPI 點擊：只看假性賺錢

  try {
    const d = await fetch(`${API_BASE}/api/roi/portfolio?${qs.toString()}`).then(r => r.json());
    _populateOnce('roiSegFilter', d.filters?.segments || []);
    _populateOnce('roiRegionFilter', d.filters?.regions || []);
    _populateOnce('roiMonthFilter', d.filters?.months || []);
    renderAtRisk(d.at_risk_list || []);
    const note = document.getElementById('roiScatterNote');
    if (note) note.innerHTML = `符合篩選 ${d.total_filtered.toLocaleString()} 筆訂單；列出 EPAR 最高的前 ${(d.at_risk_list || []).length} 筆。`
      + (window._roiFpOnly ? ` <b style="color:var(--danger);">（僅顯示假性賺錢：帳面賺、實際賠）</b> <a href="javascript:void(0)" onclick="toggleFpFilter()" style="color:var(--primary);">顯示全部</a>` : '');
  } catch (e) { console.error('roi portfolio', e); }
}

// KPI「帳面賺其實賠的比例」點擊 → 切換只看假性賺錢訂單
function toggleFpFilter() {
  window._roiFpOnly = !window._roiFpOnly;
  const card = document.getElementById('kpiFpCard');
  if (card) card.style.boxShadow = window._roiFpOnly ? 'inset 0 0 0 2px var(--danger)' : '';
  loadRoiPortfolio();
}

function renderAtRisk(list) {
  document.getElementById('roiAtRiskCount').textContent = `${list.length} 筆`;
  const body = document.getElementById('roiAtRiskBody');
  if (!list.length) { body.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--muted)">無資料</td></tr>`; return; }
  const _isMgr = ['manager', 'engineer'].includes(window.edisState?.currentRole);
  body.innerHTML = list.map(o => {
    const net = (o.net_epar != null) ? o.net_epar : o.epar;
    const diagBtn = o.order_id_hash
      ? `<button onclick="openExplainModal('${o.order_id_hash}')" style="padding:3px 9px;font-size:11px;border:1px solid var(--primary);color:var(--primary);background:white;border-radius:6px;cursor:pointer;white-space:nowrap;">🔎 診斷</button>`
      : '';
    const planBtn = (_isMgr && o.order_id_hash)
      ? ` <button onclick="addToPlan('${o.order_id_hash}','${o.id}',${o.epar || 0},${net},${o.upgrade_cost || 0})" style="padding:3px 9px;font-size:11px;border:1px solid var(--success);color:var(--success);background:white;border-radius:6px;cursor:pointer;white-space:nowrap;">＋計畫</button>`
      : '';
    const act = (diagBtn || planBtn) ? diagBtn + planBtn : '<span style="color:var(--muted);font-size:11px;">—</span>';
    return `
    <tr>
      <td><span class="order-id">${o.id}</span></td>
      <td style="font-weight:700;">${_fmtMoney(o.epar)}</td>
      <td style="color:${net < 0 ? 'var(--danger)' : 'var(--success)'};">${_fmtMoney(net)}${o.upgrade_cost != null ? `<span style="color:var(--muted);font-size:10px;"> (−$${Math.round(o.upgrade_cost)})</span>` : ''}</td>
      <td>${_fmtMoney(o.profit_actual)}</td>
      <td>${_fmtPct(o.p_late)}</td>
      <td>${o.segment}</td>
      <td>${act}</td>
    </tr>`; }).join('');
}

async function loadRoiTrustMap() {
  try {
    const d = await fetch(`${API_BASE}/api/roi/trust-map`).then(r => r.json());
    renderTrustRows('trustDelay', d.delay?.by_segment || [], 'delay');
    renderTrustRows('trustProfit', (d.profit?.available ? d.profit.by_segment : []), 'profit');
    const note = document.getElementById('trustNote');
    if (note) note.textContent = d.note || '';
  } catch (e) { console.error('trust map', e); }
}

function _heatColor(t) { // t in 0..1 → red→green
  const r = Math.round(220 * (1 - t) + 39 * t), g = Math.round(64 * (1 - t) + 128 * t), b = 60;
  return `rgba(${r},${g},${b},0.20)`;
}
function renderTrustRows(elId, rows, kind) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!rows.length) { el.innerHTML = '<div style="font-size:12px;color:var(--muted);">無資料</div>'; return; }
  el.innerHTML = rows.map(r => {
    const score = kind === 'delay' ? (r.auc ?? 0) : (r.r2 ?? 0);
    const t = Math.max(0, Math.min(1, (score - 0.5) / 0.5));
    const metric = kind === 'delay' ? `AUC ${r.auc ?? '—'}` : `R² ${r.r2 ?? '—'}`;
    const detail = kind === 'delay'
      ? `延遲率 ${_fmtPct(r.late_rate)}、平均預測 ${_fmtPct(r.mean_p_late)}`
      : `MAE ${r.mae}、RMSE ${r.rmse}`;
    return `<div onclick="openRoiInfo('trust')" style="cursor:pointer; display:flex; justify-content:space-between; align-items:center; padding:9px 12px; border:1px solid var(--border); border-radius:8px; background:${_heatColor(t)};">
      <div><div style="font-weight:700; font-size:13px;">${r.group}</div><div style="font-size:11px; color:var(--muted);">${detail} · n=${r.n.toLocaleString()}</div></div>
      <div style="font-weight:700; font-family:monospace;">${metric}</div></div>`;
  }).join('');
}

function onRoiPenaltyChange() {
  // 罰金改變只重算 summary + portfolio（不重載整頁，避免重複請求堆疊）
  clearTimeout(window._roiPenaltyTimer);
  window._roiPenaltyTimer = setTimeout(() => {
    loadRoiSummary(); loadRoiPortfolio();
    if (document.getElementById('optForecastChart')) loadOptForecast();
  }, 350);
}

// ════════ 合併進最佳化調度頁：A/B 情境切換 + B1 forecast + B2 槓桿 ════════
let _optForecastChart = null;

// 最佳化調度頁初始化（取代舊 loadRoiSimulator；由 app.js showPage('optimization') 呼叫）
function initOptDecision() {
  syncRoiSimulatorRole();
  loadRoiSummary();
  loadRoiPortfolio();
  loadViewerReco();          // 老闆唯讀建議卡（卡片可見性由角色控制）
  renderPlan();              // 還原升級計畫（sessionStorage）
  // 進頁就重畫預算情境表（用當前角色+最新碼），不再只靠 Dashboard 渲染 → 決策動作欄才會出現
  if (window.fetchScenarioAnalysis && window.renderBudgetScenarios) {
    fetchScenarioAnalysis().then(s => { if (s) renderBudgetScenarios(s); }).catch(() => {});
  }
  populateWhatifRegions();
  window._optFcLoaded = false;
  window._optTrustLoaded = false;
  showOptScenario('A');   // 預設情境 A
}

function showOptScenario(s) {
  const a = document.getElementById('scnA'), b = document.getElementById('scnB');
  if (!a || !b) return;
  const isA = (s === 'A');
  a.classList.toggle('hidden', !isA);
  b.classList.toggle('hidden', isA);
  const ca = document.getElementById('scnCardA'), cb = document.getElementById('scnCardB');
  if (ca) ca.classList.toggle('active', isA);
  if (cb) cb.classList.toggle('active', !isA);
  // 懶載入：避免一進頁就打所有 API
  if (isA) {
    if (!window._optFcLoaded) { loadOptForecast(); window._optFcLoaded = true; }
  } else {
    populateWhatifRegions();
    if (!window._optTrustLoaded) { loadRoiTrustMap(); window._optTrustLoaded = true; }
  }
}

function _populateForecastGroups(groups) {
  const sel = document.getElementById('optFcGroup');
  if (!sel) return;
  const sig = (groups || []).join('|');
  if (sel.dataset.sig === sig) return;        // 同一組不重建（保留選擇）
  const cur = sel.value;
  sel.innerHTML = '<option value="">全部</option>' + (groups || []).map(g => `<option value="${g}">${g}</option>`).join('');
  if ((groups || []).includes(cur)) sel.value = cur;
  sel.dataset.sig = sig;
}

async function loadOptForecast() {
  const unit = document.getElementById('optFcUnit')?.value || 'segment';
  const group = document.getElementById('optFcGroup')?.value || '';
  const horizon = Math.max(1, Math.min(parseInt(document.getElementById('optFcHorizon')?.value) || 3, 12));
  const vol = parseFloat(document.getElementById('optFcVolume')?.value) || 1.0;
  const note = document.getElementById('optFcNote');
  const qs = new URLSearchParams({ unit, horizon, volume_factor: vol, penalty: _roiPenalty() });
  if (group) qs.set('group', group);
  try {
    const r = await fetch(`${API_BASE}/api/roi/forecast?${qs.toString()}`);
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      if (note) note.textContent = (e.detail || '預測載入失敗');
      return;
    }
    const d = await r.json();
    _populateForecastGroups(d.groups || []);
    renderForecastChart(d);
    // 趨勢建議標籤：比較預測末值 vs 歷史末值，給方向＋行動提示
    if (note) {
      const hist = d.history?.net_of_service || [], fc = d.forecast?.net_of_service || [];
      let verdict = '';
      if (hist.length && fc.length) {
        const diff = fc[fc.length - 1] - hist[hist.length - 1];
        const pct = hist[hist.length - 1] ? (diff / Math.abs(hist[hist.length - 1]) * 100) : 0;
        verdict = diff < 0
          ? `📉 趨勢向下（約 ${Math.round(Math.abs(pct))}%）→ 建議提高升級預算、優先補救此群。 `
          : `📈 趨勢持平／向上 → 維持目前策略即可。 `;
      }
      note.innerHTML = `<b style="color:${(fc[fc.length-1]||0) < (hist[hist.length-1]||0) ? 'var(--danger)' : 'var(--success)'};">${verdict}</b>${d.note}（方法：${d.method}）`;
    }
  } catch (e) { console.error('forecast', e); }
}

function renderForecastChart(d) {
  const canvas = document.getElementById('optForecastChart');
  const fb = document.getElementById('optFcFallback');
  if (!window.Chart || !canvas) {
    if (canvas) canvas.style.display = 'none';
    if (fb) { fb.style.display = 'block'; fb.textContent = '圖表元件未載入。'; }
    return;
  }
  if (fb) fb.style.display = 'none';
  canvas.style.display = 'block';
  const h = d.history || {}, f = d.forecast || {};
  const hm = h.months || [], fm = f.months || [];
  const nh = hm.length, nf = fm.length;
  const labels = hm.concat(fm);
  const hist = (h.net_of_service || []).concat(Array(nf).fill(null));
  const fcLine = Array(nh).fill(null);
  if (nh) fcLine[nh - 1] = (h.net_of_service || [])[nh - 1];   // 接點
  (f.net_of_service || []).forEach(v => fcLine.push(v));
  const ciHigh = Array(nh).fill(null).concat(f.net_of_service_high || []);
  const ciLow = Array(nh).fill(null).concat(f.net_of_service_low || []);
  if (_optForecastChart) { _optForecastChart.destroy(); _optForecastChart = null; }
  _optForecastChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels, datasets: [
        { label: '真價值(歷史)', data: hist, borderColor: '#437096', backgroundColor: 'transparent', tension: .25, pointRadius: 2, borderWidth: 2 },
        { label: '真價值(預測)', data: fcLine, borderColor: '#7c3aed', borderDash: [6, 4], backgroundColor: 'transparent', tension: .25, pointRadius: 3, borderWidth: 2 },
        { label: '信賴上界', data: ciHigh, borderColor: 'transparent', backgroundColor: 'rgba(124,58,237,0.12)', pointRadius: 0, fill: '+1' },
        { label: '信賴下界', data: ciLow, borderColor: 'transparent', backgroundColor: 'rgba(124,58,237,0.12)', pointRadius: 0, fill: false },
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { filter: (it) => !String(it.text).startsWith('信賴') } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y == null ? '—' : _fmtMoney(c.parsed.y)}` } },
      },
      scales: { y: { title: { display: true, text: '真價值 $' } }, x: { ticks: { maxRotation: 0, autoSkip: true } } },
    },
  });
}

async function runLeverage() {
  const btn = document.getElementById('levRunBtn');
  const payload = {
    customer_segment: document.getElementById('wfSegment').value,
    order_region: document.getElementById('wfRegion').value || 'Western Europe',
    category_name: document.getElementById('wfCategory').value || 'Cleats',
    market: document.getElementById('wfMarket').value,
    product_price: parseFloat(document.getElementById('wfPrice').value) || 59.99,
    order_item_quantity: parseInt(document.getElementById('wfQty').value) || 1,
    days_for_shipment: parseFloat(document.getElementById('wfDays').value) || 4,
    discount_rate: 0.1,
    penalty: _roiPenalty(),
  };
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>分析中...'; }
  try {
    const d = await fetch(`${API_BASE}/api/roi/leverage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }).then(r => r.json());
    document.getElementById('levPlaceholder').classList.add('hidden');
    document.getElementById('levResult').classList.remove('hidden');
    const b = d.base || {};
    document.getElementById('levBase').innerHTML =
      `目前條件基準：預期淨值 <b style="color:${(b.expected_net || 0) >= 0 ? '#15803d' : '#b91c1c'}">${_fmtMoney(b.expected_net || 0)}</b>（帳載利潤估計 ${_fmtMoney(b.profit_pred || 0)}、延遲機率 ${_fmtPct(b.p_late || 0)}）`;
    const max = Math.max(...(d.levers || []).map(l => Math.abs(l.impact)), 1);
    document.getElementById('levBody').innerHTML = (d.levers || []).map((l, i) => {
      const w = Math.round((Math.abs(l.impact) / max) * 100);
      return `<div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-weight:700;font-size:13px;">${i + 1}. ${l.label}</span>
          <span style="font-family:monospace;font-size:12px;">影響 ${_fmtMoney(l.impact)}</span></div>
        <div style="height:8px;border-radius:4px;background:var(--slate-lt);margin:8px 0;overflow:hidden;"><div style="height:100%;width:${w}%;background:var(--primary);"></div></div>
        <div style="font-size:11px;color:var(--muted);">最佳值：<b>${l.best_value}</b> → 預期淨值 ${_fmtMoney(l.best_net)}（目前設定：${l.current_value}）</div>
      </div>`;
    }).join('');
  } catch (e) { showToast('槓桿分析失敗：' + e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = '分析隱藏槓桿'; } }
}

function syncRoiSimulatorRole() {
  const role = window.edisState?.currentRole || 'viewer';
  const isMgr = role === 'manager' || role === 'engineer';
  // Viewer（老闆/高層）：隱藏操作型決策面板，改顯示唯讀建議卡
  ['optSolverBlock', 'wfPanel', 'levPanel', 'planBoard'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !isMgr);
  });
  const vr = document.getElementById('viewerReco');
  if (vr) vr.classList.toggle('hidden', isMgr);   // viewer 顯示、manager 隱藏
  // 乾淨老闆版：Viewer 收掉 A/B 軌、情境說明、罰金輸入、預算比較大表，只留 摘要→KPI→建議卡→在險名單→趨勢
  ['scnRail', 'scnABanner', 'penaltyPanel', 'budgetScenarioPanel'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !isMgr);
  });
  const _lay = document.querySelector('.opt-layout');
  if (_lay) _lay.style.gridTemplateColumns = isMgr ? '236px 1fr' : '1fr';
  if (!isMgr) { document.getElementById('scnA')?.classList.remove('hidden'); document.getElementById('scnB')?.classList.add('hidden'); }
  // 情境B 決策動作鎖（What-if 掃描 / 隱藏槓桿）：Manager 以上才可執行；Viewer 看得到面板但按鈕變鎖定框
  [['wfRunBtn', 'wfLockedBox'], ['levRunBtn', 'levLockedBox']].forEach(([btnId, lockId]) => {
    const b = document.getElementById(btnId), l = document.getElementById(lockId);
    if (b) b.classList.toggle('hidden', !isMgr);
    if (l) l.classList.toggle('hidden', isMgr);
  });
  // 舊 ROI optimize 元件（已折併，保留 null-safe）
  const runBtn = document.getElementById('roiOptRunBtn');
  const lock = document.getElementById('roiOptLockedBox');
  const badge = document.getElementById('roiOptRoleBadge');
  if (runBtn) runBtn.classList.toggle('hidden', !isMgr);
  if (lock) lock.classList.toggle('hidden', isMgr);
  if (badge) { badge.className = isMgr ? 'role-badge badge-manager' : 'role-badge badge-viewer'; badge.textContent = role === 'engineer' ? 'Engineer' : (role === 'manager' ? 'Manager' : 'Viewer'); }
}

async function runRoiOptimize() {
  const btn = document.getElementById('roiOptRunBtn');
  const payload = {
    budget: parseFloat(document.getElementById('roiBudget').value) || 5000,
    upgrade_cost: parseFloat(document.getElementById('roiUpgradeCost').value) || 80,
    delay_penalty: parseFloat(document.getElementById('roiOptPenalty').value) || 250,
    risk_threshold: parseFloat(document.getElementById('roiRiskThreshold').value) || 0.3,
  };
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>計算中...'; }
  try {
    const res = await fetch(`${API_BASE}/api/roi/optimize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.detail?.message || e.detail || `HTTP ${res.status}`); }
    const d = await res.json();
    document.getElementById('roiOptResult').classList.remove('hidden');
    document.getElementById('roiOptSelected').textContent = d.selected_count ?? '--';
    document.getElementById('roiOptSaving').textContent = _fmtMoney(d.expected_total_saving || 0);
    document.getElementById('roiOptCost').textContent = _fmtMoney(d.total_cost || 0);
    document.getElementById('roiOptPool').textContent = (d.candidate_pool || 0).toLocaleString();
    document.getElementById('roiCustRollupBody').innerHTML = (d.customer_rollup || []).map(c => `
      <tr><td><span class="order-id">${c.customer}</span></td><td>${c.orders}</td><td style="font-weight:700;">${_fmtMoney(c.epar)}</td><td class="green">${_fmtMoney(c.net_benefit)}</td></tr>`).join('')
      || `<tr><td colspan="4" style="text-align:center;padding:16px;color:var(--muted)">無</td></tr>`;
    document.getElementById('roiSelOrdBody').innerHTML = (d.selected_orders || []).slice(0, 80).map(o => `
      <tr><td><span class="order-id">${o.display_order_id || o.order_id_hash?.slice(0,8)}</span></td><td>${_fmtPct(o.p_late)}</td><td class="green">${_fmtMoney(o.net_benefit ?? o.expected_saving ?? 0)}</td><td>$${o.upgrade_cost}</td></tr>`).join('')
      || `<tr><td colspan="4" style="text-align:center;padding:16px;color:var(--muted)">無</td></tr>`;
  } catch (e) {
    showToast('ROI 最佳化失敗：' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '執行 ROI 最佳化'; }
  }
}

function populateWhatifRegions() {
  const sel = document.getElementById('wfRegion');
  if (!sel || sel.dataset.filled) return;
  const src = document.getElementById('roiRegionFilter');
  const regions = src ? Array.from(src.options).map(o => o.value).filter(Boolean) : [];
  (regions.length ? regions : ['Western Europe', 'Central America', 'South America', 'North America', 'East Asia']).forEach(v => {
    const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o);
  });
  sel.dataset.filled = '1';
}

async function runWhatif() {
  const btn = document.getElementById('wfRunBtn');
  const payload = {
    customer_segment: document.getElementById('wfSegment').value,
    order_region: document.getElementById('wfRegion').value || 'Western Europe',
    category_name: document.getElementById('wfCategory').value || 'Cleats',
    market: document.getElementById('wfMarket').value,
    product_price: parseFloat(document.getElementById('wfPrice').value) || 59.99,
    order_item_quantity: parseInt(document.getElementById('wfQty').value) || 1,
    days_for_shipment: parseFloat(document.getElementById('wfDays').value) || 4,
    discount_grid: [0, 0.05, 0.1, 0.15, 0.2, 0.25],
    mode_grid: ['Standard Class', 'Second Class', 'First Class', 'Same Day'],
    penalty: _roiPenalty(),
  };
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>掃描中...'; }
  try {
    const d = await fetch(`${API_BASE}/api/roi/whatif`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }).then(r => r.json());
    document.getElementById('wfResult').classList.remove('hidden');
    const b = d.best || {};
    const good = (b.expected_net || 0) > 0;
    const banner = document.getElementById('wfBest');
    banner.style.background = good ? '#f0fdf4' : '#fef2f2';
    banner.style.border = good ? '1px solid #bbf7d0' : '1px solid #fecaca';
    banner.style.color = good ? '#166534' : '#991b1b';
    banner.innerHTML = `
      <div style="display:flex; align-items:center; gap:12px;">
        <span style="font-size:26px;">${good ? '✅' : '🚫'}</span>
        <div>
          <div style="font-size:15px; font-weight:800;">${good ? '建議接單 (Accept)' : '建議婉拒／重議 (Decline)'}</div>
          <div style="font-size:12px; margin-top:3px; line-height:1.6;">最佳條件：折扣 <b>${_fmtPct(b.discount_rate || 0)}</b> × <b>${b.shipping_mode}</b> → 帳載利潤估計 ${_fmtMoney(b.profit_pred || 0)}、延遲機率 ${_fmtPct(b.p_late || 0)}、<b>預期淨值 ${_fmtMoney(b.expected_net || 0)}</b></div>
        </div>
      </div>`;
    renderWhatifHeatmap(d);
  } catch (e) {
    showToast('What-if 失敗：' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '執行 What-if 掃描'; }
  }
}

function renderWhatifHeatmap(d) {
  const cells = d.grid || [];
  if (!cells.length) { document.getElementById('wfHeatmap').innerHTML = '無資料'; return; }
  const nets = cells.map(c => c.expected_net);
  const min = Math.min(...nets), max = Math.max(...nets), span = (max - min) || 1;
  const modes = d.modes || [];
  const discounts = d.discounts || [];
  const lookup = {};
  cells.forEach(c => { lookup[`${c.discount_rate}|${c.shipping_mode}`] = c; });
  let html = '<table style="border-collapse:collapse; font-size:12px;"><thead><tr><th style="padding:6px 10px; text-align:left; color:var(--muted);">折扣＼運送</th>';
  modes.forEach(m => html += `<th style="padding:6px 10px; color:var(--muted); font-weight:600;">${m}</th>`);
  html += '</tr></thead><tbody>';
  discounts.forEach(disc => {
    html += `<tr><td style="padding:6px 10px; font-weight:600;">${_fmtPct(disc)}</td>`;
    modes.forEach(m => {
      const c = lookup[`${disc}|${m}`];
      if (!c) { html += '<td></td>'; return; }
      const t = (c.expected_net - min) / span;
      const r = Math.round(220 * (1 - t) + 39 * t), g = Math.round(64 * (1 - t) + 128 * t);
      html += `<td onclick='openRoiInfo(null, "折扣 ${_fmtPct(disc)} × ${m}", "預測收益：${_fmtMoney(c.profit_pred)}<br>延遲機率：${_fmtPct(c.p_late)}<br><b>預期淨值：${_fmtMoney(c.expected_net)}</b>")' style="cursor:pointer; padding:10px 12px; text-align:center; background:rgba(${r},${g},60,0.22); border:1px solid var(--border); font-weight:700;">${_fmtMoney(c.expected_net)}</td>`;
    });
    html += '</tr>';
  });
  html += '</tbody></table>';
  document.getElementById('wfHeatmap').innerHTML = html;
}

// ===== 升級計畫（閉環）：sessionStorage 累積 → 一鍵求解 → 客戶層視覺化 =====
function _planGet() { try { return JSON.parse(sessionStorage.getItem('edis_plan') || '[]'); } catch (e) { return []; } }
function _planSet(arr) { sessionStorage.setItem('edis_plan', JSON.stringify(arr)); }

function addToPlan(hash, id, epar, netEpar, upgradeCost) {
  const plan = _planGet();
  if (plan.some(p => p.hash === hash)) { showToast('已在計畫中', 'info'); return; }
  plan.push({ hash, id, epar: epar || 0, net_epar: netEpar || 0, upgrade_cost: upgradeCost || 0 });
  _planSet(plan); renderPlan();
  showToast(`已加入升級計畫（${plan.length} 筆）`, 'success');
  document.getElementById('planBoard')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function removeFromPlan(hash) { _planSet(_planGet().filter(p => p.hash !== hash)); renderPlan(); }
function clearPlan() { _planSet([]); renderPlan(); document.getElementById('planResult')?.classList.add('hidden'); }

function renderPlan() {
  const plan = _planGet();
  const cnt = document.getElementById('planCount'); if (cnt) cnt.textContent = `${plan.length} 筆`;
  const sum = document.getElementById('planSummary');
  const list = document.getElementById('planList');
  if (!list) return;
  if (!plan.length) { if (sum) sum.textContent = '尚未加入訂單。'; list.innerHTML = ''; return; }
  const cost = plan.reduce((s, p) => s + (p.upgrade_cost || 0), 0);
  const epar = plan.reduce((s, p) => s + (p.epar || 0), 0);
  if (sum) sum.innerHTML = `已選 <b>${plan.length}</b> 筆 · 預估升級花費約 <b>${_fmtMoney(cost)}</b> · 涵蓋在險利潤 <b>${_fmtMoney(epar)}</b>（實際省下由求解計算）`;
  list.innerHTML = plan.map(p => `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;border:1px solid var(--border);border-radius:14px;padding:3px 8px;background:#f8fafc;"><span class="order-id">${p.id}</span><span onclick="removeFromPlan('${p.hash}')" style="cursor:pointer;color:var(--danger);font-weight:700;">×</span></span>`).join('');
}

async function solvePlan() {
  const plan = _planGet();
  if (!plan.length) { showToast('請先從在險名單加入訂單', 'info'); return; }
  const btn = document.getElementById('planSolveBtn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>求解中...'; }
  try {
    const res = await fetch(`${API_BASE}/api/roi/optimize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ budget: 1e9, upgrade_cost: 80, delay_penalty: _roiPenalty(), risk_threshold: 0, order_ids: plan.map(p => p.hash) }),
    });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.detail?.message || e.detail || `HTTP ${res.status}`); }
    const d = await res.json();
    document.getElementById('planResult').classList.remove('hidden');
    const sel = d.selected_count ?? (d.selected_orders || []).length;
    document.getElementById('planResultSummary').innerHTML = `在你計畫的 <b>${plan.length}</b> 筆中，建議實際升級 <b>${sel}</b> 筆，預估<b style="color:#15803d;">省下淨額 ${_fmtMoney(d.expected_total_saving || 0)}</b>（花費 ${_fmtMoney(d.total_cost || 0)}）。其餘救起來不划算、可放掉。`;
    renderRollup(d.customer_rollup || []);
  } catch (e) { showToast('求解失敗：' + e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = '一鍵求解計畫'; } }
}

// 客戶層效益視覺化（HTML 長條：誰省最多）
function renderRollup(rows) {
  const el = document.getElementById('planRollup');
  if (!el) return;
  if (!rows.length) { el.innerHTML = '<div style="font-size:12px;color:var(--muted);">此計畫無淨正效益客戶。</div>'; return; }
  const max = Math.max(...rows.map(r => Math.abs(r.net_benefit || 0)), 1);
  el.innerHTML = rows.slice(0, 10).map(r => {
    const nb = r.net_benefit || 0, w = Math.round(Math.abs(nb) / max * 100);
    const col = nb >= 0 ? 'var(--success)' : 'var(--danger)';
    return `<div>
      <div style="display:flex;justify-content:space-between;font-size:12px;"><span><b>${r.customer}</b>（${r.orders} 單）</span><span style="color:${col};font-weight:700;">${_fmtMoney(nb)}</span></div>
      <div style="height:8px;border-radius:4px;background:var(--slate-lt);margin-top:3px;overflow:hidden;"><div style="height:100%;width:${w}%;background:${col};"></div></div>
    </div>`;
  }).join('');
}

// 對外掛載
window.addToPlan = addToPlan;
window.removeFromPlan = removeFromPlan;
window.clearPlan = clearPlan;
window.solvePlan = solvePlan;
window.loadRoiSimulator = loadRoiSimulator;
window.loadRoiPortfolio = loadRoiPortfolio;
window.onRoiPenaltyChange = onRoiPenaltyChange;
window.toggleFpFilter = toggleFpFilter;
window.runRoiOptimize = runRoiOptimize;
window.runWhatif = runWhatif;
window.openRoiInfo = openRoiInfo;
window.closeRoiInfo = closeRoiInfo;
window.syncRoiSimulatorRole = syncRoiSimulatorRole;
// 合併進最佳化調度頁的新函式
window.initOptDecision = initOptDecision;
window.loadViewerReco = loadViewerReco;
window.showOptScenario = showOptScenario;
window.loadOptForecast = loadOptForecast;
window.runLeverage = runLeverage;
