import labsData from './data/labs.public.json';
import summaryData from './data/summary.json';
import scopeHighlightsData from './data/scope-highlights.public.json';
import cmcExcerptsData from './data/cmc-excerpts.public.json';
import { CONFIG, withUtm } from './config';

interface SatelliteLocation {
  name: string;
  city: string;
  state: string;
  stateSlug: string;
  zip: string;
}

interface PublicLab {
  slug: string;
  name: string;
  city: string;
  state: string;
  stateName: string;
  stateSlug: string;
  zip: string;
  addressLine: string;
  certificateNumber: string;
  standard: string;
  accreditationStatus: string;
  isActive: boolean;
  effectiveThrough: string;
  effectiveThroughIso: string | null;
  disciplines: string[];
  disciplineSlugs: string[];
  additionalCategories: string[];
  website: string;
  scopePdfUrl: string;
  certPdfUrl: string;
  satelliteCount: number;
  satellites: SatelliteLocation[];
  source: string;
  verifiedAt: string;
}

interface StateSummary {
  code: string;
  name: string;
  slug: string;
  hqLabCount: number;
  activeHqLabCount: number;
  nonActiveHqLabCount: number;
  satelliteSiteCount: number;
  externalSatelliteLabCount: number;
  totalAccessibleLabCount: number;
  disciplineCounts: Record<string, number>;
}

interface DisciplineSummary {
  slug: string;
  anabName: string;
  shortName: string;
  description: string;
  labCount: number;
  activeLabCount: number;
  stateCounts: Record<string, number>;
}

interface SummaryData {
  source: string;
  sourceEndpoint: string;
  sourceCounts?: Record<string, number>;
  ingestedAt: string;
  verifiedDate: string;
  standard: string;
  totals: {
    labs: number;
    activeLabs: number;
    nonActiveLabs: number;
    hqStates: number;
    statesInclSatellites: number;
    satelliteLocations: number;
    disciplines: number;
    stateDisciplinePairs: number;
    labsWithScopePdf: number;
  };
  statusCounts: Record<string, number>;
  states: StateSummary[];
  disciplines: DisciplineSummary[];
}

interface ScopeCapabilityHit {
  key: string;
  label: string;
  pages: number[];
}

interface ScopeHighlightEntry {
  pdfPages: number;
  scannedPages: number;
  extractedAt: string;
  capabilities: ScopeCapabilityHit[];
}

interface ScopeHighlightsData {
  source: string;
  extractedAt: string;
  totalParsed: number;
  totalFailed: number;
  capabilityCounts: Record<string, number>;
  bySlug: Record<string, ScopeHighlightEntry>;
}

interface CmcExcerptItem {
  text: string;
  units: string[];
  cues: string[];
  page: number;
}

interface CmcExcerptEntry {
  certificateNumber: string;
  source: string;
  totalPages: number;
  excerpts: CmcExcerptItem[];
}

interface CmcExcerptsData {
  source: string;
  verifiedAt: string;
  totalCachedPdfs: number;
  totalParsedLabs: number;
  labsWithExcerpts: number;
  totalExcerpts: number;
  scannedImageOnlyLabs: number;
  uncachedLabs: number;
  failedLabs: number;
  disclaimer: string;
  bySlug: Record<string, CmcExcerptEntry>;
}

export interface Env {
  LEADS_KV: {
    put: (key: string, value: string, options?: { metadata?: Record<string, string | number | boolean> }) => Promise<void>;
  };
  INTENT_ROUTER_URL?: string;
  INTENT_ROUTER_KEY?: string;
}

interface VerifiedPartner {
  externalId: string;
  slug: string | null;
  name: string;
  state: string | null;
  tier: string;
  slaHours: number;
  expeditedAvailable: boolean;
}

let partnerCache: { fetchedAt: number; map: Map<string, VerifiedPartner> } | null = null;
const PARTNER_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchVerifiedPartners(env: Env): Promise<Map<string, VerifiedPartner>> {
  if (!env.INTENT_ROUTER_URL) return new Map();
  const now = Date.now();
  if (partnerCache && now - partnerCache.fetchedAt < PARTNER_CACHE_TTL_MS) {
    return partnerCache.map;
  }
  const map = new Map<string, VerifiedPartner>();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${env.INTENT_ROUTER_URL}/v1/partners/calib`, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = (await res.json()) as { partners?: VerifiedPartner[] };
      for (const p of data.partners || []) {
        if (p.externalId) map.set(p.externalId.toUpperCase(), p);
      }
      partnerCache = { fetchedAt: now, map };
    }
  } catch {
    // Graceful fallback: never break lab search if router is temporarily unavailable
  }
  return map;
}

async function forwardToIntentRouter(env: Env, payload: Record<string, unknown>): Promise<void> {
  if (!env.INTENT_ROUTER_URL || !env.INTENT_ROUTER_KEY) return;
  const routerBase = env.INTENT_ROUTER_URL.replace(/\/+$/, '');
  try {
    const res = await fetch(`${routerBase}/v1/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Router-Key': env.INTENT_ROUTER_KEY
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      logEvent('intent_router_error', { status: res.status, intentId: payload.intent_id });
    } else {
      logEvent('intent_router_forwarded', { status: res.status, intentId: payload.intent_id });
    }
  } catch (err) {
    logEvent('intent_router_failed', { error: String(err), intentId: payload.intent_id });
  }
}

async function capturePostHogEvent(
  event: string,
  distinctId: string,
  properties: Record<string, unknown>
): Promise<void> {
  if (!CONFIG.posthogKey) return;
  const cleanProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(properties)) {
    if (v !== undefined) cleanProps[k] = v;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    await fetch(`${CONFIG.posthogHost}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        api_key: CONFIG.posthogKey,
        event,
        distinct_id: distinctId,
        properties: {
          site_project: 'calibmcp',
          source: 'mcp_worker',
          $lib: 'cloudflare-worker',
          ...cleanProps
        }
      })
    });
  } catch {
    // Non-blocking: never affect Worker responses
  } finally {
    clearTimeout(timer);
  }
}

const labs = labsData as unknown as PublicLab[];
const summary = summaryData as unknown as SummaryData;
const scopeHighlights = scopeHighlightsData as unknown as ScopeHighlightsData;
const cmcExcerpts = cmcExcerptsData as unknown as CmcExcerptsData;

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
const MAX_SEARCH_RESULTS = 5;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
};

const isolateRateBuckets = new Map<string, { count: number; expiresAt: number }>();

async function checkEdgeRateLimit(ip: string, bucket: string, limit: number, windowSec: number): Promise<boolean> {
  const now = Date.now();
  const windowId = Math.floor(now / (windowSec * 1000));
  const cacheKey = `https://rate-limit.internal/${bucket}/${encodeURIComponent(ip)}/${windowId}`;
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (cache) {
      const req = new Request(cacheKey);
      const hit = await cache.match(req);
      const current = hit ? Number((await hit.text()).trim()) || 0 : 0;
      if (current >= limit) return false;
      await cache.put(
        req,
        new Response(String(current + 1), {
          headers: { 'Cache-Control': `public, max-age=${windowSec}` }
        })
      );
      return true;
    }
  } catch {
    // Fallback to isolate map
  }
  const existing = isolateRateBuckets.get(cacheKey);
  if (!existing || now >= existing.expiresAt) {
    isolateRateBuckets.set(cacheKey, { count: 1, expiresAt: now + windowSec * 1000 });
    return true;
  }
  if (existing.count >= limit) return false;
  existing.count += 1;
  return true;
}

