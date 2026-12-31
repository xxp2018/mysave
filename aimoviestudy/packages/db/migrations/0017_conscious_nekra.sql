ALTER TABLE "topics" ADD COLUMN "deadline_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "featured_rank" integer;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "status" text DEFAULT 'open' NOT NULL;