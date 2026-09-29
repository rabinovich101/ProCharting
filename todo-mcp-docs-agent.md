# Scanner MCP documentation

- [x] Read project guidelines, MCP rules, verification skill and feature maps.
- [x] Review the existing MCP guide and architecture boundary.
- [x] Confirm implementation scope and supported arguments with the scanner MCP agent.
- [x] Update the MCP guide with capability discovery, scanner examples and limitations.
- [x] Update the architecture and affected verification maps.
- [x] Review documentation against the implementation contract and hand off verification to root.

## Review

The MCP guide now explains capability discovery, field families, index membership, scanner
limits, anchored VWAP and Supertrend query examples, multiple timeframes, computed sorts,
published study prerequisites, pagination and strict coverage behavior. Existing connection
headings remain unchanged.

The architecture's MCP tool count is twelve, with the scanner discovery/validation boundary
and shared modules documented. The scanner, documentation and feature-index maps now separate
protocol proof from guide rendering and live-provider proof.

Checks: the changed-file whitespace check passed and all five JSON examples parsed. The scanner
implementation agent confirmed the Year VWAP example and response contract; metadata was
reviewed against `scanner-capabilities.ts`. Root owns implementation tests, browser/CDP checks,
commit and cleanup. This agent created no browser artifacts. The hosted deployment and live
provider coverage have not been verified by this agent.
