#!/usr/bin/env bash
# Creates a small Debian 12 LXC container on Proxmox VE and serves the static
# U1 Farbwerk build from nginx. The app files are downloaded from the latest
# (or a selected) GitHub release; no local checkout or Node.js is needed on
# the Proxmox host.
set -euo pipefail

CTID="${CTID:-}"
CT_HOSTNAME="${CT_HOSTNAME:-u1-farbwerk}"
CORES="${CORES:-1}"
MEMORY="${MEMORY:-256}"
DISK_GB="${DISK_GB:-2}"
STORAGE="${STORAGE:-local-lvm}"
BRIDGE="${BRIDGE:-vmbr0}"
NET_IP="${NET_IP:-ip=dhcp}"
TEMPLATE_STORE="${TEMPLATE_STORE:-local}"
GITHUB_REPO="${GITHUB_REPO:-towatai/u1-farbwerk}"
RELEASE="${RELEASE:-latest}"

usage() {
  cat <<EOF
Usage: $0 [options]

Options (or matching environment variables):
  --ctid ID             Container id (default: next free id)
  --hostname NAME       Container hostname (default: u1-farbwerk)
  --ip CONFIG           pct net0 ip setting (default: ip=dhcp)
  --storage STORAGE     Rootfs storage (default: local-lvm)
  --bridge BRIDGE       Network bridge (default: vmbr0)
  --cores N             CPU cores (default: 1)
  --memory MB           RAM in MiB (default: 256)
  --disk GB             Disk size in GiB (default: 2)
  --template-store S    Proxmox storage for the OS template (default: local)
  --release TAG         GitHub release tag, e.g. v1.0.0 (default: latest)
  --repo OWNER/NAME     GitHub repository (default: towatai/u1-farbwerk)
  -h, --help            Show this help

The app archive is downloaded from:
  https://github.com/OWNER/NAME/releases/...
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ctid) CTID="$2"; shift 2 ;;
    --hostname) CT_HOSTNAME="$2"; shift 2 ;;
    --ip) NET_IP="$2"; shift 2 ;;
    --storage) STORAGE="$2"; shift 2 ;;
    --bridge) BRIDGE="$2"; shift 2 ;;
    --cores) CORES="$2"; shift 2 ;;
    --memory) MEMORY="$2"; shift 2 ;;
    --disk) DISK_GB="$2"; shift 2 ;;
    --template-store) TEMPLATE_STORE="$2"; shift 2 ;;
    --release) RELEASE="$2"; shift 2 ;;
    --repo) GITHUB_REPO="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ ! "$GITHUB_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "Invalid GitHub repository: $GITHUB_REPO (expected OWNER/NAME)" >&2
  exit 1
