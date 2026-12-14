# Pi-collector (proof of concept)

Een los Python-script voor een oude Raspberry Pi (ook een Pi 1) dat 24/7 meet, ook als de laptop slaapt. Dit is **fase 0**: het bewijst dat de Pi het aankan. Het dashboard gebruikt het nog niet.

Het meet twee dingen:

- **P1 via de Chargee Sparky**: elke 10 s, per minuut samengevat in exact hetzelfde regelformaat als `server/minutestore.ts` (`data/p1/minuut/JJJJ-MM-DD.jsonl`, lokale dag).
- **Weer via Open-Meteo**: elk uur, vooral om te zien of HTTPS/TLS op de Pi soepel werkt.

Alleen de Python-standaardbibliotheek, geschreven voor Python 3.7 of nieuwer. Geen pip, geen Node.

## Stap 1: de Pi voorbereiden

1. Flash **Raspberry Pi OS Lite (32-bit)** met de Raspberry Pi Imager. Zet SSH aan en kies je tijdzone (Europe/Amsterdam).
2. Geef de Pi een vast IP-adres in je router (DHCP-reservering) en sluit hem met de kabel aan op de switch.
3. Controleer de tijd: `timedatectl`. De Pi 1 heeft geen klok met batterij; zonder netwerktijd (NTP) lopen de tijdstempels fout.

## Stap 2: eerst de smoketest (go/no-go voor TLS)

Kopieer de map `pi/` naar de Pi (bijvoorbeeld `scp -r pi <gebruiker>@<ip-van-de-pi>:~/`) en draai:

```bash
CHARGEE_HOST=<ip-van-de-sparky> python3 ~/pi/smoketest.py
```

Hij toont de Python- en OpenSSL-versie, en per HTTPS-bron de tijd voor DNS, TCP en TLS. De grens uit het plan is een TLS-handshake onder de 5 seconden. Mislukt TLS volledig, dan is de OS-image te oud (CA-certificaten of OpenSSL) en kijken we eerst naar een nieuwere image. Stuur me de uitvoer; die bepaalt of we doorgaan.

## Stap 3: installeren als dienst

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin energydash
sudo mkdir -p /opt/energydash /etc/energydash
sudo cp -r ~/pi /opt/energydash/
sudo cp ~/pi/config.example.env /etc/energydash/collector.env
sudo chmod 600 /etc/energydash/collector.env
sudo nano /etc/energydash/collector.env   # vul CHARGEE_HOST, WEATHER_LAT/LON in
sudo cp ~/pi/energydash-collector.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now energydash-collector
```

Het bestand `/etc/energydash/collector.env` bevat jouw eigen waarden en hoort nooit in git (de repo is publiek). Als `PI_API_TOKEN` is ingevuld, moet elk verzoek `Authorization: Bearer <token>` meesturen.

Logs bekijken: `journalctl -u energydash-collector -f`. Metingen staan in `/var/lib/energydash/`.

## Stap 4: uitlezen vanaf de Mac

```bash
curl http://<ip-van-de-pi>:8080/health
curl http://<ip-van-de-pi>:8080/manifest
curl -i "http://<ip-van-de-pi>:8080/files/p1/minuut/2026-11-17.jsonl?offset=0"
```

- `/health`: laatste meting per bron, aantal gelukte en mislukte polls, uptime, load, vrij geheugen en schijfruimte.
- `/manifest`: lijst van bestanden met grootte en wijzigtijd.
- `/files/<pad>?offset=N`: inhoud vanaf byte `N`, afgekapt op de laatste volledige regel (max. 1 MB per verzoek). De header `X-Next-Offset` geeft het volgende startpunt; zo haal je alleen nieuwe regels op, zonder dubbelen.

De API is alleen-lezen, serveert alleen `.jsonl`-bestanden binnen de datamap en hoort alleen op je eigen netwerk te staan (zet geen poort open naar buiten).

## Wat we meten in de dagproef

Laat het 24 uur draaien en kijk dan naar `/health` en de bestanden. Het plan hanteert deze go/no-go-grenzen:

- TLS-handshake onder 5 s.
- Gemiddelde load onder 0,5 (`load` in `/health`) en ruim genoeg geheugen.
- Meer dan 99% van de P1-polls gelukt en ongeveer 1440 minuutregels per dag.
- Na stroom uit/aan en kabel eruit/in herstelt het proces vanzelf.

Dat 10 s pollen op een Pi 1 soepel gaat, is nu een aanname. De dagproef moet het laten zien.

## Tests (op de Mac of de Pi)

```bash
python3 -m unittest discover -s pi/tests -v
```

Ze gebruiken een nepte Sparky op localhost en een verzonnen telegram.

## Bewust nog niet gedaan

Kwartierwaarden (`p1store`-formaat), Adax, prijzen, de koppeling met het dashboard en de Mac-sync. Die komen pas na een go op deze proef.
