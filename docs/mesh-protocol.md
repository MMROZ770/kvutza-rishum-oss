# The Bluetooth mesh and the phone app: the protocol (server side, stage 1)

Written 2026-11-23 for the Android work (stages 3 and 6 of `docs/plans/phone-and-mesh.md`). This is the contract between the
server, the page (the site inside the WebView) and the app. The server side is in `src/mesh.mjs`, `src/mesh-crypto.mjs`,
`src/android.mjs`, `src/tablet-signin.mjs` and `src/marks.mjs`; the page side in `public/offline.mjs` and `public/native.mjs`.
Tests: `test/mesh-*.test.mjs` (the Node reference implementation of the item format is `sealItem` in `src/mesh-crypto.mjs`).

Conventions:
- **base64url** = RFC 4648 §5, no padding, unless a field says otherwise.
- **DER** = an ECDSA signature as Java's `SHA256withECDSA` makes it, sent as standard base64 (as the signed report already does).
- **P1363** = an ECDSA signature as raw `r||s` (64 bytes), as WebCrypto makes it; sent as base64url. In Java, convert to DER
  before `Signature.verify` (split into two 32-byte unsigned integers, encode as an ASN.1 SEQUENCE of two INTEGERs), or use a
  provider that offers `SHA256withECDSAinP1363Format`.
- Every signed text is a set of fields joined by `|`. No field can contain `|` (ids are UUIDs or base64url, reasons are fixed words).
- Every `POST` to the server needs the `Origin` header of the server itself (`https://rishum.school.example`), as the report already sends.

## 1. Keys

| Key | Who holds it | Used for |
|---|---|---|
| Server signing key (ECDSA P-256) | the server; derived (HKDF-SHA256) from `RISHUM_INTERNAL_KEY` | receipts, membership certificates (P1363) |
| Server encryption key (ECDH P-256) | the server; derived the same way | opening items |
| Device page key (ECDSA P-256, WebCrypto, not extractable) | the page, per device | signs every mark (as since round 9) |
| Device local key (EC P-256, Android Keystore) | the app | signs reports, relay and carry envelopes, the integrity request, the BLE challenge (DER) |

- No new setting on Heroku and no key that anyone types. A new key version changes the `kid`; devices get the new public keys
  in their next report (and the page from `GET /api/mesh/keys`).
- `kid`: `m1-` + 12 base64url characters. One kid names both server keys.

