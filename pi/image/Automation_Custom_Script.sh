#!/bin/bash
# Draait één keer na de eerste setup van DietPi (AUTO_SETUP_CUSTOM_SCRIPT_EXEC=0, bestand staat in /boot).
# Zet de Pi-collector klaar: gebruiker, bestanden, configuratie en systemd-dienst.
# Log: /var/lib/dietpi/logs/dietpi-firstrun-setup.log
set -eu

SRC=""
for d in /boot/energydash /boot/firmware/energydash; do
  [ -d "$d" ] && SRC="$d" && break
done
[ -n "$SRC" ] || { echo "energydash-map niet gevonden op de bootpartitie"; exit 1; }

id energydash >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin energydash

mkdir -p /opt/energydash/pi /etc/energydash /var/lib/energydash
cp "$SRC"/pi/collector.py "$SRC"/pi/smoketest.py /opt/energydash/pi/
cp "$SRC"/pi/energydash-collector.service /etc/systemd/system/

# Jouw eigen instellingen (CHARGEE_HOST enz.) blijven staan als ze er al zijn
if [ ! -f /etc/energydash/collector.env ]; then
  if [ -f "$SRC/collector.env" ]; then
    cp "$SRC/collector.env" /etc/energydash/collector.env
  else
    cp "$SRC/pi/config.example.env" /etc/energydash/collector.env
  fi
fi
chown root:energydash /etc/energydash/collector.env
chmod 640 /etc/energydash/collector.env
chown -R energydash:energydash /var/lib/energydash

systemctl daemon-reload
systemctl enable --now energydash-collector.service
echo "energydash-collector geinstalleerd en gestart"
