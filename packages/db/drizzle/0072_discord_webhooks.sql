ALTER TYPE "public"."notification_kind" ADD VALUE 'discord_game';--> statement-breakpoint
CREATE TABLE "discord_webhook" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"center_id" uuid,
	"competition_id" uuid,
	"url" text NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "discord_webhook_center_id_unique" UNIQUE("center_id"),
	CONSTRAINT "discord_webhook_competition_id_unique" UNIQUE("competition_id"),
	CONSTRAINT "discord_webhook_owner_check" CHECK (num_nonnulls("discord_webhook"."center_id", "discord_webhook"."competition_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "discord_webhook" ADD CONSTRAINT "discord_webhook_center_id_center_id_fk" FOREIGN KEY ("center_id") REFERENCES "public"."center"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_webhook" ADD CONSTRAINT "discord_webhook_competition_id_competition_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competition"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Webhook URLs are secrets, and default privileges give the query API's role every new table.
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lfstats_query') THEN
		REVOKE ALL ON "discord_webhook" FROM lfstats_query;
	END IF;
END $$;