### `GET /api/mesh/keys` (public)
```json
{ "kid": "m1-xxxxxxxxxxxx", "signKey": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }, "encKey": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" },
  "windows": [ { "from": "2026-11-17T16:15:00.000Z", "to": "2026-11-18T03:30:00.000Z" },
               { "from": "2026-11-18T12:15:00.000Z", "to": "2026-11-18T15:00:00.000Z" } ],
  "windowsUntil": "2026-11-24T18:00:00.000Z" }
```
No sign-in, no cookie: a phone nobody signed in to reads it too (the user's decision of 24.11, added 2026-11-24).

**The search windows** (`windows`): when the phones look for each other over Bluetooth (advertise, scan, the foreground
service of type `connectedDevice`). From **15 minutes before** each seder starts until **an hour after** it ends, by the
schedule (`src/schedule.mjs`), merged where they touch or overlap, sorted, ISO times (UTC).
- **Only times:** no seder, no name, no group. A window that already ended is left out; the one going on now (if any) is first.
- They cover the time until `windowsUntil` (the server's time + 7 days). After that time the app knows nothing: it searches
  only while it is open, until it fetches again.
- **They follow the schedule:** a seder cancelled for the whole yeshiva that day has no window; a seder cancelled for one group
  only still takes place, so it keeps its window; a vacation day has none; an added seder, a changed time and a late start
  ("התחלתי מאוחר") count. So the app fetches again **when it opens and at least once an hour while it has internet**, and keeps
  the newest answer for offline use (keep the whole answer: the keys and the windows).
- `windows` and `windowsUntil` are `null` when the server could not read the schedule (the keys still come).
- The server computes them once for the schedule it has and reuses them for a minute at most, so an answer may be up to a
  minute old (a change in the schedule shows at once).
- **Limit:** 600 requests in 10 minutes by IP (a ceiling: every phone and tablet in the yeshiva shares one address); over it,
  429 `E_MESH_RATE` with `retryAfter`. Keep using the kept answer meanwhile.
- A phone that is a member reads the same route (the signed report does not carry the windows yet).

## 2. Who is a member of the mesh

- **A tablet:** managed (`deviceOwner: true` in its signed report), approved for the registrars by a manager, for its current local
  key (`registrars_key = native_key.x`), not revoked. The same rule as getting the personal codes.
- **A phone:** a device of kind `phone` whose local key was bound (`POST /api/devices/native-key`, below) while a user was signed in
  on it; the approval is for that key and that user. Not revoked, and the user is active.
- A device that is not a member gets no certificate. The server refuses any relay envelope from it, and any item it signed (403,
  section 5). It may only carry what members signed, as a phone nobody signed in to does (section 5a).

## 3. The report (`POST /api/devices/native`): what is new

### The answer
```json
{
  "mesh": {
    "kid": "m1-…", "signKey": { … }, "encKey": { … },
    "member": true,
    "certDays": 7,
    "cert": { "v": 1, "kid": "m1-…", "deviceId": "…", "kind": "tablet", "key": { "x": "…", "y": "…" },
              "issuedAt": "2026-11-23T10:00:00.000Z", "expiresAt": "2026-11-30T10:00:00.000Z", "sig": "<P1363 base64url>" }
  },
  "integrity": "off",
  "phone": { "codes": false, "trusted": false, "integrityValid": false, "integrityAt": null }
}
```
- `mesh` comes only in the answer to a **signed** report; `cert` only for a member (otherwise `null`). A fresh certificate comes
  with every signed report; keep the newest.
- **Certificate text:** `rishum-mesh-cert|1|<kid>|<deviceId>|<kind>|<key.x>|<key.y>|<issuedAt>|<expiresAt>`, signed by the server
  signing key (P1363). `kind` is `tablet` or `phone`.
- Over BLE each side shows its certificate and answers a challenge with its local key. A peer accepts it when: the signature checks
  with `signKey` of the same `kid`; `expiresAt` is in the future (by the device's clock, with slack); and the challenge answer
  verifies with `cert.key`. The challenge format is the app's own (not seen by the server); sign with the local key, DER.
- `integrity` and `phone` come only for a phone (section 7). For a phone `pin`, `wifi` and `latest` are always `null` (no release
  code, no shared Wi‑Fi, no self-update), and `registrars` is `"not-approved"` until the personal codes are open on it.

### New fields in the report (`info`)
| Field | Type | Meaning |
|---|---|---|
| `kind` | `"tablet"` / `"phone"` | which app this is. The Play version sends `"phone"`. |
| `bluetooth` | boolean | Bluetooth on |
| `meshPeers` | array of device ids (up to 20) | members seen lately (the server shows their names) |
| `meshRelayedToday` | integer | items this device delivered to the server for others today |
| `meshHeld` | integer | items it holds for others now |
| `battery`, `charging` | (already sent) | now shown on the tablets screen |

Unknown or malformed values are dropped (`cleanNativeInfo`).

### `wifiReveals` (app 1.6.1)
The report's payload may carry `wifiReveals`: the tablet's log of Wi‑Fi passwords shown under "פרטים" (up to 50 a report, oldest first):
```json
"wifiReveals": [ { "id": "<UUID>", "ssid": "Yeshiva-5G", "userId": "u-…", "loginId": "tl-…", "name": "…", "at": "2026-11-17T17:30:00Z" } ]
```
Only from a managed tablet approved for the registrars (`deviceOwner` and approved for its current key): from any other device
the field is ignored and the answer has no `wifiRevealsReceived`. Only these fields are read (never a password; anything else
is ignored). Each entry is kept once by its `id` in the table `wifi_reveals`, with a line in the audit log (`device.wifi_reveal`). The answer to a signed report has `"wifiRevealsReceived": ["<id>", …]`: every id taken, also one kept before
(idempotent). The tablet deletes an entry only when its id is there. An entry without a valid UUID or `at` is not taken.
Shown on the tablets screen next to the shared networks, and in `tablets_wifi` (MCP and the assistant) as `reveals`.

## 4. The item (one mark, encrypted to the server)

The page builds it (`meshExport` in `public/offline.mjs`); the app carries it as an opaque JSON object.
```json
{ "v": 1, "kid": "m1-…", "id": "<the mark's UUID>", "deviceId": "<the device that signed it>", "at": "<signed time, ISO>",
  "epk": { "x": "<base64url>", "y": "<base64url>" }, "iv": "<base64url, 12 bytes>", "ct": "<base64url: ciphertext + 16-byte tag>" }
```
- `at` = the mark's `deviceTime` + `clockOffsetMs`, as `toISOString()`.
- **Encryption:** a fresh ephemeral ECDH P-256 key (`epk`) per item; shared secret = ECDH(ephemeral private, server `encKey`)
  (the 32-byte x coordinate); AES-256 key = HKDF-SHA256(secret, salt = empty, info = `rishum-mesh-item-key|1`); AES-GCM with
  `iv`, additional data = `rishum-mesh-item|1|<kid>|<id>|<deviceId>|<at>`. The plaintext is the signed mark as JSON (the same
  object the page sends to `/api/marks`).
- A carrier sees only `id`, `deviceId`, `at` and the size. It never opens an item.
- **The copy hash** (names one encrypted copy): `h` = base64url(SHA-256(`rishum-mesh-item-copy|1|<kid>|<id>|<deviceId>|<at>|<epk.x>|<epk.y>|<iv>|<ct>`)).
- The page encrypts a mark once and keeps the copy, so the same mark is offered as the same item every time (until the server's kid changes).
- **Limits on a device:** up to 2,000 items and 2 MB held for others; an item whose receipt was seen is deleted, and an id that
  already has a receipt is not taken again.

## 5. `POST /api/mesh/relay`

A member that reached the internet delivers what it carries (its own items too, if it wants).
```json
{ "deviceId": "<the relay>", "ts": 1763892000000, "payload": "{\"items\":[ … ]}", "signature": "<DER base64>" }
```
- **Signed text:** `rishum-mesh-relay|<deviceId>|<ts>|<payload>`, with the relay's local key. `ts` within 24 hours of the server's clock.
- Up to 500 items and about 1.9 MB of payload per request.
- **Limits** (the relay's own, apart from the sign-in throttle): a request that fails before it is verified (format, unknown
  device, bad signature) counts against its IP (300 in 10 minutes, then a growing wait); the format is checked before any
  database query. A verified member: 60 requests a minute by its device id. A device that gets `E_MESH_SIGNATURE` stops relaying
  until its next signed report succeeds (all the yeshiva's tablets share one IP).

### The answer (200)
```json
{ "serverTime": "…", "kid": "m1-…", "counts": { "accepted": 2, "duplicate": 0, "rejected": 1, "skipped": 0 },
  "receipts": [ { "v": 1, "kid": "m1-…", "id": "…", "deviceId": "…", "result": "accepted", "at": "…", "sig": "<P1363 base64url>" } ] }
```
**The receipt:**
- `result`: `accepted` (stored now), `duplicate` (already stored), `rejected` (final: never send it again).
- `reason`: only with `rejected` (e.g. `outside-registration-window`, `student-out-of-scope`, `bad-signature`, `undecryptable`).
- `h`: only on a rejection of **that copy** (the server could not trust its content: undecryptable, a bad signature, a mismatch
  between the outside and the inside, an id that belongs to another device). Such a receipt deletes only the copy whose hash
  is `h`; a genuine copy of the same id stays and is sent again. A receipt without `h` applies to every copy of that id from that device.
- **Signed text:** `rishum-mesh-receipt|1|<kid>|<id>|<deviceId>|<result>|<reason or empty>|<h or empty>|<at>`, server signing key (P1363).
- A device deletes an item **only after** the receipt's signature checks out with `signKey` of that `kid`, and `id` and
  `deviceId` (and `h`, if present) match the item. Receipts travel back over the mesh to every device that holds a copy.
- An item that got no receipt (a server error) is sent again later.

### Refusals
| Status | `code` | When | What the relay does |
|---|---|---|---|
| 400 | `E_MESH_BAD` | malformed request (also a body that is not a JSON object) | fix and retry |
| 403 | `E_MESH_SIGNATURE` | unknown device, bad or stale envelope signature | bind the key again (report) |
| 403 | `E_MESH_RELAY` | the relay is not a member | stop relaying until its report says `member: true` |
| 403 | `E_MESH_ORIGIN` | an item was signed by a device that is not a member (unknown, revoked, not approved) | **nothing went in.** The body lists `refused: [{ id, deviceId, reason }]`: drop those items, send the rest again |
| 429 | `E_MESH_RATE` | a limit (by IP before verification, by device after) | wait `retryAfter` seconds |

### On the server, for each item
1. The relay is a member, the envelope signature checks out.
2. Every item's `deviceId` belongs to a member (else 403 `E_MESH_ORIGIN`, nothing written).
3. Open the item; the inside's `id`, `deviceId` and signed time equal the outside; the original signature checks out (`src/security.mjs`).
4. The same path as `POST /api/marks` (`src/marks.mjs`), with three differences: the registration window is checked at the
   **signed** time, with 5 minutes of clock skew either way; the rule `arrived-after-device-synced` does not apply; the device
   that signed it is not marked as synced. **Late delivery is always taken.** No correction message is sent.
5. The mark keeps the device that delivered it and after how long (`attendance_events.via_device_id`, `via_delay_ms`). Shown in
   the marks log and on the student's card: "נרשם בטאבלט X, הגיע דרך Y אחרי Z".

## 5a. `POST /api/mesh/carry`: a phone nobody signed in to (added 2026-11-24)

A phone where the app was opened once and "Nearby devices" was granted, but **nobody signed in**: it has no device row and no
certificate. It may take items **only from a member with a valid certificate** (over BLE), and hand them **only to the server**,
here. It never gives items to another phone. It sees no student data: without a sign-in it downloads nothing but
`GET /api/mesh/keys`. No migration: the server keeps no row for it.
```json
{ "key": { "x": "<base64url, 43 chars>", "y": "<base64url, 43 chars>" }, "ts": 1763892000000,
  "payload": "{\"items\":[ … ]}", "signature": "<DER base64>" }
```
- `key`: the public part of the app's local key (EC P-256, Android Keystore), the JWK coordinates.
- **Signed text:** `rishum-mesh-carry|<key.x>|<key.y>|<ts>|<payload>`, with that local key (DER). `ts` within 24 hours of the
  server's clock (in the signed text exactly as sent: an integer of milliseconds).
- **Up to 100 items and 400,000 characters of payload per request** (smaller than the relay: every request here counts).
- Every item is checked **exactly as in the relay** (section 5, "On the server"): the device that signed it is a member, the
  item opens, the inside matches the outside, the original signature checks out, then the same path as `POST /api/marks`. So
  nothing a carrier sends can be a mark a member did not sign.
- **The answer** is the relay's (section 5: `serverTime`, `kid`, `counts`, `receipts`, the same signed receipts), plus
  `"via": "c-…"`: the name this phone gets in the marks log.
- **Duplicates:** the same mark through a relay, a carrier and its own device is stored once; every later copy gets `duplicate`
  (and two copies in one request: one `accepted`, one `duplicate`). The device whose copy came first is the one kept.
- **In the marks log** the mark keeps `via_device_id` = `c-` + the first 12 characters of
  base64url(SHA-256(`rishum-mesh-carry-id|<key.x>|<key.y>`)): never a device id (those are 9 characters), the same for the same
  key. The name to show for it is **"טלפון שלא נכנסו בו"** (`viaName` / `CARRY_LABEL` in `src/mesh.mjs`). Not yet in the marks
  log and on the student's card: `src/logs.mjs` and `src/staff.mjs` take `viaName` in a follow-up; until then the log shows the
  `c-…` id and the card shows no name. The tablets screen counts such a mark in "N רישומים שלו הגיעו היום דרך מכשיר אחר" of
  the device that signed it.
- **Faults:** anyone can send a carry, so the faults list hears of a non-member's items or a bad original signature at most once
  an hour for a device (and once an hour for all the unknown device ids), never once a request.

### Limits
| What | Limit | Why |
|---|---|---|
| Every request, by IP | 300 in 10 minutes (`RATES.meshCarryIp`) | a ceiling only: every phone in the yeshiva leaves from one address |
| By the phone's key, after its signature checked out | 20 in 10 minutes (`RATES.meshCarryKey`) | one request every 30 seconds on average; nobody else can use up a phone's key |
| Failures before the signature checks (format, time, signature), by IP | 300 free in 10 minutes, then a growing wait (`RULES.meshForged`) | under a key of its own: forged carries never block the members' relay from the same address |
| Items | 100 a request | |

The numbers are to be tuned after the test on the two phones.

### Refusals
The relay's table (section 5), without `E_MESH_RELAY` (a carrier needs no membership). What the phone does:
| Status | `code` | What the phone does |
|---|---|---|
| 400 | `E_MESH_BAD` | a bug: log it, do not send the same envelope again |
| 403 | `E_MESH_SIGNATURE` | the phone's clock is off by more than a day, or its key is broken: stop carrying, try again after an hour or when the app starts again (the HTTP `Date` header of any answer is the server's time) |
| 403 | `E_MESH_ORIGIN` | **nothing went in**: drop the items in `refused`, send the rest again |
| 429 | `E_MESH_RATE` | wait `retryAfter` seconds; the items stay |
| 5xx / no answer | | keep the items, send again later |

When someone signs in on that phone later, it becomes a member as usual (section 7); the items it carries stay with it and go
by `POST /api/mesh/relay` from then on.

## 6. The conflict rules (all marks, not only the mesh)

- The roster (`GET /api/roster`, `/api/roster/day`) gives every mark `v`: the cell's version (an opaque id; every write gives a new one).
- A new mark carries `baseVersion`: the `v` of the cell its device showed when the mark was made, or `null` for an empty cell.
- **Signatures, safe for a rollback:** `signature` stays exactly as before, over the eleven fields
  (`JSON.stringify(SIGNED_FIELDS.map(f => mark[f] ?? null))`), so a server rolled back to an older version still accepts every
  mark waiting on a device. The version gets a second signature with the same device page key, `versionSignature`, over
  `JSON.stringify(['rishum-mark-version', 1, ...the eleven fields, baseVersion])`. This server checks `signature` always, and
  `versionSignature` whenever the mark has `baseVersion` (a changed version, or one without its signature: `bad-signature`). A mark
  without `baseVersion` (an older page) is judged as an older page.
- **Concurrent:** `baseVersion` differs from the cell's current version; for a mark without the field: it was signed before the
  current value was written.
- **In a concurrent change:** staff over registrar; then present over late over absent; otherwise the latest time wins. Two marks
  of one device are never concurrent. A mark whose `baseVersion` is the current version applies (its device saw the value).
- Approvals: an edit of a cancelled approval is refused, so a cancellation always wins over a concurrent edit.
- Only for marks signed from the deploy (the setting `conflict_rules_from`, written by migration 052).
- The decision is in `attendance_events.outcome_reason` (`concurrent-kept:staff:present`, `concurrent-won:status:late`, …); the
  result for the device is `applied` either way (the mark is stored; the cell may keep another value).

## 7. The phone app

### Registration and approval (the page does it)
1. The user signs in on the site inside the app (one-time code or passkey).
2. The page enrolls the phone: `POST /api/devices/enroll` with `kind: "phone"` (allowed for any signed-in user, and only while
   self-enrollment is on: when the admin turned it off, no new phone is enrolled, not even by a devices manager), and keeps the device key.
3. The page binds the app's local key: `POST /api/devices/native-key` with `{ deviceId, ts, key: { x, y }, signature, kind: "phone" }`
   (the signature as before, with the device page key over `rishum-native-key|<deviceId>|<ts>|<x>|<y>`). With the user's cookie
   this approves the phone in the mesh, for that key and that user. The answer adds `mesh: true`.
   - `kind: "phone"` counts only for a device enrolled as a phone: binding never turns a tablet (managed or not) or a browser
     into a phone. And the approval needs self-enrollment on, as the enrollment does.
- The app tells the page it is the phone build through `RishumNative.info()`: `{ "kind": "phone", … }`. It reports `info.kind: "phone"`.

### The personal codes on a phone
`POST /api/tablet/provision` (the same request as a tablet) answers a phone only when it is a member **and** either:
- **Play Integrity** vouched for it within the last 7 days, for its current local key; or
- a devices manager marked it **"מכשיר מהימן"** (trusted) on the tablets screen, for its current local key.

The accounts come sorted by the full name, `Intl.Collator('he')` (as in the users' settings); show them in that order.
Otherwise 403. The report says `registrars: "not-approved"` and every account the phone holds is revoked (each login comes back
`revoked`): the app deletes the list. On the site itself there is no personal code.

### `POST /api/devices/integrity`
```json
{ "deviceId": "…", "ts": 1763892000000, "nonce": "<base64url WITH '=' padding of SHA-256('rishum-integrity|<deviceId>|<ts>')>",
  "token": "<the integrity token from Google>", "signature": "<DER base64 over 'rishum-integrity|<deviceId>|<ts>|<nonce>'>" }
```
- `ts` within 10 minutes of the server's clock. The token is requested with that nonce (a classic request); a standard request
  whose `requestHash` equals the nonce is accepted too.
- The server decodes the token with Google and accepts it when: `requestDetails.requestPackageName` is `org.kvutza.rishum.phone`,
  the nonce matches, `timestampMillis` is within 10 minutes, `deviceIntegrity.deviceRecognitionVerdict` contains
  `MEETS_DEVICE_INTEGRITY`, and `appIntegrity.appRecognitionVerdict` is `PLAY_RECOGNIZED`.
- Answer: `{ "ok": true, "verdict": { "device": [...], "app": "PLAY_RECOGNIZED", "licensing": "LICENSED", "problems": [] }, "validUntil": "…" }`.
  A failed check is kept as failed (`ok: false`, the problems listed) and closes the codes.
- When to send: when the report says `integrity: "needed"`, and once a day. `integrity: "off"`: the server has no Play Integrity;
  only "trusted device" opens the codes (the route answers 409 `E_INTEGRITY_OFF`). `integrity: "ok"`: a good verdict is on file.
- Errors: 400 (bad request or nonce), 403 (not a phone, revoked, no key, bad signature), 429 `E_INTEGRITY_RATE` (120 requests in
  10 minutes by IP, 10 an hour by phone), 502 (Google refused or failed; nothing kept).
- A setting that is not a service account key does not stop the server: a fault is recorded and Play Integrity stays off.
- **Server settings** (names only; the values are never written anywhere else): `PLAY_INTEGRITY_SERVICE_ACCOUNT` (the JSON key of
  a Google Cloud service account linked to the app in Play Console), `PLAY_INTEGRITY_PACKAGE` (optional, default
  `org.kvutza.rishum.phone`). Not set yet: until they are, Play Integrity is off.

### "Trusted device": `POST /api/devices/trusted` (devices.manage)
`{ "deviceId": "…", "trusted": true | false }` → `{ "trusted": …, "removed": <accounts that left the phone> }`. Only for a phone with
a bound key. Audit log: `device.trusted` / `device.untrusted`. Also as tools: MCP `phone_trusted_set`, the assistant's card
`propose_phone_trusted`. Revoking a device: MCP `device_revoke`, the assistant's card `propose_device_revoke`.

### Passkeys in the app
- `GET /.well-known/assetlinks.json` names `org.kvutza.rishum.phone` with `delegate_permission/common.get_login_creds` and the
  SHA-256 of the signing certificate (`src/app-signing.mjs`). Now: the upload key
  `93:6F:C2:05:93:85:80:34:B4:D4:A0:E4:24:70:4F:D9:1B:DD:95:3E:AB:A3:14:92:5F:6E:87:28:33:56:25:DB` (checked with apksigner).
  The Play App Signing certificate is added there after the first upload.
- A passkey used inside the app arrives with `clientDataJSON.origin` = `android:apk-key-hash:<base64url of that SHA-256>`; the
  server accepts it for these certificates only.

## 8. The page bridge (`RishumNative` ↔ the page)

Only when the app has `RishumNative.meshOffer`. In a browser and in an older app nothing here runs, and the site works as before.

### The app provides (page → app)
| Method | Meaning |
|---|---|
| `info()` | (exists) JSON; the phone build adds `"kind": "phone"` |
| `meshOffer(json)` | the page hands over this device's waiting marks: `{ "v": 1, "kid": "…", "deviceId": "…", "items": [ item, … ] }`. The full current set each time (it replaces the previous offer). An empty `items` means nothing waits. |
| `meshApplied(json)` | after receipts: `{ "deleted": [ids], "rejected": [ids], "invalid": n, "unknown": n }` |

The page calls `meshOffer` after a mark is recorded, after every send attempt, at start, after receipts, and when asked.

### The page provides (app → page, `window.rishumApp`)
| Method | Meaning |
|---|---|
| `meshRefresh()` | asks for a new `meshOffer` (at app start, after a key change) |
| `meshReceipts(json)` | receipts for this device's own items (a JSON array, or `{ "receipts": [...] }`). The page checks every signature with the server's `signKey` (fetched from `GET /api/mesh/keys` and kept for offline use; on an unknown kid it fetches again), deletes only what checks out, then calls `meshApplied` and `meshOffer`. |

The app itself holds the items it carries **for other devices** (encrypted, opaque) and checks their receipts natively (P1363 → DER).

## 9. Migration 052 (`db/migrations/052_mesh.sql`)
New columns, one small table (`wifi_reveals`) and one setting: `devices.kind`, `mesh_user_id`, `mesh_key`, `mesh_approved_at`, `trusted_key`, `trusted_by`,
`trusted_at`, `integrity_ok`, `integrity_at`, `integrity_key`, `integrity_verdict`; `attendance_events.via_device_id`,
`via_delay_ms`; the setting `conflict_rules_from` (the deploy time). Nothing is deleted.

## 10. Planned: declarations as items, and sharing state over the mesh (not built)

**Planned, not built.** Approved 2026-11-24 with the plan "נתונים בלי רשת" (`docs/offline-copy.md`; decisions in
`docs/decisions.md`). Nothing here is in 1.7.0, and 1.7.0 needs no change for it. Two stages:
- **ת2** (the page and the server, a normal deploy, no app version): declarations and "reminder shown" travel as items
  (10.1). Only after the web manager's bubble and his four declaration fixes are merged.
- **ב1** (app 1.9.0, versionCode 38): certificate 2, hot segments and device items the audience can read (10.2–10.6).

The exact formats are fixed in those stages; this section is what was decided.

### 10.1 Declarations and "reminder shown" as items (ת2)
- **The same envelope as a mark** (section 4): the same outer fields, encryption and copy hash, so an app 1.7.0 carries them as
  it carries marks, opaque. What kind of item it is (mark, declaration, reminder shown) is only inside the encrypted plaintext.
- **The inside is signed with the device page key**, as a mark is. A declaration carries the id of the registrar who signed it,
  and the server takes it by that signature, never by the cookie of whoever is signed in when it is sent.
- **On the server:** `relay` (section 5) and `carry` (section 5a) take them like marks: the device that signed it is a member,
  the item opens, the inside matches the outside, the signature checks out. The date is checked by the **signed** time, with
  clock skew, as for a late mark. The same signed receipts; a duplicate id gets `duplicate`.
- **"Reminder shown"** has its own UUID: the same showing is counted once, however many copies arrive.

### 10.2 Certificate 2 (`cert2`, ב1)
- The report's `mesh` answer (section 3) adds `cert2` next to `cert`. It holds what `cert` holds plus the public part of the
  device **page** key, so a peer can check an item that device signed without the internet.
- `cert` stays exactly as it is, so 1.7.0 apps keep reading it. The signed text of `cert2` carries a version of its own (`2`),
  so it can never pass as a version-1 certificate.

### 10.3 Hot segments (ב1)
- Server-signed segments of the copy (`docs/offline-copy.md`, section 2) that travel over BLE: `marks/<date>` for today and
  yesterday, `declarations`, and the `approvals` changes of the last 36 hours.
- Each is signed with the server signing key under the label
  `rishum-copy-seg|1|<kid>|<audience>|<segment>|<version>|<time>|<sha256>`, and encrypted with the "shared" audience key.
- A device takes a segment only when it is newer than the one it holds, and only after checking the signature, the `kid` and
  the sha256. A segment that fails is dropped.

### 10.4 Device items the audience can read (ב1)
- Marks, declarations and "reminder shown" that are not at the server yet travel also as a copy encrypted with the audience
  key, so another tablet can show what was recorded on this one, even when neither has the internet.
- **Two layers:** "confirmed by the server" (a server-signed segment, which wins) and "recorded on tablet X, not at the server
  yet" (signed by the device that recorded it). When a server-signed segment arrives, it replaces what devices signed.
- The device that passes an item on cannot change it without breaking the page key's signature (checked with `cert2`).

### 10.5 Who takes state (ב1)
- **Only a holder of the "shared" audience key:** a tablet approved for the registrars, and a trusted phone (Play Integrity or
  "מכשיר מהימן").
- Any other phone, and a phone nobody signed in to (section 5a), takes no state. They keep only carrying to the server, as in
  1.7.0. Without the key, a carrier sees only an id and a size.

### 10.6 The exchange (ב1)
- **When:** in every encounter, within the search windows of 1.7.0 (section 1). After the items and receipts: an inventory of
  the segments (id and version), then a pull of what is newer.
- **Size:** every message up to 48 KB, under the 64 KB limit of `Frames`. A day's marks are 15–25 KB compressed; a device item
  about 0.6 KB a mark. At an estimated 5–20 KB a second, a whole encounter takes under 10 seconds; the rate is measured in the
  1.7.0 tests.
- **Compatibility:** 1.7.0 ignores a message it does not know (`Session.kt`), so an old phone and a new tablet keep exchanging
  marks and receipts.
- **Deciding on the device:** the same conflict rules as the server (section 6), from shared code in `public/shared/`, so what a
  device shows is what the server will decide.
