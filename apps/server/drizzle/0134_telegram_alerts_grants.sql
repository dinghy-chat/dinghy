GRANT SELECT, INSERT, UPDATE, DELETE ON telegram_pairing TO dinghy_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON telegram_chat TO dinghy_app;
--> statement-breakpoint
GRANT SELECT, DELETE ON telegram_chat TO dinghy_worker;
