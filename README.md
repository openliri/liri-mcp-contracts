# liri-mcp-contracts

Shared contracts and reusable gates for the Liri MCP repositories:

- `openliri/liri-mcp-http`
- `openliri/liri-office-mcp`
- `openliri/liri-media-mcp`

## Contents

- `contracts/office-mcp.json` — office-mcp tool names
- `contracts/mail-calendar-mcp.json` — mail-calendar-mcp tool names
- `contracts/media-mcp.json` — media-mcp image/video/audio tool names
- `scripts/verify-contracts.ts` — forbidden app-layer import check, vendor sha256 manifest check, tool contract comparison, mcp-http export contract
- `.github/workflows/mcp-gate.yml` — reusable workflow called by consumer repositories

## Consumer usage

```yaml
jobs:
  gate:
    uses: openliri/liri-mcp-contracts/.github/workflows/mcp-gate.yml@main
    with:
      kind: office # office | media | mcp-http
```

## Contract update process

1. Intentionally change a tool name/schema in the owning MCP repo;
2. Update the corresponding `contracts/*.json` here in the same PR/series;
3. Run `verify-contracts.ts` locally or via the reusable workflow;
4. Never update vendor tarballs without matching `vendor/manifest.json` sha256.
