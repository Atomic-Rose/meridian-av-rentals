-- Existing bindings are preserved; only a fresh, verified Keycloak callback
-- plus a successful LDAPS check may fill in an immutable AD objectGUID.
ALTER TABLE auth_accounts ADD COLUMN ad_object_guid uuid;
CREATE UNIQUE INDEX auth_accounts_keycloak_ad_guid_idx ON auth_accounts (issuer, ad_object_guid)
  WHERE provider_id = 'keycloak' AND ad_object_guid IS NOT NULL;
-- A legacy session must not become directory-verified just because a later
-- login backfills its user's binding. It needs its own GUID proof.
ALTER TABLE auth_sessions ADD COLUMN staff_ad_object_guid uuid;
