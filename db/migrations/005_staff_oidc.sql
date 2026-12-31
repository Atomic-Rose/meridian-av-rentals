-- Existing sessions stay unmarked and cannot authorize staff with OIDC enabled.
ALTER TABLE auth_sessions ADD COLUMN staff_issuer text;
ALTER TABLE auth_sessions ADD COLUMN staff_subject text;
ALTER TABLE auth_sessions ADD COLUMN staff_role text;
ALTER TABLE auth_accounts ADD COLUMN issuer text;
-- Better Auth looks up accounts by provider + subject. One configured realm uses
-- the keycloak provider; issuer is additionally checked by the staff policy.
CREATE UNIQUE INDEX auth_accounts_keycloak_subject_idx
  ON auth_accounts (provider_id, account_id) WHERE provider_id = 'keycloak';
CREATE UNIQUE INDEX auth_accounts_keycloak_user_idx
  ON auth_accounts (user_id) WHERE provider_id = 'keycloak';
