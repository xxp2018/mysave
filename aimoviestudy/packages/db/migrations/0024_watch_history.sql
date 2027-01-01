-- v78 观看历史：谁在什么时候点开看过哪条片，看几次。
-- 一个人一条片只留一行（PK 双列），再看一次就 +1 并把时间顶到最新 —— 历史列表要的是
-- 「最近看过什么」，不是「看过多少次」的流水账。流水账由 events 那边记。
-- 主键与 users/videos.id 同型：都是 text（这个库的 id 用 text 存 uuid 字符串）。
CREATE TABLE "video_watches" (
	"user_id" text NOT NULL,
	"video_id" text NOT NULL,
	"watch_count" integer DEFAULT 1 NOT NULL,
	"watched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_watches_user_id_video_id_pk" PRIMARY KEY("user_id","video_id")
);
--> statement-breakpoint
ALTER TABLE "video_watches" ADD CONSTRAINT "video_watches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_watches" ADD CONSTRAINT "video_watches_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "video_watches_user_time_idx" ON "video_watches" USING btree ("user_id","watched_at" DESC);
