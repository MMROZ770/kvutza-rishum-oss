-- round 16 (the user): the delivery state of each SMS a recipient got through Evant: queued (in the delivery queue), delivered,
-- failed (not delivered). provider_ref is Evant's message id; delivery_next_at is when to ask Evant again (every few seconds at
-- first, then less often; nothing is asked any more once the message is final, or after 48 hours).
ALTER TABLE message_recipients ADD COLUMN provider_ref text;
ALTER TABLE message_recipients ADD COLUMN delivery text CHECK (delivery IN ('queued', 'delivered', 'failed'));
ALTER TABLE message_recipients ADD COLUMN delivery_at timestamptz;
ALTER TABLE message_recipients ADD COLUMN delivery_next_at timestamptz;
CREATE INDEX message_recipients_delivery_idx ON message_recipients (delivery_next_at) WHERE delivery = 'queued';
