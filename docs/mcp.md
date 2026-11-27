# חיבור ל־Claude ול־ChatGPT (MCP)

מערכת הרישום כוללת שרת MCP, כך שאפשר לחבר אותה לעוזר AI חיצוני: לשאול אותו על תלמידים ונוכחות, ולבקש ממנו לבצע פעולות במערכת.

- הכתובת: `https://<כתובת המערכת>/mcp` (מוצגת גם בניהול והגדרות ← חיבורים ו־AI).
- החיבור פועל **בשם המשתמש שאישר אותו**, עם ההרשאות שלו בלבד. משגיח שרואה קבוצה אחת יראה דרך העוזר רק אותה.
- כל פעולה עוברת באותו קוד ובאותן בדיקות כמו המסכים, ונרשמת ביומן הפעולות על שם המשתמש.
- רק מי שיש לו את ההרשאה "חיבור Claude או ChatGPT לחשבון" יכול לחבר (ברירת מחדל: אדמין, מנהל, משגיח ורב כיתה; רושם לא). שינוי בהרשאות של המשתמש חל על החיבור שלו מיד.

## איך מחברים

**Claude** (claude.ai או האפליקציה): Settings ← Connectors ← Add custom connector. מדביקים את כתובת החיבור, לוחצים Add ואז Connect.

**ChatGPT**: Settings ← Apps & Connectors ← Advanced ← Developer mode, ואז Create. מדביקים את כתובת החיבור, בוחרים OAuth ולוחצים Create.

בשני המקרים נפתחת לשונית של מערכת הרישום. אם אינך מחובר, נכנסים כרגיל. אחר כך מוצג מסך אישור עם שם התוכנה ורשימת הפעולות, ורק אחרי "אישור החיבור" העוזר מקבל גישה.

**Claude Code** (או כל כלי שמזדהה עם מפתח): יוצרים "מפתח אישי" במסך החיבורים, ומוסיפים:

```
claude mcp add --transport http rishum https://<כתובת המערכת>/mcp --header "Authorization: Bearer rsm_..."
```

## אילו פעולות דורשות אישור

כל פעולה מסומנת כקריאה בלבד או כפעולה שמשנה נתונים, ולכן בהגדרות המחבר ב־Claude וב־ChatGPT אפשר לקבוע לכל אחת: תמיד מותר, דורש אישור בכל פעם, או חסום.

| סוג | פעולות | המלצה |
|---|---|---|
| קריאה | `whoami`, `lookups_get`, `students_list`, `student_get`, `student_attendance_days`, `attendance_report`, `approvals_list`, `dashboard_get`, `smart_devices_list`, `smart_device_get`, `mail_threads`, `mail_thread_get`, `sms_inbox`, `sms_conversation_get`, `messages_sent_list`, `scheduled_list`, `scheduled_get`, `scheduled_settings_get`, `users_list`, `settings_get`, `sync_status`, `logs_list`, `search`, `fetch` | תמיד מותר |
| שינוי נתונים | `student_update`, `family_update`, `student_note_add`, `attendance_set`, `approval_create`, `smart_device_update`, `mail_mark_read`, `sync_run` | דורש אישור |
| שינוי שקשה להחזיר | `student_status_set`, `approval_cancel`, `user_save`, `user_delete`, `settings_save`, `scheduled_cancel`, `scheduled_settings_save` | דורש אישור |
| שליחה החוצה | `messages_send`, `sms_reply`, `wa_send`, `mail_send`, `scheduled_update`, `scheduled_send_now`, `scheduled_duplicate` | דורש אישור |

משתמש רואה רק את הפעולות שההרשאות שלו מאפשרות.

## תזמון שליחה

בכלי השליחה (`messages_send`, `sms_reply`, `wa_send`, `mail_send`) יש שדה `send_at`: תאריך ושעה בשעון ניו יורק, `YYYY-MM-DDTHH:mm` (לפחות דקה קדימה, ועד 90 יום כברירת מחדל). ריק: שליחה מיידית, כמו קודם.
- ההודעה נבדקת במלואה כבר בתזמון, בלי לשלוח, ונשמרת בתור של המערכת (`src/send-queue.mjs`). במועד היא יוצאת לבד דרך אותו נתיב, בשם המשתמש ובהרשאות שיש לו אז, גם בשבת.
- הנמענים, הכתובות והשדות האישיים נלקחים ברגע התזמון (התשובה אומרת מתי). מי שביקש הסרה עד המועד לא מקבל, וזה נרשם ליד ההודעה.
- וואטסאפ בטקסט חופשי מתוזמן רק אם חלון 24 השעות יהיה פתוח במועד; אחרת השגיאה `E_WA_WINDOW`, עם מה שאפשר במקום (תבנית, או סמס).
- `scheduled_list`, `scheduled_get`: הרשימה והודעה אחת. `scheduled_update`: מועד, נוסח ונושא (רק מי שתזמן). `scheduled_cancel` ו־`scheduled_send_now`: מי שתזמן, אדמין ומנהל. `scheduled_duplicate`: עותק כהודעה חדשה של המשתמש. `scheduled_settings_get` / `scheduled_settings_save`: האיחור המותר והימים קדימה.

## אבטחה

- הזדהות לפי OAuth 2.1 עם PKCE. התוכנה המתחברת נרשמת בעצמה (רישום דינמי), אבל רישום לבדו לא נותן שום גישה: נדרש אישור של משתמש מחובר במסך המערכת.
- אחרי האישור המשתמש מוחזר רק לכתובת של שירות מוכר (claude.ai, claude.com, chatgpt.com, openai.com) או לתוכנה שרצה על המחשב שלו.
- מפתח הגישה תקף לשעה ומתחדש אוטומטית. במסד נשמרים רק גיבובים של המפתחות.
- ניתוק: ניהול והגדרות ← חיבורים ו־AI ← "ניתוק". הגישה נפסקת מיד. גם מחיקת משתמש או הסרת ההרשאה מפסיקות את החיבורים שלו.
- המידע כולל פרטים אישיים של תלמידים והורים, והוא נשלח לשירות החיצוני כשהעוזר קורא אותו.

## פרטים טכניים

- תעבורה: Streamable HTTP, תשובות JSON. אין מצב שנשמר בין בקשות, ולכן הפעלה מחדש של השרת לא מנתקת חיבורים.
- מסמכי גילוי: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`.
- נקודות OAuth: `/oauth/register`, `/oauth/authorize` (מסך האישור), `/oauth/token`.
- הגבלת קצב: 180 בקשות בדקה לכל חיבור.
- הקוד: `src/mcp.mjs`. הבדיקות: `test/mcp.test.mjs`.
