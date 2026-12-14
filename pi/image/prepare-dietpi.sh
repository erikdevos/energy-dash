#!/bin/bash
# Maakt een kant-en-klare DietPi-image voor de Pi 1 met de energy-dash collector erin.
# Raakt GEEN SD-kaart aan: het werkt alleen op een kopie van het image-bestand op deze Mac.
#
#   pi/image/prepare-dietpi.sh /pad/naar/DietPi_RPi1-ARMv6-Trixie.img
#
# Uitvoer (in pi/image/out/, staat in .gitignore):
#   energydash-dietpi-rpi1.img   het image om te flashen
#   login.txt                    gegenereerd wachtwoord voor root/dietpi (chmod 600)
set -euo pipefail

IMG_SRC="${1:?Geef het pad naar het uitgepakte DietPi .img-bestand}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PI_DIR="$(cd "$HERE/.." && pwd)"
OUT="$HERE/out"
IMG="$OUT/energydash-dietpi-rpi1.img"
MNT="$(mktemp -d)"

[ -f "$IMG_SRC" ] || { echo "Niet gevonden: $IMG_SRC"; exit 1; }
case "$IMG_SRC" in *.img) ;; *) echo "Verwacht een .img-bestand"; exit 1 ;; esac

mkdir -p "$OUT"
cp "$IMG_SRC" "$IMG"

DISK=""
cleanup() {
  diskutil unmount "$MNT" >/dev/null 2>&1 || true
  [ -n "$DISK" ] && hdiutil detach "$DISK" >/dev/null 2>&1 || true
  rmdir "$MNT" 2>/dev/null || true
}
trap cleanup EXIT

# Alleen ons eigen kopie-bestand koppelen (geen echte schijf)
DISK="$(hdiutil attach -imagekey diskimage-class=CRawDiskImage -nomount "$IMG" | awk 'NR==1{print $1}')"
case "$DISK" in /dev/disk[0-9]*) ;; *) echo "Kon image niet koppelen"; exit 1 ;; esac
diskutil mount -mountPoint "$MNT" "${DISK}s1" >/dev/null
[ -f "$MNT/dietpi.txt" ] || { echo "dietpi.txt niet gevonden: is dit een DietPi-image?"; exit 1; }

PASSWORD="$(openssl rand -base64 32 | tr -dc 'A-Za-z0-9' | cut -c1-16)"

python3 - "$MNT/dietpi.txt" "$PASSWORD" <<'PY'
import re, sys
path, password = sys.argv[1], sys.argv[2]
settings = {
    "AUTO_SETUP_AUTOMATED": "1",
    "AUTO_SETUP_GLOBAL_PASSWORD": password,
    "AUTO_SETUP_TIMEZONE": "Europe/Amsterdam",
    "AUTO_SETUP_KEYBOARD_LAYOUT": "us",
    "AUTO_SETUP_NET_HOSTNAME": "energydash-pi",
    "AUTO_SETUP_SWAPFILE_SIZE": "0",          # geen swap op de SD-kaart (slijtage, 2 GB kaart)
    "CONFIG_SERIAL_CONSOLE_ENABLE": "0",
    "AUTO_SETUP_APT_INSTALLS": "python3 avahi-daemon",   # avahi: bereikbaar als energydash-pi.local
    "SURVEY_OPTED_IN": "0",
}
text = open(path, encoding="utf-8").read()
for key, value in settings.items():
    pattern = re.compile(r"^#?\s*" + re.escape(key) + r"=.*$", re.M)
    if not pattern.search(text):
        sys.exit("Instelling niet gevonden in dietpi.txt: " + key)
    text = pattern.sub(lambda m: key + "=" + value, text, count=1)
open(path, "w", encoding="utf-8").write(text)
PY

mkdir -p "$MNT/energydash/pi"
cp "$PI_DIR/collector.py" "$PI_DIR/smoketest.py" "$PI_DIR/energydash-collector.service" "$PI_DIR/config.example.env" \
   "$MNT/energydash/pi/"
cp "$PI_DIR/config.example.env" "$MNT/energydash/collector.env"
cp "$HERE/Automation_Custom_Script.sh" "$MNT/Automation_Custom_Script.sh"

# Controle: alles staat erin (wachtwoord niet tonen)
grep -E "^(AUTO_SETUP_AUTOMATED|AUTO_SETUP_TIMEZONE|AUTO_SETUP_NET_HOSTNAME|AUTO_SETUP_SWAPFILE_SIZE|CONFIG_SERIAL_CONSOLE_ENABLE|AUTO_SETUP_APT_INSTALLS|AUTO_SETUP_CUSTOM_SCRIPT_EXEC)=" "$MNT/dietpi.txt"
ls "$MNT/energydash" "$MNT/energydash/pi" "$MNT/Automation_Custom_Script.sh"

sync
umask 077
printf 'Gebruiker: root of dietpi\nWachtwoord: %s\nHost: energydash-pi.local\n' "$PASSWORD" > "$OUT/login.txt"
echo
echo "Klaar: $IMG ($(du -h "$IMG" | cut -f1))"
shasum -a 256 "$IMG"
