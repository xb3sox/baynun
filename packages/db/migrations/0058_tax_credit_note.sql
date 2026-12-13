CREATE TABLE "tax_credit_note" (
	"id" text PRIMARY KEY NOT NULL,
	"reference_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"invoice_number" text NOT NULL,
	"seller_vat_number" text NOT NULL,
	"sequence_number" integer NOT NULL,
	"credit_note_number" text NOT NULL,
	"reason" text NOT NULL,
	"seller" jsonb NOT NULL,
	"buyer_name" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"currency" text DEFAULT 'SAR' NOT NULL,
	"subtotal" integer NOT NULL,
	"vat_amount" integer NOT NULL,
	"total" integer NOT NULL,
	"vat_rate_basis_points" integer NOT NULL,
	"qr_base64" text NOT NULL,
	"source_payment_event_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_payment_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_credit_note_sellerVatNumber_sequenceNumber_unique" UNIQUE("seller_vat_number","sequence_number"),
	CONSTRAINT "tax_credit_note_sourcePaymentEventId_unique" UNIQUE("source_payment_event_id"),
	CONSTRAINT "tax_credit_note_sequence_positive" CHECK ("tax_credit_note"."sequence_number" > 0),
	CONSTRAINT "tax_credit_note_reason" CHECK ("tax_credit_note"."reason" IN ('refund', 'void')),
	CONSTRAINT "tax_credit_note_amounts" CHECK ("tax_credit_note"."subtotal" >= 0 AND "tax_credit_note"."vat_amount" >= 0 AND "tax_credit_note"."total" > 0 AND "tax_credit_note"."subtotal" + "tax_credit_note"."vat_amount" = "tax_credit_note"."total")
);
--> statement-breakpoint
CREATE TABLE "tax_credit_note_counter" (
	"seller_vat_number" text PRIMARY KEY NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_credit_note_counter_nonnegative" CHECK ("tax_credit_note_counter"."last_number" >= 0)
);
--> statement-breakpoint
ALTER TABLE "tax_credit_note" ADD CONSTRAINT "tax_credit_note_invoice_id_tax_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."tax_invoice"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tax_credit_note_reference_idx" ON "tax_credit_note" USING btree ("reference_id","issued_at");--> statement-breakpoint
CREATE INDEX "tax_credit_note_invoice_idx" ON "tax_credit_note" USING btree ("invoice_id");--> statement-breakpoint
CREATE TRIGGER "tax_credit_note_append_only"
BEFORE UPDATE OR DELETE ON "public"."tax_credit_note"
FOR EACH ROW
EXECUTE FUNCTION "public"."tax_invoice_reject_change"();
