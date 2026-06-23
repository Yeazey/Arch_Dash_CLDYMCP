#!/usr/bin/env node
import { DataCollector } from './collector.mjs';
import { classifyService, classifyChip } from './classifications.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.join(__dirname, '..', 'output', 'multicloud_architecture_dashboard.html');

function getDates() {
  const now = new Date();
  const y = now.getFullYear(), m = String(now.getMonth() + 1).padStart(2, '0'), d = String(now.getDate()).padStart(2, '0');
  return { start: `${y}-${m}-01`, end: `${y}-${m}-${d}` };
}

function fmt(n) { return '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
function pct(n, total) { return total > 0 ? ((n / total) * 100).toFixed(1) + '%' : '0%'; }

async function main() {
  console.log('🚀 Generating Multi-Cloud Architecture Dashboard...\n');
  const { start, end } = getDates();
  const collector = new DataCollector();
  await collector.connect();

  const [vendorData, serviceData, instanceData, rightsizingData] = await Promise.all([
    collector.getVendorCosts(start, end),
    collector.getServiceCosts(start, end),
    collector.getInstanceCosts(start, end),
    collector.getRightsizing(50),
  ]);
  await collector.disconnect();

  // --- SECTION 1: Cloud Provider Breakdown ---
  const vendors = (vendorData?.results || []).map(r => ({
    name: r.vendor, cost: parseFloat(r.unblended_cost)
  })).filter(v => v.cost > 0).sort((a, b) => b.cost - a.cost);
  const totalVendorCost = vendors.reduce((s, v) => s + v.cost, 0);

  // --- SECTION 2: Service Type Breakdown ---
  const serviceTypes = { iaas: 0, paas: 0, containers: 0, ai: 0, other: 0 };
  for (const row of (serviceData?.results || [])) {
    const cost = parseFloat(row.unblended_cost);
    const type = classifyService(row.service_name, row.vendor);
    serviceTypes[type] = (serviceTypes[type] || 0) + cost;
  }
  const totalServiceCost = Object.values(serviceTypes).reduce((s, v) => s + v, 0);

  // --- SECTION 3: Chip Architecture Breakdown ---
  const chipCosts = {};
  let computeTotal = 0;
  for (const row of (instanceData?.results || [])) {
    const cost = parseFloat(row.unblended_cost);
    const chip = classifyChip(row.instance_type, row.vendor);
    if (!chip) continue;
    chipCosts[chip] = (chipCosts[chip] || 0) + cost;
    computeTotal += cost;
  }
  const chipSorted = Object.entries(chipCosts).sort((a, b) => b[1] - a[1]);

  // --- SECTION 4: Rightsizing & Utilization ---
  const recs = Array.isArray(rightsizingData) ? rightsizingData : [];
  const totalPotentialSavings = recs.reduce((s, r) => s + (r.potentialSavings || 0), 0);
  const avgPercentSavings = recs.length > 0 ? recs.reduce((s, r) => s + (r.percentSavings || 0), 0) / recs.length : 0;
  // Estimated utilization = 100 - avg percent savings (oversized by X% ≈ utilization is 100-X%)
  const estCpuUtil = Math.round(100 - avgPercentSavings);
  const estMemUtil = Math.min(100, Math.round((100 - avgPercentSavings) * 1.1)); // memory typically slightly higher

  // Build insights
  const insights = generateInsights({ vendors, serviceTypes, chipSorted, computeTotal, recs, totalPotentialSavings, avgPercentSavings, estCpuUtil, totalVendorCost });

  // Generate HTML
  const html = generateHTML({ vendors, totalVendorCost, serviceTypes, totalServiceCost, chipSorted, computeTotal, start, end, recs, totalPotentialSavings, estCpuUtil, estMemUtil, insights });
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, html);
  console.log(`\n✅ Dashboard generated: ${OUTPUT}`);
  exec(`open "${OUTPUT}"`);
  console.log('🌐 Dashboard opened in browser');
}