const INSTRUMENT_TO_DISCIPLINE_HINT: Array<{ terms: string[]; disciplineSlug: string }> = [
  { terms: ['torque', 'wrench', 'pressure', 'gauge', 'deadweight', 'force', 'load cell', 'balance', 'scale', 'mass', 'weight', 'pipette', 'vacuum', 'manometer', 'flow'], disciplineSlug: 'mass-force-pressure-torque' },
  { terms: ['caliper', 'micrometer', 'cmm', 'dimension', 'length', 'gauge block', 'gage block', 'ring gage', 'plug gage', 'thread', 'optical comparator', 'bore', 'height gage', 'laser tracker'], disciplineSlug: 'dimensional-metrology' },
  { terms: ['multimeter', 'dmm', 'oscilloscope', 'scope', 'voltage', 'current', 'resistance', 'ohm', 'capacitance', 'inductance', 'fluke', 'electrical', 'hipot', 'megger', 'power supply', 'clamp'], disciplineSlug: 'electrical-dc-low-frequency' },
  { terms: ['thermocouple', 'rtd', 'thermometer', 'temperature', 'oven', 'chamber', 'freezer', 'incubator', 'humidity', 'hygrometer', 'dew point', 'ir camera', 'thermal', 'bath', 'autoclave', 'pyrometer'], disciplineSlug: 'thermodynamic-temperature' },
  { terms: ['frequency', 'timer', 'stopwatch', 'tachometer', 'counter', 'clock', 'gpsdo', 'time', 'rpm', 'strobe'], disciplineSlug: 'time-and-frequency' },
  { terms: ['ph', 'conductivity', 'gas', 'chemical', 'titration', 'viscometer', 'viscosity', 'refractometer', 'dissolved oxygen', 'brix', 'density'], disciplineSlug: 'chemical-quantities' },
  { terms: ['rf', 'microwave', 'spectrum analyzer', 'vna', 'network analyzer', 'attenuator', 'antenna', 'power sensor', 'signal generator'], disciplineSlug: 'electrical-rf-microwave' },
  { terms: ['accelerometer', 'vibration', 'sound', 'acoustic', 'microphone', 'decibel', 'spl', 'shaker', 'noise'], disciplineSlug: 'acoustics-and-vibration' },
  { terms: ['lux', 'light', 'uv', 'irradiance', 'luminance', 'photometer', 'radiometer', 'spectrophotometer', 'colorimeter', 'gloss'], disciplineSlug: 'photometry-and-radiometry' },
  { terms: ['radiation', 'dosimeter', 'geiger', 'ionizing', 'x-ray', 'survey meter', 'alpha', 'beta', 'gamma'], disciplineSlug: 'ionizing-radiation' }
];

const CAPABILITY_KEYWORD_HINTS: Array<{ terms: string[]; capKeys: string[]; instrumentSlug?: string }> = [
  { terms: ['torque', 'wrench'], capKeys: ['torque-wrench'], instrumentSlug: 'torque-wrench-calibration' },
  { terms: ['cmm', 'coordinate measuring'], capKeys: ['cmm'], instrumentSlug: 'cmm-calibration' },
  { terms: ['caliper', 'micrometer', 'height gage', 'height gauge'], capKeys: ['caliper-micrometer'], instrumentSlug: 'micrometer-caliper-calibration' },
  { terms: ['gage block', 'gauge block'], capKeys: ['gage-block'], instrumentSlug: 'gage-block-calibration' },
  { terms: ['thread', 'ring gage', 'plug gage', 'pin gage'], capKeys: ['thread-ring-plug'] },
  { terms: ['optical comparator', 'vision system', 'laser tracker'], capKeys: ['optical-comparator'] },
  { terms: ['pressure', 'manometer', 'baromet', 'vacuum'], capKeys: ['pressure-gauge'], instrumentSlug: 'pressure-gauge-calibration' },
  { terms: ['deadweight', 'piston gauge'], capKeys: ['deadweight-tester'] },
  { terms: ['scale', 'balance', 'weighing', 'mass standard'], capKeys: ['scale-balance'], instrumentSlug: 'scale-balance-calibration' },
  { terms: ['load cell', 'force', 'dynamometer'], capKeys: ['force-load-cell'], instrumentSlug: 'force-load-cell-calibration' },
  { terms: ['pipette', 'burett', 'volumetric', 'liquid handler'], capKeys: ['pipette-volumetric'], instrumentSlug: 'pipette-calibration' },
  { terms: ['multimeter', 'dmm', 'voltmeter', 'ammeter', 'ohmmeter'], capKeys: ['multimeter'], instrumentSlug: 'multimeter-oscilloscope-calibration' },
  { terms: ['oscilloscope', 'scope'], capKeys: ['oscilloscope'], instrumentSlug: 'multimeter-oscilloscope-calibration' },
  { terms: ['process calibrator', 'multi-product calibrator', 'fluke'], capKeys: ['electrical-calibrator'] },
  { terms: ['hipot', 'dielectric', 'insulation tester', 'megger'], capKeys: ['hipot-insulation'] },
  { terms: ['thermocouple'], capKeys: ['thermocouple'], instrumentSlug: 'thermocouple-temperature-calibration' },
  { terms: ['rtd', 'prt', 'sprt', 'thermometer', 'thermistor'], capKeys: ['rtd-prt'], instrumentSlug: 'thermocouple-temperature-calibration' },
  { terms: ['oven', 'chamber', 'autoclave', 'incubator', 'freezer', 'thermal mapping', 'bath'], capKeys: ['oven-chamber'] },
  { terms: ['humidity', 'hygrometer', 'dew point'], capKeys: ['humidity-hygrometer'] },
  { terms: ['ir thermometer', 'infrared thermometer', 'thermal camera', 'pyrometer', 'blackbody'], capKeys: ['ir-thermometer'] },
  { terms: ['frequency', 'timer', 'stopwatch', 'interval counter'], capKeys: ['frequency-timer'] },
  { terms: ['tachometer', 'rpm', 'stroboscope'], capKeys: ['tachometer'] },
  { terms: ['rf', 'spectrum analyzer', 'attenuator', 'signal generator'], capKeys: ['rf-spectrum-analyzer'], instrumentSlug: 'rf-spectrum-analyzer-calibration' },
  { terms: ['network analyzer', 'vna', 'antenna'], capKeys: ['network-analyzer'], instrumentSlug: 'rf-spectrum-analyzer-calibration' },
  { terms: ['accelerometer', 'vibration', 'shaker', 'exciter'], capKeys: ['accelerometer-vibration'], instrumentSlug: 'accelerometer-vibration-calibration' },
  { terms: ['sound level', 'microphone', 'acoustic', 'spl', 'decibel', 'noise'], capKeys: ['sound-level-meter'] },
  { terms: ['ph ', 'ph meter', 'conductivity', 'gas analyzer', 'viscometer', 'refractometer', 'dissolved oxygen'], capKeys: ['ph-conductivity'] },
  { terms: ['lux', 'photometer', 'radiometer', 'uv meter', 'irradiance', 'luminance', 'spectrophotometer'], capKeys: ['photometry-uv'] },
  { terms: ['radiation', 'dosimeter', 'survey meter', 'geiger', 'ionizing'], capKeys: ['radiation-dosimeter'] },
  { terms: ['onsite', 'on-site', 'on site', 'field calibration'], capKeys: ['onsite-calibration'] }
];

const DISCIPLINE_BY_SLUG = new Map(summary.disciplines.map((d) => [d.slug, d]));
const STATE_BY_CODE = new Map(summary.states.map((s) => [s.code, s]));

