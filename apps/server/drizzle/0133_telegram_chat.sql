CREATE TABLE "telegram_chat" (
	"operator_id" uuid PRIMARY KEY NOT NULL,
	"chat_id" text,
	"chat_name" text,
	"pairing_code_hash" text,
	"pairing_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telegram_chat_pairing_code_hash_unique" UNIQUE("pairing_code_hash")
);
--> statement-breakpoint
ALTER TABLE "telegram_chat" ADD CONSTRAINT "telegram_chat_operator_id_operator_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."operator"("id") ON DELETE cascade ON UPDATE no action;