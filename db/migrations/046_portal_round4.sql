-- סבב 12, תיקוני המנהל אחרי ההשקה (סבב 4 של האזור האישי): סיכומי הנוכחות שממתינים לאישור המנהל, העותק לתלמיד,
-- ותלמיד שבוחר שהסיכום שלו יישלח גם להוריו. אפשר להריץ את הקובץ פעמיים.

-- batch: התאריך (ניו יורק) שבו עבודת הרקע הכינה את השליחה. כשהאדמין צריך לאשר, השורות של היום מחכות יחד ("ממתין לאישור",
-- status = awaiting) עד שהוא מאשר או מבטל אותן במסך "האזור האישי".
ALTER TABLE portal_deliveries ADD COLUMN IF NOT EXISTS batch text;
CREATE INDEX IF NOT EXISTS portal_deliveries_batch_idx ON portal_deliveries (batch) WHERE batch IS NOT NULL;

-- שורה אחת לכל מנוי, תקופה וערוץ, גם בין השורות שממתינות לאישור
CREATE UNIQUE INDEX IF NOT EXISTS portal_deliveries_once_awaiting_idx ON portal_deliveries (subscription_id, kind, period_from, period_to, channel)
  WHERE subscription_id IS NOT NULL AND status IN ('awaiting', 'pending', 'sent') AND kind IN ('daily', 'weekly', 'monthly');

-- העותק לתלמיד (channel = student): אחד לכל תלמיד ותקופה, גם כששני ההורים מקבלים סיכום
CREATE UNIQUE INDEX IF NOT EXISTS portal_deliveries_student_copy_idx ON portal_deliveries (student_id, kind, period_from, period_to)
  WHERE channel = 'student' AND status IN ('awaiting', 'pending', 'sent');

-- תלמיד שבחר שהסיכום שלו יישלח גם להורים שלו (בעותק)
ALTER TABLE portal_subscriptions ADD COLUMN IF NOT EXISTS to_parents boolean NOT NULL DEFAULT false;
