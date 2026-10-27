#!/usr/bin/env bash
# Install Toesighouer on a fresh server. Run this as root; upgrades go through the inbox at
# /srv/toesighouer/upgrade/ and never through this script.
set -euo pipefail

readonly ROOT=/srv/toesighouer
readonly SPOOL=/var/spool/toesighouer
readonly ETC=/etc/toesighouer
readonly ADMIN_GROUP=toesighouer-admin
readonly DATABASE=$ROOT/data/toesighouer.db

usage() {
    cat <<'USAGE'
Usage: install.sh TARBALL CHECKSUM --admin USER [--host HOST | --http-port PORT]

Install Toesighouer on a fresh server. TARBALL is a toesighouer-v<version>.tar.gz from a
GitHub release, and CHECKSUM is the .sha256 file beside it.

  --admin USER      the person's account, added to the toesighouer-admin group
  --host HOST       Toesighouer's host name, with a certificate from Caddy
  --http-port PORT  a local plain-HTTP port, for a server behind Tailscale

Run this as root. A second run only reports that Toesighouer is installed.
USAGE
}

die() {
    echo "install.sh: $*" >&2
    exit 1
}

tarball=""
checksum=""
admin=""
host=""
http_port=""

while [ $# -gt 0 ]; do
    case "$1" in
        --admin)
            [ $# -ge 2 ] || die "--admin needs a user"
            admin=$2
            shift 2
            ;;
        --host)
            [ $# -ge 2 ] || die "--host needs a host name"
            host=$2
            shift 2
            ;;
        --http-port)
            [ $# -ge 2 ] || die "--http-port needs a port"
            http_port=$2
            shift 2
            ;;
        -h | --help)
            usage
            exit 0
            ;;
        --*)
            die "unknown option $1"
            ;;
        *)
            if [ -z "$tarball" ]; then
                tarball=$1
            elif [ -z "$checksum" ]; then
                checksum=$1
            else
                die "unexpected argument $1"
            fi
            shift
            ;;
    esac
done

[ "$(id -u)" -eq 0 ] || die "run this as root, for example with sudo"

if [ -x "$ROOT/current/toesighouer" ]; then
    echo "Toesighouer is already installed."
    echo "To upgrade, copy the release tarball into $ROOT/upgrade/ first, then its .sha256 file, as the 'How do I upgrade it?' section of toesighouer/README.md shows."
    exit 0
fi

if [ -z "$tarball" ] || [ -z "$checksum" ]; then
    usage >&2
    die "give the release tarball and its checksum file"
fi
[ -f "$tarball" ] || die "$tarball is not a file"
[ -r "$checksum" ] || die "$checksum is not a readable file"
[ -n "$admin" ] || die "--admin names the person who may administer Toesighouer"
getent passwd "$admin" >/dev/null || die "the admin account $admin does not exist"

if [ -n "$host" ] && [ -n "$http_port" ]; then
    die "give either --host or --http-port, not both"
fi
if [ -z "$host" ] && [ -z "$http_port" ]; then
    die "give --host HOST or --http-port PORT for the Caddy site"
fi
case "$http_port" in
    *[!0-9]*)
        die "--http-port must be a number"
        ;;
esac

echo "Checking the checksum"
expected=$(awk 'NR == 1 { print $1 }' "$checksum")
expected=$(printf '%s' "$expected" | tr 'A-F' 'a-f')
actual=$(sha256sum "$tarball" | awk '{ print $1 }')
if [ "$expected" != "$actual" ]; then
    die "the checksum does not match: $checksum says $expected, $tarball is $actual"
fi

name=$(basename "$tarball")
tag=${name%.tar.gz}
if [ "$tag" = "$name" ]; then
    die "$tarball is not a .tar.gz release"
fi
case "$tag" in
    toesighouer-*) ;;
    *) die "name the tarball toesighouer-v<version>.tar.gz" ;;
esac

