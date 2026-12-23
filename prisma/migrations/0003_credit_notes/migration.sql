-- CreateTable
CREATE TABLE "credit_notes" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "invoice_id" TEXT,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "reason" TEXT,
    "memo" TEXT,
    "type" TEXT,
    "status" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "credit_notes_customer_id_idx" ON "credit_notes"("customer_id");

-- CreateIndex
CREATE INDEX "credit_notes_created_at_idx" ON "credit_notes"("created_at");

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data dictionary for the SQL agent (describe_table returns these comments).
COMMENT ON TABLE credit_notes IS 'Refunds and credits issued against paid invoices (Stripe credit notes, type post_payment: refunded to the card). They do not change MRR.';
COMMENT ON COLUMN credit_notes.amount IS 'Amount credited and refunded, in cents.';
COMMENT ON COLUMN credit_notes.reason IS 'Stripe credit note reason: product_unsatisfactory, duplicate, order_change or fraudulent; null for goodwill credits (see memo).';
COMMENT ON COLUMN credit_notes.memo IS 'Free-text note on the credit note, e.g. "Refund on cancellation" or "Service credit: 14 July 2026 outage".';
COMMENT ON COLUMN credit_notes.invoice_id IS 'The invoice the credit was issued against.';

COMMENT ON COLUMN prices.plan IS 'starter, growth, scale or enterprise (sales-led, annual, invoiced; launched September 2025).';
COMMENT ON COLUMN prices.version IS 'Price version for a plan and interval: 0 = founding (private beta) price, grandfathered for those customers; 1 = launch list price; 2 replaced 1 when the list price changed.';
COMMENT ON COLUMN subscriptions.status IS 'active, past_due (a renewal payment failed and is being retried; still counts as MRR) or canceled.';
COMMENT ON COLUMN subscriptions.quantity IS 'Units billed: workspaces on the scale plan, business units on enterprise; 1 otherwise.';
COMMENT ON COLUMN invoices.status IS 'paid, or open (awaiting payment: a failed card payment being retried, or an enterprise invoice on net-30 terms).';
COMMENT ON COLUMN invoices.billing_reason IS 'subscription_create for the first invoice, subscription_cycle for renewals, subscription_update for plan changes such as an upgrade to enterprise.';
COMMENT ON COLUMN stripe_events.type IS 'Stripe event type, e.g. invoice.paid, invoice.payment_failed (one row per failed attempt), customer.subscription.updated, credit_note.created.';
