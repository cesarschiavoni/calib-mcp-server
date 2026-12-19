# CalibMCP Server (Remote MCP v2)

Agent-Native Streamable HTTP **Model Context Protocol (MCP v2)** server for verified **ANAB ISO/IEC 17025:2017** calibration laboratories in the United States.

Powered by Cloudflare Workers ($0/mo free tier) + Cloudflare KV (`LEADS_KV`).

- **Website:** https://calibmcp.com/
- **Docs:** https://calibmcp.com/mcp/
- **MCP Endpoint:** `https://mcp.calibmcp.com/mcp`

## Dataset (Public, Sanitized)

Source: official ANAB directory (`search.anab.org`), filtered to USA ISO/IEC 17025:2017 Calibration Labs.

- **446** verified US calibration labs (**423 Active**, **23 Non-Active**)
- **43** headquarters US states (**45** states including **98** US satellite locations)
- **10** official ANAB calibration disciplines
- **446/446 (100%)** include direct links to official ANAB Scope PDFs
- **Zero private emails, contact names, or phone numbers** are included in this repository or returned by any MCP tool.

## MCP v2 Tools

All tools implement `title`, full safety `annotations`, Streamable HTTP protocol negotiation (`2025-06-18` / `2025-03-26`, fallback `2024-11-05`), and return both `content` and `structuredContent`.

1. **`list_calibration_states_and_disciplines`** (`readOnlyHint: true`): Exact counts across US states and the 10 ANAB calibration disciplines, plus direct directory links.
2. **`search_iso17025_labs`** (`readOnlyHint: true`): Returns up to Top 5 verified labs filtered by `state`, `discipline`, and `keyword` (city, ZIP, lab name, additional ANAB category, or instrument term).
3. **`verify_certificate_status`** (`readOnlyHint: true`): Verifies ANAB accreditation status (`Active`, `Suspended`, `Withdrawn`, `Voluntary Withdrawal`, `Inactive`), `effective_through` expiration date, and official Scope PDF by certificate number or lab name.
4. **`submit_calibration_rfq`** (`readOnlyHint: false`): Records a structured calibration RFQ directly into `env.LEADS_KV` without leaving the AI chat, validating optional target ANAB certificate numbers.

## Anti-Hallucination Policy

This server never fabricates measurement ranges or CMC uncertainties. Every result cites verified ANAB metadata and links directly to the official ANAB Scope PDF.

## Local Development & Smoke Tests

```powershell
npm.cmd install
npx.cmd tsc --noEmit
# Run Worker locally (requires local Wrangler dev config / KV binding)
npm.cmd run test:smoke
```

## License

MIT
