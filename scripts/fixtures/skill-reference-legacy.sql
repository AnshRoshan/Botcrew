-- Synthetic row on the previously restored clone. No writes to its legacy source.
INSERT INTO workspaces(id,name) VALUES ('46440000-0000-4000-8000-000000000001','Skill migration fixture');
INSERT INTO skills(id,workspace_id,name,slug,instructions,status) VALUES ('46440000-0000-4000-8000-000000000002','46440000-0000-4000-8000-000000000001','Legacy text','legacy-text','Original text.','active');
INSERT INTO skill_versions(skill_id,version,instructions) VALUES ('46440000-0000-4000-8000-000000000002',1,'Original text.');
