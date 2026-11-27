-- סבב 10: עדכון מרחוק של אפליקציית האנדרואיד.
-- מנהל מעלה קובץ התקנה (APK) חדש במסך הטאבלטים. הקובץ נשמר כאן, ולא בקבצי השרת (שמתאפסים בכל עלייה של גרסה ב־Heroku),
-- והטאבלטים מורידים ומתקינים אותו לבד בדיווח הבא שלהם, בלי לגעת בהם. אפשר להפיץ קודם לכמה טאבלטים ואחר כך לכולם.
CREATE TABLE android_releases (
  version_code   integer PRIMARY KEY,                -- המספר שאנדרואיד משווה; חייב לעלות בכל גרסה
  version_name   text NOT NULL,                      -- מה שמוצג, למשל 1.1.0
  apk            bytea NOT NULL,                     -- קובץ ההתקנה
  apk_sha256     text NOT NULL,                      -- הטאבלט בודק אותו לפני ההתקנה
  size_bytes     integer NOT NULL,
  cert_sha256    text NOT NULL,                      -- טביעת האצבע של מפתח החתימה (זהה בכל הגרסאות, אחרת אנדרואיד מסרב לעדכן)
  notes          text,                               -- מה חדש בגרסה (למנהלים)
  target_devices text[],                             -- ריק: כל הטאבלטים. אחרת: רק המכשירים האלה (ניסיון לפני הפצה לכולם)
  withdrawn_at   timestamptz,                        -- ההפצה נעצרה: מכשירים שעוד לא התקינו לא יקבלו את הגרסה
  uploaded_by    text,
  uploaded_at    timestamptz NOT NULL DEFAULT now(),
  changed_by     text,                               -- השינוי האחרון בהפצה (לכולם, עצירה, חידוש)
  changed_at     timestamptz
);
