-- Permit the authenticated backend connection to assume the restricted role.
-- End users never receive database credentials.
DO $$ BEGIN EXECUTE format('GRANT master_app TO %I', current_user); END $$;
