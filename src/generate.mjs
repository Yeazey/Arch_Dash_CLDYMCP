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

  const [vendorData, serviceData, instanceData] = await Promise.all([
    collector.getVendorCosts(start, end),
    collector.getServiceCosts(start, end),
    collector.getInstanceCosts(start, end),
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
    if (!chip) continue; // skip (not set)
    chipCosts[chip] = (chipCosts[chip] || 0) + cost;
    computeTotal += cost;
  }
  const chipSorted = Object.entries(chipCosts).sort((a, b) => b[1] - a[1]);

  // Generate HTML
  const html = generateHTML({ vendors, totalVendorCost, serviceTypes, totalServiceCost, chipSorted, computeTotal, start, end });
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, html);
  console.log(`\n✅ Dashboard generated: ${OUTPUT}`);

  // Open in browser
  exec(`open "${OUTPUT}"`);
  console.log('🌐 Dashboard opened in browser');
}

function generateHTML({ vendors, totalVendorCost, serviceTypes, totalServiceCost, chipSorted, computeTotal, start, end }) {
  const vendorColors = { Amazon: '#FF9900', Azure: '#0078D4', OCI: '#F80000', GCP: '#4285F4', Snowflake: '#29B5E8', Databricks: '#FF3621', MongoDB: '#00ED64' };
  const serviceColors = { iaas: '#6366f1', paas: '#8b5cf6', containers: '#06b6d4', ai: '#f59e0b', other: '#6b7280' };
  const serviceLabels = { iaas: 'IaaS', paas: 'PaaS', containers: 'Containers', ai: 'AI/ML', other: 'Other' };
  const chipColors = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316'];

  const vendorRows = vendors.map(v => `
    <tr>
      <td><span class="dot" style="background:${vendorColors[v.name] || '#999'}"></span>${v.name}</td>
      <td class="num">${fmt(v.cost)}</td>
      <td class="num">${pct(v.cost, totalVendorCost)}</td>
      <td><div class="bar"><div class="bar-fill" style="width:${(v.cost/totalVendorCost*100)}%;background:${vendorColors[v.name] || '#999'}"></div></div></td>
    </tr>`).join('');

  const serviceEntries = Object.entries(serviceTypes).filter(([,v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const serviceRows = serviceEntries.map(([k, v]) => `
    <tr>
      <td><span class="dot" style="background:${serviceColors[k]}"></span>${serviceLabels[k]}</td>
      <td class="num">${fmt(v)}</td>
      <td class="num">${pct(v, totalServiceCost)}</td>
      <td><div class="bar"><div class="bar-fill" style="width:${(v/totalServiceCost*100)}%;background:${serviceColors[k]}"></div></div></td>
    </tr>`).join('');

  const chipRows = chipSorted.map(([k, v], i) => `
    <tr>
      <td><span class="dot" style="background:${chipColors[i % chipColors.length]}"></span>${k}</td>
      <td class="num">${fmt(v)}</td>
      <td class="num">${pct(v, computeTotal)}</td>
      <td><div class="bar"><div class="bar-fill" style="width:${(v/computeTotal*100)}%;background:${chipColors[i % chipColors.length]}"></div></div></td>
    </tr>`).join('');

  // Donut chart SVG helpers
  const vendorDonut = makeDonut(vendors.map(v => ({ label: v.name, value: v.cost, color: vendorColors[v.name] || '#999' })));
  const serviceDonut = makeDonut(serviceEntries.map(([k, v]) => ({ label: serviceLabels[k], value: v, color: serviceColors[k] })));
  const chipDonut = makeDonut(chipSorted.map(([k, v], i) => ({ label: k, value: v, color: chipColors[i % chipColors.length] })));

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Multi-Cloud Architecture Dashboard</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0f172a;color:#e2e8f0;padding:24px}
.header{text-align:center;margin-bottom:32px}
.header h1{font-size:28px;background:linear-gradient(135deg,#6366f1,#8b5cf6);-webkit-background-clip:text;-webkit-text-fill-color:transparent;margin-bottom:4px}
.header .subtitle{color:#94a3b8;font-size:14px}
.total-banner{display:flex;justify-content:center;gap:40px;margin-bottom:32px;flex-wrap:wrap}
.total-card{background:#1e293b;border-radius:12px;padding:16px 32px;text-align:center;border:1px solid #334155}
.total-card .label{color:#94a3b8;font-size:12px;text-transform:uppercase;letter-spacing:1px}
.total-card .value{font-size:28px;font-weight:700;color:#f8fafc;margin-top:4px}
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
.footer{text-align:center;color:#64748b;font-size:12px;margin-top:32px;padding-top:16px;border-top:1px solid #334155}
@media(min-width:900px){.grid{grid-template-columns:1fr 1fr}.section:first-child{grid-column:1/-1}}
</style>
</head>
<body>
<div class="header">
  <h1>Multi-Cloud Architecture Dashboard</h1>
  <div class="subtitle">Period: ${start} to ${end} | Generated: ${new Date().toLocaleString()}</div>
</div>
<div class="total-banner">
  <div class="total-card"><div class="label">Total Cloud Spend (MTD)</div><div class="value">${fmt(totalVendorCost)}</div></div>
  <div class="total-card"><div class="label">Compute Spend (with Instance Type)</div><div class="value">${fmt(computeTotal)}</div></div>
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
  </div>
</div>
<div class="footer">Multi-Cloud Architecture Dashboard • Data sourced from Cloudability via MCP • Classifications based on vendor documentation</div>
</body></html>`;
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
