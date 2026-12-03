CREATE TABLE "import_job" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_account" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"options" jsonb NOT NULL,
	"secret" "bytea",
	"cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"claimed_until" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "import_job_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "import_job_status" CHECK ("import_job"."status" in ('running', 'done', 'failed', 'cancelled')),
	CONSTRAINT "import_job_secret_while_running" CHECK ("import_job"."status" = 'running' or "import_job"."secret" is null)
);
--> statement-breakpoint
CREATE TABLE "import_staged_file" (
	"workspace_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_staged_file_workspace_id_storage_key_pk" PRIMARY KEY("workspace_id","storage_key")
);
--> statement-breakpoint
CREATE TABLE "imported_contact" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_account" text NOT NULL,
	"source_id" text NOT NULL,
	"email" text,
	"name" text,
	"app_user_id" text,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imported_contact_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "imported_contact_source_key" UNIQUE("workspace_id","source","source_account","source_id")
);
--> statement-breakpoint
CREATE TABLE "imported_conversation" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_account" text NOT NULL,
	"source_id" text NOT NULL,
	"contact_id" uuid,
	"subject" text,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "imported_conversation_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "imported_conversation_source_key" UNIQUE("workspace_id","source","source_account","source_id")
);
--> statement-breakpoint
CREATE TABLE "imported_file" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_account" text NOT NULL,
	"source_id" text NOT NULL,
	"message_id" uuid NOT NULL,
	"name" text,
	"content_type" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imported_file_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "imported_file_source_key" UNIQUE("workspace_id","source","source_account","source_id")
);
--> statement-breakpoint
CREATE TABLE "imported_message" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_account" text NOT NULL,
	"source_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"position" bigint NOT NULL,
	"side" text NOT NULL,
	"author_name" text,
	"operator_id" uuid,
	"body" text NOT NULL,
	"note" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "imported_message_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "imported_message_source_key" UNIQUE("workspace_id","source","source_account","source_id"),
	CONSTRAINT "imported_message_side" CHECK ("imported_message"."side" in ('visitor', 'teammate', 'bot'))
);
--> statement-breakpoint
CREATE TABLE "imported_participant" (
	"workspace_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	CONSTRAINT "imported_participant_workspace_id_conversation_id_contact_id_pk" PRIMARY KEY("workspace_id","conversation_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_created_by_fk" FOREIGN KEY ("workspace_id","created_by") REFERENCES "public"."workspace_member"("workspace_id","operator_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_staged_file" ADD CONSTRAINT "import_staged_file_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_contact" ADD CONSTRAINT "imported_contact_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_conversation" ADD CONSTRAINT "imported_conversation_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_conversation" ADD CONSTRAINT "imported_conversation_contact_fk" FOREIGN KEY ("workspace_id","contact_id") REFERENCES "public"."imported_contact"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_file" ADD CONSTRAINT "imported_file_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_file" ADD CONSTRAINT "imported_file_message_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."imported_message"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_message" ADD CONSTRAINT "imported_message_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_message" ADD CONSTRAINT "imported_message_conversation_fk" FOREIGN KEY ("workspace_id","conversation_id") REFERENCES "public"."imported_conversation"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_message" ADD CONSTRAINT "imported_message_operator_fk" FOREIGN KEY ("workspace_id","operator_id") REFERENCES "public"."workspace_member"("workspace_id","operator_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_participant" ADD CONSTRAINT "imported_participant_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_participant" ADD CONSTRAINT "imported_participant_conversation_fk" FOREIGN KEY ("workspace_id","conversation_id") REFERENCES "public"."imported_conversation"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_participant" ADD CONSTRAINT "imported_participant_contact_fk" FOREIGN KEY ("workspace_id","contact_id") REFERENCES "public"."imported_contact"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_job_running_key" ON "import_job" USING btree ("workspace_id") WHERE "import_job"."status" = 'running';--> statement-breakpoint
CREATE INDEX "import_job_list_idx" ON "import_job" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "import_staged_file_job_idx" ON "import_staged_file" USING btree ("workspace_id","job_id");--> statement-breakpoint
CREATE INDEX "import_staged_file_created_idx" ON "import_staged_file" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "imported_contact_created_idx" ON "imported_contact" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "imported_contact_email_idx" ON "imported_contact" USING btree ("workspace_id",lower("email"));--> statement-breakpoint
CREATE INDEX "imported_contact_app_user_idx" ON "imported_contact" USING btree ("workspace_id","app_user_id") WHERE "imported_contact"."app_user_id" is not null;--> statement-breakpoint
CREATE INDEX "imported_conversation_contact_idx" ON "imported_conversation" USING btree ("workspace_id","contact_id");--> statement-breakpoint
CREATE INDEX "imported_file_message_idx" ON "imported_file" USING btree ("workspace_id","message_id");--> statement-breakpoint
CREATE INDEX "imported_file_bytes_idx" ON "imported_file" USING btree ("workspace_id","byte_size");--> statement-breakpoint
CREATE INDEX "imported_file_created_idx" ON "imported_file" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "imported_message_conversation_idx" ON "imported_message" USING btree ("workspace_id","conversation_id","position");--> statement-breakpoint
CREATE INDEX "imported_message_workspace_body_trgm_idx" ON "imported_message" USING gin ("workspace_id","body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "imported_participant_contact_idx" ON "imported_participant" USING btree ("workspace_id","contact_id");