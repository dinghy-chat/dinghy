CREATE TABLE "cloud_day" (
	"day" date PRIMARY KEY NOT NULL,
	"sampled_at" timestamp with time zone NOT NULL,
	"subscriptions" integer NOT NULL,
	"list_usd" integer NOT NULL,
	"at_risk_usd" integer NOT NULL,
	"ending_usd" integer NOT NULL,
	"installed" integer NOT NULL,
	"chatting" integer NOT NULL,
	"replying" integer NOT NULL,
	"chats" integer NOT NULL,
	"waiting" integer NOT NULL,
	"lost_widgets" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "cancellation_feedback" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "signup_source" text;