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
  /** Replace with the token issued by OpenAI Platform during domain verification. */
  openaiAppsChallenge: 'PENDING_OPENAI_APPS_CHALLENGE_TOKEN'
} as const;

export const UTM_QUERY = `utm_source=mcp&utm_medium=ai_agent&utm_campaign=${CONFIG.utmCampaign}`;

export function withUtm(url: string, hash = ''): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${UTM_QUERY}${hash}`;
}
