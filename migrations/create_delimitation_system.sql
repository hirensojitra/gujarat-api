-- =============================================================================
-- DELIMITATION SYSTEM MIGRATION
-- Creates: delimitation_sets, elections, electoral_zones, electoral_zone_villages
-- Modifies: organizations (system_name/display_name), candidates (new zone fields)
-- =============================================================================

BEGIN;

-- ─── 1. DelimitationSet ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS delimitation_sets (
    id            SERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    version_name  VARCHAR(100) NOT NULL,
    status        VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                  CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
    effective_year INTEGER,
    created_by    VARCHAR(255),
    updated_by    VARCHAR(255),
    is_deleted    BOOLEAN NOT NULL DEFAULT FALSE,
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    updated_at    TIMESTAMPTZ DEFAULT NOW(),

    -- No duplicate version_name per organization
    UNIQUE(organization_id, version_name)
);

CREATE INDEX IF NOT EXISTS idx_delimitation_sets_org
  ON delimitation_sets(organization_id);
CREATE INDEX IF NOT EXISTS idx_delimitation_sets_status
  ON delimitation_sets(status);

-- ─── 2. Election ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS elections (
    id                   SERIAL PRIMARY KEY,
    name                 VARCHAR(255) NOT NULL,
    year                 INTEGER NOT NULL,
    organization_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    delimitation_set_id  INTEGER NOT NULL REFERENCES delimitation_sets(id) ON DELETE RESTRICT,
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    is_deleted           BOOLEAN NOT NULL DEFAULT FALSE,
    created_by           VARCHAR(255),
    updated_by           VARCHAR(255),
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    updated_at           TIMESTAMPTZ DEFAULT NOW(),

    -- One active election per organization per year
    UNIQUE(organization_id, year)
);

CREATE INDEX IF NOT EXISTS idx_elections_org
  ON elections(organization_id);
CREATE INDEX IF NOT EXISTS idx_elections_delim
  ON elections(delimitation_set_id);

-- ─── 3. ElectoralZone ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS electoral_zones (
    id                   SERIAL PRIMARY KEY,
    delimitation_set_id  INTEGER NOT NULL REFERENCES delimitation_sets(id) ON DELETE CASCADE,
    organization_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name                 VARCHAR(255) NOT NULL,
    zone_type            VARCHAR(30) NOT NULL
                         CHECK (zone_type IN ('URBAN_WARD', 'TALUKA_SEAT', 'DISTRICT_SEAT', 'GRAM_WARD')),
    parent_zone_id       INTEGER REFERENCES electoral_zones(id) ON DELETE SET NULL,
    seat_count           INTEGER NOT NULL DEFAULT 1,
    max_seat_index       INTEGER,
    order_index          INTEGER DEFAULT 0,
    is_active            BOOLEAN NOT NULL DEFAULT TRUE,
    is_deleted           BOOLEAN NOT NULL DEFAULT FALSE,
    created_by           VARCHAR(255),
    updated_by           VARCHAR(255),
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    updated_at           TIMESTAMPTZ DEFAULT NOW(),

    -- No duplicate zone names within a delimitation version
    UNIQUE(delimitation_set_id, name)
);

CREATE INDEX IF NOT EXISTS idx_electoral_zones_delim
  ON electoral_zones(delimitation_set_id);
CREATE INDEX IF NOT EXISTS idx_electoral_zones_org
  ON electoral_zones(organization_id);
CREATE INDEX IF NOT EXISTS idx_electoral_zones_parent
  ON electoral_zones(parent_zone_id);
CREATE INDEX IF NOT EXISTS idx_electoral_zones_type
  ON electoral_zones(zone_type);

-- ─── 4. ElectoralZoneVillages (join table) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS electoral_zone_villages (
    id                   SERIAL PRIMARY KEY,
    electoral_zone_id    INTEGER NOT NULL REFERENCES electoral_zones(id) ON DELETE CASCADE,
    village_id           INTEGER NOT NULL REFERENCES villages(id) ON DELETE CASCADE,
    delimitation_set_id  INTEGER NOT NULL REFERENCES delimitation_sets(id) ON DELETE CASCADE,

    -- A village can only belong to ONE zone per delimitation version
    UNIQUE(village_id, delimitation_set_id),
    -- No duplicate village per zone
    UNIQUE(electoral_zone_id, village_id)
);

CREATE INDEX IF NOT EXISTS idx_ezv_zone
  ON electoral_zone_villages(electoral_zone_id);
CREATE INDEX IF NOT EXISTS idx_ezv_village
  ON electoral_zone_villages(village_id);
CREATE INDEX IF NOT EXISTS idx_ezv_delim
  ON electoral_zone_villages(delimitation_set_id);

-- ─── 5. Organizations — add system_name / display_name ─────────────────────
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS system_name VARCHAR(500);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS display_name VARCHAR(500);

-- Backfill: copy existing name into both new columns
UPDATE organizations
SET system_name  = name,
    display_name = name
WHERE system_name IS NULL;

