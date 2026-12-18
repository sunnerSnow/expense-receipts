CREATE TABLE "daily_limits" (
	"currency" text PRIMARY KEY NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_limits_currency_code" CHECK ("daily_limits"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "daily_limits_amount_positive" CHECK ("daily_limits"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "daily_limits" ADD CONSTRAINT "daily_limits_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- 把舊的單一上限(台幣)搬成台幣那一列;舊欄位留著不刪
INSERT INTO "daily_limits" ("currency", "amount", "updated_by", "updated_at")
SELECT 'TWD', "daily_limit", "updated_by", "updated_at" FROM "app_settings"
WHERE "daily_limit" IS NOT NULL AND "daily_limit" > 0
ON CONFLICT ("currency") DO NOTHING;
