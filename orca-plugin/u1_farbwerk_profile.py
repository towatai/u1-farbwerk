#!/usr/bin/env python3
# /// script
# requires-python = ">=3.8"
# dependencies = []
#
# [tool.orcaslicer.plugin]
# name = "U1 Farbwerk Profile"
# description = "U1 Farbwerk: provides the selected OrcaSlicer printer profile to the web app in the background and patches existing 3MF files. / Uebernimmt das gewaehlte Druckerprofil im Hintergrund in U1 Farbwerk und passt bestehende 3MF-Dateien an."
# author = "towatai"
# version = "1.1.3"
# ///

import base64
import io
import json
import threading
import urllib.parse
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import orca


DEFAULT_APP_URL = ""
BRIDGE_HOST = "127.0.0.1"
BRIDGE_PORT = 47311

MESSAGES = {
    "de": {
        "send_done": "Profil im Hintergrund bereitgestellt: {name}. U1 Farbwerk uebernimmt es automatisch, solange die Seite geoeffnet ist.",
        "no_profile": "Kein Druckerprofil erkannt.",
        "no_app_url": "Bitte zuerst die Adresse der selbstgehosteten U1-Farbwerk-App eintragen.",
        "open_failed": "Oeffnen fehlgeschlagen: {err}",
        "error": "Fehler: {err}",
        "patch_no_profile": "Kein Druckerprofil erkannt. Bitte in OrcaSlicer ein Druckerprofil waehlen.",
        "patch_progress": "3MF wird angepasst ...",
    },
    "en": {
        "send_done": "Profile provided in background: {name}. U1 Farbwerk picks it up automatically while the page is open.",
        "no_profile": "No printer profile detected.",
        "no_app_url": "Please enter the address of the self-hosted U1 Farbwerk app first.",
        "open_failed": "Could not open website: {err}",
        "error": "Error: {err}",
        "patch_no_profile": "No printer profile detected. Please select a printer profile in OrcaSlicer.",
        "patch_progress": "Patching 3MF ...",
    },
}


def current_language() -> str:
    try:
        app_language = getattr(orca.host, "app_language", None)
        if callable(app_language):
            code = str(app_language() or "en")
        else:
            code = str(orca.host.app_info().get("language", "en") or "en")
    except Exception:
        code = "en"
    return "de" if code.lower().startswith("de") else "en"


def message_text(lang: str, key: str, **kwargs) -> str:
    table = MESSAGES.get(lang, MESSAGES["en"])
    text = table.get(key, MESSAGES["en"].get(key, key))
    try:
        return text.format(**kwargs)
    except Exception:
        return text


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
        raise ValueError("No printer profile selected")

    with zipfile.ZipFile(io.BytesIO(raw), "r") as zin:
        entries = [(info, zin.read(info.filename)) for info in zin.infolist()]

    config_index = None
    for index, (info, _data) in enumerate(entries):
        if info.filename.replace("\\", "/").lower() == "metadata/project_settings.config":
            config_index = index
            break
    if config_index is None:
        raise ValueError("The file contains no Metadata/project_settings.config")

    info, data = entries[config_index]
    try:
        config = json.loads(data.decode("utf-8-sig"))
    except Exception as exc:
        raise ValueError("Project settings could not be read: %s" % exc)
    if not isinstance(config, dict):
        raise ValueError("Project settings have an unexpected format")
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
    app_url = app_url.strip()
    if not app_url:
        raise ValueError("No app URL configured")
    parts = urllib.parse.urlsplit(app_url)
    query = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
    query = [(key, value) for key, value in query if key != "orcaProfile"]
    query.append(("orcaProfile", profile_name))
    return urllib.parse.urlunsplit((parts.scheme or "http", parts.netloc, parts.path or "/", urllib.parse.urlencode(query), parts.fragment))


