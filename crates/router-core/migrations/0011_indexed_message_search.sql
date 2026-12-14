DROP TRIGGER conversation_fts_add;
DROP TRIGGER conversation_fts_update;
DROP TRIGGER conversation_fts_delete;
DROP TABLE IF EXISTS message_search_keys;
CREATE TABLE message_search_keys(search_id INTEGER PRIMARY KEY, message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE);
INSERT INTO message_search_keys(message_id) SELECT id FROM messages ORDER BY rowid;
DELETE FROM conversation_fts;
INSERT INTO conversation_fts(rowid,message_id,conversation_id,content)
    SELECT k.search_id,m.id,m.conversation_id,m.content FROM messages m JOIN message_search_keys k ON k.message_id=m.id;
CREATE TRIGGER conversation_fts_add AFTER INSERT ON messages BEGIN
    INSERT INTO message_search_keys(message_id) VALUES(new.id);
    INSERT INTO conversation_fts(rowid,message_id,conversation_id,content)
        VALUES(last_insert_rowid(),new.id,new.conversation_id,new.content);
END;
CREATE TRIGGER conversation_fts_update AFTER UPDATE OF content ON messages WHEN old.content IS NOT new.content BEGIN
    DELETE FROM conversation_fts WHERE rowid=(SELECT search_id FROM message_search_keys WHERE message_id=old.id);
    INSERT INTO conversation_fts(rowid,message_id,conversation_id,content)
        SELECT search_id,new.id,new.conversation_id,new.content FROM message_search_keys WHERE message_id=new.id;
END;
CREATE TRIGGER conversation_fts_delete BEFORE DELETE ON messages BEGIN
    DELETE FROM conversation_fts WHERE rowid=(SELECT search_id FROM message_search_keys WHERE message_id=old.id);
END;
