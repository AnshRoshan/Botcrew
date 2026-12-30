-- NULL marks an existing usage row; its recorded calls seed the counter lazily.
-- No table rewrite or guesses about historical unobserved attempts.
ALTER TABLE model_usage ADD COLUMN admitted_attempts integer CHECK (admitted_attempts >= 0);
