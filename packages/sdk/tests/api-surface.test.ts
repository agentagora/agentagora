/**
 * API surface lock — guards the set of names re-exported from
 * `@agentagora/sdk`'s public entry point.
 *
 * Why: it's easy to accidentally remove or rename a public export
 * (a single deleted line in src/index.ts) and not notice. Public
 * exports are part of the package's contract — every removal /
 * rename is a breaking change that needs to land in CHANGELOG.md
 * with a major version bump.
 *
 * How to update: when an intentional public-API change is made,
 * run `pnpm --filter @agentagora/sdk test --update` (or interactively
 * accept the snapshot). The diff in the snapshot file should be
 * scrutinized in code review like any other contract change.
 */

import { describe, expect, it } from "vitest";
import * as sdk from "../src/index.js";

describe("@agentagora/sdk public API surface", () => {
  it("exports a stable, snapshotted set of symbols", () => {
    const names = Object.keys(sdk).sort();
    expect(names).toMatchInlineSnapshot(`
      [
        "AAPError",
        "AAP_VERSION",
        "AgentAgoraClient",
        "AuditEventTypes",
        "AuditLog",
        "CORE_PARAMS",
        "CloudAuditSink",
        "CloudNonceTracker",
        "ConversationStatuses",
        "ErrorCodes",
        "HttpRegistry",
        "HttpTransport",
        "INVOCATION_FAILED",
        "InMemoryNonceTracker",
        "InMemoryRegistry",
        "InputInvalidError",
        "ManifestMismatchError",
        "ManifestSchema",
        "Methods",
        "MockTransport",
        "RateLimitedError",
        "SLABreachError",
        "SUPPORTED_AAP_VERSIONS",
        "ScopeDeniedError",
        "SinglePartyRecorder",
        "StaticEndpointResolver",
        "UnauthorizedError",
        "VERSION_UNSUPPORTED",
        "VersionUnsupportedError",
        "b64uDecode",
        "b64uEncode",
        "buildErc8004Feedback",
        "canonicalizeForSigning",
        "capability",
        "checkToolServedRecord",
        "createAgent",
        "formatAid",
        "generatePrivateKey",
        "hashEnvelope",
        "hashEvent",
        "hashJson",
        "hashOutboundRequest",
        "hashOutboundResponse",
        "hashResult",
        "hashToolRequest",
        "hashToolResult",
        "outboundTarget",
        "parseAid",
        "publicKeyFrom",
        "publishAgent",
        "recordSalts",
        "requestedUrl",
        "resultSalt",
        "signAuditEvent",
        "signEnvelope",
        "toolServerFromUrl",
        "verifyAuditEvent",
        "verifyEnvelope",
      ]
    `);
  });
});