-- ─── 6. Candidates — add relational fields ─────────────────────────────────
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS election_id INTEGER REFERENCES elections(id) ON DELETE SET NULL;
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS electoral_zone_id INTEGER REFERENCES electoral_zones(id) ON DELETE SET NULL;
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS seat_index INTEGER;

CREATE INDEX IF NOT EXISTS idx_candidates_election
  ON candidates(election_id);
CREATE INDEX IF NOT EXISTS idx_candidates_zone
  ON candidates(electoral_zone_id);

-- Unique constraint: one candidate per zone+seat_index+election
-- (Only enforced when all three are non-null)
CREATE UNIQUE INDEX IF NOT EXISTS idx_candidates_zone_seat_election
  ON candidates(electoral_zone_id, seat_index, election_id)
  WHERE electoral_zone_id IS NOT NULL
    AND seat_index IS NOT NULL
    AND election_id IS NOT NULL;

-- ─── 7. Validation trigger: organization isolation for zones ────────────────
CREATE OR REPLACE FUNCTION fn_validate_electoral_zone_hierarchy()
RETURNS TRIGGER AS $$
DECLARE
    parent_org_id INTEGER;
    delim_org_id  INTEGER;
    parent_zone_type VARCHAR(30);
BEGIN
    -- Ensure zone's organization matches delimitation_set's organization
    SELECT organization_id INTO delim_org_id
    FROM delimitation_sets WHERE id = NEW.delimitation_set_id;
    
    IF delim_org_id IS NOT NULL AND delim_org_id != NEW.organization_id THEN
        RAISE EXCEPTION 'Zone organization_id (%) does not match delimitation_set organization_id (%)',
            NEW.organization_id, delim_org_id;
    END IF;

    -- If parent_zone_id is set, enforce same org + valid hierarchy
    IF NEW.parent_zone_id IS NOT NULL THEN
        SELECT organization_id, zone_type INTO parent_org_id, parent_zone_type
        FROM electoral_zones WHERE id = NEW.parent_zone_id;

        -- Organization isolation
        IF parent_org_id != NEW.organization_id THEN
            RAISE EXCEPTION 'Parent zone org (%) does not match child zone org (%)',
                parent_org_id, NEW.organization_id;
        END IF;

        -- Hierarchy rules:
        -- DISTRICT_SEAT can only parent TALUKA_SEATs
        IF parent_zone_type = 'DISTRICT_SEAT' AND NEW.zone_type != 'TALUKA_SEAT' THEN
            RAISE EXCEPTION 'DISTRICT_SEAT can only contain TALUKA_SEAT children, got %', NEW.zone_type;
        END IF;

        -- TALUKA_SEAT and GRAM_WARD cannot have zone children
        IF parent_zone_type IN ('TALUKA_SEAT', 'GRAM_WARD', 'URBAN_WARD') THEN
            RAISE EXCEPTION '% zones cannot have child zones', parent_zone_type;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_validate_electoral_zone ON electoral_zones;
CREATE TRIGGER trg_validate_electoral_zone
    BEFORE INSERT OR UPDATE ON electoral_zones
    FOR EACH ROW
    EXECUTE FUNCTION fn_validate_electoral_zone_hierarchy();

-- ─── 8. Validation trigger: village assignment isolation ────────────────────
CREATE OR REPLACE FUNCTION fn_validate_zone_village()
RETURNS TRIGGER AS $$
DECLARE
    zone_org_id INTEGER;
    zone_delim_id INTEGER;
BEGIN
    SELECT organization_id, delimitation_set_id INTO zone_org_id, zone_delim_id
    FROM electoral_zones WHERE id = NEW.electoral_zone_id;

    -- Ensure delimitation_set_id matches
    IF zone_delim_id != NEW.delimitation_set_id THEN
        RAISE EXCEPTION 'Village assignment delimitation_set_id (%) does not match zone delimitation_set_id (%)',
            NEW.delimitation_set_id, zone_delim_id;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_validate_zone_village ON electoral_zone_villages;
CREATE TRIGGER trg_validate_zone_village
    BEFORE INSERT OR UPDATE ON electoral_zone_villages
    FOR EACH ROW
    EXECUTE FUNCTION fn_validate_zone_village();

-- ─── 9. Prevent modification of ACTIVE delimitation sets with candidates ────
CREATE OR REPLACE FUNCTION fn_protect_active_delimitation()
RETURNS TRIGGER AS $$
DECLARE
    candidate_count INTEGER;
BEGIN
    -- Only block if the set is ACTIVE and a zone is being modified
    IF OLD.is_active = TRUE THEN
        -- Check if any candidates reference zones in this delimitation
        SELECT COUNT(*) INTO candidate_count
        FROM candidates c
        JOIN electoral_zones ez ON c.electoral_zone_id = ez.id
        WHERE ez.delimitation_set_id = OLD.delimitation_set_id;

        IF candidate_count > 0 THEN
            RAISE EXCEPTION 'Cannot modify zone in ACTIVE delimitation set that has % candidate(s) assigned', candidate_count;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMIT;
