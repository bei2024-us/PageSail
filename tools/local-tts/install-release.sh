#!/bin/sh
set -eu
# Usage: sudo sh install-release.sh RELEASE (new release directory per installation).
release=${1:?provide release name}
case "$release" in *[!a-zA-Z0-9_-]*|'') exit 2;; esac
src=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
base=/opt/pagesail-tts
target=$base/$release
install -d "$base"
mkdir "$target"
install -m 644 "$src"/service.py "$src"/access.py "$src"/run.py "$src"/requirements.txt "$target/"
python3 -m venv "$target/.venv"
"$target/.venv/bin/pip" install -r "$target/requirements.txt"
id pagesail-tts >/dev/null 2>&1 || useradd --system --home-dir /var/lib/pagesail-tts --shell /usr/sbin/nologin pagesail-tts
install -d -m 750 -g pagesail-tts /etc/pagesail-tts
install -d -m 700 -o pagesail-tts -g pagesail-tts /var/lib/pagesail-tts
if [ ! -f /etc/pagesail-tts/service.env ]; then
  sed 's@^TTS_ACCESS_DB=.*@TTS_ACCESS_DB=/var/lib/pagesail-tts/access.sqlite3@' "$src/service.env.example" > /etc/pagesail-tts/service.env
  chown root:pagesail-tts /etc/pagesail-tts/service.env
  chmod 640 /etc/pagesail-tts/service.env
fi
ln -sfn "$target" "$base/current.new"
mv -Tf "$base/current.new" "$base/current"
install -m 644 "$src/pagesail-tts.service" /etc/systemd/system/
systemctl daemon-reload
echo "Configure /etc/pagesail-tts/service.env and start pagesail-tts.service"
