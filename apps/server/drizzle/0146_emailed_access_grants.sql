-- A new email address on a visitor ends the chat links and the reply addresses that went to the old one.
GRANT DELETE ON chat_link, reply_address TO dinghy_app;
--> statement-breakpoint
-- `chat setup` adds the first backup key as the app's role. Only the administrator replaces it.
REVOKE UPDATE ON instance_setting FROM dinghy_app;