const TOOLS = [
  {
    name: 'list_calibration_states_and_disciplines',
    title: 'List US ISO/IEC 17025 States & Calibration Disciplines',
    description:
      'Get high-level verified ANAB & IAS ISO/IEC 17025:2017 US calibration coverage counts across states (HQ and US satellite branches) and all 10 official ANAB calibration disciplines, including sourceCounts, pdfIndexedLabs, cmcIndexedLabs, active vs. non-active totals, and directory links. Empty/error behavior: if state is unrecognized, returns { isError: true, content } listing available 2-letter US state codes. Use this tool first for geographic/discipline overviews or state counts; use search_iso17025_labs to retrieve specific labs, or verify_certificate_status to check a known certificate number.',
    annotations: {
      title: 'List US ISO/IEC 17025 States & Calibration Disciplines',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        state: {
          type: 'string',
          minLength: 2,
          maxLength: 40,
          examples: ['TX', 'OH', 'CA', 'Texas'],
          description: 'Optional US state filter (2-letter code like "TX", "OH", "CA", or full name like "Texas") to inspect discipline counts available in that state.'
        }
      }
    },
    outputSchema: {
      type: 'object',
      required: ['source', 'verifiedDate', 'standard'],
      additionalProperties: true,
      properties: {
        source: { type: 'string', description: 'Official accreditation directory source label.' },
        verifiedDate: { type: 'string', description: 'ISO date of verified dataset snapshot (YYYY-MM-DD).' },
        standard: { type: 'string', description: 'Accreditation standard identifier (ISO/IEC 17025:2017).' },
        sourceCounts: { type: 'object', additionalProperties: { type: 'number' }, description: 'Lab counts broken down by accreditation body (ANAB, IAS).' },
        pdfIndexedLabs: { type: 'number', description: 'Total labs with indexed official Scope PDF capability highlights.' },
        cmcIndexedLabs: { type: 'number', description: 'Total labs with deterministic sanitized CMC parameter excerpts.' },
        totals: { type: 'object', additionalProperties: { type: 'number' }, description: 'National dataset coverage totals (labs, activeLabs, nonActiveLabs, hqStates, statesInclSatellites, satelliteLocations, disciplines, stateDisciplinePairs, labsWithScopePdf).' },
        statusCounts: { type: 'object', additionalProperties: { type: 'number' }, description: 'Lab counts grouped by official accreditation status.' },
        state: { type: 'object', additionalProperties: true, description: 'Single-state summary returned when state filter is supplied.' },
        states: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'State-level coverage summaries across all US states with accessible labs.' },
        disciplines: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Calibration discipline summaries and directory URLs.' },
        directoryHomeUrl: { type: 'string', description: 'UTM-tagged CalibMCP directory homepage URL.' },
        note: { type: 'string', description: 'Scope verification guidance note for single-state results.' },
        antiHallucinationNote: { type: 'string', description: 'Scope limitation and data integrity note for national results.' }
      }
    }
  },
  {
    name: 'search_iso17025_labs',
    title: 'Search Verified US ISO/IEC 17025 Calibration Labs',
    description:
      'Discover up to Top 5 verified ANAB & IAS ISO/IEC 17025:2017 US calibration laboratories matching optional state, discipline, and keyword filters (city, ZIP, lab name, source, additional category, instrument type, or concrete CMC ranges/units such as "torque 2000 ft-lb", "8.5 digit multimeter", "RF", "CMM", or on-site calibration). Prioritizes labs with deterministic official Scope PDF capability and sanitized CMC excerpt matches, returning exact #page=X citation links, certificate numbers, expiration dates, accreditation status, and direct Scope PDF URLs. Never returns private contact emails or fabricates CMC uncertainties. Empty/error behavior: valid filters with no matches return { totalMatchingLabs: 0, showingTop: 0, results: [] }; unrecognized state or discipline returns { isError: true, content } with valid codes/slugs. Use verify_certificate_status instead when checking one known certificate number; use submit_calibration_rfq only when the user explicitly asks to request quotes with buyer contact info.',
    annotations: {
      title: 'Search Verified US ISO/IEC 17025 Calibration Labs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        state: {
          type: 'string',
          minLength: 2,
          maxLength: 40,
          examples: ['TX', 'OH', 'CA'],
          description: 'Optional US state filter (2-letter code like "OH", "CA", "TX", or full state name like "Ohio").'
        },
        discipline: {
          type: 'string',
          minLength: 2,
          maxLength: 60,
          enum: [
            'dimensional-metrology',
            'mass-force-pressure-torque',
            'electrical-dc-low-frequency',
            'thermodynamic-temperature',
            'time-and-frequency',
            'chemical-quantities',
            'electrical-rf-microwave',
            'acoustics-and-vibration',
            'photometry-and-radiometry',
            'ionizing-radiation'
          ],
          examples: ['dimensional-metrology', 'mass-force-pressure-torque', 'electrical-rf-microwave'],
          description: 'Optional canonical calibration discipline slug (note: IAS-accredited labs do not carry ANAB discipline tags; omit this field and use keyword to search across both ANAB and IAS).'
        },
        keyword: {
          type: 'string',
          minLength: 1,
          maxLength: 120,
          examples: ['torque wrench 2000 ft-lb', 'Houston', 'CMM', '45215', 'CL-137'],
          description:
            'Optional keyword matching city (e.g. "Houston"), ZIP prefix (e.g. "45215"), lab name, ANAB/IAS certificate number, additional category (e.g. "3D Measurement", "Mechanical Testing"), instrument term, or CMC unit/range.'
        },
        active_only: {
          type: 'boolean',
          default: true,
          examples: [true, false],
          description: 'When true (default), return Active ANAB & IAS accreditations only. Set false to include Withdrawn, Voluntary Withdrawal, Inactive, Expired, or Suspended records for audit checks.'
        },
        include_satellites: {
          type: 'boolean',
          default: true,
          examples: [true, false],
          description: 'When filtering by state, also include labs headquartered in another state that maintain an ANAB or IAS-listed US satellite site in that state (default: true).'
        }
      }
    },
    outputSchema: {
      type: 'object',
      required: ['source', 'verifiedDate', 'query', 'totalMatchingLabs', 'showingTop', 'results', 'nextStepUrls', 'antiHallucinationDisclaimer'],
      additionalProperties: true,
      properties: {
        source: { type: 'string', description: 'Official accreditation directory source label.' },
        verifiedDate: { type: 'string', description: 'ISO date of verified dataset snapshot (YYYY-MM-DD).' },
        query: { type: 'object', additionalProperties: true, description: 'Normalized query parameters and inferred discipline/capability/CMC match stats.' },
        totalMatchingLabs: { type: 'number', description: 'Total number of matching labs (0 when no labs match).' },
        showingTop: { type: 'number', description: 'Number of labs returned in results (max 5).' },
        results: {
          type: 'array',
          description: 'Up to Top 5 matching calibration laboratories ordered by relevance.',
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              name: { type: 'string' },
              city: { type: 'string' },
              state: { type: 'string' },
              certificateNumber: { type: 'string' },
              accreditationStatus: { type: 'string' },
              isActive: { type: 'boolean' },
              scopePdfUrl: { type: ['string', 'null'] },
              profileUrl: { type: 'string' },
              source: { type: 'string' },
              verifiedPdfCapabilities: { type: 'array', items: { type: 'object', additionalProperties: true } },
              cmcExcerpts: { type: 'array', items: { type: 'object', additionalProperties: true } }
            }
          }
        },
        nextStepUrls: { type: 'object', additionalProperties: { type: 'string' }, description: 'UTM-tagged CalibMCP directory links for broader browsing.' },
        antiHallucinationDisclaimer: { type: 'string', description: 'Verification disclaimer reminding buyers to confirm CMC ranges in linked Scope PDFs.' }
      }
    }
  },
  {
    name: 'verify_certificate_status',
    title: 'Verify ANAB or IAS ISO/IEC 17025 Certificate Status',
    description:
      'Audit and verify a specific laboratory or ANAB/IAS certificate number (e.g. "L2186", "AC-1568", "ACT-1265.02", "CL-137") against the official ANAB & IAS USA ISO/IEC 17025:2017 snapshot. Returns exact accreditation status (Active, Suspended, Withdrawn, Voluntary Withdrawal, Inactive, or Expired), effective_through date, days until expiration (when active), accredited disciplines, PDF-cited capabilities with #page=X links, satellite branches, and official Scope PDF link. Empty/error behavior: if neither certificate_number nor lab_name is supplied, returns { isError: true, content }; if no matching lab exists in the snapshot, returns { found: false, message, directoryUrl } without implying invalidity (may be A2LA/NVLAP/PJLA). Use search_iso17025_labs for open discovery.',
    annotations: {
      title: 'Verify ANAB or IAS ISO/IEC 17025 Certificate Status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        certificate_number: {
          type: 'string',
          minLength: 2,
          maxLength: 40,
          examples: ['L2186', 'AC-1568', 'ACT-1265.02', 'CL-137'],
          description: 'ANAB or IAS certificate number (e.g. "L2186" for ANAB, "CL-137" for IAS). Provide this or lab_name (at least one required).'
        },
        lab_name: {
          type: 'string',
          minLength: 2,
          maxLength: 120,
          examples: ['Southwest Calibration Service', '3D Engineering Solutions'],
          description: 'Full or partial laboratory name (e.g. "3D Engineering Solutions") when the certificate number is unknown. Provide this or certificate_number.'
        }
      }
    },
    outputSchema: {
      type: 'object',
      required: ['found', 'source', 'verifiedDate', 'query'],
      additionalProperties: true,
      properties: {
        found: { type: 'boolean', description: 'Whether at least one matching ANAB or IAS record was found.' },
        matchCount: { type: 'number', description: 'Total matched lab/branch records (present when found=true).' },
        source: { type: 'string', description: 'Official accreditation directory source label.' },
        verifiedDate: { type: 'string', description: 'ISO date of verified dataset snapshot (YYYY-MM-DD).' },
        query: { type: 'object', additionalProperties: true, description: 'Echoed certificate_number and lab_name inputs.' },
        records: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Up to 10 matched certificate records including status, expiration, PDF URLs, and satellites.' },
        auditNote: { type: 'string', description: 'Compliance reminder to check live registries prior to regulated audits.' },
        message: { type: 'string', description: 'Explanation returned when found=false.' },
        directoryUrl: { type: 'string', description: 'Directory homepage URL returned when found=false.' }
      }
    }
  },
  {
    name: 'submit_calibration_rfq',
    title: 'Submit Calibration Request for Quote (RFQ)',
    description:
      'Submit a structured ISO/IEC 17025 calibration Request for Quote (RFQ) directly into the CalibMCP dispatch queue (Cloudflare KV) on behalf of the buyer. Side effects: stores the submitted business contact details and instrument list internally for matching ($0 charged, no automatic payment or external email sent directly from this tool, never exposes private lab emails). Validates any optional target ANAB or IAS certificate numbers against the official registry and returns an RFQ confirmation ID. Empty/error behavior: missing required fields, invalid email, or rate-limit hit (>5/10min per IP) returns { isError: true, content }; unrecognized target certificates are listed in unmatchedTargetCertificates while valid ones appear in matchedTargetLabs. Call this tool ONLY when the user explicitly requests to submit a quote and supplies company, contact_name, email, state, and instruments_summary.',
    annotations: {
      title: 'Submit Calibration Request for Quote (RFQ)',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['company', 'contact_name', 'email', 'state', 'instruments_summary'],
      properties: {
        company: {
          type: 'string',
          minLength: 2,
          maxLength: 160,
          examples: ['Acme Precision Manufacturing LLC'],
          description: 'Requesting company or organization legal/trade name (e.g. "Acme Precision Manufacturing LLC").'
        },
        contact_name: {
          type: 'string',
          minLength: 2,
          maxLength: 120,
          examples: ['Jane Doe'],
          description: 'Full name of the buyer, engineer, or quality manager submitting the RFQ (e.g. "Jane Doe").'
        },
        email: {
          type: 'string',
          format: 'email',
          minLength: 5,
          maxLength: 160,
          examples: ['buyer@company.com'],
          description: 'Work email address to receive quote responses (e.g. "buyer@company.com"). Never published publicly.'
        },
        state: {
          type: 'string',
          minLength: 2,
          maxLength: 40,
          examples: ['OH', 'TX', 'CA'],
          description: 'US state where instruments are located — 2-letter code (e.g. "OH") or full state name (e.g. "Ohio").'
        },
        zip: {
          type: 'string',
          minLength: 3,
          maxLength: 20,
          examples: ['45215', '77477'],
          description: 'Optional 5-digit US ZIP code (e.g. "45215") for regional pickup or onsite calibration matching.'
        },
        instruments_summary: {
          type: 'string',
          minLength: 5,
          maxLength: 2000,
          examples: ['6x digital calipers 0-6 in, 2x torque wrenches 50-250 ft-lb; need ISO/IEC 17025 certs within 2 weeks'],
          description: 'Structured summary of instruments, quantities, measurement ranges, tolerances/as-found-as-left requirements, and target due date.'
        },
        target_lab_certificates: {
          type: 'array',
          maxItems: 10,
          items: { type: 'string', minLength: 2, maxLength: 40 },
          examples: [['L2186'], ['L2165', 'CL-137']],
          description: 'Optional list of ANAB or IAS certificate numbers (e.g. ["L2186", "CL-137"]) to validate against the registry and prioritize during RFQ matching.'
        },
        turnaround_needed: {
          type: 'string',
          default: 'standard',
          enum: ['standard', 'expedited_5_days', 'emergency_48h', 'onsite'],
          examples: ['standard', 'expedited_5_days', 'onsite'],
          description: 'Preferred calibration turnaround or onsite service requirement: "standard" (7-10 business days, default), "expedited_5_days" (3-5 days), "emergency_48h" (24-48 hours), or "onsite" (calibration at buyer facility).'
        }
      }
    },
    outputSchema: {
      type: 'object',
      required: [
        'ok',
        'rfqId',
        'status',
        'routerQueued',
        'chargedTodayUsd',
        'company',
        'state',
        'turnaroundNeeded',
        'matchedTargetLabs',
        'unmatchedTargetCertificates',
        'receivedAt',
        'nextStepUrls',
        'message'
      ],
      additionalProperties: true,
      properties: {
        ok: { type: 'boolean', description: 'True when the RFQ was persisted successfully.' },
        rfqId: { type: 'string', description: 'Generated RFQ tracking ID (RFQ-YYYYMMDD-XXXXXXXX).' },
        status: { type: 'string', description: 'Dispatch queue status (received_pending_dispatch).' },
        routerQueued: { type: 'boolean', description: 'Whether the RFQ was queued for intent-router dispatch.' },
        chargedTodayUsd: { type: 'number', description: 'Amount charged upon submission (always 0).' },
        company: { type: 'string', description: 'Submitted company name.' },
        state: { type: 'string', description: 'Resolved US state code.' },
        turnaroundNeeded: { type: 'string', description: 'Requested turnaround tier.' },
        matchedTargetLabs: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Target certificates matched in the official ANAB & IAS registry.' },
        unmatchedTargetCertificates: { type: 'array', items: { type: 'string' }, description: 'Target certificates not found in the current snapshot.' },
        receivedAt: { type: 'string', description: 'UTC ISO timestamp of submission.' },
        nextStepUrls: { type: 'object', additionalProperties: { type: 'string' }, description: 'Follow-up CalibMCP directory URLs.' },
        message: { type: 'string', description: 'Human-readable confirmation summary.' }
      }
    }
  }
];

