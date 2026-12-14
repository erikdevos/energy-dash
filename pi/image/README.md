# Pi 1 image (DietPi, past op een 2 GB SD-kaart)

`prepare-dietpi.sh` maakt van het officiële DietPi-image voor de Pi 1 (ARMv6, Trixie) een kant-en-klaar image met de energy-dash collector erin. Het script raakt geen SD-kaart aan; het werkt op een kopie van het image-bestand.

Wat het instelt:

- Volledig automatische eerste start (`AUTO_SETUP_AUTOMATED=1`): updates en installatie van `python3` en `avahi-daemon`, daarna draait `Automation_Custom_Script.sh`, dat de collector installeert en start.
- Tijdzone Europe/Amsterdam, hostname `energydash-pi` (bereikbaar als `energydash-pi.local`), ethernet via DHCP, geen swap (SD-slijtage), geen seriële console, logs in RAM (DietPi-standaard).
- Een gegenereerd wachtwoord voor `root` en `dietpi`, opgeslagen in `out/login.txt` (alleen jij kunt het lezen, staat in `.gitignore`). SSH-wachtwoordlogin blijft aan, zodat je niet buitengesloten raakt op een apparaat zonder scherm.

Het image staat na het draaien van het script in `out/energydash-dietpi-rpi1.img`.

## Flashen (doe je zelf, pas als je de oude kaart hebt geback-upt)

Het image is 979 MiB en past dus op de kaart van 1,97 GB. Bij de eerste start vult DietPi de kaart op met de rootpartitie.

Met Raspberry Pi Imager of balenaEtcher: kies "eigen image" en dan `energydash-dietpi-rpi1.img`. Of met `dd`; dat overschrijft een hele schijf, dus controleer eerst heel goed welk nummer de kaart heeft:

```bash
diskutil list external
```

Zoek de schijf met de naam `SD2GB` en een grootte van ongeveer 2 GB. Vervang `N` hieronder door het nummer dat je daar ziet (zie je meerdere externe schijven, stop dan en controleer opnieuw):

```bash
diskutil unmountDisk /dev/diskN
sudo dd if=pi/image/out/energydash-dietpi-rpi1.img of=/dev/rdiskN bs=4m status=progress
diskutil eject /dev/diskN
```

## Voor de eerste start: je instellingen invullen

Na het flashen heet de kaart op de Mac vermoedelijk `NO NAME` (de FAT-bootpartitie). Open daarop `energydash/collector.env` en vul in:

- `CHARGEE_HOST`: het IP-adres van de Sparky
- `WEATHER_LAT` en `WEATHER_LON`: voor het weer (leeg laten = geen weer)
- eventueel `PI_API_TOKEN`

Laat je dit leeg, dan start de collector toch; de API werkt, maar er wordt niets gemeten. Invullen kan ook later via SSH in `/etc/energydash/collector.env`, gevolgd door `systemctl restart energydash-collector`.

Zet de kaart in de Pi, sluit de netwerkkabel aan en daarna de stroom.

## Eerste start

De eerste start duurt op een Pi 1 lang (updates en installatie via internet, een kwartier of meer; hoeveel precies weet ik niet). Haal de stroom er niet af en wacht tot de Pi bereikbaar is:

```bash
ping energydash-pi.local
ssh root@energydash-pi.local
```

Werkt `.local` niet, zoek dan het IP-adres van de Pi in je router. Controleer daarna:

```bash
systemctl status energydash-collector
curl http://energydash-pi.local:8080/health
```

Verloopt de eerste start niet goed, dan staan de logs in `/var/lib/dietpi/logs/dietpi-firstrun-setup.log`.

Verder: zie `pi/README.md`, met de smoketest en de go/no-go-criteria voor de dagproef.

## Wat niet getest is

Ik heb het image niet op een echte Pi kunnen starten. Gecontroleerd is alleen dat de checksum van de download klopt, dat de instellingen in `dietpi.txt` en de bestanden op de bootpartitie in het image staan en dat de scripts syntactisch kloppen. Of de automatische eerste start volledig slaagt op jouw Pi 1, blijkt pas bij de eerste start.
