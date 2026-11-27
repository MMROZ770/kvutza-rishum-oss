-- The phone app (the user, 24.11: "also whoever signs in in the app with a one-time code or a passkey gets 12 hours").
-- A session lives in a phone's app when that app says so in a report signed with its own key (POST /api/devices/native): it sends
-- sha256 of the session cookie in its WebView, which only a holder of the cookie can know (src/tablet-signin.mjs, bindPhoneSession).
-- Never by the device id a sign-in sends, which is not signed. Such a session goes by the phone's setting "חזרה למסך הקוד בטלפון"
-- (phone_idle) instead of the site's idle hour, while that device is a phone and not revoked (src/server.mjs, principalFor).
-- A new empty column only: no data is changed or deleted.
ALTER TABLE sessions ADD COLUMN phone_device_id text;
