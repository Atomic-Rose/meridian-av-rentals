-- 002: The catalog (what customers can request) and the physical units (what the warehouse hands out).

CREATE TABLE products (
  id               text PRIMARY KEY,
  name             text NOT NULL,
  category         text NOT NULL,
  spec             text NOT NULL,
  daily_rate_cents integer NOT NULL CHECK (daily_rate_cents > 0),
  image_path       text NOT NULL,
  sort_order       integer NOT NULL
);

-- One row per rentable unit, identified by the asset tag on the case.
CREATE TABLE units (
  tag        text PRIMARY KEY,
  product_id text NOT NULL REFERENCES products (id),
  condition  text NOT NULL DEFAULT 'serviceable' CHECK (condition IN ('serviceable', 'maintenance')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Lets assignments reference (tag, product_id) so a unit can't fill a line for a different product.
  UNIQUE (tag, product_id)
);
CREATE INDEX units_product_id_idx ON units (product_id);
