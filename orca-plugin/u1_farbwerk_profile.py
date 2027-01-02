#!/usr/bin/env python3
# /// script
# requires-python = ">=3.8"
# dependencies = []
#
# [tool.orcaslicer.plugin]
# name = "U1 Farbwerk Profile"
# description = "U1 Farbwerk: provides the selected OrcaSlicer printer profile to the web app in the background, patches existing 3MF files and opens patched 3MF files in OrcaSlicer via the local bridge. / Uebernimmt das gewaehlte Druckerprofil im Hintergrund in U1 Farbwerk, passt bestehende 3MF-Dateien an und oeffnet angepasste 3MF-Dateien ueber die lokale Bridge in OrcaSlicer."
# author = "towatai"
# version = "1.2.0"
# ///

import base64
import io
import ipaddress
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import orca


DEFAULT_APP_URL = ""
BRIDGE_HOST = "127.0.0.1"
BRIDGE_PORT = 47311

MAX_APP_URL_LENGTH = 2048
MAX_UPLOAD_BYTES = 128 * 1024 * 1024
MAX_CHUNKS = 512
MAX_CHUNK_CHARS = 1024 * 1024
UPLOAD_TTL_SECONDS = 10 * 60.0
MAX_PENDING_UPLOADS = 4
MAX_PROFILE_LENGTH = 200
MAX_UPLOAD_NAME_LENGTH = 255
MAX_RESULT_CHUNK_CHARS = 512 * 1024
MAX_PATCH_OUTPUT_BYTES = 160 * 1024 * 1024
MAX_STEM_LENGTH = 80
MAX_TEMP_FILES = 20
MAX_TEMP_TOTAL_BYTES = 256 * 1024 * 1024
MAX_TEMP_AGE_SECONDS = 24 * 60 * 60

MAX_ZIP_ENTRIES = 512
MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024
MAX_ZIP_TOTAL_BYTES = 128 * 1024 * 1024
MAX_COMPRESSION_RATIO = 500.0
MAX_ZIP_NAME_LENGTH = 512

OPEN_RATE_LIMIT = 10
OPEN_RATE_WINDOW = 60.0
MAX_OPEN_HEADER_CHARS = 1024
MAX_OPEN_FILENAME_CHARS = 255

_UPLOAD_ID_RE = re.compile(r"^[A-Za-z0-9]{1,64}$")
_BASE64_RE = re.compile(r"^[A-Za-z0-9+/]*={0,2}$")
_HOSTNAME_RE = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$"
)
_OUTPUT_FILE_RE = re.compile(r"^[A-Za-z0-9._-]{1,80}_\d{8}-\d{6}_[0-9a-f]{8}_profil\.3mf$")

