import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SUMMARY = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'src', 'data', 'summary.json'), 'utf8'));
const EXPECTED_TOTAL = SUMMARY.totals.labs;

const BASE_URL = process.env.MCP_BASE_URL || 'http://127.0.0.1:8787';
const MCP_URL = `${BASE_URL}/mcp`;

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function assertNoEmails(label, value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  const hits = s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g);
  assert(!hits || hits.length === 0, `Email leak detected in ${label}: ${hits?.join(', ')}`);
}

async function rpc(method, params = {}, id = 1) {
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
  });
  const text = await res.text();
  if (res.status === 202) return { status: 202, json: null };
  assert(res.status === 200, `${method} expected HTTP 200, got ${res.status}: ${text}`);
  return { status: res.status, json: JSON.parse(text) };
}

async function main() {
  console.log(`Running CalibMCP v2 smoke tests against ${BASE_URL} ...`);

  // 1. GET /
  const infoRes = await fetch(`${BASE_URL}/`);
  assert(infoRes.status === 200, `GET / expected 200, got ${infoRes.status}`);
  const info = await infoRes.json();
  assert(info.dataset.totalLabs === EXPECTED_TOTAL && EXPECTED_TOTAL >= 465, `Expected ${EXPECTED_TOTAL} (>=465) labs, got ${info.dataset.totalLabs}`);
  console.log(`[PASS] GET / -> ${info.name} v${info.version} (${info.dataset.totalLabs} labs, ${info.dataset.activeLabs} active)`);

  // 2. GET /.well-known/openai-apps-challenge
  const chalRes = await fetch(`${BASE_URL}/.well-known/openai-apps-challenge`);
  assert(chalRes.status === 200, 'openai-apps-challenge expected 200');
  assert((chalRes.headers.get('content-type') || '').includes('text/plain'), 'challenge must be text/plain');
  console.log('[PASS] GET /.well-known/openai-apps-challenge');

  // 3. OPTIONS /mcp CORS
  const optRes = await fetch(MCP_URL, { method: 'OPTIONS' });
  assert(optRes.status === 204, `OPTIONS expected 204, got ${optRes.status}`);
  assert(optRes.headers.get('access-control-allow-origin') === '*', 'CORS header missing');
  console.log('[PASS] OPTIONS /mcp CORS');

  // 4. initialize negotiation
  for (const [reqVer, expectVer] of [
    ['2025-06-18', '2025-06-18'],
    ['2025-03-26', '2025-03-26'],
    ['2024-11-05', '2024-11-05'],
    ['2024-01-01', '2024-11-05']
  ]) {
    const { json } = await rpc('initialize', { protocolVersion: reqVer });
    assert(json.result.protocolVersion === expectVer, `initialize(${reqVer}) expected ${expectVer}, got ${json.result.protocolVersion}`);
  }
  console.log('[PASS] initialize version negotiation (2025-06-18, 2025-03-26, 2024-11-05 fallback)');

  // 5. notifications/initialized & ping
  const notif = await rpc('notifications/initialized');
  assert(notif.status === 202, 'notifications/initialized must return 202');
  const ping = await rpc('ping');
  assert(ping.json.result && typeof ping.json.result === 'object', 'ping failed');
  console.log('[PASS] notifications/initialized & ping');

  // 6. tools/list
  const { json: listJson } = await rpc('tools/list');
  const tools = listJson.result.tools;
  assert(Array.isArray(tools) && tools.length === 4, `Expected 4 tools, got ${tools?.length}`);
  for (const t of tools) {
    assert(t.title && t.title.length > 5, `Tool ${t.name} missing title`);
    assert(t.annotations && t.annotations.title === t.title, `Tool ${t.name} missing annotations.title`);
    assert(typeof t.annotations.readOnlyHint === 'boolean', `Tool ${t.name} missing annotations`);
    assert(typeof t.annotations.destructiveHint === 'boolean', `Tool ${t.name} missing destructiveHint`);
    assert(typeof t.annotations.idempotentHint === 'boolean', `Tool ${t.name} missing idempotentHint`);
    assert(typeof t.annotations.openWorldHint === 'boolean', `Tool ${t.name} missing openWorldHint`);
    assert(t.outputSchema && t.outputSchema.type === 'object' && Object.keys(t.outputSchema.properties || {}).length >= 4, `Tool ${t.name} missing valid outputSchema`);
    for (const [propName, propDef] of Object.entries(t.inputSchema?.properties || {})) {
      assert(typeof propDef.description === 'string' && propDef.description.length > 5, `Tool ${t.name}.${propName} missing description`);
      assert(Array.isArray(propDef.examples) && propDef.examples.length > 0, `Tool ${t.name}.${propName} missing examples`);
    }
  }
  const searchTool = tools.find((t) => t.name === 'search_iso17025_labs');
  assert(Array.isArray(searchTool?.inputSchema?.properties?.discipline?.enum) && searchTool.inputSchema.properties.discipline.enum.length === 10, 'search_iso17025_labs.discipline must define 10-slug enum');
  const rfqTool = tools.find((t) => t.name === 'submit_calibration_rfq');
  assert(rfqTool.annotations.readOnlyHint === false, 'submit_calibration_rfq must have readOnlyHint=false');
  console.log('[PASS] tools/list (4 tools with titles, complete annotations, outputSchema, examples & 10-slug discipline enum)');

  // 7. list_calibration_states_and_disciplines (national + OH)
  const { json: sumAll } = await rpc('tools/call', { name: 'list_calibration_states_and_disciplines', arguments: {} });
  assert(sumAll.result.structuredContent && sumAll.result.content[0].type === 'text', 'Missing structuredContent/content');
  assert(sumAll.result.structuredContent.totals.labs === EXPECTED_TOTAL, `Expected ${EXPECTED_TOTAL} labs in summary`);
  assert(sumAll.result.structuredContent.sourceCounts?.IAS === 19, 'Expected 19 IAS labs in sourceCounts');
  assert(sumAll.result.structuredContent.pdfIndexedLabs >= 430, 'Expected >=430 pdfIndexedLabs');
  assertNoEmails('list_calibration_states_and_disciplines', sumAll.result.structuredContent);

  const { json: sumOh } = await rpc('tools/call', { name: 'list_calibration_states_and_disciplines', arguments: { state: 'OH' } });
  assert(sumOh.result.structuredContent.state.code === 'OH', 'Expected OH state summary');
  assert(sumOh.result.structuredContent.disciplines.length > 0, 'Expected OH disciplines');
  console.log(`[PASS] list_calibration_states_and_disciplines (US: ${sumAll.result.structuredContent.totals.hqStates} HQ / ${sumAll.result.structuredContent.totals.statesInclSatellites} incl. satellites; OH: ${sumOh.result.structuredContent.state.totalAccessibleLabCount} accessible)`);

  // 8. search_iso17025_labs (OH dimensional + TX torque wrench)
  const { json: searchOh } = await rpc('tools/call', {
    name: 'search_iso17025_labs',
    arguments: { state: 'OH', discipline: 'dimensional-metrology', active_only: true }
  });
  const ohRes = searchOh.result.structuredContent;
  assert(ohRes.results.length > 0 && ohRes.results.length <= 5, 'Expected 1..5 OH results');
  assert(ohRes.results.every((r) => r.isActive && r.scopePdfUrl.startsWith('https://search.anab.org/public/organization_files/')), 'Invalid OH result fields');
  assert(ohRes.results.every((r) => r.profileUrl.includes('utm_source=mcp')), 'Missing UTM on profileUrl');
  assertNoEmails('search_iso17025_labs OH', ohRes);

  const { json: searchTx } = await rpc('tools/call', {
    name: 'search_iso17025_labs',
    arguments: { state: 'TX', keyword: 'torque wrench' }
  });
  const txRes = searchTx.result.structuredContent;
  assert(txRes.results.length > 0 && txRes.query.keywordMappedToAnabDisciplines.includes('Mass and Mass Related'), 'Torque wrench mapping failed');
  assert(txRes.results.some((r) => Array.isArray(r.verifiedPdfCapabilities) && r.verifiedPdfCapabilities.some((c) => String(c.scopePdfPageUrl || '').includes('#page='))), 'Expected verifiedPdfCapabilities with #page= URL in TX torque wrench results');
  assertNoEmails('search_iso17025_labs TX', txRes);
  console.log(`[PASS] search_iso17025_labs (OH dimensional: ${ohRes.totalMatchingLabs} total / top ${ohRes.showingTop}; TX torque: ${txRes.totalMatchingLabs} total w/ PDF #page citations)`);

  // 9. verify_certificate_status (Active, shared branch, Withdrawn, not found)
  const { json: vActive } = await rpc('tools/call', { name: 'verify_certificate_status', arguments: { certificate_number: 'L2186' } });
  assert(vActive.result.structuredContent.found === true && vActive.result.structuredContent.records[0].isActive === true, 'L2186 should be active');
  assertNoEmails('verify_certificate_status L2186', vActive.result.structuredContent);

  const { json: vShared } = await rpc('tools/call', { name: 'verify_certificate_status', arguments: { certificate_number: 'ACT-1265.02' } });
  assert(vShared.result.structuredContent.matchCount === 2, 'ACT-1265.02 should return 2 branches');

  const { json: vWithdrawn } = await rpc('tools/call', { name: 'verify_certificate_status', arguments: { certificate_number: 'AC-1568' } });
  assert(vWithdrawn.result.structuredContent.found === true && vWithdrawn.result.structuredContent.records[0].isActive === false, 'AC-1568 should be non-active');

  const { json: vMissing } = await rpc('tools/call', { name: 'verify_certificate_status', arguments: { certificate_number: 'FAKE-9999' } });
  assert(vMissing.result.structuredContent.found === false, 'FAKE-9999 should not be found');

  const { json: vIasActive } = await rpc('tools/call', { name: 'verify_certificate_status', arguments: { certificate_number: 'CL-137' } });
  assert(vIasActive.result.structuredContent.found === true && vIasActive.result.structuredContent.records[0].source === 'IAS' && vIasActive.result.structuredContent.records[0].isActive === true, 'CL-137 active IAS check failed');

  const { json: vIasExpired } = await rpc('tools/call', { name: 'verify_certificate_status', arguments: { certificate_number: 'CL-157' } });
  assert(vIasExpired.result.structuredContent.found === true && vIasExpired.result.structuredContent.records[0].source === 'IAS' && vIasExpired.result.structuredContent.records[0].isActive === false, 'CL-157 expired IAS check failed');
  console.log('[PASS] verify_certificate_status (Active L2186, Shared ACT-1265.02 x2, Withdrawn AC-1568, IAS Active CL-137, IAS Expired CL-157, Unknown FAKE-9999)');

  // 10. submit_calibration_rfq
  const { json: rfqRes } = await rpc('tools/call', {
    name: 'submit_calibration_rfq',
    arguments: {
      company: 'SmokeTest Precision LLC',
      contact_name: 'QA Test Buyer',
      email: 'qa-test@example.com',
      state: 'OH',
      zip: '45215',
      instruments_summary: '4x digital calipers, 1x torque wrench',
      target_lab_certificates: ['L2186', 'FAKE-000'],
      turnaround_needed: 'expedited_5_days'
    }
  });
  const rfqData = rfqRes.result.structuredContent;
  assert(rfqData.ok === true && rfqData.rfqId.startsWith('RFQ-'), 'RFQ ID missing');
  assert(rfqData.matchedTargetLabs.length === 1 && rfqData.matchedTargetLabs[0].certificateNumber === 'L2186', 'L2186 validation failed');
  assert(rfqData.unmatchedTargetCertificates.includes('FAKE-000'), 'FAKE-000 unmatched reporting failed');
  console.log(`[PASS] submit_calibration_rfq -> ${rfqData.rfqId} (matched L2186, flagged FAKE-000)`);

  // 11. POST /lead & GET /lead privacy check
  const leadRes = await fetch(`${BASE_URL}/lead`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      leadType: 'lab_claim',
      email: 'lab-owner@example.com',
      company: 'Example Metrology',
      certificateNumber: 'L2186',
      plan: 'monthly_verified_179'
    })
  });
  assert(leadRes.status === 200, `POST /lead expected 200, got ${leadRes.status}`);
  const leadJson = await leadRes.json();
  assert(leadJson.ok === true && leadJson.leadId.startsWith('CLM-'), 'lab_claim leadId missing');

  const getLeadRes = await fetch(`${BASE_URL}/lead`);
  assert(getLeadRes.status === 404, `GET /lead must NOT expose leads (expected 404, got ${getLeadRes.status})`);
  console.log(`[PASS] POST /lead (${leadJson.leadId}) + GET /lead blocked (404)`);

  console.log('\nALL 11 SMOKE TESTS PASSED 100%!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
