CREATE TABLE "import_staged_file" (
	"workspace_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_staged_file_workspace_id_storage_key_pk" PRIMARY KEY("workspace_id","storage_key")
);
--> statement-breakpoint
ALTER TABLE "imported_conversation" ADD COLUMN "visitor_visible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "import_staged_file" ADD CONSTRAINT "import_staged_file_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_staged_file_job_idx" ON "import_staged_file" USING btree ("workspace_id","job_id");--> statement-breakpoint
CREATE INDEX "import_staged_file_created_idx" ON "import_staged_file" USING btree ("created_at");