# @barkbyborders/playwright-testing

Isolate local HTTP fixtures and clean up test resources. Use createIdentity with a synthetic seed and withResources for teardown. Serve the exported TEST_RUN_HEADER on readiness probes. Install @playwright/test for the browser entry.

ES modules only. Run npm run build before packing. Run npm test for contract checks.

The optional browser peer is pinned to @playwright/test 1.60.0. Other versions and live browser execution remain unverified.
