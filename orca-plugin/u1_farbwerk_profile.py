#!/usr/bin/env python3
# /// script
# requires-python = ">=3.8"
# dependencies = []
#
# [tool.orcaslicer.plugin]
# name = "U1 Farbwerk Profile"
# description = "Uebernimmt das aktuell in OrcaSlicer gewaehlte Druckerprofil in U1 Farbwerk und kann bestehende 3MF-Dateien auf dieses Profil umschreiben."
# author = "towatai"
# version = "1.0.0"
# ///

import base64
import io
import json
import urllib.parse
import webbrowser
import zipfile

import orca


DEFAULT_APP_URL = "http://localhost:5173/"


def current_printer_profile_name() -> str:
    try:
        preset = orca.host.preset_bundle().current_printer_preset()
        name = getattr(preset, "name", "") or ""
        return str(name)
    except Exception:
        return ""


def patch_3mf_bytes(raw: bytes, profile_name: str) -> bytes:
    """Return a copy of the 3MF with printer_settings_id set to profile_name."""
    profile_name = profile_name.strip()
    if not profile_name:
        raise ValueError("Kein Druckerprofil ausgewaehlt")

    with zipfile.ZipFile(io.BytesIO(raw), "r") as zin:
        entries = [(info, zin.read(info.filename)) for info in zin.infolist()]

    config_index = None
    for index, (info, _data) in enumerate(entries):
        if info.filename.replace("\\", "/").lower() == "metadata/project_settings.config":
            config_index = index
            break
    if config_index is None:
        raise ValueError("Die Datei enthaelt keine Metadata/project_settings.config")

    info, data = entries[config_index]
    try:
        config = json.loads(data.decode("utf-8-sig"))
    except Exception as exc:
        raise ValueError("Projekteinstellungen konnten nicht gelesen werden: %s" % exc)
    if not isinstance(config, dict):
        raise ValueError("Die Projekteinstellungen haben ein unerwartetes Format")
    config["printer_settings_id"] = profile_name
    entries[config_index] = (info, json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8"))

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for entry_info, entry_data in entries:
            new_info = zipfile.ZipInfo(entry_info.filename, date_time=entry_info.date_time)
            new_info.compress_type = entry_info.compress_type
            new_info.external_attr = entry_info.external_attr
            new_info.internal_attr = entry_info.internal_attr
            zout.writestr(new_info, entry_data)
    return out.getvalue()


def app_url_with_profile(app_url: str, profile_name: str) -> str:
    parts = urllib.parse.urlsplit(app_url.strip() or DEFAULT_APP_URL)
    query = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
    query = [(key, value) for key, value in query if key != "orcaProfile"]
    query.append(("orcaProfile", profile_name))
    return urllib.parse.urlunsplit((parts.scheme or "http", parts.netloc, parts.path or "/", urllib.parse.urlencode(query), parts.fragment))


PAGE_HTML = r"""<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 16px; color: var(--orca-fg, #222); background: var(--orca-bg, #f6f4ee); }
  h2 { font-size: 17px; margin: 0 0 12px; }
  h3 { font-size: 14px; margin: 20px 0 8px; }
  p { font-size: 13px; line-height: 1.45; margin: 6px 0; color: var(--orca-muted, #666); }
  .box { border: 1px solid var(--orca-border, #d8d4ca); border-radius: 8px; padding: 12px; background: rgba(255,255,255,0.45); margin-bottom: 12px; }
  .profile { font-weight: 650; font-size: 14px; word-break: break-word; }
  label { display: block; font-size: 12px; color: var(--orca-muted, #666); margin: 10px 0 4px; }
  input[type=text] { width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--orca-border, #cfcac0); border-radius: 6px; background: var(--orca-bg, #fff); color: var(--orca-fg, #222); }
  input[type=file] { font-size: 12px; max-width: 100%; }
  button { padding: 6px 12px; border-radius: 6px; border: 1px solid var(--orca-accent, #b35b2a); background: var(--orca-accent, #b35b2a); color: var(--orca-accent-fg, #fff); cursor: pointer; font-weight: 600; margin-top: 10px; }
  button:disabled { opacity: 0.5; cursor: default; }
  .row { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 13px; }
  .status { font-size: 12px; margin-top: 8px; color: var(--orca-muted, #666); min-height: 16px; }
  a.download { display: inline-block; margin-top: 10px; font-weight: 650; color: var(--orca-accent, #b35b2a); }
</style>
</head>
<body>
  <h2>U1 Farbwerk</h2>

  <div class="box">
    <label>Aktuelles Druckerprofil in OrcaSlicer</label>
    <div id="profile" class="profile">wird gelesen ...</div>
    <label for="appUrl">Adresse von U1 Farbwerk</label>
    <input id="appUrl" type="text" spellcheck="false" value="http://localhost:5173/">
    <div class="row">
      <input id="autoSend" type="checkbox" checked>
      <span>Bei Profilwechsel automatisch an U1 Farbwerk senden</span>
    </div>
    <button id="sendBtn" type="button">Profil an U1 Farbwerk senden</button>
    <div id="sendStatus" class="status"></div>
  </div>

  <div class="box">
    <h3>Bestehende 3MF anpassen</h3>
    <p>Schreibt das aktuell gewaehlte Druckerprofil in eine bereits exportierte 3MF. Die Datei wird heruntergeladen und muss danach in OrcaSlicer neu geoeffnet werden.</p>
    <input id="fileInput" type="file" accept=".3mf,model/3mf">
    <div id="patchStatus" class="status"></div>
    <a id="downloadLink" class="download" style="display:none" download>Angepasste 3MF herunterladen</a>
  </div>

<script>
const profileEl = document.getElementById('profile');
const appUrlEl = document.getElementById('appUrl');
const autoEl = document.getElementById('autoSend');
const sendBtn = document.getElementById('sendBtn');
const sendStatus = document.getElementById('sendStatus');
const fileInput = document.getElementById('fileInput');
const patchStatus = document.getElementById('patchStatus');
const downloadLink = document.getElementById('downloadLink');
let currentProfile = '';
let patchState = null;

function sendSettings() {
  orca.postMessage({ type: 'settings', appUrl: appUrlEl.value, autoSend: autoEl.checked });
}

function sendProfile() {
  sendSettings();
  orca.postMessage({ type: 'send', appUrl: appUrlEl.value, name: currentProfile });
}

sendBtn.addEventListener('click', sendProfile);
appUrlEl.addEventListener('change', sendSettings);
autoEl.addEventListener('change', sendSettings);

orca.onMessage((data) => {
  if (!data) return;
  if (data.type === 'state') {
    currentProfile = data.name || '';
    profileEl.textContent = currentProfile || 'Kein Druckerprofil erkannt';
    if (data.appUrl) appUrlEl.value = data.appUrl;
    autoEl.checked = data.autoSend !== false;
  } else if (data.type === 'profile') {
    currentProfile = data.name || '';
    profileEl.textContent = currentProfile || 'Kein Druckerprofil erkannt';
  } else if (data.type === 'send-status') {
    sendStatus.textContent = data.message || '';
  } else if (data.type === 'patch-status') {
    patchStatus.textContent = data.message || '';
  } else if (data.type === 'patch-result-chunk') {
    if (!patchState || patchState.id !== data.id) return;
    patchState.chunks[data.index] = data.data;
    patchState.received++;
    if (patchState.received === data.total) {
      let binary = '';
      for (let i = 0; i < data.total; i++) {
        const part = atob(patchState.chunks[i] || '');
        patchState.parts.push(part);
      }
      const combined = patchState.parts.join('');
      const bytes = new Uint8Array(combined.length);
      for (let i = 0; i < combined.length; i++) bytes[i] = combined.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'model/3mf' });
      const url = URL.createObjectURL(blob);
      downloadLink.href = url;
      downloadLink.download = data.name || 'patched.3mf';
      downloadLink.style.display = 'inline-block';
      downloadLink.textContent = 'Angepasste 3MF herunterladen (' + (data.name || 'patched.3mf') + ')';
      downloadLink.click();
      patchStatus.textContent = 'Fertig. Datei heruntergeladen. Bitte in OrcaSlicer neu oeffnen.';
    }
  }
});

function bytesToBase64(u8) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < u8.length; i += step) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + step)));
  }
  return btoa(binary);
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;
  sendSettings();
  patchState = { id: Date.now().toString(36) + Math.random().toString(36).slice(2), chunks: {}, parts: [], received: 0 };
  patchStatus.textContent = 'Datei wird gelesen ...';
  sendStatus.textContent = '';
  sendBtn.disabled = true;
  downloadLink.style.display = 'none';
  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    const chunkSize = 384 * 1024;
    const total = Math.ceil(buffer.length / chunkSize) || 1;
    patchStatus.textContent = 'Datei wird an das Plugin uebergeben ...';
    for (let i = 0; i < total; i++) {
      const chunk = buffer.subarray(i * chunkSize, Math.min(buffer.length, (i + 1) * chunkSize));
      orca.postMessage({ type: 'patch-chunk', id: patchState.id, index: i, total, name: file.name, profile: currentProfile, data: bytesToBase64(chunk) });
    }
  } catch (err) {
    patchStatus.textContent = 'Fehler beim Lesen der Datei: ' + err;
    sendBtn.disabled = false;
  }
});

sendSettings();
orca.postMessage({ type: 'ready' });
</script>
</body>
</html>
"""


class U1FarbwerkProfilePage(orca.pages.PagesPluginCapabilityBase):
    def get_name(self):
        return "U1 Farbwerk"

    def _load_settings(self):
        try:
            saved = json.loads(self.get_config() or "{}")
            if not isinstance(saved, dict):
                saved = {}
        except Exception:
            saved = {}
        self._app_url = str(saved.get("appUrl") or DEFAULT_APP_URL)
        self._auto_send = bool(saved.get("autoSend", True))
        self._last_sent = getattr(self, "_last_sent", None)
        self._uploads = getattr(self, "_uploads", {})

    def on_load(self):
        self._app_url = DEFAULT_APP_URL
        self._auto_send = True
        self._last_sent = None
        self._uploads = {}
        self._load_settings()

    def get_ui(self):
        return PAGE_HTML

    def _save_settings(self, app_url: str, auto_send: bool):
        self._app_url = app_url.strip() or DEFAULT_APP_URL
        self._auto_send = bool(auto_send)
        try:
            self.save_config(json.dumps({"appUrl": self._app_url, "autoSend": self._auto_send}))
        except Exception:
            pass

    def _send_profile(self, name: str, app_url: str = "", silent: bool = False):
        target = (app_url or self._app_url or DEFAULT_APP_URL).strip()
        if not name:
            if not silent:
                self.post_message({"type": "send-status", "message": "Kein Druckerprofil erkannt."})
            return
        marker = (target, name)
        if silent and self._last_sent == marker:
            return
        self._last_sent = marker
        try:
            url = app_url_with_profile(target, name)
            webbrowser.open(url)
            self.post_message({"type": "send-status", "message": "Profil an U1 Farbwerk gesendet: " + name})
        except Exception as exc:
            self.post_message({"type": "send-status", "message": "Senden fehlgeschlagen: %s" % exc})

    def on_message(self, data):
        try:
            if not isinstance(data, dict):
                return
            kind = data.get("type")
            if kind == "ready":
                self._load_settings()
                self.post_message({
                    "type": "state",
                    "name": current_printer_profile_name(),
                    "appUrl": self._app_url,
                    "autoSend": self._auto_send,
                })
            elif kind == "settings":
                self._save_settings(str(data.get("appUrl") or DEFAULT_APP_URL), bool(data.get("autoSend", True)))
            elif kind == "send":
                app_url = str(data.get("appUrl") or self._app_url or DEFAULT_APP_URL)
                profile = str(data.get("name") or current_printer_profile_name())
                self._send_profile(profile, app_url)
            elif kind == "patch-chunk":
                self._receive_patch_chunk(data)
        except Exception as exc:
            self.post_message({"type": "patch-status", "message": "Fehler: %s" % exc})

    def on_lifecycle_event(self, event, ctx):
        try:
            if event == orca.LifecycleEvent.PresetSelected and getattr(ctx, "msg", "") == "printer":
                name = current_printer_profile_name()
                self.post_message({"type": "profile", "name": name})
                if getattr(self, "_auto_send", True) and name:
                    self._send_profile(name, getattr(self, "_app_url", DEFAULT_APP_URL), silent=True)
        except Exception:
            pass

    def _receive_patch_chunk(self, data):
        upload_id = str(data.get("id") or "")
        total = int(data.get("total") or 0)
        index = int(data.get("index") or 0)
        if not upload_id or total <= 0:
            return
        upload = self._uploads.setdefault(upload_id, {"chunks": {}, "total": total, "name": str(data.get("name") or "patched.3mf"), "profile": str(data.get("profile") or "")})
        upload["chunks"][index] = str(data.get("data") or "")
        if len(upload["chunks"]) < total:
            return
        self._uploads.pop(upload_id, None)
        raw = base64.b64decode("".join(upload["chunks"][i] for i in range(total)))
        profile = upload["profile"] or current_printer_profile_name()
        if not profile:
            self.post_message({"type": "patch-status", "message": "Kein Druckerprofil erkannt. Bitte in OrcaSlicer ein Druckerprofil waehlen."})
            return
        patched = patch_3mf_bytes(raw, profile)
        stem = upload["name"]
        if stem.lower().endswith(".3mf"):
            stem = stem[:-4]
        out_name = stem + "_profil.3mf"
        encoded = base64.b64encode(patched).decode("ascii")
        chunk_chars = 512 * 1024
        total_chunks = max(1, (len(encoded) + chunk_chars - 1) // chunk_chars)
        self.post_message({"type": "patch-status", "message": "3MF wird angepasst ..."})
        for i in range(total_chunks):
            self.post_message({
                "type": "patch-result-chunk",
                "id": upload_id,
                "index": i,
                "total": total_chunks,
                "name": out_name,
                "data": encoded[i * chunk_chars:(i + 1) * chunk_chars],
            })


@orca.plugin
class U1FarbwerkProfilePlugin(orca.base):
    def register_capabilities(self):
        orca.register_capability(U1FarbwerkProfilePage)