MESSAGES = {
    "de": {
        "send_done": "Profil im Hintergrund bereitgestellt: {name}. U1 Farbwerk uebernimmt es automatisch, solange die Seite geoeffnet ist.",
        "no_profile": "Kein Druckerprofil erkannt.",
        "no_app_url": "Bitte zuerst die Adresse der selbstgehosteten U1-Farbwerk-App eintragen.",
        "invalid_app_url": "Ungueltige App-Adresse. Nur http:// oder https:// mit Hostname (ohne Zugangsdaten) verwenden.",
        "open_failed": "Oeffnen fehlgeschlagen: {err}",
        "error": "Fehler: {err}",
        "patch_no_profile": "Kein Druckerprofil erkannt. Bitte in OrcaSlicer ein Druckerprofil waehlen.",
        "patch_progress": "3MF wird angepasst ...",
        "err_invalid_3mf": "Die Datei ist keine gueltige 3MF-Datei.",
        "err_3mf_too_large": "Die 3MF-Datei ist zu gross.",
        "err_3mf_too_many_entries": "Die 3MF-Datei enthaelt zu viele Eintraege.",
        "err_3mf_entry_too_large": "Ein Eintrag in der 3MF-Datei ist zu gross.",
        "err_3mf_total_too_large": "Die 3MF-Datei ist entpackt zu gross.",
        "err_3mf_unsafe_name": "Die 3MF-Datei enthaelt einen unsicheren Eintragsnamen.",
        "err_3mf_encrypted": "Verschluesselte 3MF-Dateien werden nicht unterstuetzt.",
        "err_3mf_unsupported_compression": "Die 3MF-Datei verwendet eine nicht unterstuetzte Komprimierung.",
        "err_3mf_compression_ratio": "Die 3MF-Datei weist ein ungewoehnliches Komprimierungsverhaeltnis auf.",
        "err_3mf_size_mismatch": "Die 3MF-Datei ist beschaedigt (Groesse stimmt nicht).",
        "err_3mf_no_config": "Die Datei enthaelt keine Metadata/project_settings.config.",
        "err_config_unreadable": "Projekteinstellungen konnten nicht gelesen werden: {err}",
        "err_config_format": "Die Projekteinstellungen haben ein unerwartetes Format.",
        "err_profile_too_long": "Der Profilname ist zu lang.",
        "err_profile_invalid": "Der Profilname enthaelt ungueltige Zeichen.",
        "err_result_too_large": "Die angepasste 3MF-Datei ist zu gross.",
        "err_upload_invalid": "Ungueltige Uebertragung.",
        "err_upload_too_large": "Die Datei ist zu gross.",
        "err_upload_too_many": "Zu viele Dateien gleichzeitig.",
        "err_request_invalid": "Ungueltige Anfrage.",
    },
    "en": {
        "send_done": "Profile provided in background: {name}. U1 Farbwerk picks it up automatically while the page is open.",
        "no_profile": "No printer profile detected.",
        "no_app_url": "Please enter the address of the self-hosted U1 Farbwerk app first.",
        "invalid_app_url": "Invalid app address. Use only http:// or https:// with a hostname (no credentials).",
        "open_failed": "Could not open website: {err}",
        "error": "Error: {err}",
        "patch_no_profile": "No printer profile detected. Please select a printer profile in OrcaSlicer.",
        "patch_progress": "Patching 3MF ...",
        "err_invalid_3mf": "The file is not a valid 3MF file.",
        "err_3mf_too_large": "The 3MF file is too large.",
        "err_3mf_too_many_entries": "The 3MF file contains too many entries.",
        "err_3mf_entry_too_large": "An entry in the 3MF file is too large.",
        "err_3mf_total_too_large": "The 3MF file is too large when extracted.",
        "err_3mf_unsafe_name": "The 3MF file contains an unsafe entry name.",
        "err_3mf_encrypted": "Encrypted 3MF files are not supported.",
        "err_3mf_unsupported_compression": "The 3MF file uses unsupported compression.",
        "err_3mf_compression_ratio": "The 3MF file has an unusual compression ratio.",
        "err_3mf_size_mismatch": "The 3MF file is corrupted (size mismatch).",
        "err_3mf_no_config": "The file contains no Metadata/project_settings.config.",
        "err_config_unreadable": "Project settings could not be read: {err}",
        "err_config_format": "Project settings have an unexpected format.",
        "err_profile_too_long": "The profile name is too long.",
        "err_profile_invalid": "The profile name contains invalid characters.",
        "err_result_too_large": "The patched 3MF file is too large.",
        "err_upload_invalid": "Invalid transfer.",
        "err_upload_too_large": "The file is too large.",
        "err_upload_too_many": "Too many files in progress.",
        "err_request_invalid": "Invalid request.",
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


class PluginError(ValueError):
    """ValueError carrying a localized MESSAGES key."""

    def __init__(self, key, **kwargs):
        self.key = key
        self.kwargs = kwargs
        super().__init__(message_text("en", key, **kwargs))


def current_printer_profile_name() -> str:
    try:
        preset = orca.host.preset_bundle().current_printer_preset()
        name = getattr(preset, "name", "") or ""
        return str(name)
    except Exception:
        return ""


def normalize_app_url(raw) -> str:
    """Validate and normalize the configured U1 Farbwerk app URL."""
    url = str(raw if raw is not None else "").strip()
    if not url:
        raise PluginError("no_app_url")
    if len(url) > MAX_APP_URL_LENGTH:
        raise PluginError("invalid_app_url")
    for ch in url:
        if ord(ch) < 0x20 or ord(ch) == 0x7f or ch.isspace() or ch == "\\":
            raise PluginError("invalid_app_url")
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        raise PluginError("invalid_app_url")
    scheme = (parts.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise PluginError("invalid_app_url")
    if not parts.netloc or "@" in parts.netloc or parts.username is not None or parts.password is not None:
        raise PluginError("invalid_app_url")
    host = parts.hostname
    if not host:
        raise PluginError("invalid_app_url")
    host = host.lower()
    if ":" in host:
        try:
            ipaddress.IPv6Address(host)
        except ValueError:
            raise PluginError("invalid_app_url")
        host_part = "[%s]" % host
    else:
        if not _HOSTNAME_RE.match(host):
            raise PluginError("invalid_app_url")
        if re.match(r"^[0-9.]+$", host):
            try:
                ipaddress.IPv4Address(host)
            except ValueError:
                raise PluginError("invalid_app_url")
        host_part = host
    try:
        port = parts.port
    except ValueError:
        raise PluginError("invalid_app_url")
    if port is not None and (port < 1 or port > 65535):
        raise PluginError("invalid_app_url")
    default_port = 80 if scheme == "http" else 443
    if port == default_port:
        port = None
    netloc = host_part + (":%d" % port if port is not None else "")
    path = parts.path or "/"
    return urllib.parse.urlunsplit((scheme, netloc, path, parts.query, parts.fragment))


def app_origin_from_url(raw) -> str:
    try:
        normalized = normalize_app_url(raw)
    except Exception:
        return ""
    parts = urllib.parse.urlsplit(normalized)
    if not parts.scheme or not parts.netloc:
        return ""
    return "%s://%s" % (parts.scheme.lower(), parts.netloc.lower())


def sanitize_stem(name, fallback="U1") -> str:
    text = str(name or "")
    text = re.sub(r"[^A-Za-z0-9._-]", "_", text)
    if text.lower().endswith(".3mf"):
        text = text[:-4]
    text = re.sub(r"\.{2,}", ".", text)
    text = text.strip(" ._-")
    if not text:
        text = fallback
    if len(text) > MAX_STEM_LENGTH:
        text = text[:MAX_STEM_LENGTH].rstrip(" ._-") or fallback
    return text


def _normalize_zip_entry_name(raw_name):
    """Return (normalized_name, is_directory) or raise PluginError."""
    if not isinstance(raw_name, str) or not raw_name:
        raise PluginError("err_3mf_unsafe_name")
    if len(raw_name) > MAX_ZIP_NAME_LENGTH:
        raise PluginError("err_3mf_unsafe_name")
    if "\x00" in raw_name:
        raise PluginError("err_3mf_unsafe_name")
    name = raw_name.replace("\\", "/")
    if name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise PluginError("err_3mf_unsafe_name")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in name):
        raise PluginError("err_3mf_unsafe_name")
    is_dir = name.endswith("/")
    trimmed = name[:-1] if is_dir else name
    if not trimmed:
        raise PluginError("err_3mf_unsafe_name")
    parts = trimmed.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            raise PluginError("err_3mf_unsafe_name")
        if any(ch in part for ch in ':*?"<>|'):
            raise PluginError("err_3mf_unsafe_name")
    if is_dir:
        return trimmed + "/", True
    return trimmed, False


def _load_3mf_entries(raw):
    """Validate a 3MF archive and return (entries, config_index, config)."""
    if isinstance(raw, (bytearray, memoryview)):
        raw = bytes(raw)
    if not isinstance(raw, bytes) or not raw:
        raise PluginError("err_invalid_3mf")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise PluginError("err_3mf_too_large")

    try:
        zin = zipfile.ZipFile(io.BytesIO(raw), "r")
    except Exception:
        raise PluginError("err_invalid_3mf")

    entries = []
    with zin:
        infos = zin.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise PluginError("err_3mf_too_many_entries")
        seen_names = set()
        declared_total = 0
        actual_total = 0
        for info in infos:
            normalized_name, is_dir = _normalize_zip_entry_name(info.filename)
            key = normalized_name.lower()
            if key in seen_names:
                raise PluginError("err_3mf_unsafe_name")
            seen_names.add(key)
            if info.flag_bits & 0x1 or info.flag_bits & 0x40:
                raise PluginError("err_3mf_encrypted")
            if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise PluginError("err_3mf_unsupported_compression")
            if info.file_size < 0 or info.compress_size < 0:
                raise PluginError("err_invalid_3mf")
            if info.file_size > MAX_ZIP_ENTRY_BYTES:
                raise PluginError("err_3mf_entry_too_large")
            if info.file_size > 0 and info.compress_size == 0:
                raise PluginError("err_3mf_compression_ratio")
            if info.compress_size > 0 and (float(info.file_size) / float(info.compress_size)) > MAX_COMPRESSION_RATIO:
                raise PluginError("err_3mf_compression_ratio")
            declared_total += info.file_size
            if declared_total > MAX_ZIP_TOTAL_BYTES:
                raise PluginError("err_3mf_total_too_large")
            if is_dir:
                continue
            try:
                data = zin.read(info)
            except Exception:
                raise PluginError("err_invalid_3mf")
            if len(data) != info.file_size:
                raise PluginError("err_3mf_size_mismatch")
            actual_total += len(data)
            if actual_total > MAX_ZIP_TOTAL_BYTES:
                raise PluginError("err_3mf_total_too_large")
            entries.append((normalized_name, info, data))

    config_index = None
    for index, (normalized_name, _info, _data) in enumerate(entries):
        if normalized_name.lower() == "metadata/project_settings.config":
            config_index = index
            break
    if config_index is None:
        raise PluginError("err_3mf_no_config")

    _name, _info, data = entries[config_index]
    try:
        config = json.loads(data.decode("utf-8-sig"))
    except Exception as exc:
        raise PluginError("err_config_unreadable", err=exc)
    if not isinstance(config, dict):
        raise PluginError("err_config_format")
    return entries, config_index, config


def validate_3mf_bytes(raw: bytes) -> None:
    """Validate archive structure, limits and project settings without patching."""
    _load_3mf_entries(raw)


def patch_3mf_bytes(raw: bytes, profile_name: str) -> bytes:
    """Return a copy of the 3MF with printer_settings_id set to profile_name."""
    profile_name = str(profile_name or "").strip()
    if not profile_name:
        raise PluginError("no_profile")
    if len(profile_name) > MAX_PROFILE_LENGTH:
        raise PluginError("err_profile_too_long")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in profile_name):
        raise PluginError("err_profile_invalid")
    entries, config_index, config = _load_3mf_entries(raw)
    config["printer_settings_id"] = profile_name
    _name, info, _data = entries[config_index]
    entries[config_index] = (
        _name,
        info,
        json.dumps(config, ensure_ascii=False, indent=2).encode("utf-8"),
    )

    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for normalized_name, entry_info, entry_data in entries:
            new_info = zipfile.ZipInfo(normalized_name, date_time=entry_info.date_time)
            new_info.compress_type = entry_info.compress_type
            new_info.create_system = 3
            new_info.external_attr = 0o100644 << 16
            new_info.internal_attr = 0
            zout.writestr(new_info, entry_data)
    result = out.getvalue()
    if len(result) > MAX_PATCH_OUTPUT_BYTES:
        raise PluginError("err_result_too_large")
    return result


def _private_temp_dir() -> str:
    base = tempfile.gettempdir()
    suffix = ""
    if hasattr(os, "getuid"):
        try:
            suffix = "-%d" % os.getuid()
        except Exception:
            suffix = ""
    path = os.path.join(base, "u1-farbwerk" + suffix)
    if os.path.islink(path):
        raise OSError("temp directory is a symlink")
    os.makedirs(path, mode=0o700, exist_ok=True)
    if not os.path.isdir(path):
        raise OSError("temp directory unavailable")
    if hasattr(os, "getuid"):
        st = os.stat(path)
        if hasattr(st, "st_uid") and st.st_uid != os.getuid():
            raise OSError("temp directory not owned by user")
    if hasattr(os, "chmod"):
        try:
            os.chmod(path, 0o700)
        except OSError:
            pass
    return path


def _cleanup_old_temp_files(directory: str, max_age_seconds: float = MAX_TEMP_AGE_SECONDS, max_files: int = MAX_TEMP_FILES, max_total_bytes: int = MAX_TEMP_TOTAL_BYTES, protected_name: str = "") -> None:
    try:
        now = time.time()
        candidates = []
        for entry in os.scandir(directory):
            try:
                name = entry.name
                if not _OUTPUT_FILE_RE.match(name):
                    continue
                if not entry.is_file(follow_symlinks=False):
                    continue
                st = entry.stat(follow_symlinks=False)
                if name != protected_name and now - st.st_mtime > max_age_seconds:
                    try:
                        os.remove(entry.path)
                    except OSError:
                        pass
                    continue
                candidates.append((st.st_mtime, name, st.st_size, entry.path))
            except OSError:
                pass
        candidates.sort(key=lambda item: (item[0], item[1]))
        count = len(candidates)
        total = sum(item[2] for item in candidates)
        for _mtime, name, size, path in candidates:
            if count <= max_files and total <= max_total_bytes:
                break
            if protected_name and name == protected_name:
                continue
            try:
                os.remove(path)
            except OSError:
                continue
            count -= 1
            total -= size
    except OSError:
        pass


def write_temp_3mf(data: bytes, display_name: str):
    directory = _private_temp_dir()
    _cleanup_old_temp_files(directory)
    stem = sanitize_stem(display_name, fallback="U1")
    stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime())
    for _attempt in range(8):
        safe_name = "%s_%s_%s_profil.3mf" % (stem, stamp, secrets.token_hex(4))
        full_path = os.path.join(directory, safe_name)
        if os.path.dirname(os.path.abspath(full_path)) != os.path.abspath(directory):
            raise OSError("unsafe output path")
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        if hasattr(os, "O_BINARY"):
            flags |= os.O_BINARY
        try:
            fd = os.open(full_path, flags, 0o600)
        except FileExistsError:
            continue
        try:
            with os.fdopen(fd, "wb") as handle:
                fd = None
                handle.write(data)
                handle.flush()
        except Exception:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
            try:
                os.remove(full_path)
            except OSError:
                pass
            raise
        if os.name != "nt" and hasattr(os, "chmod"):
            try:
                os.chmod(full_path, 0o600)
            except OSError:
                pass
        _cleanup_old_temp_files(directory, protected_name=safe_name)
        return full_path, safe_name
    raise OSError("could not create temporary file")