function generateInsights({ vendors, serviceTypes, chipSorted, computeTotal, recs, totalPotentialSavings, avgPercentSavings, estCpuUtil, totalVendorCost }) {
  const insights = [];

  // Rightsizing opportunities
  if (totalPotentialSavings > 0) {
    const topRecs = recs.slice(0, 5);
    insights.push({
      icon: '💰', title: 'Rightsizing Savings Available',
      detail: `${recs.length} resources are oversized with <strong>${fmt(totalPotentialSavings)}/mo</strong> in potential savings. Top opportunity: ${topRecs[0]?.vendorService} — downsize from ${topRecs[0]?.resourceType} to ${topRecs[0]?.recommendedResourceType} (saves ${fmt(topRecs[0]?.potentialSavings)}/mo).`,
      priority: 'high'
    });
  }

  // Chip migration
  const gravitonCost = chipSorted.find(([k]) => k === 'Graviton')?.[1] || 0;
  const intelCost = chipSorted.find(([k]) => k === 'Intel')?.[1] || 0;
  if (intelCost > 0 && computeTotal > 0) {
    const intelPct = (intelCost / computeTotal * 100).toFixed(0);
    if (intelPct > 40) {
      insights.push({
        icon: '🔄', title: 'Migrate Intel → Graviton/AMD',
        detail: `Intel accounts for <strong>${intelPct}%</strong> of compute spend. Migrating eligible workloads to Graviton (ARM) could save 20-40% on those instances while improving performance per watt.`,
        priority: 'high'
      });
    }
  }

  // Low utilization
  if (estCpuUtil < 40) {
    insights.push({
      icon: '📉', title: 'Low Resource Utilization',
      detail: `Estimated CPU utilization is only <strong>${estCpuUtil}%</strong>. Consider implementing auto-scaling, scheduling dev/test shutdowns, or consolidating workloads onto fewer, right-sized instances.`,
      priority: 'high'
    });
  } else if (estCpuUtil < 60) {
    insights.push({
      icon: '⚡', title: 'Moderate Utilization — Room to Optimize',
      detail: `Estimated CPU utilization is <strong>${estCpuUtil}%</strong>. Target 60-70% for cost-performance balance. Review scheduling policies and auto-scaling thresholds.`,
      priority: 'medium'
    });
  }

  // Storage tiering
  const s3Recs = recs.filter(r => r.vendorService?.includes('S3') && r.recommendedResourceType?.includes('GLACIER'));
  if (s3Recs.length > 0) {
    const s3Savings = s3Recs.reduce((s, r) => s + r.potentialSavings, 0);
    insights.push({
      icon: '🗄️', title: 'Storage Tiering Opportunity',
      detail: `${s3Recs.length} S3 buckets should be moved to Glacier/Infrequent Access tiers, saving <strong>${fmt(s3Savings)}/mo</strong>.`,
      priority: 'medium'
    });
  }

  // Container optimization
  const containerRecs = recs.filter(r => r.vendorService?.includes('Container'));
  if (containerRecs.length > 0) {
    const containerSavings = containerRecs.reduce((s, r) => s + r.potentialSavings, 0);
    insights.push({
      icon: '🐳', title: 'Container Resource Over-Provisioning',
      detail: `${containerRecs.length} container workloads have oversized CPU/memory limits, wasting <strong>${fmt(containerSavings)}/mo</strong>. Tighten resource requests to match actual usage.`,
      priority: 'medium'
    });
  }

  // Multi-cloud optimization
  if (vendors.length > 2) {
    insights.push({
      icon: '☁️', title: 'Multi-Cloud Consolidation Review',
      detail: `Running across ${vendors.length} providers. Evaluate if workloads on smaller providers could consolidate for better volume discounts (EDP/MACC) or if the multi-cloud strategy is delivering expected resilience ROI.`,
      priority: 'low'
    });
  }

  return insights;
}

