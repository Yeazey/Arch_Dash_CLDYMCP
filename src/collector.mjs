import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'path';
import 'dotenv/config';

export class DataCollector {
  constructor() {
    this.client = null;
    this.transport = null;
  }

  async connect() {
    const mcpPath = process.env.CLOUDABILITY_MCP_PATH;
    if (!mcpPath) { console.error('❌ CLOUDABILITY_MCP_PATH not set'); process.exit(1); }

    this.transport = new StdioClientTransport({
      command: 'node',
      args: [path.join(mcpPath, 'dist/index.js')],
      env: { ...process.env }
    });
    this.client = new Client({ name: 'multicloud-dashboard', version: '1.0.0' }, { capabilities: {} });
    await this.client.connect(this.transport);
    console.log('✅ Connected to Cloudability MCP');
  }

  async callTool(name, args) {
    try {
      const result = await this.client.callTool({ name, arguments: args });
      const text = result?.content?.[0]?.text;
      return text ? JSON.parse(text) : null;
    } catch (err) {
      console.warn(`⚠️  ${name} failed: ${err.message}`);
      return null;
    }
  }

  async getVendorCosts(startDate, endDate) {
    console.log('📊 Fetching vendor breakdown...');
    return this.callTool('cldy_cost_report_run', {
      dimensions: 'vendor', metrics: 'unblended_cost',
      start_date: startDate, end_date: endDate,
      sort: 'unblended_costDESC', view_id: '0'
    });
  }

  async getServiceCosts(startDate, endDate) {
    console.log('📊 Fetching service breakdown...');
    return this.callTool('cldy_cost_report_run', {
      dimensions: 'vendor,service_name', metrics: 'unblended_cost',
      start_date: startDate, end_date: endDate,
      sort: 'unblended_costDESC', limit: 500, view_id: '0'
    });
  }

  async getInstanceCosts(startDate, endDate) {
    console.log('📊 Fetching instance type breakdown...');
    return this.callTool('cldy_cost_report_run', {
      dimensions: 'vendor,instance_type', metrics: 'unblended_cost',
      start_date: startDate, end_date: endDate,
      sort: 'unblended_costDESC', limit: 1000,
      filters: ['instance_type!=none'], view_id: '0'
    });
  }

  async getRightsizing(limit = 50) {
    console.log('📊 Fetching rightsizing recommendations...');
    return this.callTool('cldy_rightsizing_list', { limit, sort: '-potentialSavings' });
  }

  async disconnect() {
    if (this.transport) await this.transport.close();
  }
}