class _ProfileBridgeHandler(BaseHTTPRequestHandler):
    plugin = None

    def log_message(self, format, *args):
        pass

    def _allowed_origin(self):
        plugin = type(self).plugin
        app_url = getattr(plugin, "_app_url", "") if plugin is not None else ""
        app_url = (app_url or "").strip()
        if not app_url:
            return ""
        try:
            parts = urllib.parse.urlsplit(app_url)
            scheme = (parts.scheme or "http").lower()
            netloc = parts.netloc.lower()
            if scheme == "http" and netloc.endswith(":80"):
                netloc = netloc[:-3]
            elif scheme == "https" and netloc.endswith(":443"):
                netloc = netloc[:-4]
            if netloc:
                return "%s://%s" % (scheme, netloc)
        except Exception:
            pass
        return ""

    def _request_origin(self):
        return (self.headers.get("Origin") or "").strip()

    def _origin_allowed(self):
        origin = self._request_origin()
        if not origin:
            return True
        allowed = self._allowed_origin()
        return bool(allowed) and origin.lower() == allowed.lower()

    def _send_cors_headers(self):
        origin = self._request_origin()
        allowed = self._allowed_origin()
        if origin and allowed and origin.lower() == allowed.lower():
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        elif not origin:
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Cache-Control", "no-store")

    def _send_denied(self):
        self.send_response(403)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_OPTIONS(self):
        if not self._origin_allowed():
            self._send_denied()
            return
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        if not self._origin_allowed():
            self._send_denied()
            return
        path = urllib.parse.urlsplit(self.path).path
        if path != "/profile":
            self.send_response(404)
            self._send_cors_headers()
            self.end_headers()
            return
        plugin = type(self).plugin
        name = getattr(plugin, "_profile_name", "") if plugin is not None else ""
        payload = json.dumps({"name": name}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(payload)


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
  .url-hint { font-size: 12px; color: var(--orca-muted, #666); margin: 4px 0 0; }
  input[type=text] { width: 100%; box-sizing: border-box; padding: 6px 8px; border: 1px solid var(--orca-border, #cfcac0); border-radius: 6px; background: var(--orca-bg, #fff); color: var(--orca-fg, #222); }
  input[type=file] { font-size: 12px; max-width: 100%; }
  button { padding: 6px 12px; border-radius: 6px; border: 1px solid var(--orca-accent, #b35b2a); background: var(--orca-accent, #b35b2a); color: var(--orca-accent-fg, #fff); cursor: pointer; font-weight: 600; margin-top: 10px; margin-right: 6px; }
  button.secondary { background: transparent; color: var(--orca-fg, #222); border-color: var(--orca-border, #cfcac0); }
  button:disabled { opacity: 0.5; cursor: default; }
  .status { font-size: 12px; margin-top: 8px; color: var(--orca-muted, #666); min-height: 16px; }
  a.download { display: inline-block; margin-top: 10px; font-weight: 650; color: var(--orca-accent, #b35b2a); }
</style>
</head>
<body>
  <h2>U1 Farbwerk</h2>

  <div class="box">
    <label data-i18n="currentProfile">Aktuelles Druckerprofil in OrcaSlicer</label>
    <div id="profile" class="profile" data-i18n="reading">wird gelesen ...</div>
    <button id="sendBtn" type="button" data-i18n="sendBtn">Profil im Hintergrund senden</button>
    <div id="sendStatus" class="status"></div>
    <p data-i18n="info">Solange U1 Farbwerk im Browser geoeffnet ist und die Adresse hier mit der App uebereinstimmt, uebernimmt die App das Profil automatisch im Hintergrund. Die Website wird dabei nicht geoeffnet.</p>
    <label for="appUrl" data-i18n="appUrl">Adresse der selbstgehosteten U1-Farbwerk-App</label>
    <input id="appUrl" type="text" spellcheck="false" placeholder="z. B. http://192.168.1.50/" data-i18n-placeholder="appUrlPlaceholder">
    <p class="url-hint" data-i18n="appUrlHint">Bitte die Adresse der selbstgehosteten U1-Farbwerk-App eintragen.</p>
    <button id="openBtn" class="secondary" type="button" data-i18n="openBtn">Website oeffnen</button>
  </div>

  <div class="box">
    <h3 data-i18n="patchTitle">Bestehende 3MF anpassen</h3>
    <p data-i18n="patchInfo">Schreibt das aktuell gewaehlte Druckerprofil in eine bereits exportierte 3MF. Die Datei wird heruntergeladen und muss danach in OrcaSlicer neu geoeffnet werden.</p>
    <input id="fileInput" type="file" accept=".3mf,model/3mf">
    <div id="patchStatus" class="status"></div>
    <a id="downloadLink" class="download" style="display:none" download></a>
  </div>

<script>
const I18N = {
  de: {
    currentProfile: 'Aktuelles Druckerprofil in OrcaSlicer',
    reading: 'wird gelesen ...',
    noProfile: 'Kein Druckerprofil erkannt',
    sendBtn: 'Profil im Hintergrund senden',
    info: 'Solange U1 Farbwerk im Browser geoeffnet ist und die Adresse hier mit der App uebereinstimmt, uebernimmt die App das Profil automatisch im Hintergrund. Die Website wird dabei nicht geoeffnet.',
    appUrl: 'Adresse der selbstgehosteten U1-Farbwerk-App',
    appUrlPlaceholder: 'z. B. http://192.168.1.50/',
    appUrlHint: 'Bitte die Adresse der selbstgehosteten U1-Farbwerk-App eintragen (gleiche Adresse wie im Browser).',
    openBtn: 'Website oeffnen',
    patchTitle: 'Bestehende 3MF anpassen',
    patchInfo: 'Schreibt das aktuell gewaehlte Druckerprofil in eine bereits exportierte 3MF. Die Datei wird heruntergeladen und muss danach in OrcaSlicer neu geoeffnet werden.',
    bridgeActive: 'Hintergrund-Uebergabe aktiv auf 127.0.0.1:{port}.',
    bridgeError: 'Hintergrund-Uebergabe nicht aktiv: {err}',
    patchReading: 'Datei wird gelesen ...',
    patchTransfer: 'Datei wird an das Plugin uebergeben ...',
    patchReadError: 'Fehler beim Lesen der Datei: {err}',
    patchDone: 'Fertig. Datei heruntergeladen. Bitte in OrcaSlicer neu oeffnen.',
    downloadLink: 'Angepasste 3MF herunterladen ({name})',
    defaultDownload: 'Angepasste 3MF herunterladen'
  },
  en: {
    currentProfile: 'Current printer profile in OrcaSlicer',
    reading: 'reading ...',
    noProfile: 'No printer profile detected',
    sendBtn: 'Send profile in background',
    info: 'While U1 Farbwerk is open in the browser and the address here matches the app, the app picks up the profile automatically in the background. The website is not opened.',
    appUrl: 'Address of the self-hosted U1 Farbwerk app',
    appUrlPlaceholder: 'e.g. http://192.168.1.50/',
    appUrlHint: 'Please enter the address of the self-hosted U1 Farbwerk app (same address as in the browser).',
    openBtn: 'Open website',
    patchTitle: 'Patch existing 3MF',
    patchInfo: 'Writes the currently selected printer profile into an existing 3MF. The file is downloaded and must then be reopened in OrcaSlicer.',
    bridgeActive: 'Background bridge active on 127.0.0.1:{port}.',
    bridgeError: 'Background bridge not active: {err}',
    patchReading: 'Reading file ...',
    patchTransfer: 'Transferring file to the plugin ...',
    patchReadError: 'Could not read file: {err}',
    patchDone: 'Done. File downloaded. Please reopen it in OrcaSlicer.',
    downloadLink: 'Download patched 3MF ({name})',
    defaultDownload: 'Download patched 3MF'
  }
};
let currentLang = 'en';
let currentProfile = '';
let patchState = null;

function t(key, params) {
  let text = (I18N[currentLang] && I18N[currentLang][key]) || I18N.en[key] || key;
  if (params) {
    for (const name of Object.keys(params)) text = text.replaceAll('{' + name + '}', String(params[name]));
  }
  return text;
}

function applyLanguage(lang) {
  currentLang = lang === 'de' ? 'de' : 'en';
  document.documentElement.lang = currentLang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key === 'reading' || key === 'noProfile') return;
    el.textContent = t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.getAttribute('data-i18n-placeholder'));
  });
  if (!currentProfile) profileEl.textContent = t('reading');
  updateButtons();
}

const profileEl = document.getElementById('profile');
const appUrlEl = document.getElementById('appUrl');
const sendBtn = document.getElementById('sendBtn');
const openBtn = document.getElementById('openBtn');
const sendStatus = document.getElementById('sendStatus');
const fileInput = document.getElementById('fileInput');
const patchStatus = document.getElementById('patchStatus');
const downloadLink = document.getElementById('downloadLink');

function updateButtons() {
  const ready = appUrlEl.value.trim().length > 0;
  sendBtn.disabled = !ready;
  openBtn.disabled = !ready;
  sendBtn.title = ready ? '' : t('appUrlHint');
  openBtn.title = ready ? '' : t('appUrlHint');
}

function sendSettings() {
  updateButtons();
  orca.postMessage({ type: 'settings', appUrl: appUrlEl.value });
}

function sendProfile() {
  sendSettings();
  orca.postMessage({ type: 'send', name: currentProfile });
}

function openWebsite() {
  sendSettings();
  orca.postMessage({ type: 'open', appUrl: appUrlEl.value });
}

sendBtn.addEventListener('click', sendProfile);
openBtn.addEventListener('click', openWebsite);
appUrlEl.addEventListener('input', updateButtons);
appUrlEl.addEventListener('change', sendSettings);

orca.onMessage((data) => {
  if (!data) return;
  if (data.type === 'state') {
    applyLanguage(data.lang || 'en');
    currentProfile = data.name || '';
    profileEl.textContent = currentProfile || t('noProfile');
    appUrlEl.value = data.appUrl || '';
    updateButtons();
    if (data.bridgeError) sendStatus.textContent = t('bridgeError', { err: data.bridgeError });
    else if (data.bridgePort) sendStatus.textContent = t('bridgeActive', { port: data.bridgePort });
  } else if (data.type === 'profile') {
    currentProfile = data.name || '';
    profileEl.textContent = currentProfile || t('noProfile');
  } else if (data.type === 'send-status') {
    sendStatus.textContent = data.message || '';
  } else if (data.type === 'patch-status') {
    patchStatus.textContent = data.message || '';
  } else if (data.type === 'patch-result-chunk') {
    if (!patchState || patchState.id !== data.id) return;
    patchState.chunks[data.index] = data.data;
    patchState.received++;
    if (patchState.received === data.total) {
      let combined = '';
      for (let i = 0; i < data.total; i++) combined += atob(patchState.chunks[i] || '');
      const bytes = new Uint8Array(combined.length);
      for (let i = 0; i < combined.length; i++) bytes[i] = combined.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'model/3mf' });
      const url = URL.createObjectURL(blob);
      downloadLink.href = url;
      downloadLink.download = data.name || 'patched.3mf';
      downloadLink.style.display = 'inline-block';
      downloadLink.textContent = t('downloadLink', { name: data.name || 'patched.3mf' });
      downloadLink.click();
      patchStatus.textContent = t('patchDone');
      updateButtons();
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
  patchState = { id: Date.now().toString(36) + Math.random().toString(36).slice(2), chunks: {}, received: 0 };
  patchStatus.textContent = t('patchReading');
  sendStatus.textContent = '';
  sendBtn.disabled = true;
  downloadLink.style.display = 'none';
  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    const chunkSize = 384 * 1024;
    const total = Math.ceil(buffer.length / chunkSize) || 1;
    patchStatus.textContent = t('patchTransfer');
    for (let i = 0; i < total; i++) {
      const chunk = buffer.subarray(i * chunkSize, Math.min(buffer.length, (i + 1) * chunkSize));
      orca.postMessage({ type: 'patch-chunk', id: patchState.id, index: i, total, name: file.name, profile: currentProfile, data: bytesToBase64(chunk) });
    }
  } catch (err) {
    patchStatus.textContent = t('patchReadError', { err: err });
    updateButtons();
  }
});

applyLanguage((navigator.language || 'en').toLowerCase().startsWith('de') ? 'de' : 'en');
updateButtons();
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
        self._app_url = str(saved.get("appUrl") or "").strip()
        self._uploads = getattr(self, "_uploads", {})
        self._profile_name = getattr(self, "_profile_name", "")
        self._lang = current_language()

    def on_load(self):
        self._app_url = DEFAULT_APP_URL
        self._uploads = {}
        self._profile_name = ""
        self._lang = "en"
        self._server = None
        self._bridge_error = ""
        self._load_settings()
        self._refresh_profile()
        self._start_bridge()

    def on_unload(self):
        server = getattr(self, "_server", None)
        self._server = None
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:
                pass

    def get_ui(self):
        return PAGE_HTML

    def _start_bridge(self):
        if getattr(self, "_server", None) is not None:
            return
        try:
            _ProfileBridgeHandler.plugin = self
            server = ThreadingHTTPServer((BRIDGE_HOST, BRIDGE_PORT), _ProfileBridgeHandler)
            server.daemon_threads = True
            thread = threading.Thread(target=server.serve_forever, name="u1-farbwerk-profile-bridge", daemon=True)
            thread.start()
            self._server = server
            self._bridge_error = ""
        except Exception as exc:
            self._server = None
            self._bridge_error = str(exc)

    def _refresh_profile(self):
        name = current_printer_profile_name()
        if name:
            self._profile_name = name
        return self._profile_name or ""

    def _save_settings(self, app_url: str):
        self._app_url = app_url.strip()
        try:
            self.save_config(json.dumps({"appUrl": self._app_url}))
        except Exception:
            pass

    def _t(self, key: str, **kwargs) -> str:
        return message_text(getattr(self, "_lang", current_language()), key, **kwargs)

    def _send_profile(self, name: str = ""):
        self._lang = current_language()
        if not getattr(self, "_app_url", "").strip():
            self.post_message({"type": "send-status", "message": self._t("no_app_url")})
            return
        profile = (name or self._refresh_profile() or self._profile_name or "").strip()
        if not profile:
            self.post_message({"type": "send-status", "message": self._t("no_profile")})
            return
        self._profile_name = profile
        self.post_message({"type": "send-status", "message": self._t("send_done", name=profile)})

    def on_message(self, data):
        try:
            if not isinstance(data, dict):
                return
            self._lang = current_language()
            kind = data.get("type")
            if kind == "ready":
                self._load_settings()
                self._refresh_profile()
                self._start_bridge()
                self.post_message({
                    "type": "state",
                    "name": self._profile_name,
                    "appUrl": self._app_url,
                    "lang": self._lang,
                    "bridgePort": BRIDGE_PORT if getattr(self, "_server", None) is not None else 0,
                    "bridgeError": getattr(self, "_bridge_error", ""),
                })
            elif kind == "settings":
                self._save_settings(str(data.get("appUrl") or ""))
            elif kind == "send":
                self._send_profile(str(data.get("name") or ""))
            elif kind == "open":
                app_url = str(data.get("appUrl") or self._app_url or "").strip()
                if not app_url:
                    self.post_message({"type": "send-status", "message": self._t("no_app_url")})
                    return
                self._save_settings(app_url)
                try:
                    webbrowser.open(app_url)
                except Exception as exc:
                    self.post_message({"type": "send-status", "message": self._t("open_failed", err=exc)})
            elif kind == "patch-chunk":
                self._receive_patch_chunk(data)
        except Exception as exc:
            self.post_message({"type": "patch-status", "message": self._t("error", err=exc)})

    def on_lifecycle_event(self, event, ctx):
        try:
            kinds = orca.LifecycleEvent
            relevant = (kinds.PresetSelected, kinds.ProjectOpened, kinds.NewProject, kinds.ProjectClosed)
            if event not in relevant:
                return
            if event == kinds.PresetSelected and getattr(ctx, "msg", "") != "printer":
                return
            self._lang = current_language()
            name = self._refresh_profile()
            self.post_message({"type": "profile", "name": name})
            if event == kinds.PresetSelected and name:
                if getattr(self, "_app_url", "").strip():
                    self.post_message({"type": "send-status", "message": self._t("send_done", name=name)})
                else:
                    self.post_message({"type": "send-status", "message": self._t("no_app_url")})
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
        self._lang = current_language()
        raw = base64.b64decode("".join(upload["chunks"][i] for i in range(total)))
        profile = upload["profile"] or self._refresh_profile() or self._profile_name
        if not profile:
            self.post_message({"type": "patch-status", "message": self._t("patch_no_profile")})
            return
        patched = patch_3mf_bytes(raw, profile)
        stem = upload["name"]
        if stem.lower().endswith(".3mf"):
            stem = stem[:-4]
        out_name = stem + "_profil.3mf"
        encoded = base64.b64encode(patched).decode("ascii")
        chunk_chars = 512 * 1024
        total_chunks = max(1, (len(encoded) + chunk_chars - 1) // chunk_chars)
        self.post_message({"type": "patch-status", "message": self._t("patch_progress")})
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
