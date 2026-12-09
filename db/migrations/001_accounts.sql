-- 001: Companies and sign-in accounts.
-- The auth_* tables use the column names Better Auth expects, mapped to snake_case
-- in src/lib/auth.ts. Roles and company membership are our own columns.

CREATE TABLE companies (
  id   text PRIMARY KEY,
  name text NOT NULL UNIQUE
);

CREATE TABLE app_users (
  id             text PRIMARY KEY,
  name           text NOT NULL,
  email          text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image          text,
  role           text NOT NULL CHECK (role IN ('customer', 'coordinator', 'warehouse')),
  company_id     text REFERENCES companies (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- Customers always belong to a company; Meridian staff never do.
  CONSTRAINT customer_belongs_to_company CHECK ((role = 'customer') = (company_id IS NOT NULL))
);

-- Server-side sessions: the browser only holds a random token that points at a row here.
CREATE TABLE auth_sessions (
  id         text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  token      text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_sessions_user_id_idx ON auth_sessions (user_id);

-- Credentials. For email and password sign-in, provider_id is 'credential' and password holds a hash.
CREATE TABLE auth_accounts (
  id                       text PRIMARY KEY,
  user_id                  text NOT NULL REFERENCES app_users (id) ON DELETE CASCADE,
  account_id               text NOT NULL,
  provider_id              text NOT NULL,
  access_token             text,
  refresh_token            text,
  id_token                 text,
  access_token_expires_at  timestamptz,
  refresh_token_expires_at timestamptz,
  scope                    text,
  password                 text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_accounts_user_id_idx ON auth_accounts (user_id);

CREATE TABLE auth_verifications (
  id         text PRIMARY KEY,
  identifier text NOT NULL,
  value      text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
