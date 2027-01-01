-- v82 会员订单：支付通道还没接，先做「下单 → 我已完成支付 → 管理员确认到账 → 会员生效」的人工闭环。
-- 为什么不留一句「支付未接通」了事：会员权益（皮肤 + 深度诊断）已经有真东西，
-- 缺的是「怎么变成会员」这条路。人工确认不是临时方案 —— 内测阶段本来就该人工对账。
CREATE TABLE "orders" (
	"id" text PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
	"order_no" text NOT NULL,
	"user_id" text NOT NULL,
	"plan" text NOT NULL,
	"amount_fen" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"channel" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"submitted_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"reviewer_id" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_order_no_uq" ON "orders" USING btree ("order_no");--> statement-breakpoint
CREATE INDEX "orders_user_time_idx" ON "orders" USING btree ("user_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "orders_status_time_idx" ON "orders" USING btree ("status","created_at" DESC);