function generateHTML({ vendors, totalVendorCost, serviceTypes, totalServiceCost, chipSorted, computeTotal, start, end, recs, totalPotentialSavings, estCpuUtil, estMemUtil, insights }) {
  const vendorColors = { Amazon: '#FF9900', Azure: '#0078D4', OCI: '#F80000', GCP: '#4285F4', Snowflake: '#29B5E8', Databricks: '#FF3621', MongoDB: '#00ED64' };
  const serviceColors = { iaas: '#6366f1', paas: '#8b5cf6', containers: '#06b6d4', ai: '#f59e0b', other: '#6b7280' };
  const serviceLabels = { iaas: 'IaaS', paas: 'PaaS', containers: 'Containers', ai: 'AI/ML', other: 'Other' };
  const chipColors = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316'];

  const vendorRows = vendors.map(v => `<tr><td><span class="dot" style="background:${vendorColors[v.name] || '#999'}"></span>${v.name}</td><td class="num">${fmt(v.cost)}</td><td class="num">${pct(v.cost, totalVendorCost)}</td><td><div class="bar"><div class="bar-fill" style="width:${(v.cost/totalVendorCost*100)}%;background:${vendorColors[v.name] || '#999'}"></div></div></td></tr>`).join('');

  const serviceEntries = Object.entries(serviceTypes).filter(([,v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const serviceRows = serviceEntries.map(([k, v]) => `<tr><td><span class="dot" style="background:${serviceColors[k]}"></span>${serviceLabels[k]}</td><td class="num">${fmt(v)}</td><td class="num">${pct(v, totalServiceCost)}</td><td><div class="bar"><div class="bar-fill" style="width:${(v/totalServiceCost*100)}%;background:${serviceColors[k]}"></div></div></td></tr>`).join('');

  const chipRows = chipSorted.map(([k, v], i) => `<tr><td><span class="dot" style="background:${chipColors[i % chipColors.length]}"></span>${k}</td><td class="num">${fmt(v)}</td><td class="num">${pct(v, computeTotal)}</td><td><div class="bar"><div class="bar-fill" style="width:${(v/computeTotal*100)}%;background:${chipColors[i % chipColors.length]}"></div></div></td></tr>`).join('');

  const vendorDonut = makeDonut(vendors.map(v => ({ label: v.name, value: v.cost, color: vendorColors[v.name] || '#999' })));
  const serviceDonut = makeDonut(serviceEntries.map(([k, v]) => ({ label: serviceLabels[k], value: v, color: serviceColors[k] })));
  const chipDonut = makeDonut(chipSorted.map(([k, v], i) => ({ label: k, value: v, color: chipColors[i % chipColors.length] })));

  // Summary text
  const topVendor = vendors[0];
  const topService = serviceEntries[0];
  const topChip = chipSorted[0];
  const summaryText = `<h3>Executive Summary</h3>
<p>Your organization spent <strong>${fmt(totalVendorCost)}</strong> month-to-date across <strong>${vendors.length} cloud providers</strong>.</p>
<p><strong>${topVendor?.name}</strong> dominates at ${pct(topVendor?.cost, totalVendorCost)} of total spend. ${serviceLabels[topService?.[0]]} workloads represent the largest service category at ${pct(topService?.[1], totalServiceCost)}.</p>
<p>Compute infrastructure runs primarily on <strong>${topChip?.[0]}</strong> processors (${pct(topChip?.[1], computeTotal)} of compute). Estimated average utilization is <strong>${estCpuUtil}% CPU / ${estMemUtil}% Memory</strong>.</p>
<p>Cloudability identifies <strong>${fmt(totalPotentialSavings)}/mo</strong> in rightsizing savings across ${recs.length} resources (avg ${Math.round(recs.reduce((s,r)=>s+r.percentSavings,0)/Math.max(recs.length,1))}% oversized).</p>
<h4>Key Actions:</h4>
<ul>${insights.slice(0, 3).map(i => `<li><strong>${i.title}:</strong> ${i.detail}</li>`).join('')}</ul>`;

  const insightCards = insights.map(i => {
    const borderColor = i.priority === 'high' ? '#ef4444' : i.priority === 'medium' ? '#f59e0b' : '#6366f1';
    return `<div class="insight-card" style="border-left:4px solid ${borderColor}"><div class="insight-header"><span class="insight-icon">${i.icon}</span><span class="insight-title">${i.title}</span><span class="priority-badge priority-${i.priority}">${i.priority}</span></div><p class="insight-detail">${i.detail}</p></div>`;
  }).join('');

  // Utilization gauge helper
  const cpuGauge = makeGauge(estCpuUtil, 'CPU');
  const memGauge = makeGauge(estMemUtil, 'Memory');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Multi-Cloud Architecture Dashboard</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0f172a;color:#e2e8f0;padding:24px}
.header{text-align:center;margin-bottom:32px;position:relative}
.header h1{font-size:28px;background:linear-gradient(135deg,#6366f1,#8b5cf6);-webkit-background-clip:text;-webkit-text-fill-color:transparent;margin-bottom:4px}
.header .subtitle{color:#94a3b8;font-size:14px}
.summary-btn{position:absolute;top:0;right:0;background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;border:none;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;transition:transform 0.2s,box-shadow 0.2s}
.summary-btn:hover{transform:translateY(-2px);box-shadow:0 4px 12px rgba(99,102,241,0.4)}
.modal-overlay{display:none;position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.7);z-index:1000;justify-content:center;align-items:center}
.modal-overlay.active{display:flex}
.modal{background:#1e293b;border:1px solid #334155;border-radius:16px;padding:32px;max-width:700px;width:90%;max-height:80vh;overflow-y:auto;position:relative}
.modal h3{color:#f1f5f9;margin-bottom:12px;font-size:20px}
.modal h4{color:#94a3b8;margin-top:16px;margin-bottom:8px}
.modal p{color:#cbd5e1;line-height:1.7;margin-bottom:10px}
.modal ul{color:#cbd5e1;padding-left:20px;line-height:1.8}
.modal-close{position:absolute;top:16px;right:16px;background:none;border:none;color:#94a3b8;font-size:24px;cursor:pointer}
.modal-close:hover{color:#f8fafc}
.total-banner{display:flex;justify-content:center;gap:40px;margin-bottom:32px;flex-wrap:wrap}
.total-card{background:#1e293b;border-radius:12px;padding:16px 32px;text-align:center;border:1px solid #334155}
.total-card .label{color:#94a3b8;font-size:12px;text-transform:uppercase;letter-spacing:1px}
.total-card .value{font-size:28px;font-weight:700;color:#f8fafc;margin-top:4px}
.total-card .value.savings{color:#10b981}
.grid{display:grid;grid-template-columns:1fr;gap:24px;max-width:1400px;margin:0 auto}
.section{background:#1e293b;border-radius:16px;padding:24px;border:1px solid #334155}
.section h2{font-size:18px;font-weight:600;margin-bottom:16px;color:#f1f5f9}
.section-content{display:flex;gap:24px;align-items:center;flex-wrap:wrap}
.chart-container{flex:0 0 200px;display:flex;justify-content:center}
.table-container{flex:1;min-width:300px;overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th{text-align:left;color:#94a3b8;font-weight:500;padding:8px 12px;border-bottom:1px solid #334155;font-size:12px;text-transform:uppercase;letter-spacing:0.5px}
td{padding:10px 12px;border-bottom:1px solid #1e293b}
tr:hover td{background:#334155;border-radius:4px}
.num{text-align:right;font-variant-numeric:tabular-nums;font-weight:500}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:8px;vertical-align:middle}
.bar{background:#334155;border-radius:4px;height:8px;width:100%;min-width:80px}
.bar-fill{height:100%;border-radius:4px;transition:width 0.5s}
svg{display:block;margin:0 auto}
.util-section{display:flex;gap:40px;justify-content:center;flex-wrap:wrap;margin-top:16px;padding-top:16px;border-top:1px solid #334155}
.gauge-wrap{text-align:center}
.gauge-label{font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-top:8px}
.insights-section{background:#1e293b;border-radius:16px;padding:24px;border:1px solid #334155;margin-top:24px;max-width:1400px;margin-left:auto;margin-right:auto}
.insights-section h2{font-size:18px;font-weight:600;margin-bottom:16px;color:#f1f5f9}
.insight-card{background:#0f172a;border-radius:10px;padding:16px 20px;margin-bottom:12px}
.insight-header{display:flex;align-items:center;gap:10px;margin-bottom:8px}
.insight-icon{font-size:20px}
.insight-title{font-weight:600;color:#f1f5f9;font-size:15px}
.insight-detail{color:#cbd5e1;font-size:14px;line-height:1.6}
.priority-badge{font-size:11px;padding:2px 8px;border-radius:10px;font-weight:600;text-transform:uppercase;margin-left:auto}
.priority-high{background:#ef444420;color:#ef4444}
.priority-medium{background:#f59e0b20;color:#f59e0b}
.priority-low{background:#6366f120;color:#6366f1}
.footer{text-align:center;color:#64748b;font-size:12px;margin-top:32px;padding-top:16px;border-top:1px solid #334155}
@media(min-width:900px){.grid{grid-template-columns:1fr 1fr}.section:first-child{grid-column:1/-1}}
</style>
</head>
<body>
<div class="header">
  <h1>Multi-Cloud Architecture Dashboard</h1>
  <div class="subtitle">Period: ${start} to ${end} | Generated: ${new Date().toLocaleString()}</div>
  <button class="summary-btn" onclick="document.getElementById('summaryModal').classList.add('active')">📋 Summary</button>
</div>

<div class="modal-overlay" id="summaryModal">
  <div class="modal">
    <button class="modal-close" onclick="document.getElementById('summaryModal').classList.remove('active')">&times;</button>
    ${summaryText}
  </div>
</div>

<div class="total-banner">
  <div class="total-card"><div class="label">Total Cloud Spend (MTD)</div><div class="value">${fmt(totalVendorCost)}</div></div>
  <div class="total-card"><div class="label">Compute Spend</div><div class="value">${fmt(computeTotal)}</div></div>
  <div class="total-card"><div class="label">Potential Savings</div><div class="value savings">${fmt(totalPotentialSavings)}/mo</div></div>
  <div class="total-card"><div class="label">Cloud Providers</div><div class="value">${vendors.length}</div></div>
</div>

<div class="grid">
  <div class="section">
    <h2>☁️ Cloud Provider Breakdown</h2>
    <div class="section-content">
      <div class="chart-container">${vendorDonut}</div>
      <div class="table-container">
        <table><thead><tr><th>Provider</th><th class="num">Cost</th><th class="num">%</th><th>Distribution</th></tr></thead>
        <tbody>${vendorRows}</tbody></table>
      </div>
    </div>
  </div>
  <div class="section">
    <h2>🏗️ Service Type Breakdown</h2>
    <div class="section-content">
      <div class="chart-container">${serviceDonut}</div>
      <div class="table-container">
        <table><thead><tr><th>Type</th><th class="num">Cost</th><th class="num">%</th><th>Distribution</th></tr></thead>
        <tbody>${serviceRows}</tbody></table>
      </div>
    </div>
  </div>
  <div class="section">
    <h2>🧬 Chip Architecture Breakdown</h2>
    <div class="section-content">
      <div class="chart-container">${chipDonut}</div>
      <div class="table-container">
        <table><thead><tr><th>Architecture</th><th class="num">Cost</th><th class="num">%</th><th>Distribution</th></tr></thead>
        <tbody>${chipRows}</tbody></table>
      </div>
    </div>
    <div class="util-section">
      <div class="gauge-wrap">${cpuGauge}<div class="gauge-label">Avg CPU Utilization</div></div>
      <div class="gauge-wrap">${memGauge}<div class="gauge-label">Avg Memory Utilization</div></div>
    </div>
  </div>
</div>

<div class="insights-section">
  <h2>🎯 Actionable Insights</h2>
  ${insightCards}
</div>

<div class="footer">Multi-Cloud Architecture Dashboard • Data sourced from Cloudability via MCP • Utilization estimated from rightsizing analysis</div>

<script>
document.getElementById('summaryModal').addEventListener('click', function(e) {
  if (e.target === this) this.classList.remove('active');
});
</script>
</body></html>`;
}

function makeGauge(value, label) {
  const angle = (value / 100) * 180;
  const color = value < 30 ? '#ef4444' : value < 50 ? '#f59e0b' : value < 70 ? '#06b6d4' : '#10b981';
  const rad = (a) => (a - 180) * Math.PI / 180;
  const R = 60, CX = 70, CY = 70;
  const endAngle = rad(angle);
  const x1 = CX + R * Math.cos(rad(0)), y1 = CY + R * Math.sin(rad(0));
  const x2 = CX + R * Math.cos(endAngle), y2 = CY + R * Math.sin(endAngle);
  const largeArc = angle > 90 ? 1 : 0;
  return `<svg width="140" height="80" viewBox="0 0 140 80">
    <path d="M10,70 A60,60 0 0,1 130,70" fill="none" stroke="#334155" stroke-width="12" stroke-linecap="round"/>
    <path d="M${x1},${y1} A${R},${R} 0 ${largeArc} 1 ${x2},${y2}" fill="none" stroke="${color}" stroke-width="12" stroke-linecap="round"/>
    <text x="70" y="68" text-anchor="middle" fill="${color}" font-size="20" font-weight="700">${value}%</text>
  </svg>`;
}

function makeDonut(items) {
  const total = items.reduce((s, i) => s + i.value, 0);
  if (total === 0) return '<svg width="180" height="180"></svg>';
  let cum = 0;
  const R = 70, CX = 90, CY = 90, paths = [];
  for (const item of items) {
    const frac = item.value / total;
    if (frac < 0.001) continue;
    const startAngle = cum * 2 * Math.PI - Math.PI / 2;
    cum += frac;
    const endAngle = cum * 2 * Math.PI - Math.PI / 2;
    const largeArc = frac > 0.5 ? 1 : 0;
    const x1 = CX + R * Math.cos(startAngle), y1 = CY + R * Math.sin(startAngle);
    const x2 = CX + R * Math.cos(endAngle), y2 = CY + R * Math.sin(endAngle);
    paths.push(`<path d="M${CX},${CY} L${x1},${y1} A${R},${R} 0 ${largeArc} 1 ${x2},${y2} Z" fill="${item.color}" opacity="0.85"/>`);
  }
  return `<svg width="180" height="180" viewBox="0 0 180 180">${paths.join('')}<circle cx="${CX}" cy="${CY}" r="40" fill="#1e293b"/><text x="${CX}" y="${CY+5}" text-anchor="middle" fill="#f8fafc" font-size="14" font-weight="600">${fmt(total)}</text></svg>`;
}

main().catch(err => { console.error('❌ Error:', err); process.exit(1); });
