-- Keep the publisher's manifest signature so resolvers can verify it.
--
-- `signed_manifest` is the manifest exactly as it was signed (RFC 8785
-- text); the `manifest` column holds the schema-parsed copy with defaults
-- filled in, which is not what the signature covers. Both columns are NULL
-- for rows published before this migration; those agents must republish
-- before a resolver that requires the signature will accept them.

ALTER TABLE agents ADD COLUMN signed_manifest TEXT;
ALTER TABLE agents ADD COLUMN manifest_signature TEXT;
