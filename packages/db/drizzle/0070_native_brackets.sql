CREATE TYPE "public"."competition_bracket_condition" AS ENUM('always', 'reset');--> statement-breakpoint
CREATE TYPE "public"."competition_bracket_format" AS ENUM('single_elim', 'double_elim', 'page', 'stepladder', 'custom');--> statement-breakpoint
CREATE TYPE "public"."competition_bracket_grand_final" AS ENUM('single', 'reset', 'none');--> statement-breakpoint
CREATE TYPE "public"."competition_bracket_section" AS ENUM('play_in', 'winners', 'losers', 'grand_final', 'third_place', 'placement');--> statement-breakpoint
CREATE TYPE "public"."competition_bracket_seed_source" AS ENUM('team', 'standings', 'bracket_winner', 'bracket_loser');--> statement-breakpoint
CREATE TYPE "public"."competition_bracket_seeding_rule" AS ENUM('standings', 'pool_winners_first', 'manual');--> statement-breakpoint
CREATE TYPE "public"."competition_bracket_slot_source" AS ENUM('seed', 'winner', 'loser', 'bye');--> statement-breakpoint
CREATE TABLE "competition_bracket" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"competition_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"name" text NOT NULL,
	"format" "competition_bracket_format" NOT NULL,
	"size" integer NOT NULL,
	"grand_final" "competition_bracket_grand_final" DEFAULT 'none' NOT NULL,
	"third_place" boolean DEFAULT false NOT NULL,
	"games_per_match" integer DEFAULT 2 NOT NULL,
	"seeding_rule" "competition_bracket_seeding_rule" DEFAULT 'standings' NOT NULL,
	"seeding_round_id" uuid,
	"seeds_locked_at" timestamp,
	"published" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "competition_bracket_competition_id_name_unique" UNIQUE("competition_id","name"),
	CONSTRAINT "competition_bracket_size_check" CHECK ("competition_bracket"."size" >= 2),
	CONSTRAINT "competition_bracket_games_per_match_check" CHECK ("competition_bracket"."games_per_match" in (1, 2))
);
--> statement-breakpoint
CREATE TABLE "competition_bracket_position" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bracket_id" uuid NOT NULL,
	"code" text NOT NULL,
	"section" "competition_bracket_section" NOT NULL,
	"column" integer NOT NULL,
	"row" integer NOT NULL,
	"label" text,
	"slot1_source" "competition_bracket_slot_source" NOT NULL,
	"slot1_seed" integer,
	"slot1_position_id" uuid,
	"slot2_source" "competition_bracket_slot_source" NOT NULL,
	"slot2_seed" integer,
	"slot2_position_id" uuid,
	"condition" "competition_bracket_condition" DEFAULT 'always' NOT NULL,
	"condition_position_id" uuid,
	"loser_placement" integer,
	"games_per_match" integer,
	"decided_team_id" uuid,
	"decided_reason" text,
	"decided_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "competition_bracket_position_bracket_id_code_unique" UNIQUE("bracket_id","code"),
	CONSTRAINT "cbp_slot1_source_check" CHECK (("competition_bracket_position"."slot1_source" = 'seed') = ("competition_bracket_position"."slot1_seed" is not null)
        and ("competition_bracket_position"."slot1_source" in ('winner', 'loser')) = ("competition_bracket_position"."slot1_position_id" is not null)),
	CONSTRAINT "cbp_slot2_source_check" CHECK (("competition_bracket_position"."slot2_source" = 'seed') = ("competition_bracket_position"."slot2_seed" is not null)
        and ("competition_bracket_position"."slot2_source" in ('winner', 'loser')) = ("competition_bracket_position"."slot2_position_id" is not null)),
	CONSTRAINT "cbp_condition_check" CHECK (("competition_bracket_position"."condition" = 'reset') = ("competition_bracket_position"."condition_position_id" is not null)),
	CONSTRAINT "cbp_not_self_check" CHECK ("competition_bracket_position"."slot1_position_id" <> "competition_bracket_position"."id" and "competition_bracket_position"."slot2_position_id" <> "competition_bracket_position"."id"
        and "competition_bracket_position"."condition_position_id" <> "competition_bracket_position"."id"),
	CONSTRAINT "cbp_decided_reason_check" CHECK (("competition_bracket_position"."decided_team_id" is null) = ("competition_bracket_position"."decided_reason" is null)),
	CONSTRAINT "cbp_games_per_match_check" CHECK ("competition_bracket_position"."games_per_match" is null or "competition_bracket_position"."games_per_match" in (1, 2))
);
--> statement-breakpoint
CREATE TABLE "competition_bracket_seed" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bracket_id" uuid NOT NULL,
	"seed" integer NOT NULL,
	"source" "competition_bracket_seed_source" NOT NULL,
	"team_id" uuid,
	"standings_round_id" uuid,
	"standings_pool_id" uuid,
	"standings_rank" integer,
	"source_position_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "competition_bracket_seed_bracket_id_seed_unique" UNIQUE("bracket_id","seed"),
	CONSTRAINT "competition_bracket_seed_positive_check" CHECK ("competition_bracket_seed"."seed" >= 1),
	CONSTRAINT "competition_bracket_seed_source_check" CHECK (("competition_bracket_seed"."source" = 'standings') = ("competition_bracket_seed"."standings_rank" is not null)
        and ("competition_bracket_seed"."source" in ('bracket_winner', 'bracket_loser')) = ("competition_bracket_seed"."source_position_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "competition_match" ADD COLUMN "bracket_position_id" uuid;--> statement-breakpoint
ALTER TABLE "competition_match" ADD COLUMN "bracket_leg" integer;--> statement-breakpoint
ALTER TABLE "competition_bracket" ADD CONSTRAINT "competition_bracket_competition_id_competition_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competition"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket" ADD CONSTRAINT "competition_bracket_round_id_competition_round_id_fk" FOREIGN KEY ("round_id") REFERENCES "public"."competition_round"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket" ADD CONSTRAINT "competition_bracket_seeding_round_id_competition_round_id_fk" FOREIGN KEY ("seeding_round_id") REFERENCES "public"."competition_round"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_position" ADD CONSTRAINT "cbp_bracket_id_fk" FOREIGN KEY ("bracket_id") REFERENCES "public"."competition_bracket"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_position" ADD CONSTRAINT "cbp_decided_team_id_fk" FOREIGN KEY ("decided_team_id") REFERENCES "public"."competition_team"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_position" ADD CONSTRAINT "cbp_slot1_position_id_fk" FOREIGN KEY ("slot1_position_id") REFERENCES "public"."competition_bracket_position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_position" ADD CONSTRAINT "cbp_slot2_position_id_fk" FOREIGN KEY ("slot2_position_id") REFERENCES "public"."competition_bracket_position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_position" ADD CONSTRAINT "cbp_condition_position_id_fk" FOREIGN KEY ("condition_position_id") REFERENCES "public"."competition_bracket_position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_seed" ADD CONSTRAINT "competition_bracket_seed_bracket_id_competition_bracket_id_fk" FOREIGN KEY ("bracket_id") REFERENCES "public"."competition_bracket"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_seed" ADD CONSTRAINT "competition_bracket_seed_team_id_competition_team_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."competition_team"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_seed" ADD CONSTRAINT "cbs_standings_round_id_fk" FOREIGN KEY ("standings_round_id") REFERENCES "public"."competition_round"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_seed" ADD CONSTRAINT "cbs_standings_pool_id_fk" FOREIGN KEY ("standings_pool_id") REFERENCES "public"."competition_pool"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_bracket_seed" ADD CONSTRAINT "cbs_source_position_id_fk" FOREIGN KEY ("source_position_id") REFERENCES "public"."competition_bracket_position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "competition_bracket_round_id_idx" ON "competition_bracket" USING btree ("round_id");--> statement-breakpoint
CREATE UNIQUE INDEX "competition_bracket_seed_team_idx" ON "competition_bracket_seed" USING btree ("bracket_id","team_id") WHERE "competition_bracket_seed"."team_id" is not null;--> statement-breakpoint
ALTER TABLE "competition_match" ADD CONSTRAINT "competition_match_bracket_position_id_fk" FOREIGN KEY ("bracket_position_id") REFERENCES "public"."competition_bracket_position"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_match" ADD CONSTRAINT "competition_match_bracket_position_leg_unique" UNIQUE("bracket_position_id","bracket_leg");