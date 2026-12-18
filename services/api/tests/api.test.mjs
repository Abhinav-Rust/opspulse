/**
 * OpsPulse API test entrypoint.
 *
 * Run: node --test services/api/tests/api.test.mjs
 *
 * Suites are split for readability and each stays under the 220-line cap:
 *   - safety.test.mjs   : deterministic safety-kernel contract
 *   - handlers.test.mjs : HTTP routing, validation, Bedrock, SSM, FinOps
 *   - fakes.mjs         : in-memory dependency fakes (no AWS SDK, no creds)
 *
 * Importing a suite registers its tests on the node:test runner.
 */
import './safety.test.mjs';
import './handlers.test.mjs';