function logEvent(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), service: CONFIG.serverName, event, ...data }));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}

function jsonRpcResult(id: unknown, result: unknown): Response {
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, result }, 200);
}

function jsonRpcError(id: unknown, code: number, message: string): Response {
  return jsonResponse({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, 200);
}

function toolOk(payload: Record<string, unknown>) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload
  };
}

function toolErr(message: string) {
  return {
    isError: true,
    content: [{ type: 'text', text: message }]
  };
}

function normalizeStr(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

function resolveState(raw: string): StateSummary | null {
  const q = normalizeStr(raw);
  if (!q) return null;
  const upper = q.toUpperCase();
  if (STATE_BY_CODE.has(upper)) return STATE_BY_CODE.get(upper)!;
  return summary.states.find((s) => s.slug === q || s.name.toLowerCase() === q) || null;
}

function resolveDiscipline(raw: string): DisciplineSummary | null {
  const q = normalizeStr(raw);
  if (!q) return null;
  const exact = summary.disciplines.find(
    (d) => d.slug === q || d.anabName.toLowerCase() === q || d.shortName.toLowerCase() === q
  );
  if (exact) return exact;
  const partial = summary.disciplines.find(
    (d) => d.slug.includes(q) || d.anabName.toLowerCase().includes(q) || d.shortName.toLowerCase().includes(q)
  );
  if (partial) return partial;
  for (const hint of INSTRUMENT_TO_DISCIPLINE_HINT) {
    if (hint.terms.some((t) => q.includes(t))) {
      return DISCIPLINE_BY_SLUG.get(hint.disciplineSlug) || null;
    }
  }
  return null;
}

function inferDisciplinesFromKeyword(keyword: string): string[] {
  const q = normalizeStr(keyword);
  if (!q) return [];
  const matched = new Set<string>();
  for (const hint of INSTRUMENT_TO_DISCIPLINE_HINT) {
    if (hint.terms.some((t) => q.includes(t))) {
      matched.add(hint.disciplineSlug);
    }
  }
  return Array.from(matched);
}

function daysUntilIso(isoDate: string | null): number | null {
  if (!isoDate) return null;
  const target = Date.parse(`${isoDate}T23:59:59Z`);
  if (Number.isNaN(target)) return null;
  const diffMs = target - Date.now();
  return Math.ceil(diffMs / 86400000);
}

function inferCapabilitiesFromKeyword(keyword: string): { capKeys: string[]; instrumentSlugs: string[] } {
  const q = normalizeStr(keyword);
  if (!q) return { capKeys: [], instrumentSlugs: [] };
  const capKeys = new Set<string>();
  const instrumentSlugs = new Set<string>();
  for (const hint of CAPABILITY_KEYWORD_HINTS) {
    if (hint.terms.some((t) => q.includes(t))) {
      for (const k of hint.capKeys) capKeys.add(k);
      if (hint.instrumentSlug) instrumentSlugs.add(hint.instrumentSlug);
    }
  }
  return { capKeys: Array.from(capKeys), instrumentSlugs: Array.from(instrumentSlugs) };
}

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'lab', 'labs', 'calibration', 'iso', '17025', 'cert', 'certified', 'accredited', 'near', 'need', 'to', 'of', 'in', 'up']);

function normalizeUnitToken(raw: string): string {
  const s = raw.toLowerCase().replace(/\u00b5|\u03bc/g, 'u').replace(/[\s·_]/g, '-').replace(/ω/g, 'ohm');
  if (/^(?:ft-lbf?|lbf?-ft|ftlb)$/.test(s)) return 'ft-lb';
  if (/^(?:in-lbf?|lbf?-in|inlb)$/.test(s)) return 'in-lb';
  if (/^(?:oz-in|in-oz)$/.test(s)) return 'oz-in';
  if (/^(?:n-m|nm)$/.test(s)) return 'nm';
  if (/^(?:ohms?)$/.test(s)) return 'ohm';
  if (/^(?:deg-?f|°f)$/.test(s)) return 'degf';
  if (/^(?:deg-?c|°c)$/.test(s)) return 'degc';
  if (/^(?:psi[ag]?)$/.test(s)) return 'psi';
  if (/^(?:lbs?)$/.test(s)) return 'lb';
  return s;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  if (term.length <= 3 && /^[a-z0-9]+$/.test(term)) {
    return new RegExp(`\\b${escapeRegex(term)}\\b`, 'i').test(haystack);
  }
  return haystack.includes(term);
}

