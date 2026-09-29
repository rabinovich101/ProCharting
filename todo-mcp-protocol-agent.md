# MCP scanner protocol review

- [x] Read the project MCP and naming rules.
- [x] Inspect the shared MCP server and SDK transport.
- [x] Exercise scanner discovery through `tools/list` and `tools/call`.
- [x] Verify invalid scanner input fails before network access.
- [x] Review the scanner contract and report focused test results.
- [x] Smoke-test the built package with the SDK stdio client.

## Review

Added protocol coverage using the real SDK client with linked in-memory transports for both
the stdio and anonymous HTTP server scopes. Discovery schemas, field/index enums, narrowed
capabilities, and scanner errors are checked through MCP requests.

The rebuilt stdio package advertised six tools, returned the requested `sma` and `vwap` fields,
rejected an unknown scanner parameter and a null index selector, and emitted no stderr. Review identified a valid
slope-only filter rejected for an inactive range bound and explicit null selectors falling back
to broader defaults. The implementation owner corrected both. Null-selector protocol cases now
pass and verify that no market-data fetch is attempted.

Validation: `node --experimental-strip-types --test --test-reporter=spec
tests/mcp-scanner-protocol.test.mts` passes both server scopes (2/2). The only output warning is
the existing Node package module-type warning. No protocol adapter changes were needed.
The package build succeeded; esbuild reported the existing ancestor `expo/tsconfig.base` warning.

This agent owns only this checklist and `app/procharts/tests/mcp-scanner-protocol.test.mts`.
