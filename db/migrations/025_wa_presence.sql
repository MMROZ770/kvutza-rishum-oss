-- סבב 10: "בוואטסאפ". מספר שהודעת וואטסאפ אליו נמסרה או נקראה (לפי עדכון הסטטוס של Meta), או שכתב אלינו בוואטסאפ.
-- זה מידע חזק יותר מבדיקות המכשיר החכם: מוצג במעקב המכשירים החכמים, בכרטיס התלמיד ובמסד התלמידים.
-- כישלון מאוחר יותר שאומר שהמספר לא בוואטסאפ (קוד 131026) מבטל את הסימון (on_whatsapp = false), עם מועד הבדיקה.
CREATE TABLE IF NOT EXISTS wa_presence (
  phone        text PRIMARY KEY,                 -- מספר בינלאומי, +19295550123
  on_whatsapp  boolean NOT NULL,
  checked_at   timestamptz NOT NULL,             -- מתי זה נבדק (הזמן שבעדכון של Meta)
  source       text NOT NULL DEFAULT 'status',   -- delivered / read / incoming / failed
  wa_id        text,                             -- מזהה ההודעה ש־Meta דיווחה עליה
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- תבניות וואטסאפ: מתי נשלחה התבנית ל־Meta בפעם האחרונה (גם ניסיון שנכשל). תבנית "ממתינה" ש־Meta לא מכירה (נשלחה כשהחשבון היה חסום)
-- נשלחת שוב לבד, אבל רק אם עברו 10 דקות מהשליחה האחרונה, כדי שבדיקת המצב כל 30 שניות לא תציף את Meta.
ALTER TABLE wa_templates ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
UPDATE wa_templates SET submitted_at = updated_at WHERE submitted_at IS NULL AND status <> 'draft';