interface ParsedCmcQuery {
  lower: string;
  compact: string;
  tokens: string[];
  normUnits: string[];
  numbers: number[];
}

function parseCmcQuery(raw: string): ParsedCmcQuery {
  const lower = normalizeStr(raw);
  const compact = lower.replace(/(\d)[\s,](?=\d{3}\b)/g, '$1');
  const normUnits = new Set<string>();
  const unitHits = compact.match(/(?:ft[\s·\-]?lbf?|lbf?[\s·\-]?ft|in[\s·\-]?lbf?|lbf?[\s·\-]?in|oz[\s·\-]?in|n[\s·\-]?m|psi[ag]?|kpa|mpa|mbar|bar|inhg|mmhg|torr|kgf|gf|kg|mg|lbs?|oz|μm|µm|um|μin|µin|uin|mm|cm|nm|kv|mv|vdc|vac|ma|μa|µa|ua|adc|aac|kω|mω|gω|mω|ω|ohms?|khz|mhz|ghz|hz|dbm|db|ph|rh|rpm|hrc|hrb|hra|hv|hbw|hk|ml|μl|µl|gpm|cfm|scfm|lux|°\s?[cf]|deg\s?[cf])\b/gi) || [];
  for (const u of unitHits) normUnits.add(normalizeUnitToken(u));

  const numbers: number[] = [];
  const numMatches = compact.match(/\d+(?:\.\d+)?/g) || [];
  for (const n of numMatches) {
    const val = Number(n);
    if (Number.isFinite(val)) numbers.push(val);
  }

  const rawTokens = compact
    .replace(/\b(?:ft[\s·\-]?lbf?|lbf?[\s·\-]?ft|in[\s·\-]?lbf?|lbf?[\s·\-]?in|oz[\s·\-]?in)\b/gi, ' ')
    .split(/[^a-z0-9.]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t) && !/^\d+(?:\.\d+)?$/.test(t));

  // Preserve compound model/precision phrases like "8.5 digit"
  const tokens = Array.from(new Set(rawTokens));
  if (/\b8\.5\s*digit\b/i.test(lower)) tokens.push('8.5 digit');
  if (/\b6\.5\s*digit\b/i.test(lower)) tokens.push('6.5 digit');
  if (/\b7\.5\s*digit\b/i.test(lower)) tokens.push('7.5 digit');

  return { lower, compact, tokens, normUnits: Array.from(normUnits), numbers };
}

function excerptCoversNumber(textCompact: string, target: number): 'exact' | 'range' | null {
  if (new RegExp(`(?<![\\d.])${escapeRegex(String(target))}(?![\\d.])`).test(textCompact)) {
    return 'exact';
  }
  const rangeRe = /(-?\d+(?:\.\d+)?)\s*(?:to|–|—|-)\s*(-?\d+(?:\.\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = rangeRe.exec(textCompact)) !== null) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      if (hi > lo && target >= lo && target <= hi) return 'range';
    }
  }
  const upToRe = /up\s+to\s+(\d+(?:\.\d+)?)/gi;
  while ((m = upToRe.exec(textCompact)) !== null) {
    const hi = Number(m[1]);
    if (Number.isFinite(hi) && target > 0 && target <= hi) return 'range';
  }
  return null;
}

