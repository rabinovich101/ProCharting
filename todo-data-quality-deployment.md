# Data quality deployment

- [x] Read project rules and existing service release contracts.
- [x] Add service build, runtime image, and Compose configuration.
- [x] Include the service in immutable VM and Kubernetes releases.
- [x] Verify packaging and deployment tests.
- [x] Record results and integration limits.

## Review

- Added the private data-quality image, Compose service, npm build/test packaging, and CI job.
- VM releases now deploy the auditor after migrations and scanner health, reuse matching healthy images, retain release tags, and restore the previous absence of the worker if its first rollout fails.
- Kubernetes builds, attests, verifies, rolls out, and validates the fifth image with private probes and provider/database/optional notification secrets.
- Verified service TypeScript build, production Docker build, Compose rendering, full VM deployment regression suite, scanner rollout ordering, and Kubernetes policy/render/schema tests (167 resources valid).
- No production deploy, secret read, or environment file edit was performed. GitHub notifications need the separately provisioned optional token.
- Manual VM rollback to a tag predating this service needs `PROCHARTS_DATA_QUALITY_DEPLOY=false`; the newly introduced worker should be stopped before that rollback. Automatic first-release recovery handles this itself.

### Final runtime verification

- Rebuilt the production data-quality image after the final conditional-write and priority updates.
- Started the actual nonroot image with a read-only filesystem, dropped capabilities, and `DATA_QUALITY_ENABLED=0` against the private PostgreSQL 17 verification container.
- Created a separate `runtime_smoke_test` database with minimum production prerequisites and applied migration 037. `/live`, `/health`, `/status`, `/issues`, and `/metrics` returned HTTP 200 within the three-second request budget. Health and status confirmed the worker was disabled; startup emitted JSON logs without error events.
- Removed the smoke container and its database after verification. The existing verification databases were not changed.
