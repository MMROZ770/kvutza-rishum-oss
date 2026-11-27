-- Round 21: Wi-Fi networks shared between the managed tablets (src/shared-wifi.mjs). Only networks typed into the app's own
-- picker, and only after a tablet joined them and reached the internet. The password is encrypted with the internal key.
CREATE TABLE shared_wifi (
  ssid            text PRIMARY KEY,
  security        text NOT NULL CHECK (security IN ('open', 'owe', 'wep', 'psk', 'sae')),
  password_enc    text,
  hidden          boolean NOT NULL DEFAULT false,
  added_by_device text,
  added_at        timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_ok_at      timestamptz,
  last_ok_device  text
);
