-- v89 提示词套餐收藏：把一份「成套提示词 + 参数 + 实测样片」收起来，下次开拍直接套用。
-- 与 likes / video_mutes 的关系：赞是公开计数（authors 能看到），mutes 是只对自己生效的过滤，
-- 这里是「我收藏了这份套餐」——只影响我自己的列表，但 prompts.like_count 上会给作者涨一个数，
-- 让写出好套餐的人被看见（F-5.8：免费内容，作者署名，不售卖）。
CREATE TABLE "prompt_likes" (
	"user_id" text NOT NULL,
	"prompt_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompt_likes_user_id_prompt_id_pk" PRIMARY KEY("user_id","prompt_id")
);
--> statement-breakpoint
ALTER TABLE "prompt_likes" ADD CONSTRAINT "prompt_likes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompt_likes" ADD CONSTRAINT "prompt_likes_prompt_id_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prompt_likes_user_time_idx" ON "prompt_likes" USING btree ("user_id","created_at" DESC);
--> statement-breakpoint
-- 套餐列表按「获赞 + 套用」排，两个计数字段各配一个索引，避免每次都全表扫
CREATE INDEX "prompts_hot_idx" ON "prompts" USING btree ("visibility","like_count" DESC,"copy_count" DESC);
--> statement-breakpoint
-- 作品挂了哪个套餐（videos.prompt_id 早就留了字段，v89 起才真正写值）：
-- 套用套餐 → 拍完交片时带上，套餐页就能显示「用它拍出来的片」
CREATE INDEX "videos_prompt_idx" ON "videos" USING btree ("prompt_id");
