/**
 * Identity of the running build.
 *
 * `.dockerignore` excludes `.git`, so the image cannot derive its own commit.
 * The release build passes it as `GIT_SHA` and the Dockerfile promotes it to
 * `PROCHARTS_BUILD_SHA`, which is what lets a deploy prove the traffic cutover
 * actually landed on the new container rather than re-probing the old one.
 */
export const BUILD_SHA = process.env.PROCHARTS_BUILD_SHA || 'unknown';

/** Process start, so a health response distinguishes a restart from a release. */
export const STARTED_AT = new Date().toISOString();
