-- Round 22, the phone version and the Bluetooth mesh (docs/plans/phone-and-mesh.md, docs/mesh-protocol.md).
-- No data is deleted or rewritten here: only new columns and one setting.

-- A device is a tablet or a browser as before (kind NULL), or a phone running the Play version of the app (kind 'phone').
-- A phone becomes a member of the mesh when its app's local key is bound while a user is signed in on it: the approval is
-- for that key (mesh_key = native_key->>'x'), and it belongs to that user (an inactive or deleted user's phone is not a member).
ALTER TABLE devices ADD COLUMN kind text CHECK (kind IN ('tablet', 'phone'));
ALTER TABLE devices ADD COLUMN mesh_user_id text;
ALTER TABLE devices ADD COLUMN mesh_key text;
ALTER TABLE devices ADD COLUMN mesh_approved_at timestamptz;

-- A phone gets the list of personal codes (POST /api/tablet/provision) only when it is a member, and either Play Integrity
-- vouched for it lately (for its current key) or a devices manager marked it trusted (for its current key). Turning the mark
-- off takes the list away in the phone's next report.
ALTER TABLE devices ADD COLUMN trusted_key text;
ALTER TABLE devices ADD COLUMN trusted_by text;
ALTER TABLE devices ADD COLUMN trusted_at timestamptz;
ALTER TABLE devices ADD COLUMN integrity_ok boolean;
ALTER TABLE devices ADD COLUMN integrity_at timestamptz;
ALTER TABLE devices ADD COLUMN integrity_key text;
ALTER TABLE devices ADD COLUMN integrity_verdict jsonb;

-- App 1.6.1: the tablets' log of Wi-Fi passwords shown under "פרטים" (who, which network, when), never a password. Each entry
-- once by the id the tablet gave it; the audit log gets a line too (device.wifi_reveal). Its own small table, so nothing scans
-- or indexes the audit log for it.
CREATE TABLE wifi_reveals (
  id          uuid PRIMARY KEY,
  device_id   text NOT NULL,
  user_id     text,
  login_id    text,
  name        text,
  ssid        text NOT NULL,
  revealed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wifi_reveals_recent ON wifi_reveals (revealed_at DESC);

-- A mark that reached the server through the mesh: the device that delivered it (not the one that signed it), and how long
-- after the signed time it arrived. Shown in the marks log and on the student's card. attendance_events stays append-only.
ALTER TABLE attendance_events ADD COLUMN via_device_id text;
ALTER TABLE attendance_events ADD COLUMN via_delay_ms bigint;
CREATE INDEX att_events_via_idx ON attendance_events (via_device_id, received_at) WHERE via_device_id IS NOT NULL;

-- The conflict rules (staff over registrar, present over late over absent) hold only for marks signed from this moment on.
-- A mark signed before it keeps the old rule (the latest time wins).
INSERT INTO settings (key, value) VALUES ('conflict_rules_from', to_jsonb(now())) ON CONFLICT (key) DO NOTHING;
