CREATE TABLE "installation_report" (
	"day" date DEFAULT (now() at time zone 'UTC')::date NOT NULL,
	"installation_id" uuid NOT NULL,
	"usage" jsonb NOT NULL,
	CONSTRAINT "installation_report_day_installation_id_pk" PRIMARY KEY("day","installation_id")
);
--> statement-breakpoint
CREATE TABLE "telemetry" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"installation_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "telemetry" ADD CONSTRAINT "telemetry_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "telemetry_one_installation" ON "telemetry" USING btree ((true));