function matchCmcExcerpts(
  entry: CmcExcerptEntry | undefined,
  parsed: ParsedCmcQuery
): { matched: CmcExcerptItem[]; bestScore: number } {
  if (!entry || entry.excerpts.length === 0) return { matched: [], bestScore: 0 };
  const scored: Array<{ ex: CmcExcerptItem; score: number }> = [];

  for (const ex of entry.excerpts) {
    const textLower = ex.text.toLowerCase();
    const textCompact = textLower.replace(/(\d)[\s,](?=\d{3}\b)/g, '$1');
    const cuesLower = ex.cues.map((c) => c.toLowerCase());
    const normUnitsSet = new Set(ex.units.map((u) => normalizeUnitToken(u)));
    let score = 0;
    let wordHits = 0;
    let unitHits = 0;
    let numHits = 0;

    if (parsed.compact.length >= 3 && containsTerm(textCompact, parsed.compact)) {
      score += 80;
    }

    for (const tok of parsed.tokens) {
      if (cuesLower.some((c) => c === tok || containsTerm(c, tok))) {
        score += 24;
        wordHits++;
      } else if (containsTerm(textCompact, tok)) {
        score += 14;
        wordHits++;
      }
    }

    for (const u of parsed.normUnits) {
      if (normUnitsSet.has(u)) {
        score += 22;
        unitHits++;
      } else if (containsTerm(textCompact.replace(/[\s·_]/g, '-'), u)) {
        score += 14;
        unitHits++;
      }
    }

    if (parsed.numbers.length > 0 && (wordHits > 0 || unitHits > 0 || parsed.tokens.length === 0)) {
      for (const n of parsed.numbers) {
        const hit = excerptCoversNumber(textCompact, n);
        if (hit === 'exact') {
          score += 25;
          numHits++;
        } else if (hit === 'range' && (unitHits > 0 || parsed.normUnits.length === 0)) {
          score += 20;
          numHits++;
        }
      }
    }

    // Require meaningful signal: either direct phrase/token/cue match or unit+number match
    if (score >= 14 && (wordHits > 0 || (unitHits > 0 && (numHits > 0 || parsed.tokens.length === 0)))) {
      scored.push({ ex, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.ex.page - b.ex.page);
  return {
    matched: scored.slice(0, 5).map((s) => s.ex),
    bestScore: scored.length > 0 ? scored[0].score : 0
  };
}

function formatLabSummary(
  lab: PublicLab,
  matchType?: 'hq' | 'satellite',
  prioritizedCapKeys: string[] = [],
  matchedCmcExcerpts?: CmcExcerptItem[]
) {
  const highlight = scopeHighlights.bySlug[lab.slug];
  let verifiedPdfCapabilities: Array<Record<string, unknown>> = [];
  if (highlight && highlight.capabilities.length > 0 && lab.scopePdfUrl) {
    const prioSet = new Set(prioritizedCapKeys);
    const ordered = [...highlight.capabilities].sort((a, b) => {
      const aPrio = prioSet.has(a.key) ? 1 : 0;
      const bPrio = prioSet.has(b.key) ? 1 : 0;
      if (aPrio !== bPrio) return bPrio - aPrio;
      return (a.pages[0] || 999) - (b.pages[0] || 999);
    });
    verifiedPdfCapabilities = ordered.slice(0, 6).map((c) => ({
      key: c.key,
      label: c.label,
      pages: c.pages,
      scopePdfPageUrl: `${lab.scopePdfUrl}#page=${c.pages[0]}`
    }));
  }

  const cmcEntry = cmcExcerpts.bySlug[lab.slug];
  const cmcToReturn =
    matchedCmcExcerpts && matchedCmcExcerpts.length > 0
      ? matchedCmcExcerpts
      : cmcEntry
        ? cmcEntry.excerpts.slice(0, matchedCmcExcerpts ? 3 : 6)
        : [];

  const base: Record<string, unknown> = {
    name: lab.name,
    city: lab.city,
    state: lab.state,
    zip: lab.zip,
    certificateNumber: lab.certificateNumber,
    standard: lab.standard,
    accreditationStatus: lab.accreditationStatus,
    isActive: lab.isActive,
    effectiveThrough: lab.effectiveThrough,
    effectiveThroughIso: lab.effectiveThroughIso,
    disciplines: lab.disciplines,
    additionalCategories: lab.additionalCategories,
    satelliteCount: lab.satelliteCount,
    website: lab.website || null,
    scopePdfUrl: lab.scopePdfUrl || null,
    profileUrl: withUtm(`${CONFIG.origin}/labs/${lab.slug}/`),
    source: lab.source,
    verifiedAt: lab.verifiedAt
  };
  if (highlight) {
    base.pdfPages = highlight.pdfPages;
    base.verifiedPdfCapabilities = verifiedPdfCapabilities;
  }
  if (cmcEntry) {
    base.cmcExcerptCount = cmcEntry.excerpts.length;
    base.cmcExcerpts = cmcToReturn.map((ex) => ({
      text: ex.text,
      units: ex.units,
      cues: ex.cues,
      page: ex.page,
      scopePdfPageUrl: lab.scopePdfUrl ? `${lab.scopePdfUrl}#page=${ex.page}` : null
    }));
  }
  if (matchType) base.locationMatch = matchType;
  return base;
}

async function handleToolCall(name: string, args: Record<string, unknown>, env: Env, ctx?: ExecutionContext) {
  if (name === 'list_calibration_states_and_disciplines') {
    const rawState = typeof args.state === 'string' ? args.state.trim() : '';
    if (rawState) {
      const st = resolveState(rawState);
      if (!st) {
        return toolErr(
          `No ANAB & IAS ISO/IEC 17025 calibration labs found for state "${rawState}". Available states: ${summary.states.map((s) => s.code).sort().join(', ')}.`
        );
      }
      const disciplinesInState = summary.disciplines
        .filter((d) => (st.disciplineCounts[d.slug] || 0) > 0)
        .map((d) => ({
          slug: d.slug,
          anabName: d.anabName,
          shortName: d.shortName,
          accessibleLabsInState: st.disciplineCounts[d.slug] || 0,
          directoryUrl: withUtm(`${CONFIG.origin}/iso-17025/${st.slug}/${d.slug}/`)
        }));
      return toolOk({
        source: summary.source,
        verifiedDate: summary.verifiedDate,
        standard: summary.standard,
        state: {
          code: st.code,
          name: st.name,
          hqLabCount: st.hqLabCount,
          activeHqLabCount: st.activeHqLabCount,
          nonActiveHqLabCount: st.nonActiveHqLabCount,
          satelliteSiteCount: st.satelliteSiteCount,
          externalSatelliteLabCount: st.externalSatelliteLabCount,
          totalAccessibleLabCount: st.totalAccessibleLabCount,
          statePageUrl: withUtm(`${CONFIG.origin}/states/${st.slug}/`)
        },
        disciplines: disciplinesInState,
        note: 'Counts reflect headquarters labs plus external labs with ANAB or IAS-listed US satellite branches in this state. Always check the official ANAB or IAS Scope PDF for exact measurement ranges and CMCs.'
      });
    }

    return toolOk({
      source: summary.source,
      sourceCounts: summary.sourceCounts || { ANAB: summary.totals.labs },
      pdfIndexedLabs: scopeHighlights.totalParsed,
      cmcIndexedLabs: cmcExcerpts.labsWithExcerpts,
      verifiedDate: summary.verifiedDate,
      standard: summary.standard,
      totals: summary.totals,
      statusCounts: summary.statusCounts,
      states: summary.states.map((s) => ({
        code: s.code,
        name: s.name,
        hqLabCount: s.hqLabCount,
        activeHqLabCount: s.activeHqLabCount,
        satelliteSiteCount: s.satelliteSiteCount,
        totalAccessibleLabCount: s.totalAccessibleLabCount,
        statePageUrl: withUtm(`${CONFIG.origin}/states/${s.slug}/`)
      })),
      disciplines: summary.disciplines.map((d) => ({
        slug: d.slug,
        anabName: d.anabName,
        shortName: d.shortName,
        labCount: d.labCount,
        activeLabCount: d.activeLabCount,
        disciplinePageUrl: withUtm(`${CONFIG.origin}/disciplines/${d.slug}/`)
      })),
      directoryHomeUrl: withUtm(`${CONFIG.origin}/`),
      antiHallucinationNote:
        'Source data covers ANAB & IAS USA ISO/IEC 17025:2017 Calibration Labs (excludes A2LA/NVLAP/PJLA). IAS labs do not carry ANAB discipline tags; use PDF-cited capabilities and official Scope PDFs. No private emails or synthetic CMC uncertainties are returned.'
    });
  }

  if (name === 'search_iso17025_labs') {
    const rawState = typeof args.state === 'string' ? args.state.trim() : '';
    const rawDiscipline = typeof args.discipline === 'string' ? args.discipline.trim() : '';
    const rawKeyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
    const activeOnly = args.active_only === undefined ? true : Boolean(args.active_only);
    const includeSatellites = args.include_satellites === undefined ? true : Boolean(args.include_satellites);

    let resolvedState: StateSummary | null = null;
    if (rawState) {
      resolvedState = resolveState(rawState);
      if (!resolvedState) {
        return toolErr(
          `State "${rawState}" has no ANAB & IAS ISO/IEC 17025 calibration labs in the current directory. Available state codes: ${summary.states.map((s) => s.code).sort().join(', ')}.`
        );
      }
    }

    let resolvedDiscipline: DisciplineSummary | null = null;
    if (rawDiscipline) {
      resolvedDiscipline = resolveDiscipline(rawDiscipline);
      if (!resolvedDiscipline) {
        return toolErr(
          `Discipline "${rawDiscipline}" not recognized. Available slugs: ${summary.disciplines.map((d) => d.slug).join(', ')}.`
        );
      }
    }

    const kw = normalizeStr(rawKeyword);
    const parsedCmcQuery = kw ? parseCmcQuery(rawKeyword) : null;
    const inferredDisciplineSlugs = kw ? inferDisciplinesFromKeyword(kw) : [];
    const { capKeys: inferredCapKeys, instrumentSlugs: inferredInstrumentSlugs } = kw
      ? inferCapabilitiesFromKeyword(kw)
      : { capKeys: [], instrumentSlugs: [] };
    const inferredCapKeySet = new Set(inferredCapKeys);
    const verifiedPartners = await fetchVerifiedPartners(env);

    type ScoredLab = {
      lab: PublicLab;
      matchType: 'hq' | 'satellite';
      score: number;
      partner?: VerifiedPartner;
      matchedPdfCapKeys: string[];
      matchedCmcExcerpts: CmcExcerptItem[];
    };
    const matches: ScoredLab[] = [];
    let cmcMatchedLabCount = 0;

    for (const lab of labs) {
      if (activeOnly && !lab.isActive) continue;

      let matchType: 'hq' | 'satellite' = 'hq';
      if (resolvedState) {
        const isHq = lab.state === resolvedState.code;
        const hasSat = includeSatellites && lab.satellites.some((s) => s.state === resolvedState!.code);
        if (!isHq && !hasSat) continue;
        matchType = isHq ? 'hq' : 'satellite';
      }

      if (resolvedDiscipline && !lab.disciplineSlugs.includes(resolvedDiscipline.slug)) {
        continue;
      }

      let score = matchType === 'hq' ? 20 : 10;
      if (lab.isActive) score += 10;
      const matchedPdfCapKeys: string[] = [];
      let matchedCmcExcerpts: CmcExcerptItem[] = [];

      if (kw && parsedCmcQuery) {
        const haystack = [
          lab.name,
          lab.city,
          lab.state,
          lab.stateName,
          lab.zip,
          lab.certificateNumber,
          lab.source,
          ...lab.disciplines,
          ...lab.additionalCategories,
          ...lab.satellites.map((s) => `${s.name} ${s.city} ${s.state} ${s.zip}`)
        ]
          .join(' ')
          .toLowerCase();

        const directTextMatch = haystack.includes(kw);
        const inferredDiscMatch = inferredDisciplineSlugs.some((slug) => lab.disciplineSlugs.includes(slug));

        const highlight = scopeHighlights.bySlug[lab.slug];
        if (highlight && highlight.capabilities.length > 0) {
          for (const cap of highlight.capabilities) {
            if (inferredCapKeySet.has(cap.key) || cap.label.toLowerCase().includes(kw)) {
              matchedPdfCapKeys.push(cap.key);
            }
          }
        }
        const pdfCapMatch = matchedPdfCapKeys.length > 0;

        const cmcRes = matchCmcExcerpts(cmcExcerpts.bySlug[lab.slug], parsedCmcQuery);
        const cmcMatch = cmcRes.matched.length > 0;
        if (cmcMatch) {
          matchedCmcExcerpts = cmcRes.matched;
          cmcMatchedLabCount++;
        }

        if (!directTextMatch && !pdfCapMatch && !cmcMatch && !inferredDiscMatch) continue;
        if (directTextMatch) score += 40;
        if (pdfCapMatch) score += 55 + Math.min(matchedPdfCapKeys.length - 1, 2) * 10;
        if (cmcMatch) score += 45 + Math.min(cmcRes.bestScore, 80);
        if (lab.city.toLowerCase().includes(kw)) score += 15;
        if (lab.certificateNumber.toLowerCase() === kw) score += 60;
        if (inferredDiscMatch) score += 15;
      }

      // Slightly prefer labs with broader verified scope, valid website, and Verified Direct-Quote Partner status
      score += Math.min(lab.disciplines.length, 6);
      if (lab.website) score += 2;
      const partner = verifiedPartners.get(lab.certificateNumber.toUpperCase());
      if (partner && lab.isActive) score += 12;

      matches.push({ lab, matchType, score, partner: lab.isActive ? partner : undefined, matchedPdfCapKeys, matchedCmcExcerpts });
    }

    matches.sort((a, b) => b.score - a.score || a.lab.name.localeCompare(b.lab.name));
    const topMatches = matches.slice(0, MAX_SEARCH_RESULTS);

    const nextStepUrls: Record<string, string> = {
      fullSearchableDirectory: withUtm(`${CONFIG.origin}/`)
    };
    if (resolvedState && resolvedDiscipline) {
      nextStepUrls.stateDisciplinePage = withUtm(
        `${CONFIG.origin}/iso-17025/${resolvedState.slug}/${resolvedDiscipline.slug}/`
      );
    }
    if (resolvedState) {
      nextStepUrls.statePage = withUtm(`${CONFIG.origin}/states/${resolvedState.slug}/`);
    }
    if (resolvedDiscipline) {
      nextStepUrls.disciplinePage = withUtm(`${CONFIG.origin}/disciplines/${resolvedDiscipline.slug}/`);
    }
    if (inferredInstrumentSlugs.length > 0) {
      nextStepUrls.instrumentHubUrl = withUtm(`${CONFIG.origin}/instruments/${inferredInstrumentSlugs[0]}/`);
    }

    const mappedHints = inferredDisciplineSlugs.map((slug) => DISCIPLINE_BY_SLUG.get(slug)?.anabName || slug);

    return toolOk({
      source: summary.source,
      verifiedDate: summary.verifiedDate,
      query: {
        state: resolvedState ? resolvedState.code : null,
        discipline: resolvedDiscipline ? resolvedDiscipline.slug : null,
        keyword: rawKeyword || null,
        keywordMappedToAnabDisciplines: mappedHints,
        keywordMatchedPdfCapabilities: inferredCapKeys,
        keywordMatchedCmcLabs: cmcMatchedLabCount,
        activeOnly,
        includeSatellites
      },
      totalMatchingLabs: matches.length,
      showingTop: topMatches.length,
      results: topMatches.map((m) => {
        const formatted = formatLabSummary(m.lab, m.matchType, m.matchedPdfCapKeys, m.matchedCmcExcerpts);
        if (m.partner) {
          formatted.partnerProgram = {
            verifiedDirectQuotePartner: true,
            typicalResponseHours: m.partner.slaHours,
            expeditedAvailable: m.partner.expeditedAvailable
          };
        }
        return formatted;
      }),
      nextStepUrls,
      antiHallucinationDisclaimer:
        'Only verified ANAB & IAS metadata (certificate number, accreditation status, effective_through date, accredited discipline labels, deterministic PDF keyword page citations, and official Scope PDF URL) is returned. Specific CMC uncertainties and measurement ranges MUST be verified directly inside each linked Scope PDF before issuing a PO or audit record. No private lab emails are exposed; use submit_calibration_rfq to request quotes.'
    });
  }

  if (name === 'verify_certificate_status') {
    const certRaw = typeof args.certificate_number === 'string' ? args.certificate_number.trim() : '';
    const labNameRaw = typeof args.lab_name === 'string' ? args.lab_name.trim() : '';
    if (!certRaw && !labNameRaw) {
      return toolErr('Provide at least certificate_number or lab_name to verify ANAB or IAS ISO/IEC 17025 status.');
    }

    const certNorm = certRaw.toLowerCase().replace(/\s+/g, '');
    const nameNorm = labNameRaw.toLowerCase();

    const matched = labs.filter((lab) => {
      const labCert = lab.certificateNumber.toLowerCase().replace(/\s+/g, '');
      const certHit = certNorm && (labCert === certNorm || labCert.includes(certNorm));
      const nameHit = nameNorm && lab.name.toLowerCase().includes(nameNorm);
      if (certNorm && nameNorm) return certHit && nameHit;
      return Boolean(certHit || nameHit);
    });

    if (matched.length === 0) {
      return toolOk({
        found: false,
        source: summary.source,
        verifiedDate: summary.verifiedDate,
        query: { certificate_number: certRaw || null, lab_name: labNameRaw || null },
        message:
          'No matching record found in the current ANAB & IAS USA ISO/IEC 17025:2017 Calibration Labs snapshot. This does NOT imply the certificate is invalid — the lab may be accredited by another body (e.g., A2LA, NVLAP, PJLA) or outside the USA.',
        directoryUrl: withUtm(`${CONFIG.origin}/`)
      });
    }

    return toolOk({
      found: true,
      matchCount: matched.length,
      source: summary.source,
      verifiedDate: summary.verifiedDate,
      query: { certificate_number: certRaw || null, lab_name: labNameRaw || null },
      records: matched.slice(0, 10).map((lab) => ({
        ...formatLabSummary(lab),
        certPdfUrl: lab.certPdfUrl || null,
        daysUntilExpiration: lab.isActive ? daysUntilIso(lab.effectiveThroughIso) : null,
        addressLine: lab.addressLine,
        satellites: lab.satellites
      })),
      auditNote:
        'Confirm live revocation or amendment updates directly against the official Scope PDF and search.anab.org (ANAB) or iasonline.org (IAS) prior to regulated ISO/FDA audits.'
    });
  }

  if (name === 'submit_calibration_rfq') {
    const company = String(args.company || '').trim().slice(0, 160);
    const contactName = String(args.contact_name || '').trim().slice(0, 120);
    const email = String(args.email || '').trim().toLowerCase();
    const rawState = String(args.state || '').trim();
    const zip = String(args.zip || '').trim().slice(0, 20);
    const instrumentsSummary = String(args.instruments_summary || '').trim().slice(0, 2000);
    const turnaroundNeeded = String(args.turnaround_needed || 'standard').slice(0, 40);
    const rawTargetCerts = Array.isArray(args.target_lab_certificates) ? args.target_lab_certificates : [];

    if (!company || !contactName || !instrumentsSummary) {
      return toolErr('company, contact_name, and instruments_summary are required.');
    }
    if (!email.includes('@') || !email.includes('.') || email.length > 160) {
      return toolErr('Invalid work email address.');
    }
    if (!rawState) {
      return toolErr('state is required (2-letter US state code or full name).');
    }

    const st = resolveState(rawState);
    const stateCode = st ? st.code : rawState.toUpperCase().slice(0, 20);

    const requestedCerts = Array.from(
      new Set(rawTargetCerts.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean))
    ).slice(0, 10);

    const matchedLabs = requestedCerts
      .map((cert) => labs.find((l) => l.certificateNumber.toUpperCase() === cert))
      .filter((l): l is PublicLab => Boolean(l));

    const unmatchedCerts = requestedCerts.filter(
      (cert) => !labs.some((l) => l.certificateNumber.toUpperCase() === cert)
    );

    const allowedTurnaround = new Set(['standard', 'expedited_5_days', 'emergency_48h', 'onsite']);
    const safeTurnaround = allowedTurnaround.has(turnaroundNeeded) ? turnaroundNeeded : 'standard';

    const now = new Date().toISOString();
    const rfqId = `RFQ-${now.slice(0, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const record = {
      rfqId,
      source: 'mcp_agent',
      leadType: 'calibration_rfq',
      company,
      contactName,
      email,
      state: stateCode,
      zip,
      instrumentsSummary,
      targetLabCertificates: requestedCerts,
      matchedCertificates: matchedLabs.map((l) => l.certificateNumber),
      unmatchedCertificates: unmatchedCerts,
      turnaroundNeeded: safeTurnaround,
      createdAt: now
    };

    const kvKey = `rfq:${now}:${rfqId}`;
    await env.LEADS_KV.put(kvKey, JSON.stringify(record), {
      metadata: {
        rfqId,
        source: 'mcp_agent',
        leadType: 'calibration_rfq',
        state: stateCode,
        turnaroundNeeded: safeTurnaround,
        targetCertCount: requestedCerts.length
      }
    });

    logEvent('rfq_submitted', { rfqId, state: stateCode, targetCertCount: requestedCerts.length, source: 'mcp_agent' });

    const routerConfigured = Boolean(env.INTENT_ROUTER_URL && env.INTENT_ROUTER_KEY);
    if (routerConfigured) {
      const routerTask = forwardToIntentRouter(env, {
        intent_id: rfqId,
        vertical_id: 'calib',
        source: 'mcp_agent',
        intent_type: 'calibration_rfq',
        company,
        contact_name: contactName,
        buyer_email: email,
        state: stateCode,
        zip,
        urgency: safeTurnaround,
        summary: instrumentsSummary,
        target_external_ids: requestedCerts,
        raw_payload: record
      });
      if (ctx) ctx.waitUntil(routerTask);
      else await routerTask;
    }

    const nextStepUrls: Record<string, string> = {
      directoryHome: withUtm(`${CONFIG.origin}/`)
    };
    if (st) {
      nextStepUrls.stateLabsDirectory = withUtm(`${CONFIG.origin}/states/${st.slug}/`);
    }

    return toolOk({
      ok: true,
      rfqId,
      status: 'received_pending_dispatch',
      routerQueued: routerConfigured,
      chargedTodayUsd: 0,
      company,
      state: stateCode,
      turnaroundNeeded: safeTurnaround,
      matchedTargetLabs: matchedLabs.map((l) => ({
        name: l.name,
        city: l.city,
        state: l.state,
        certificateNumber: l.certificateNumber,
        accreditationStatus: l.accreditationStatus,
        scopePdfUrl: l.scopePdfUrl
      })),
      unmatchedTargetCertificates: unmatchedCerts,
      receivedAt: now,
      nextStepUrls,
      message: `RFQ ${rfqId} recorded for ${company} (${stateCode}). Our dispatch queue will match your request with verified ISO/IEC 17025 labs without exposing your email publicly.`
    });
  }

  return null;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/.well-known/openai-apps-challenge' && request.method === 'GET') {
      return new Response(CONFIG.openaiAppsChallenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }

    // Web form lead / RFQ / Lab Claim ingestion (NO public GET route to protect privacy)
    if ((url.pathname === '/lead' || url.pathname === '/lead/') && request.method === 'POST') {
      const contentLen = Number(request.headers.get('content-length') || '0');
      if (contentLen > 16384) {
        return jsonResponse({ ok: false, error: 'Payload too large.' }, 413);
      }
      const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
      const allowed = await checkEdgeRateLimit(clientIp, 'calib-lead', 5, 600);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Rate limit exceeded. Please wait a few minutes.' }, 429);
      }
      try {
        const data = (await request.json()) as Record<string, unknown>;
        if (data.website_hp) {
          return jsonResponse({ ok: true, saved: true }, 200);
        }
        const email = String(data.email || '').trim().toLowerCase();
        if (!email.includes('@') || !email.includes('.') || email.length > 160) {
          return jsonResponse({ ok: false, error: 'Please provide a valid work email address.' }, 400);
        }

        const leadTypeRaw = String(data.leadType || 'web_rfq').slice(0, 60);
        const now = new Date().toISOString();
        const leadId = `${leadTypeRaw === 'lab_claim' ? 'CLM' : 'RFQ'}-${now.slice(0, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

        const record = {
          leadId,
          source: 'web_form',
          leadType: leadTypeRaw,
          email,
          company: String(data.company || '').trim().slice(0, 160),
          contactName: String(data.contactName || '').trim().slice(0, 120),
          state: String(data.state || '').trim().slice(0, 40),
          zip: String(data.zip || '').trim().slice(0, 20),
          certificateNumber: String(data.certificateNumber || '').trim().slice(0, 60),
          plan: String(data.plan || '').trim().slice(0, 80),
          instrumentsSummary: String(data.instrumentsSummary || '').trim().slice(0, 2000),
          turnaroundNeeded: String(data.turnaroundNeeded || 'standard').trim().slice(0, 40),
          labSlug: String(data.labSlug || '').trim().slice(0, 100),
          createdAt: now
        };

        await env.LEADS_KV.put(`lead:${now}:${leadId}`, JSON.stringify(record), {
          metadata: {
            leadId,
            source: 'web_form',
            leadType: leadTypeRaw,
            state: record.state,
            certificateNumber: record.certificateNumber
          }
        });

        logEvent('web_lead_saved', { leadId, leadType: leadTypeRaw, state: record.state });
        ctx.waitUntil(
          capturePostHogEvent('web_lead_submitted', 'web-lead-anonymous', {
            lead_type: leadTypeRaw,
            state: record.state,
            turnaround: record.turnaroundNeeded,
            has_certificate: Boolean(record.certificateNumber)
          })
        );
        if (env.INTENT_ROUTER_URL && env.INTENT_ROUTER_KEY) {
          ctx.waitUntil(
            forwardToIntentRouter(env, {
              intent_id: leadId,
              vertical_id: 'calib',
              source: 'web_form',
              intent_type: leadTypeRaw,
              company: record.company,
              contact_name: record.contactName,
              buyer_email: record.email,
              state: record.state,
              zip: record.zip,
              urgency: record.turnaroundNeeded,
              summary:
                record.instrumentsSummary ||
                (leadTypeRaw === 'lab_claim'
                  ? `Lab claim request for cert ${record.certificateNumber} (${record.company}), plan: ${record.plan}`
                  : ''),
              target_external_ids: record.certificateNumber ? [record.certificateNumber] : [],
              raw_payload: record
            })
          );
        }
        return jsonResponse({ ok: true, saved: true, leadId }, 200);
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid JSON payload.' }, 400);
      }
    }

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/mcp' || url.pathname === '/mcp/')) {
      return jsonResponse({
        name: CONFIG.serverName,
        version: CONFIG.serverVersion,
        protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
        protocol: 'MCP Streamable HTTP (JSON-RPC 2.0 POST)',
        endpoint: CONFIG.mcpEndpoint,
        documentation: `${CONFIG.origin}/mcp/`,
        dataset: {
          source: summary.source,
          verifiedDate: summary.verifiedDate,
          totalLabs: summary.totals.labs,
          activeLabs: summary.totals.activeLabs,
          hqStates: summary.totals.hqStates,
          statesInclSatellites: summary.totals.statesInclSatellites,
          disciplines: summary.totals.disciplines
        },
        tools: TOOLS.map((t) => ({ name: t.name, title: t.title, readOnly: t.annotations.readOnlyHint }))
      });
    }

    if (request.method === 'POST' && (url.pathname === '/' || url.pathname === '/mcp' || url.pathname === '/mcp/')) {
      try {
        const body = (await request.json()) as { id?: unknown; method?: string; params?: Record<string, unknown> };
        const { id, method, params } = body;

        if (method === 'initialize') {
          const reqVer = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
          const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(reqVer)
            ? reqVer
            : reqVer
              ? '2024-11-05'
              : '2025-06-18';
          logEvent('mcp_initialize', { reqVer, negotiated });
          return jsonRpcResult(id, {
            protocolVersion: negotiated,
            capabilities: { tools: {} },
            serverInfo: { name: CONFIG.serverName, version: CONFIG.serverVersion }
          });
        }

        if (method === 'notifications/initialized') {
          return new Response(null, { status: 202, headers: CORS_HEADERS });
        }

        if (method === 'ping') {
          return jsonRpcResult(id, {});
        }

        if (method === 'tools/list') {
          return jsonRpcResult(id, { tools: TOOLS });
        }

        if (method === 'tools/call') {
          const toolName = String(params?.name || '');
          const toolArgs = (params?.arguments && typeof params.arguments === 'object'
            ? params.arguments
            : {}) as Record<string, unknown>;
          if (toolName === 'submit_calibration_rfq') {
            const clientIp = request.headers.get('cf-connecting-ip') || 'unknown';
            const allowed = await checkEdgeRateLimit(clientIp, 'calib-lead', 5, 600);
            if (!allowed) {
              return jsonRpcResult(id, toolErr('Rate limit exceeded. Please wait a few minutes before submitting another RFQ.'));
            }
          }
          logEvent('mcp_tool_call', { toolName });
          const result = await handleToolCall(toolName, toolArgs, env, ctx);
          if (!result) return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
          const sessionId = request.headers.get('Mcp-Session-Id') || 'mcp-anonymous';
          ctx.waitUntil(
            capturePostHogEvent('mcp_tool_call', sessionId, {
              tool_name: toolName,
              is_error: Boolean((result as { isError?: boolean }).isError),
              state: typeof toolArgs.state === 'string' ? toolArgs.state.slice(0, 40) : undefined,
              discipline: typeof toolArgs.discipline === 'string' ? toolArgs.discipline.slice(0, 60) : undefined,
              has_keyword: Boolean(toolArgs.keyword),
              has_certificate: Boolean(toolArgs.certificate_number),
              turnaround: typeof toolArgs.turnaround_needed === 'string' ? toolArgs.turnaround_needed.slice(0, 40) : undefined
            })
          );
          return jsonRpcResult(id, result);
        }

        return jsonRpcError(id, -32601, `Method not found: ${String(method)}`);
      } catch {
        return jsonRpcError(null, -32700, 'Parse error: expected valid JSON-RPC 2.0 payload');
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  }
};