def open_with_default_app(path: str) -> None:
    if sys.platform == "win32":
        startfile = getattr(os, "startfile", None)
        if startfile is None:
            raise OSError("os.startfile unavailable")
        startfile(path)
        return
    if sys.platform == "darwin":
        subprocess.Popen(
            ["open", path],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return
    subprocess.Popen(
        ["xdg-open", path],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


class _BridgeHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 16


class _ProfileBridgeHandler(BaseHTTPRequestHandler):
    plugin = None
    timeout = 15
    server_version = ""
    sys_version = ""

    def log_message(self, format, *args):
        pass

    def log_error(self, format, *args):
        pass

    def version_string(self):
        return ""

    def send_response(self, code, message=None):
        self.log_request(code)
        self.send_response_only(code, message)
        self.send_header("Date", self.date_time_string())

    def send_error(self, code, message=None, explain=None):
        try:
            self.close_connection = True
            self.send_response(code, message)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", "0")
            self._send_cors_headers()
            self.end_headers()
        except Exception:
            pass

    def _get_plugin(self):
        return getattr(type(self), "plugin", None)

    def _allowed_origin(self):
        plugin = self._get_plugin()
        if plugin is None or not hasattr(plugin, "_bridge_app_url"):
            return ""
        try:
            app_url = plugin._bridge_app_url()
        except Exception:
            app_url = ""
        return app_origin_from_url(app_url)

    def _request_origin(self):
        headers = getattr(self, "headers", None)
        if headers is None:
            return ""
        return (headers.get("Origin") or "").strip()

    def _origin_allowed(self, require_origin: bool = False):
        origin = self._request_origin()
        if not origin:
            return not require_origin
        allowed = self._allowed_origin()
        return bool(allowed) and origin.lower() == allowed.lower()

    def _send_cors_headers(self):
        origin = self._request_origin()
        allowed = self._allowed_origin()
        matched = bool(origin and allowed and origin.lower() == allowed.lower())
        if matched:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-File-Name, X-Printer-Profile")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        elif origin:
            self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "no-store")

    def _send_denied(self):
        self.close_connection = True
        self.send_response(403)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        try:
            self.end_headers()
        except Exception:
            pass

    def _send_empty(self, status: int, extra_headers=None):
        try:
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self._send_cors_headers()
            if extra_headers:
                for key, value in extra_headers.items():
                    self.send_header(key, value)
            self.end_headers()
        except Exception:
            self.close_connection = True

    def _send_json(self, status: int, payload, extra_headers=None):
        body = json.dumps(payload, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._send_cors_headers()
            if extra_headers:
                for key, value in extra_headers.items():
                    self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except Exception:
            self.close_connection = True

    def _method_not_allowed(self):
        if self._request_origin() and not self._origin_allowed():
            self._send_denied()
            return
        self._send_empty(405, {"Allow": "GET, POST, OPTIONS"})

    def do_HEAD(self):
        self._method_not_allowed()

    def do_PUT(self):
        self._method_not_allowed()

    def do_DELETE(self):
        self._method_not_allowed()

    def do_PATCH(self):
        self._method_not_allowed()

    def do_OPTIONS(self):
        if not self._origin_allowed():
            self._send_denied()
            return
        try:
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()
        except Exception:
            self.close_connection = True

    def do_GET(self):
        if not self._origin_allowed():
            self._send_denied()
            return
        path = urllib.parse.urlsplit(self.path).path
        if path != "/profile":
            self._send_empty(404)
            return
        plugin = self._get_plugin()
        name = ""
        if plugin is not None and hasattr(plugin, "_bridge_profile_name"):
            try:
                name = plugin._bridge_profile_name()
            except Exception:
                name = ""
        payload = json.dumps({"name": name}).encode("utf-8")
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(payload)
        except Exception:
            self.close_connection = True

    def _decode_header(self, name: str, max_chars: int) -> str:
        headers = getattr(self, "headers", None)
        if headers is None:
            return ""
        values = headers.get_all(name) or []
        if not values:
            return ""
        if len(values) != 1:
            raise PluginError("err_request_invalid")
        raw = (values[0] or "").strip()
        if len(raw) > max_chars:
            raise PluginError("err_request_invalid")
        for ch in raw:
            if ord(ch) < 0x20 or ord(ch) > 0x7e:
                raise PluginError("err_request_invalid")
        try:
            return urllib.parse.unquote(raw, encoding="utf-8", errors="strict")
        except Exception:
            raise PluginError("err_request_invalid")

    def _read_exact(self, length: int) -> bytes:
        chunks = []
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 65536))
            if not chunk:
                raise IOError("unexpected end of request body")
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def do_POST(self):
        try:
            self._handle_post()
        except Exception:
            self.close_connection = True
            try:
                self._send_json(500, {"ok": False, "error": "server_error"})
            except Exception:
                pass

    def _handle_post(self):
        if not self._origin_allowed(require_origin=True):
            self._send_denied()
            return
        path = urllib.parse.urlsplit(self.path).path
        if path != "/open":
            self._send_json(404, {"ok": False, "error": "not_found"})
            return
        if self.headers.get("Transfer-Encoding") is not None:
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return
        length_values = self.headers.get_all("Content-Length") or []
        if len(length_values) != 1:
            self.close_connection = True
            if not length_values:
                self._send_json(411, {"ok": False, "error": "length_required"})
            else:
                self._send_json(400, {"ok": False, "error": "invalid_request"})
            return
        raw_length = (length_values[0] or "").strip()
        if not re.match(r"^[0-9]{1,12}$", raw_length):
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return
        content_length = int(raw_length)
        if content_length <= 0:
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return
        if content_length > MAX_UPLOAD_BYTES:
            self.close_connection = True
            self._send_json(413, {"ok": False, "error": "too_large"})
            return

        try:
            file_name = self._decode_header("X-File-Name", MAX_OPEN_HEADER_CHARS)
            profile = self._decode_header("X-Printer-Profile", MAX_OPEN_HEADER_CHARS)
        except Exception:
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return
        if len(file_name) > MAX_OPEN_FILENAME_CHARS:
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return
        profile = profile.strip()
        if len(profile) > MAX_PROFILE_LENGTH or any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in profile):
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return

        plugin = self._get_plugin()
        if plugin is None or not hasattr(plugin, "_bridge_allow_open") or not plugin._bridge_allow_open():
            self.close_connection = True
            self._send_json(429, {"ok": False, "error": "rate_limited"}, {"Retry-After": "60"})
            return

        try:
            raw = self._read_exact(content_length)
        except Exception:
            self.close_connection = True
            self._send_json(400, {"ok": False, "error": "invalid_request"})
            return

        try:
            if profile:
                data = patch_3mf_bytes(raw, profile)
            else:
                validate_3mf_bytes(raw)
                data = raw
        except Exception:
            self._send_json(400, {"ok": False, "error": "patch_failed"})
            return
        if len(data) > MAX_PATCH_OUTPUT_BYTES:
            self._send_json(400, {"ok": False, "error": "patch_failed"})
            return
        try:
            full_path, safe_name = write_temp_3mf(data, file_name)
        except Exception:
            self._send_json(500, {"ok": False, "error": "open_failed"})
            return
        try:
            open_with_default_app(full_path)
        except Exception:
            try:
                os.remove(full_path)
            except OSError:
                pass
            self._send_json(500, {"ok": False, "error": "open_failed"})
            return
        self._send_json(200, {"ok": True, "name": safe_name})


