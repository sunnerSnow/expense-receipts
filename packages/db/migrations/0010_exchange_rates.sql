CREATE TABLE "exchange_rates" (
	"date" date NOT NULL,
	"currency" text NOT NULL,
	"per_usd" numeric(20, 8) NOT NULL,
	"rate_date" date NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exchange_rates_date_currency_pk" PRIMARY KEY("date","currency"),
	CONSTRAINT "exchange_rates_per_usd_positive" CHECK ("exchange_rates"."per_usd" > 0)
);
