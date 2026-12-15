/** Rhino plugin, browser side: pairing, devices and the live session (`docs/reference/plugin-protocol.md`). */

/** `POST /api/plugin/pairing-codes`: single-use code the plugin's `SoundIsBlueConnect` asks for. */
export interface PluginPairingCode {
  code: string;
  expires_in_s: number;
}

/** A paired Rhino; revoking it makes its next call fail with 401. */
export interface PluginDevice {
  device_id: string;
  device_name: string;
  created_at: string;
  last_used_at: string | null;
}

/** `GET /api/projects/{id}/live-session` and the `plugin.session` event. */
export interface LiveSessionInfo {
  active: boolean;
  device_name?: string | null;
  doc_name?: string | null;
  started_at?: string | null;
}