def make_bridge_handler(plugin):
    class _BoundProfileBridgeHandler(_ProfileBridgeHandler):
        pass

    _BoundProfileBridgeHandler.plugin = plugin
    return _BoundProfileBridgeHandler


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
    patchFileTooLarge: 'Die Datei ist zu gross (maximal 128 MB).',
    patchResultError: 'Die angepasste Datei konnte nicht verarbeitet werden: {err}',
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
    patchFileTooLarge: 'The file is too large (maximum 128 MB).',
    patchResultError: 'Could not process the patched file: {err}',
    patchDone: 'Done. File downloaded. Please reopen it in OrcaSlicer.',
    downloadLink: 'Download patched 3MF ({name})',
    defaultDownload: 'Download patched 3MF'
  }
};
const MAX_PATCH_FILE_BYTES = 128 * 1024 * 1024;
const MAX_PATCH_RESULT_BYTES = 160 * 1024 * 1024;
const MAX_PATCH_CHUNKS = 512;
const MAX_RESULT_CHUNK_CHARS = 1024 * 1024;
const MAX_RESULT_BASE64_CHARS = Math.ceil(MAX_PATCH_RESULT_BYTES / 3) * 4;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
let currentLang = 'en';
let currentProfile = '';
let patchState = null;
let patchBlobUrl = null;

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

