-- Migration 44: who wrote a note. Most notes are written by a model from material other people
-- control (a pull request, an alert, a log), and nobody reads them before a later prompt does.
-- 'user' marks a note the user wrote or saved in the Brain tab; everything else is 'model' and is
-- presented to models as unreviewed data. Existing notes count as 'model', the cautious reading.
ALTER TABLE brain_notes ADD COLUMN written_by TEXT NOT NULL DEFAULT 'model' CHECK (written_by IN ('user', 'model'));
