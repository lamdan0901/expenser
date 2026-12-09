-- Extra & Notes becomes one shared list instead of a per-month section.
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  date TEXT,                     -- ISO 'YYYY-MM-DD'; free-standing, no month
  comment TEXT DEFAULT '',
  position INTEGER NOT NULL,     -- global ordering (new = top)
  deleted INTEGER DEFAULT 0
);

-- Merge every live per-month note into the shared list, oldest first so the
-- newest note lands on top of the position-DESC order.
INSERT INTO notes (name, date, comment, position)
SELECT name,
       date,
       COALESCE(comment, ''),
       ROW_NUMBER() OVER (ORDER BY COALESCE(date, '') ASC, id ASC)
  FROM entries
 WHERE kind = 'note' AND deleted = 0;

-- Notes no longer belong to the monthly entries table.
DELETE FROM entries WHERE kind = 'note';