function revokePatchUrl() {
  if (patchBlobUrl) {
    try { URL.revokeObjectURL(patchBlobUrl); } catch (err) {}
    patchBlobUrl = null;
  }
  downloadLink.style.display = 'none';
  downloadLink.removeAttribute('href');
  downloadLink.textContent = '';
}

function clearPatchState() {
  if (patchState) {
    if (patchState.chunks) patchState.chunks = {};
    patchState = null;
  }
}

function failPatchState(message) {
  clearPatchState();
  revokePatchUrl();
  patchStatus.textContent = message;
  updateButtons();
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
    if (data.isError) {
      clearPatchState();
      revokePatchUrl();
    }
    patchStatus.textContent = data.message || '';
    updateButtons();
  } else if (data.type === 'patch-result-chunk') {
    if (!patchState || patchState.id !== data.id) return;
    const total = Number(data.total);
    const index = Number(data.index);
    if (!Number.isInteger(total) || total < 1 || total > MAX_PATCH_CHUNKS) {
      failPatchState(t('patchResultError', { err: 'invalid total' }));
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index >= total) {
      failPatchState(t('patchResultError', { err: 'invalid index' }));
      return;
    }
    if (patchState.resultTotal && patchState.resultTotal !== total) {
      failPatchState(t('patchResultError', { err: 'chunk total mismatch' }));
      return;
    }
    patchState.resultTotal = total;
    if (typeof data.data !== 'string' || !data.data.length || data.data.length > MAX_RESULT_CHUNK_CHARS || data.data.length % 4 !== 0 || !BASE64_RE.test(data.data)) {
      failPatchState(t('patchResultError', { err: 'invalid chunk' }));
      return;
    }
    if (Object.prototype.hasOwnProperty.call(patchState.chunks, index)) return;
    patchState.resultChars += data.data.length;
    if (patchState.resultChars > MAX_RESULT_BASE64_CHARS) {
      failPatchState(t('patchResultError', { err: 'too large' }));
      return;
    }
    patchState.chunks[index] = data.data;
    patchState.received++;
    if (patchState.received !== patchState.resultTotal) return;
    const state = patchState;
    const chunkName = (typeof data.name === 'string' && data.name) ? data.name : 'patched.3mf';
    try {
      let combined = '';
      for (let i = 0; i < state.resultTotal; i++) {
        if (typeof state.chunks[i] !== 'string') throw new Error('missing chunk');
        combined += state.chunks[i];
      }
      if (combined.length > MAX_RESULT_BASE64_CHARS) throw new Error('too large');
      const binary = atob(combined);
      if (!binary.length || binary.length > MAX_PATCH_RESULT_BYTES) throw new Error('invalid size');
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'model/3mf' });
      revokePatchUrl();
      patchBlobUrl = URL.createObjectURL(blob);
      downloadLink.href = patchBlobUrl;
      downloadLink.download = chunkName;
      downloadLink.style.display = 'inline-block';
      downloadLink.textContent = t('downloadLink', { name: chunkName });
      state.chunks = {};
      patchState = null;
      downloadLink.click();
      patchStatus.textContent = t('patchDone');
      updateButtons();
    } catch (err) {
      failPatchState(t('patchResultError', { err: err && err.message ? err.message : err }));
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
  const uploadName = file.name || 'patched.3mf';
  const uploadProfile = currentProfile || '';
  clearPatchState();
  revokePatchUrl();
  sendSettings();
  sendStatus.textContent = '';
  if (file.size > MAX_PATCH_FILE_BYTES) {
    patchStatus.textContent = t('patchFileTooLarge');
    fileInput.value = '';
    updateButtons();
    return;
  }
  const state = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2),
    chunks: {},
    received: 0,
    resultTotal: 0,
    resultChars: 0
  };
  patchState = state;
  patchStatus.textContent = t('patchReading');
  fileInput.disabled = true;
  sendBtn.disabled = true;
  try {
    const buffer = new Uint8Array(await file.arrayBuffer());
    if (buffer.length > MAX_PATCH_FILE_BYTES) throw new Error(t('patchFileTooLarge'));
    const chunkSize = 384 * 1024;
    const total = Math.ceil(buffer.length / chunkSize) || 1;
    patchStatus.textContent = t('patchTransfer');
    for (let i = 0; i < total; i++) {
      if (patchState !== state) return;
      const chunk = buffer.subarray(i * chunkSize, Math.min(buffer.length, (i + 1) * chunkSize));
      orca.postMessage({ type: 'patch-chunk', id: state.id, index: i, total, name: uploadName, profile: uploadProfile, data: bytesToBase64(chunk) });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } catch (err) {
    if (patchState === state) {
      failPatchState(t('patchReadError', { err: err && err.message ? err.message : err }));
    }
  } finally {
    fileInput.disabled = false;
    fileInput.value = '';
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

    def _lock_obj(self):
        lock = getattr(self, "_lock", None)
        if lock is None:
            lock = threading.RLock()
            self._lock = lock
        return lock

    def _load_settings(self):
        try:
            saved = json.loads(self.get_config() or "{}")
            if not isinstance(saved, dict):
                saved = {}
        except Exception:
            saved = {}
        raw_url = str(saved.get("appUrl") or "").strip()
        app_url = ""
        if raw_url:
            try:
                app_url = normalize_app_url(raw_url)
            except Exception:
                app_url = ""
        lang = current_language()
        lock = self._lock_obj()
        with lock:
            self._app_url = app_url
            self._uploads = {}
            self._open_times = []
            if not hasattr(self, "_profile_name"):
                self._profile_name = ""
            self._lang = lang

    def on_load(self):
        lock = self._lock_obj()
        with lock:
            self._app_url = DEFAULT_APP_URL
            self._uploads = {}
            self._open_times = []
            self._profile_name = ""
            self._lang = "en"
            self._server = None
            self._bridge_thread = None
            self._bridge_error = ""
        self._load_settings()
        self._refresh_profile()
        self._start_bridge()

    def on_unload(self):
        lock = self._lock_obj()
        with lock:
            server = getattr(self, "_server", None)
            thread = getattr(self, "_bridge_thread", None)
            self._server = None
            self._bridge_thread = None
            uploads = getattr(self, "_uploads", None)
            if isinstance(uploads, dict):
                for upload in uploads.values():
                    chunks = upload.get("chunks") if isinstance(upload, dict) else None
                    if isinstance(chunks, dict):
                        chunks.clear()
            self._uploads = {}
            self._open_times = []
        if server is not None:
            try:
                server.shutdown()
            except Exception:
                pass
            try:
                server.server_close()
            except Exception:
                pass
        if thread is not None and thread is not threading.current_thread():
            try:
                thread.join(timeout=1.0)
            except Exception:
                pass

    def get_ui(self):
        return PAGE_HTML

    def _start_bridge(self):
        lock = self._lock_obj()
        with lock:
            if getattr(self, "_server", None) is not None:
                return
            server = None
            try:
                handler_cls = make_bridge_handler(self)
                server = _BridgeHTTPServer((BRIDGE_HOST, BRIDGE_PORT), handler_cls)
                thread = threading.Thread(
                    target=server.serve_forever,
                    kwargs={"poll_interval": 0.25},
                    name="u1-farbwerk-profile-bridge",
                    daemon=True,
                )
                thread.start()
                self._server = server
                self._bridge_thread = thread
                self._bridge_error = ""
            except Exception as exc:
                if server is not None:
                    try:
                        server.server_close()
                    except Exception:
                        pass
                self._server = None
                self._bridge_thread = None
                self._bridge_error = str(exc)

    def _refresh_profile(self):
        name = current_printer_profile_name()
        lock = self._lock_obj()
        with lock:
            if name:
                self._profile_name = name
            return getattr(self, "_profile_name", "") or ""

    def _save_settings(self, app_url: str):
        raw_url = str(app_url or "").strip()
        normalized = normalize_app_url(raw_url) if raw_url else ""
        lock = self._lock_obj()
        with lock:
            changed = normalized != getattr(self, "_app_url", "")
            self._app_url = normalized
            if changed:
                uploads = getattr(self, "_uploads", None)
                if isinstance(uploads, dict):
                    for upload in uploads.values():
                        chunks = upload.get("chunks") if isinstance(upload, dict) else None
                        if isinstance(chunks, dict):
                            chunks.clear()
                self._uploads = {}
                self._open_times = []
        try:
            self.save_config(json.dumps({"appUrl": normalized}))
        except Exception:
            pass

    def _bridge_app_url(self):
        lock = self._lock_obj()
        with lock:
            return getattr(self, "_app_url", "") or ""

    def _bridge_profile_name(self):
        lock = self._lock_obj()
        with lock:
            return getattr(self, "_profile_name", "") or ""

    def _bridge_allow_open(self):
        now = time.monotonic()
        lock = self._lock_obj()
        with lock:
            times = [t for t in getattr(self, "_open_times", []) if now - t < OPEN_RATE_WINDOW]
            if len(times) >= OPEN_RATE_LIMIT:
                self._open_times = times
                return False
            times.append(now)
            self._open_times = times
            return True

    def _t(self, key: str, **kwargs) -> str:
        lang = getattr(self, "_lang", None) or current_language()
        return message_text(lang, key, **kwargs)

    def _t_error(self, exc, lang=None) -> str:
        use_lang = lang or getattr(self, "_lang", None) or current_language()
        if isinstance(exc, PluginError):
            return message_text(use_lang, exc.key, **exc.kwargs)
        return message_text(use_lang, "error", err=exc)

    def _send_profile(self, name: str = ""):
        lang = current_language()
        lock = self._lock_obj()
        with lock:
            self._lang = lang
            app_url = getattr(self, "_app_url", "") or ""
            stored = getattr(self, "_profile_name", "") or ""
        if not app_url.strip():
            self.post_message({"type": "send-status", "message": message_text(lang, "no_app_url")})
            return
        try:
            normalize_app_url(app_url)
        except Exception as exc:
            self.post_message({"type": "send-status", "message": self._t_error(exc, lang)})
            return
        profile = (name or self._refresh_profile() or stored or "").strip()
        if not profile:
            self.post_message({"type": "send-status", "message": message_text(lang, "no_profile")})
            return
        if len(profile) > MAX_PROFILE_LENGTH:
            self.post_message({"type": "send-status", "message": message_text(lang, "err_profile_too_long")})
            return
        with lock:
            self._profile_name = profile
        self.post_message({"type": "send-status", "message": message_text(lang, "send_done", name=profile)})

    def on_message(self, data):
        try:
            if not isinstance(data, dict):
                return
            lang = current_language()
            with self._lock_obj():
                self._lang = lang
            kind = data.get("type")
            if kind == "ready":
                self._load_settings()
                self._refresh_profile()
                self._start_bridge()
                with self._lock_obj():
                    state = {
                        "type": "state",
                        "name": getattr(self, "_profile_name", ""),
                        "appUrl": getattr(self, "_app_url", ""),
                        "lang": getattr(self, "_lang", lang),
                        "bridgePort": BRIDGE_PORT if getattr(self, "_server", None) is not None else 0,
                        "bridgeError": getattr(self, "_bridge_error", ""),
                    }
                self.post_message(state)
            elif kind == "settings":
                try:
                    self._save_settings(str(data.get("appUrl") or ""))
                except Exception as exc:
                    self.post_message({"type": "send-status", "message": self._t_error(exc, lang)})
            elif kind == "send":
                self._send_profile(str(data.get("name") or ""))
            elif kind == "open":
                raw_url = str(data.get("appUrl") or "").strip()
                if not raw_url:
                    raw_url = self._bridge_app_url().strip()
                if not raw_url:
                    self.post_message({"type": "send-status", "message": message_text(lang, "no_app_url")})
                    return
                try:
                    checked_url = normalize_app_url(raw_url)
                except Exception as exc:
                    self.post_message({"type": "send-status", "message": self._t_error(exc, lang)})
                    return
                self._save_settings(checked_url)
                try:
                    webbrowser.open(checked_url)
                except Exception as exc:
                    self.post_message({"type": "send-status", "message": message_text(lang, "open_failed", err=exc)})
            elif kind == "patch-chunk":
                self._receive_patch_chunk(data)
        except Exception as exc:
            try:
                self.post_message({"type": "patch-status", "message": self._t_error(exc), "isError": True})
            except Exception:
                pass

    def on_lifecycle_event(self, event, ctx):
        try:
            kinds = orca.LifecycleEvent
            relevant = (kinds.PresetSelected, kinds.ProjectOpened, kinds.NewProject, kinds.ProjectClosed)
            if event not in relevant:
                return
            if event == kinds.PresetSelected and getattr(ctx, "msg", "") != "printer":
                return
            with self._lock_obj():
                self._lang = current_language()
            name = self._refresh_profile()
            self.post_message({"type": "profile", "name": name})
            if event == kinds.PresetSelected and name:
                if self._bridge_app_url().strip():
                    self.post_message({"type": "send-status", "message": self._t("send_done", name=name)})
                else:
                    self.post_message({"type": "send-status", "message": self._t("no_app_url")})
        except Exception:
            pass

    def _prune_uploads_locked(self, now):
        expired = []
        for uid, upload in self._uploads.items():
            if now - float(upload.get("updated", 0.0)) > UPLOAD_TTL_SECONDS:
                expired.append(uid)
        for uid in expired:
            upload = self._uploads.pop(uid, None)
            if upload is not None:
                chunks = upload.get("chunks")
                if isinstance(chunks, dict):
                    chunks.clear()

    def _receive_patch_chunk(self, data):
        upload_id = data.get("id")
        if not isinstance(upload_id, str) or not _UPLOAD_ID_RE.match(upload_id):
            raise PluginError("err_upload_invalid")
        total = _strict_int(data.get("total"))
        index = _strict_int(data.get("index"))
        if total < 1 or total > MAX_CHUNKS:
            raise PluginError("err_upload_invalid")
        if index < 0 or index >= total:
            raise PluginError("err_upload_invalid")
        chunk = data.get("data")
        if not isinstance(chunk, str) or not chunk or len(chunk) > MAX_CHUNK_CHARS:
            raise PluginError("err_upload_invalid")
        if len(chunk) % 4 != 0 or not _BASE64_RE.match(chunk):
            raise PluginError("err_upload_invalid")
        try:
            decoded = base64.b64decode(chunk.encode("ascii"), validate=True)
        except Exception:
            raise PluginError("err_upload_invalid")
        if len(decoded) > MAX_UPLOAD_BYTES:
            raise PluginError("err_upload_too_large")
        raw_name = data.get("name")
        upload_name = str(raw_name) if isinstance(raw_name, str) and raw_name else "patched.3mf"
        if len(upload_name) > MAX_UPLOAD_NAME_LENGTH:
            upload_name = upload_name[:MAX_UPLOAD_NAME_LENGTH]
        raw_profile = data.get("profile")
        upload_profile = str(raw_profile or "").strip()
        if len(upload_profile) > MAX_PROFILE_LENGTH:
            raise PluginError("err_profile_too_long")
        lang = current_language()
        complete = None
        with self._lock_obj():
            self._lang = lang
            now = time.monotonic()
            self._prune_uploads_locked(now)
            upload = self._uploads.get(upload_id)
            if upload is None:
                if len(self._uploads) >= MAX_PENDING_UPLOADS:
                    raise PluginError("err_upload_too_many")
                upload = {
                    "chunks": {},
                    "total": total,
                    "size": 0,
                    "name": upload_name,
                    "profile": upload_profile,
                    "updated": now,
                    "lang": lang,
                }
                self._uploads[upload_id] = upload
            else:
                if upload.get("total") != total:
                    self._uploads.pop(upload_id, None)
                    chunks = upload.get("chunks")
                    if isinstance(chunks, dict):
                        chunks.clear()
                    raise PluginError("err_upload_invalid")
                if index in upload["chunks"]:
                    return
            if index in upload["chunks"]:
                return
            if upload["size"] + len(decoded) > MAX_UPLOAD_BYTES:
                self._uploads.pop(upload_id, None)
                chunks = upload.get("chunks")
                if isinstance(chunks, dict):
                    chunks.clear()
                raise PluginError("err_upload_too_large")
            upload["chunks"][index] = decoded
            upload["size"] += len(decoded)
            upload["updated"] = now
            if len(upload["chunks"]) < total:
                return
            self._uploads.pop(upload_id, None)
            chunks_map = upload["chunks"]
            upload["chunks"] = {}
            fallback_profile = getattr(self, "_profile_name", "") or ""
            complete = (
                upload_id,
                chunks_map,
                total,
                upload["name"],
                upload["profile"],
                upload.get("lang") or lang,
                fallback_profile,
            )
        if complete is None:
            return
        upload_id, chunks_map, total, upload_name, upload_profile, upload_lang, fallback_profile = complete
        profile = upload_profile.strip() or self._refresh_profile() or fallback_profile
        thread = threading.Thread(
            target=self._process_upload,
            args=(upload_id, chunks_map, total, upload_name, profile, upload_lang),
            name="u1-farbwerk-patch",
            daemon=True,
        )
        try:
            thread.start()
        except Exception as exc:
            chunks_map.clear()
            self.post_message({"type": "patch-status", "message": self._t_error(exc, upload_lang), "isError": True})

    def _process_upload(self, upload_id, chunks_map, total, upload_name, profile, lang):
        try:
            try:
                raw = b"".join(chunks_map[i] for i in range(total))
            except Exception:
                raise PluginError("err_upload_invalid")
            finally:
                chunks_map.clear()
            if len(raw) > MAX_UPLOAD_BYTES:
                raise PluginError("err_upload_too_large")
            if not profile:
                self.post_message({"type": "patch-status", "message": message_text(lang, "patch_no_profile"), "isError": True})
                return
            self.post_message({"type": "patch-status", "message": message_text(lang, "patch_progress")})
            patched = patch_3mf_bytes(raw, profile)
            if len(patched) > MAX_PATCH_OUTPUT_BYTES:
                raise PluginError("err_result_too_large")
            out_name = sanitize_stem(upload_name, fallback="U1") + "_profil.3mf"
            encoded = base64.b64encode(patched).decode("ascii")
            chunk_chars = MAX_RESULT_CHUNK_CHARS
            total_chunks = max(1, (len(encoded) + chunk_chars - 1) // chunk_chars)
            for i in range(total_chunks):
                self.post_message({
                    "type": "patch-result-chunk",
                    "id": upload_id,
                    "index": i,
                    "total": total_chunks,
                    "name": out_name,
                    "data": encoded[i * chunk_chars:(i + 1) * chunk_chars],
                })
        except Exception as exc:
            try:
                self.post_message({"type": "patch-status", "message": self._t_error(exc, lang), "isError": True})
            except Exception:
                pass


def _strict_int(value):
    if isinstance(value, bool):
        raise PluginError("err_upload_invalid")
    if isinstance(value, int):
        return value
    if isinstance(value, str) and re.match(r"^[0-9]{1,6}$", value):
        return int(value)
    raise PluginError("err_upload_invalid")


@orca.plugin
class U1FarbwerkProfilePlugin(orca.base):
    def register_capabilities(self):
        orca.register_capability(U1FarbwerkProfilePage)
