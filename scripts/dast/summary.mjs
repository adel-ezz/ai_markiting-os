#!/usr/bin/env node
/**
 * Summarises a ZAP JSON report and fails (exit 1) on any High-risk alert (PP-12 gate:
 * "no open high/critical findings"). Medium/Low/Informational alerts are listed for triage.
 * Usage: node scripts/dast/summary.mjs zap-report.json
 */
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2] ?? 'zap-report.json', 'utf8'));
const alerts = (report.site ?? []).flatMap((s) => s.alerts ?? []);
const names = ['Informational', 'Low', 'Medium', 'High'];
const byRisk = [0, 0, 0, 0];
for (const a of alerts) byRisk[Number(a.riskcode)] += 1;
console.log(`ZAP alerts: ${names.map((n, i) => `${n}=${byRisk[i]}`).join(', ')}`);
for (const a of alerts.sort((x, y) => Number(y.riskcode) - Number(x.riskcode))) {
  const uri = a.instances?.[0]?.uri ?? '';
  console.log(
    `[${names[Number(a.riskcode)]}] ${a.pluginid} ${a.alert} (${a.count ?? a.instances?.length ?? 0}) e.g. ${uri}`,
  );
}
if (byRisk[3] > 0) {
  console.error('High-risk DAST findings present.');
  process.exit(1);
}
