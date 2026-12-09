-- 004: Rules the database enforces on its own, plus views that name derived facts.

-- Only these status changes are allowed:
--   requested -> quoted -> confirmed -> picked_up -> returned
--                quoted -> declined
CREATE FUNCTION enforce_rental_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) IN (
    ('requested', 'quoted'),
    ('quoted', 'confirmed'),
    ('quoted', 'declined'),
    ('confirmed', 'picked_up'),
    ('picked_up', 'returned')
  ) THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Rental % cannot move from % to %', OLD.id, OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER rental_status_transition
  BEFORE UPDATE OF status ON rentals
  FOR EACH ROW EXECUTE FUNCTION enforce_rental_status_transition();

-- Who physically has each unit right now. Based on recorded pickups and returns,
-- never on scheduled end dates.
CREATE VIEW unit_checkouts AS
SELECT a.unit_tag, a.rental_id, a.picked_up_at
FROM rental_assignments a
WHERE a.picked_up_at IS NOT NULL
  AND a.returned_at IS NULL;

-- Confirmed rentals holding a unit that has since been flagged for maintenance.
-- These need a coordinator to swap in another unit before pickup.
CREATE VIEW rental_attention AS
SELECT a.rental_id, a.id AS assignment_id, a.unit_tag, a.product_id
FROM rental_assignments a
JOIN rentals r ON r.id = a.rental_id
JOIN units u ON u.tag = a.unit_tag
WHERE r.status = 'confirmed'
  AND a.holds_inventory
  AND u.condition = 'maintenance';
