CREATE TABLE "article_vote" (
	"workspace_id" uuid NOT NULL,
	"article_id" uuid NOT NULL,
	"helped" integer DEFAULT 0 NOT NULL,
	"not_helped" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "article_vote_workspace_id_article_id_pk" PRIMARY KEY("workspace_id","article_id")
);
--> statement-breakpoint
CREATE TABLE "help_center" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"is_indexed" boolean DEFAULT true NOT NULL,
	"default_locale" text DEFAULT 'en' NOT NULL,
	"hostname" text,
	"hostname_token" text,
	"hostname_verified_at" timestamp with time zone,
	"folder_url" text,
	"former_origin" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "help_collection" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"group_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"code" text,
	"path" text,
	"source_id" text,
	"imported_hash" text,
	"parent_id" uuid,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_collection_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "help_collection_group_key" UNIQUE("workspace_id","group_id","locale"),
	CONSTRAINT "help_collection_path_key" UNIQUE("workspace_id","path"),
	CONSTRAINT "help_collection_source_key" UNIQUE("workspace_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "help_deleted" (
	"workspace_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"path" text,
	CONSTRAINT "help_deleted_workspace_id_source_id_pk" PRIMARY KEY("workspace_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "help_image" (
	"workspace_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"source_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	CONSTRAINT "help_image_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "help_image_source_key" UNIQUE("workspace_id","source_url")
);
--> statement-breakpoint
CREATE TABLE "help_miss" (
	"workspace_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"query" text NOT NULL,
	"times" integer DEFAULT 1 NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_miss_workspace_id_locale_query_pk" PRIMARY KEY("workspace_id","locale","query")
);
--> statement-breakpoint
CREATE TABLE "help_old_page" (
	"workspace_id" uuid NOT NULL,
	"path" text NOT NULL,
	"title" text NOT NULL,
	"problems" text[],
	"checked_at" timestamp with time zone,
	CONSTRAINT "help_old_page_workspace_id_path_pk" PRIMARY KEY("workspace_id","path")
);
--> statement-breakpoint
CREATE TABLE "help_redirect" (
	"workspace_id" uuid NOT NULL,
	"path" text NOT NULL,
	"target" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "help_redirect_workspace_id_path_pk" PRIMARY KEY("workspace_id","path")
);
--> statement-breakpoint
ALTER TABLE "article" DROP CONSTRAINT "article_title_length";--> statement-breakpoint
ALTER TABLE "article" DROP CONSTRAINT "article_body_length";--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "locale" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "group_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "code" text;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "path" text;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "source_id" text;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "imported_hash" text;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "collection_id" uuid;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "article_vote" ADD CONSTRAINT "article_vote_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "article_vote" ADD CONSTRAINT "article_vote_article_fk" FOREIGN KEY ("workspace_id","article_id") REFERENCES "public"."article"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_center" ADD CONSTRAINT "help_center_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_collection" ADD CONSTRAINT "help_collection_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_collection" ADD CONSTRAINT "help_collection_parent_fk" FOREIGN KEY ("workspace_id","parent_id") REFERENCES "public"."help_collection"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_deleted" ADD CONSTRAINT "help_deleted_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_image" ADD CONSTRAINT "help_image_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_miss" ADD CONSTRAINT "help_miss_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_old_page" ADD CONSTRAINT "help_old_page_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_redirect" ADD CONSTRAINT "help_redirect_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "help_center_slug_key" ON "help_center" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "help_center_hostname_key" ON "help_center" USING btree ("hostname") WHERE "help_center"."hostname_verified_at" is not null;--> statement-breakpoint
CREATE INDEX "help_center_claim_idx" ON "help_center" USING btree ("hostname");--> statement-breakpoint
CREATE INDEX "help_collection_code_idx" ON "help_collection" USING btree ("workspace_id","code");--> statement-breakpoint
CREATE INDEX "help_collection_parent_idx" ON "help_collection" USING btree ("workspace_id","parent_id");--> statement-breakpoint
CREATE INDEX "help_deleted_path_idx" ON "help_deleted" USING btree ("workspace_id","path");--> statement-breakpoint
CREATE INDEX "help_image_bytes_idx" ON "help_image" USING btree ("workspace_id","byte_size");--> statement-breakpoint
CREATE INDEX "help_image_unchecked_idx" ON "help_image" USING btree ("created_at") WHERE "help_image"."checked_at" is null;--> statement-breakpoint
CREATE INDEX "help_miss_last_idx" ON "help_miss" USING btree ("workspace_id","last_at");--> statement-breakpoint
CREATE INDEX "help_old_page_due_idx" ON "help_old_page" USING btree ("workspace_id") WHERE "help_old_page"."problems" is null;--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."help_collection"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "article_code_idx" ON "article" USING btree ("workspace_id","code");--> statement-breakpoint
CREATE INDEX "article_collection_idx" ON "article" USING btree ("workspace_id","collection_id");--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_group_key" UNIQUE("workspace_id","group_id","locale");--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_path_key" UNIQUE("workspace_id","path");--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_source_key" UNIQUE("workspace_id","source_id");--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_title_length" CHECK (char_length("article"."title") between 1 and 300);--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_body_length" CHECK (char_length("article"."body") between 1 and 200000);