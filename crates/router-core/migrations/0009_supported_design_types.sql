DELETE FROM conversations WHERE id IN (
    SELECT id FROM design_projects WHERE kind NOT IN ('app','website','ui-ux','pixel-graphics','vector-graphics')
);

CREATE TABLE design_projects_v9 (
    id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('app','website','ui-ux','pixel-graphics','vector-graphics')),
    document TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
INSERT INTO design_projects_v9 SELECT id,name,description,kind,document,revision,updated_at FROM design_projects;
DROP TABLE design_projects;
ALTER TABLE design_projects_v9 RENAME TO design_projects;
