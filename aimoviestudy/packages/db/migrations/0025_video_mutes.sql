-- v79 「不感兴趣」：刷片流里把某条划掉，别再推给我。
-- 一个人一条片只留一行（双列主键），恢复就是删掉这一行。
-- 与 likes 的区别：赞是给别人看的计数，这个是只对自己生效的过滤条件。
CREATE TABLE "video_mutes" (
	"user_id" text NOT NULL,
	"video_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_mutes_user_id_video_id_pk" PRIMARY KEY("user_id","video_id")
);
--> statement-breakpoint
ALTER TABLE "video_mutes" ADD CONSTRAINT "video_mutes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_mutes" ADD CONSTRAINT "video_mutes_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "video_mutes_user_time_idx" ON "video_mutes" USING btree ("user_id","created_at" DESC);