echo "Creating the toesighouer account and groups"
getent group toesighouer >/dev/null || groupadd --system toesighouer
if ! getent passwd toesighouer >/dev/null; then
    useradd --system --gid toesighouer --home-dir "$ROOT" --no-create-home \
        --shell /usr/sbin/nologin toesighouer
fi
getent group "$ADMIN_GROUP" >/dev/null || groupadd --system "$ADMIN_GROUP"
usermod -aG "$ADMIN_GROUP" "$admin"
getent passwd caddy >/dev/null || die "install Caddy first, so the caddy account can reach the socket"
usermod -aG toesighouer caddy

echo "Creating the folders"
install -d -o toesighouer -g "$ADMIN_GROUP" -m 0755 "$ROOT" "$ROOT/releases"
install -d -o toesighouer -g "$ADMIN_GROUP" -m 2770 "$ROOT/data" "$ROOT/backups" "$ROOT/upgrade"
# Each app's deploy job reaches its own folder through the spool root, but cannot list the rest.
install -d -o toesighouer -g toesighouer -m 0751 "$SPOOL"
install -d -o root -g toesighouer -m 0750 "$ETC"

echo "Unpacking $name into $ROOT/releases/$tag"
release=$ROOT/releases/$tag
rm -rf "$release"
install -d -o toesighouer -g "$ADMIN_GROUP" -m 0755 "$release"
tar -xzf "$tarball" -C "$release"
chown -R toesighouer:"$ADMIN_GROUP" "$release"
# The tarball's root entry carries the mode of the build's temporary folder, which is 0700.
chmod 0755 "$release"
chmod 0755 "$release/toesighouer"

echo "Writing $ETC/env"
install -m 0640 -o root -g toesighouer "$release/deploy/env.example" "$ETC/env"

echo "Creating the database"
runuser -u toesighouer -- "$release/toesighouer" migrate \
    --database-url "sqlite:$DATABASE?mode=rwc"

echo "Installing the systemd units"
shopt -s nullglob
units=("$release"/deploy/*.service "$release"/deploy/*.path "$release"/deploy/*.timer)
[ ${#units[@]} -gt 0 ] || die "the tarball's deploy/ folder holds no systemd units"
for unit in "${units[@]}"; do
    install -m 0644 "$unit" /etc/systemd/system/
done
systemctl daemon-reload

echo "Writing the Caddy site block"
mkdir -p /etc/caddy
if [ -n "$host" ]; then
    check_url="https://$host/healthz"
    address=$host
    site_directives=""
else
    check_url="http://127.0.0.1:$http_port/healthz"
    # Tailscale keeps the tailnet name in the Host header, so accept any host on the port and
    # listen on loopback only. Caddy's --host mode matches the name instead.
    address=":$http_port"
    site_directives="	bind 127.0.0.1"
fi
# A failed install run again must not add a second block, so skip the append on the marker.
if grep -qx '# Toesighouer' /etc/caddy/Caddyfile 2>/dev/null; then
    echo "The Caddyfile already has a Toesighouer block, leaving it as it is"
else
    {
        printf '\n# Toesighouer\n%s {\n' "$address"
        [ -z "$site_directives" ] || printf '%s\n' "$site_directives"
        printf '\treverse_proxy unix//run/toesighouer/toesighouer.sock\n}\n'
    } >>/etc/caddy/Caddyfile
fi

echo "Starting Toesighouer"
ln -sfn "releases/$tag" "$ROOT/current"
systemctl enable --now toesighouer.service
systemctl enable --now toesighouer-upgrade.path
systemctl enable --now toesighouer-backup.timer
systemctl enable --now caddy.service
# A restart, not a reload, so Caddy picks up its new toesighouer group membership.
systemctl restart caddy.service

echo
echo "Toesighouer $tag is installed."
echo "Check it with: curl $check_url"
echo "To upgrade, copy the release tarball into $ROOT/upgrade/ first, then its .sha256 file, as the 'How do I upgrade it?' section of toesighouer/README.md shows."
