/**
 * Single source of truth for CalibMCP Server domain & branding.
 * Update `DOMAIN` once the final domain is registered and redeploy.
 */
export const CONFIG = {
  brandName: 'CalibMCP',
  serverName: 'calib-mcp-server',
  serverVersion: '2.0.0',
  domain: 'calibmcp.com',
  origin: 'https://calibmcp.com',
  mcpOrigin: 'https://mcp.calibmcp.com',
  mcpEndpoint: 'https://mcp.calibmcp.com/mcp',
  supportEmail: 'support@calibmcp.com',
  utmCampaign: 'calib_mcp',
  /** Token issued by OpenAI Platform during domain verification. */
  openaiAppsChallenge: 'SKnmQOgn8-EN7izjEu6xt_TSVlzS-4CdJsCpGTpItDE',
  /** PostHog public project API key (US Cloud); leave empty to disable. */
  posthogKey: 'phc_uWNVjRje3pxJRyp6Ze6DgN3gmEbqvPoHmhMsv7LNLY7x',
  posthogHost: 'https://us.i.posthog.com'
} as const;

export const UTM_QUERY = `utm_source=mcp&utm_medium=ai_agent&utm_campaign=${CONFIG.utmCampaign}`;

export function withUtm(url: string, hash = ''): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${UTM_QUERY}${hash}`;
}
