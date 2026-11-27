# מערכת הרישום והנוכחות · Rishum Kvutza

מערכת בקוד פתוח לרישום תלמידים, מעקב נוכחות, אישורי היעדרות והפקת דוחות. היא נבנתה לשימוש בישיבה וכוללת ממשק בעברית, הרשאות לצוות ותיעוד נוכחות גם כשאין חיבור לאינטרנט. הרישומים שנשמרו במכשיר מסתנכרנים כשהחיבור חוזר.

Rishum Kvutza is a Hebrew-language student registration and attendance system for educational institutions. It supports staff roles, absence approvals, attendance reporting, and offline attendance capture with later synchronization.

## הפעלה מקומית / Local demo

Requirements: Node.js 24 and npm.

```sh
npm ci
npm start
```

Open http://localhost:4180/. The server prints the demo login details. The demo uses fictional records and simulated messaging. It resets when the process restarts.

## בדיקות / Tests

```sh
npx playwright install chromium
npm test
```

The tests use isolated databases and simulated integrations. For the PostgreSQL smoke test, set `RISHUM_TEST_DATABASE_URL` to a disposable PostgreSQL database. Attendance PDF examples can be generated from demo records with `npm run pdf:samples`.

## התאמה למוסד / Deployment

Run `npm run hosted` with a PostgreSQL `DATABASE_URL` and your own `RISHUM_ORIGIN`, `RISHUM_INTERNAL_KEY`, and initial administrator settings. See [the integration API](docs/integration-api.md) and [the Android client notes](android/README.md). For Android builds, use `-PrishumBaseUrl=https://your-school.example` to select your own HTTPS origin. Every deployment needs its own credentials and configuration for optional integrations.

## רישיון / License

The project source is available under the [MIT License](LICENSE). The bundled fonts retain their SIL Open Font Licenses: [Heebo](FONT-LICENSE.txt), [Frank Ruhl Libre](src/fonts/FrankRuhlLibre-OFL.txt), and [Tinos](src/fonts/Tinos-OFL.txt).

The QR implementation credits [Project Nayuki](QR-NOTICE.txt). The [Gradle Wrapper](android/gradle/wrapper/LICENSE-APACHE-2.0.txt) uses Apache 2.0.
