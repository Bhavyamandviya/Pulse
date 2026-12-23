-- Metric views on top of mrr_movements, plus table and column comments.
-- The comments are not decoration: describe_table returns them, so they are the SQL agent's data dictionary.

-- One row per customer per month (from their first MRR month to the latest month with data):
-- their total MRR at the end of that month.
CREATE VIEW customer_mrr_monthly AS
WITH bounds AS (
  SELECT date_trunc('month', max(occurred_at))::date AS last_month FROM mrr_movements
),
firsts AS (
  SELECT customer_id, date_trunc('month', min(occurred_at))::date AS first_month
  FROM mrr_movements GROUP BY customer_id
)
SELECT
  f.customer_id,
  f.first_month AS cohort_month,
  m.month::date AS month,
  ((extract(year FROM age(m.month, f.first_month)) * 12) + extract(month FROM age(m.month, f.first_month)))::int AS months_since_start,
  COALESCE(l.mrr_after_cents, 0) AS mrr_cents,
  CASE WHEN COALESCE(l.mrr_after_cents, 0) > 0 THEN l.plan_after END AS plan
FROM firsts f
CROSS JOIN bounds b
CROSS JOIN LATERAL generate_series(f.first_month, b.last_month, interval '1 month') AS m(month)
LEFT JOIN LATERAL (
  SELECT mm.mrr_after_cents, mm.plan_after
  FROM mrr_movements mm
  WHERE mm.customer_id = f.customer_id AND mm.occurred_at < m.month + interval '1 month'
  ORDER BY mm.occurred_at DESC, mm.id DESC
  LIMIT 1
) l ON true;

-- The MRR bridge: start + new + expansion + reactivation + contraction + churn = end, per month.
CREATE VIEW monthly_mrr AS
WITH snap AS (
  SELECT month, sum(mrr_cents)::bigint AS end_mrr_cents, count(*) FILTER (WHERE mrr_cents > 0)::int AS end_customers
  FROM customer_mrr_monthly GROUP BY month
),
mv AS (
  SELECT
    month,
    COALESCE(sum(delta_cents) FILTER (WHERE kind = 'new'), 0)::bigint AS new_mrr_cents,
    COALESCE(sum(delta_cents) FILTER (WHERE kind = 'expansion'), 0)::bigint AS expansion_mrr_cents,
    COALESCE(sum(delta_cents) FILTER (WHERE kind = 'reactivation'), 0)::bigint AS reactivation_mrr_cents,
    COALESCE(sum(delta_cents) FILTER (WHERE kind = 'contraction'), 0)::bigint AS contraction_mrr_cents,
    COALESCE(sum(delta_cents) FILTER (WHERE kind = 'churn'), 0)::bigint AS churned_mrr_cents,
    count(*) FILTER (WHERE kind = 'new')::int AS new_customers,
    count(*) FILTER (WHERE kind = 'reactivation')::int AS reactivated_customers,
    count(*) FILTER (WHERE kind = 'churn')::int AS churned_customers
  FROM mrr_movements GROUP BY month
)
SELECT
  s.month,
  COALESCE(lag(s.end_mrr_cents) OVER w, 0)::bigint AS start_mrr_cents,
  COALESCE(mv.new_mrr_cents, 0)::bigint AS new_mrr_cents,
  COALESCE(mv.expansion_mrr_cents, 0)::bigint AS expansion_mrr_cents,
  COALESCE(mv.reactivation_mrr_cents, 0)::bigint AS reactivation_mrr_cents,
  COALESCE(mv.contraction_mrr_cents, 0)::bigint AS contraction_mrr_cents,
  COALESCE(mv.churned_mrr_cents, 0)::bigint AS churned_mrr_cents,
  s.end_mrr_cents,
  COALESCE(lag(s.end_customers) OVER w, 0)::int AS start_customers,
  COALESCE(mv.new_customers, 0) AS new_customers,
  COALESCE(mv.reactivated_customers, 0) AS reactivated_customers,
  COALESCE(mv.churned_customers, 0) AS churned_customers,
  s.end_customers
FROM snap s
LEFT JOIN mv USING (month)
WINDOW w AS (ORDER BY s.month);

COMMENT ON TABLE customers IS 'Stripe customers (fictional companies). id is the Stripe customer id (cus_...).';
COMMENT ON COLUMN customers.acquisition_channel IS 'How the customer found us: organic, paid_search, referral, partner, outbound.';
COMMENT ON COLUMN customers.country IS 'ISO 3166-1 alpha-2 billing country.';

COMMENT ON TABLE prices IS 'Stripe prices. A plan can have several versions over time; version 2 of a price replaced version 1 when list prices changed.';
COMMENT ON COLUMN prices.plan IS 'starter, growth or scale.';
COMMENT ON COLUMN prices.interval IS 'month or year.';
COMMENT ON COLUMN prices.unit_amount IS 'Price per unit in cents, per billing interval (an annual price covers 12 months).';
COMMENT ON COLUMN prices.created_at IS 'When the price was created in Stripe; a new version is used for renewals after it exists.';

COMMENT ON TABLE subscriptions IS 'Current state of every Stripe subscription, updated from webhooks. Canceled subscriptions stay with status=canceled.';
COMMENT ON COLUMN subscriptions.status IS 'active, past_due or canceled.';
COMMENT ON COLUMN subscriptions.mrr_cents IS 'Monthly recurring revenue of this subscription in cents (annual prices divided by 12, times quantity). 0 once canceled.';
COMMENT ON COLUMN subscriptions.quantity IS 'Seats or workspaces billed (scale plan is billed per workspace).';
COMMENT ON COLUMN subscriptions.cancel_reason IS 'Stripe cancellation_details.reason: cancellation_requested or payment_failed (involuntary churn).';
COMMENT ON COLUMN subscriptions.cancel_feedback IS 'Stripe cancellation_details.feedback picked by the customer: too_expensive, missing_features, switched_service, unused, customer_service, too_complex, low_quality, other.';
COMMENT ON COLUMN subscriptions.ended_at IS 'When the subscription actually ended (churn date).';

COMMENT ON TABLE invoices IS 'Stripe invoices. amount_paid is in cents.';
COMMENT ON COLUMN invoices.billing_reason IS 'subscription_create for the first invoice, subscription_cycle for renewals, subscription_update for plan changes.';

COMMENT ON TABLE stripe_events IS 'Raw webhook events, verbatim, keyed by Stripe event id (idempotency).';

COMMENT ON TABLE mrr_movements IS 'One row each time a customer''s total MRR changed, derived from webhook events. Sum of delta_cents per month is the MRR bridge.';
COMMENT ON COLUMN mrr_movements.kind IS 'new (first MRR ever), expansion, contraction, churn (MRR went to 0), reactivation (MRR back from 0 after a churn).';
COMMENT ON COLUMN mrr_movements.delta_cents IS 'Signed change in the customer''s MRR in cents: positive for new, expansion and reactivation; negative for contraction and churn.';
COMMENT ON COLUMN mrr_movements.month IS 'First day of the month the movement happened in.';
COMMENT ON COLUMN mrr_movements.plan_before IS 'Plan before the change (null for new).';
COMMENT ON COLUMN mrr_movements.plan_after IS 'Plan after the change (null for churn).';

COMMENT ON VIEW customer_mrr_monthly IS 'Each customer''s MRR at the end of every month since their first paid month. cohort_month is that first month. Use for cohorts and retention.';
COMMENT ON VIEW monthly_mrr IS 'Monthly MRR bridge: start, new, expansion, reactivation, contraction (negative), churn (negative), end; plus customer counts. All money in cents.';