fi
if [[ "$RELEASE" != "latest" && ! "$RELEASE" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "Invalid release tag: $RELEASE" >&2
  exit 1
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Please run this script as root on the Proxmox VE host." >&2
  exit 1
fi

for command in pct pveam tar curl sha256sum; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Required command not found: $command. Run this script on Proxmox VE." >&2
    exit 1
  fi
done

find_free_ctid() {
  if command -v pvesh >/dev/null 2>&1; then
    local next_id
    next_id="$(pvesh get /cluster/nextid 2>/dev/null | tr -d '[:space:]')"
    if [[ "$next_id" =~ ^[0-9]+$ ]]; then
      echo "$next_id"
      return 0
    fi
  fi
  local candidate
  for candidate in $(seq 100 999); do
    if [[ ! -f "/etc/pve/lxc/$candidate.conf" && ! -f "/etc/pve/qemu-server/$candidate.conf" ]]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

if [[ -z "$CTID" ]]; then
  if ! CTID="$(find_free_ctid)"; then
    echo "No free container id found. Pass one explicitly with --ctid." >&2
    exit 1
  fi
  echo "No container id given, using next free id: $CTID"
fi

if pct status "$CTID" >/dev/null 2>&1; then
  echo "Container $CTID already exists. Choose another --ctid." >&2
  exit 1
fi

echo "Looking up the latest Debian 12 LXC template..."
TEMPLATE="$(pveam available --section system | awk '/debian-12-standard/{print $2}' | sort -V | tail -n 1)"
if [[ -z "$TEMPLATE" ]]; then
  echo "No debian-12-standard template found in the appliance list." >&2
  exit 1
fi

ARCHIVE_PATH=""
if command -v pvesm >/dev/null 2>&1; then
  ARCHIVE_PATH="$(pvesm path "$TEMPLATE_STORE:vztmpl/$TEMPLATE" 2>/dev/null || true)"
fi
if [[ -z "$ARCHIVE_PATH" || ! -f "$ARCHIVE_PATH" ]]; then
  echo "Downloading $TEMPLATE..."
  pveam download "$TEMPLATE_STORE" "$TEMPLATE"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
ASSET="u1-farbwerk-dist.tar.gz"

if [[ "$RELEASE" == "latest" ]]; then
  RELEASE_URL="https://github.com/$GITHUB_REPO/releases/latest/download"
else
  RELEASE_URL="https://github.com/$GITHUB_REPO/releases/download/$RELEASE"
fi

echo "Downloading U1 Farbwerk ($RELEASE) from GitHub..."
curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 "$RELEASE_URL/$ASSET" -o "$TMP_DIR/$ASSET"
curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 "$RELEASE_URL/$ASSET.sha256" -o "$TMP_DIR/$ASSET.sha256"
(
  cd "$TMP_DIR"
  sha256sum -c "$ASSET.sha256"
)

echo "Creating container $CTID ($CT_HOSTNAME)..."
pct create "$CTID" "$TEMPLATE_STORE:vztmpl/$TEMPLATE" \
  --hostname "$CT_HOSTNAME" \
  --ostype debian \
  --arch amd64 \
  --cores "$CORES" \
  --memory "$MEMORY" \
  --swap 0 \
  --rootfs "$STORAGE:$DISK_GB" \
  --net0 "name=eth0,bridge=$BRIDGE,$NET_IP" \
  --unprivileged 1 \
  --features nesting=1 \
  --onboot 1

pct start "$CTID"
echo "Waiting for the container to boot..."
for _ in $(seq 1 20); do
  if pct exec "$CTID" -- true >/dev/null 2>&1; then break; fi
  sleep 1
done

echo "Installing nginx..."
pct exec "$CTID" -- env DEBIAN_FRONTEND=noninteractive bash -lc \
  'apt-get update -qq && apt-get install -y -qq nginx-light ca-certificates curl >/dev/null'

echo "Copying the app..."
pct exec "$CTID" -- mkdir -p /var/www/u1-farbwerk
# pct exec does not reliably forward stdin non-interactively, so push the
# archive with pct and unpack it inside the container.
pct push "$CTID" "$TMP_DIR/$ASSET" "/tmp/$ASSET"
pct exec "$CTID" -- tar -C /var/www/u1-farbwerk --no-same-owner --no-same-permissions -xzf "/tmp/$ASSET"
pct exec "$CTID" -- rm -f "/tmp/$ASSET"

echo "Writing nginx configuration..."
TMP_CONF="$TMP_DIR/nginx-default.conf"
cat > "$TMP_CONF" <<'NGINX'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;

    root /var/www/u1-farbwerk;
    index index.html;
    charset utf-8;
    server_tokens off;

    gzip on;
    gzip_comp_level 6;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;

    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), usb=()" always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' http: https:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;

    location /assets/ {
        expires 30d;
        add_header Cache-Control "public, immutable";
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-Frame-Options "DENY" always;
        add_header Referrer-Policy "no-referrer" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), usb=()" always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' http: https:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;
    }

    location /u1-configs/ {
        expires 7d;
        add_header Cache-Control "public";
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-Frame-Options "DENY" always;
        add_header Referrer-Policy "no-referrer" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), usb=()" always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' http: https:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
NGINX
pct push "$CTID" "$TMP_CONF" /etc/nginx/sites-available/default
pct exec "$CTID" -- nginx -t
pct exec "$CTID" -- systemctl reload nginx || pct exec "$CTID" -- systemctl restart nginx

echo "Installing the update command..."
TMP_UPDATE="$TMP_DIR/update"
{
  cat <<'UPDATER'
#!/usr/bin/env bash
# Updates the U1 Farbwerk files in this container from a GitHub release.
# Usage: update [RELEASE_TAG]   (default: latest)
set -euo pipefail

UPDATER
  printf 'REPO=%q\n' "$GITHUB_REPO"
  cat <<'UPDATER'
ASSET="u1-farbwerk-dist.tar.gz"
WEBROOT="/var/www/u1-farbwerk"
RELEASE="${1:-latest}"

case "$RELEASE" in
  -h|--help)
    cat <<EOF
Usage: update [RELEASE_TAG]

Downloads the latest (or the given) U1 Farbwerk release from GitHub,
verifies its SHA-256 checksum and replaces the files in $WEBROOT.

Examples:
  update            # latest release
  update v1.0.3     # specific release
EOF
    exit 0
    ;;
esac

if [[ "$RELEASE" != "latest" && ! "$RELEASE" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "Invalid release tag: $RELEASE" >&2
  exit 1
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Please run update as root." >&2
  exit 1
fi

for command in curl sha256sum tar; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Required command not found: $command." >&2
    exit 1
  fi
done

if [[ "$RELEASE" == "latest" ]]; then
  RELEASE_URL="https://github.com/$REPO/releases/latest/download"
else
  RELEASE_URL="https://github.com/$REPO/releases/download/$RELEASE"
fi

TMP_DIR="$(mktemp -d)"
STAGE="${WEBROOT}.new"
OLD="${WEBROOT}.old"
INSTALLED=0

cleanup() {
  local status=$?
  trap - EXIT
  if [[ "$INSTALLED" -ne 1 ]]; then
    if [[ -d "$OLD" && ! -e "$WEBROOT" ]]; then
      echo "Restoring the previous app files..." >&2
      mv "$OLD" "$WEBROOT" || true
    fi
  fi
  rm -rf "$STAGE" "$TMP_DIR"
  if [[ "$INSTALLED" -eq 1 ]]; then
    rm -rf "$OLD"
  fi
  exit "$status"
}
trap cleanup EXIT

echo "Downloading U1 Farbwerk ($RELEASE) from GitHub..."
curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 "$RELEASE_URL/$ASSET" -o "$TMP_DIR/$ASSET"
curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2 "$RELEASE_URL/$ASSET.sha256" -o "$TMP_DIR/$ASSET.sha256"
(
  cd "$TMP_DIR"
  sha256sum -c "$ASSET.sha256"
)

rm -rf "$STAGE"
mkdir -p "$STAGE"
tar -C "$STAGE" --no-same-owner --no-same-permissions -xzf "$TMP_DIR/$ASSET"
if [[ ! -f "$STAGE/index.html" ]]; then
  echo "The downloaded archive does not contain index.html. Nothing changed." >&2
  exit 1
fi

echo "Replacing the app files..."
if [[ -d "$WEBROOT" ]]; then
  rm -rf "$OLD"
  mv "$WEBROOT" "$OLD"
fi
if ! mv "$STAGE" "$WEBROOT"; then
  echo "Installing the new files failed, restoring the previous version." >&2
  if [[ -d "$OLD" && ! -e "$WEBROOT" ]]; then
    mv "$OLD" "$WEBROOT" || true
  fi
  exit 1
fi
INSTALLED=1
rm -rf "$OLD"

if command -v nginx >/dev/null 2>&1 && nginx -t >/dev/null 2>&1; then
  systemctl reload nginx >/dev/null 2>&1 || systemctl restart nginx >/dev/null 2>&1 || true
fi

echo "U1 Farbwerk updated to $RELEASE."
UPDATER
} > "$TMP_UPDATE"
# Install into /usr/bin so it is on PATH even in containers that do not
# include /usr/local/bin.
pct push "$CTID" "$TMP_UPDATE" /usr/bin/update
pct exec "$CTID" -- chmod 755 /usr/bin/update

IP_ADDRESS="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}')"
echo
echo "U1 Farbwerk $RELEASE is running in container $CTID."
if [[ -n "$IP_ADDRESS" ]]; then
  echo "Open: http://$IP_ADDRESS/"
  echo "For direct U1 sync (CORS on the stock U1), use a hostname ending in .lan/.local or localhost."
else
  echo "Open the container's IP address in your browser (DHCP may still be assigning it)."
fi
echo "Update later inside the container with: update"
echo "  (or from the Proxmox host: pct exec $CTID -- update)"
