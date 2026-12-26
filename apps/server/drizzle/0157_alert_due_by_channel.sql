-- The new index first, so alerts can still be read while it builds.
CREATE INDEX "alert_delivery_due_channel_idx" ON "alert_delivery" USING btree ("next_attempt_at","channel") WHERE "alert_delivery"."finished_at" is null;--> statement-breakpoint
DROP INDEX "alert_delivery_due_idx";
