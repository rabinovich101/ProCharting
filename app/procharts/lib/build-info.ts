import { resolveReleaseContract, type ReleaseContractResolution } from './release-contract';

/**
 * Immutable identity and proxy destination captured from the completed Next build.
 * Production never derives these values from mutable container environment variables.
 */
export const getBuildInfo = (): ReleaseContractResolution => resolveReleaseContract();

/** Process start, so a health response distinguishes a restart from a release. */
export const STARTED_AT = new Date().toISOString();
