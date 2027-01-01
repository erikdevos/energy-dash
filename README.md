# Energiedashboard

Speeltuin voor een all-electric huis met zonnepanelen. De saldering is gestopt op 1 januari 2027; je ziet wat stroom sindsdien kost met een dynamisch contract, hoe dat zich verhoudt tot de jaren ervoor, en wat een thuisbatterij, elektrische auto, isolatie of slimmer schakelen oplevert. Alles wordt per uur doorgerekend over een heel jaar.

**Probeer de demo: https://erikdevos.github.io/energy-dash/** — een verzonnen huishouden met nepdata, volledig in je browser. Er staat geen echte meterdata of persoonlijke informatie in deze repo.

## Zelf draaien met je eigen data

Je hebt Node.js nodig (versie 24 of nieuwer).

```bash
git clone https://github.com/erikdevos/energy-dash.git
cd energy-dash
npm install
cp .env.example .env     # vul in wat je hebt; alles is optioneel
npm run dev
```

Open http://localhost:5173. Zonder eigen data zie je meteen de demo; zodra je iets invult, gaat het dashboard met jouw gegevens rekenen:

- **Live meter:** zet het adres van je Chargee Sparky (P1) in `.env` als `CHARGEE_HOST`.
- **Adax-radiatoren en SolarEdge-omvormer:** optionele koppelingen, zie `.env.example`.
- **Nota's en maandcijfers:** zet je jaarnota's en maandverbruik als JSON in `data/` (`jaarnotas.json`, `maanden.json`; de voorbeeldbestanden `data/*.mock.json` laten het formaat zien). Alles in `data/` is privé en staat in `.gitignore`.
- **Je contract:** pas `src/model/profile.local.ts` aan (wordt bij `npm install` aangemaakt en staat ook in `.gitignore`).

Alles blijft op je eigen machine; er gaat niets naar een externe server behalve het ophalen van openbare weer- en prijsdata.

## Pi-collector (optioneel)

In `pi/` staat een los Python-script voor een Raspberry Pi (ook een oude) dat 24/7 de P1-meter van de Chargee Sparky uitleest en per minuut wegschrijft, ook als je laptop slaapt. Dit is een proof of concept; het dashboard leest die data nog niet zelf. Zie [pi/README.md](pi/README.md).

## Indeling

De onderdelen staan in een zijbalk (op een telefoon als scrollbare navigatie). Licht, donker of automatisch kies je onderin de zijbalk.

- **Overzicht:** één blok "Jouw situatie" met de kernzin en drie bedragen: de eindafrekening van het oude contract, wat je nu per jaar betaalt naast je voorschot, en wat het met je plannen wordt.
  - "Van saldering naar straks": van je kosten in 2026, via het einde van de saldering, naar een jaar met je plannen, met per plan wat het terugwint. Plannen zet je aan of uit met de knoppen erboven.
  - Slimme inzichten in gewone taal.
  - Waar je stroom naartoe gaat, als balken of treemap, nu en met je plannen.
- **Doel 2027:** van de extra kosten na de saldering naar zo weinig mogelijk, met batterijen en de volgorde van maatregelen.
- **Nu:** live meter met vermogen per fase en advies, wat je vandaag en morgen per uur betaalt en voor teruglevering krijgt, en "Slim inplannen" (beste starttijd voor vaatwasser, wasmachine en droger, als percentage goedkoper).
- **Verbruik:** verbruik per onderdeel per maand met een periodekeuze (ook over de jaarwisseling), als kolommen of treemap, model tegen meting per maand en het dagbeeld per uur.
- **Thuisbatterij:** lading, laden en leveren van de Indevolt, met het verloop per kwartier, het rendement per vermogen, de stand-by en de totalen per dag. Zonder koppeling staat er een duidelijk aangeduid voorbeeld.
- **Scenario's:** een heel jaar op je contract van nu, met de keuzes die al gemaakt zijn (airco, batterij) als basis, en daaronder schakelaars voor wat nog open is, met het effect per jaar en de terugverdientijd. Tarieven en andere aannames staan ingeklapt onderaan. De gekozen airco en batterij stel je in `src/model/profile.local.ts` in; Overzicht en Doel 2027 rekenen met dezelfde waarden (`src/model/keuzes.ts`).
- **Leveranciers:** je contract naast dat van andere aanbieders, zonder saldering.
- **Apparaten:** wat elk apparaat verbruikt, op welke fase(s) het hangt, dagbalans en Adax-metingen; de lijst ook als treemap.
- **Gegevens:** de eindafrekening van het oude contract, afstemming op jaarnota's en maanddata, bronnen en aannames.

## Starten

```bash
npm install
npm run dev
```

Open http://localhost:5173. `npm run dev` start twee processen: de API-server (poort 5174) en Vite.

## Demo-modus

Zonder eigen data toont het dashboard vanzelf een demo: een verzonnen huishouden, met een klein "demo"-label naast de naam in de zijbalk (met uitleg in de tooltip). Dat gebeurt als
de server geen eigen data vindt (geen `CHARGEE_HOST`, `ADAX_CLIENT_ID`, `SOLAREDGE_CLIENT_ID` of `INDEVOLT_HOST` in `.env`, en geen `data/jaarnotas.json`,
`maanden.json`, `dagen.json`, `meterstanden.json`, `aanbiedingen.json`, `apparaten.json` of opgeslagen meterdata) of als er geen server
bereikbaar is. Zet je data neer en herlaad, dan zie je je echte dashboard. Handmatig: `ENERGY_DEMO=1` voor de server, of `?demo` achter de URL.

De demo draait volledig in de browser: weer, zonopbrengst, prijzen en kwartierverbruik worden in `src/demo/` berekend en zijn bij elk bezoek
hetzelfde (vaste seed); "nu" en "vandaag" lopen wel mee met de klok. Alleen `data/leveranciers.json` (openbare marktgegevens) en
`data/apparaten.mock.json` (voorbeeldlijst) komen uit de repo. Alles in `data/` behalve die bestanden staat in `.gitignore`.

```bash
npm run dev:demo     # http://localhost:5180, altijd demo, naast je gewone dashboard
npm run build:demo   # statische demo in dist-demo/ (raakt dist/ niet aan)
npm run check:demo   # faalt als de demo de echte API-laag of waarden uit je eigen profiel bevat
```

Online zetten (GitHub Pages): Settings > Pages > Source = "GitHub Actions". `.github/workflows/demo.yml` bouwt, controleert en publiceert bij elke push naar `main`.

Je eigen contractkeuze en dergelijke staan in `src/model/profile.local.ts`. Dat bestand staat in `.gitignore`; `npm install` maakt het aan uit
`profile.example.ts`. De demo gebruikt `profile.demo.ts`. Nieuwe persoonlijke constanten horen in `profile.local.ts`, niet in de gedeelde code.
Een nieuw endpoint in `src/lib/api.ts` heeft ook een tegenhanger in `src/demo/api.ts` nodig, anders breekt de typecheck.

## Databronnen

| Bron | Wat | Status |
|---|---|---|
| EnergyZero API | EPEX day-ahead uurprijzen: de laatste 12 maanden (loopt mee met de kalender), 2023-2025 en vandaag en morgen | echt, gecachet in `data/cache/` |
| ACM | netbeheerkosten 2027 van Enexis, Liander en Stedin | vast in `src/model/defaults.ts`; kies je netbeheerder in `profile.local.ts` |
| PVGIS (EU JRC) | zonne-opwek per kWp en buitentemperatuur per uur | echt, gecachet |
| Chargee Sparky | live P1-meter (vermogen, meterstanden), historie per uur | live via `CHARGEE_HOST` in `.env`, anders mock |
| Greenchoice-jaarnota's | afname/teruglevering per jaar, tarieven, vaste kosten | `data/jaarnotas.json` (uit de PDF's in `data/jaarnotas/`), anders mock |
| Greenchoice-maanddata | afname/teruglevering per maand in kWh | `data/maanden.json` (overgenomen uit Mijn Greenchoice) |

### Chargee koppelen

De Sparky heeft een lokale API (`GET http://<host>/api/v1/data`, poort 80, geen token). Zet de host in `.env`:

```bash
cp .env.example .env
```

Vul `CHARGEE_HOST` in, bijvoorbeeld `sparky-<serienummer>.local` of het IP uit je router (`dns-sd -B _chargee_p1._tcp .` vindt hem ook). Afname en teruglevering komen uit het DSMR-telegram (1.7.0 en 2.7.0), dus het teken van `active_power_w` maakt niet uit. Documentatie: [Sparky Local API](https://support.chargee.energy/en/articles/14525475-how-do-i-use-sparky-s-local-api).

### Meterdata opslaan

De Sparky bewaart zelf geen historie, dus we meten zelf. Elke 10 seconden wordt de meter uitgelezen. Per kwartier komt er een regel bij in `data/p1/JJJJ-MM.jsonl` met:
- afname en teruglevering, gesplitst in normaal en dal;
- het piekvermogen;
- de meterstanden.

Daarnaast komt er per minuut en per fase een regel bij in `data/p1/minuut/JJJJ-MM-DD.jsonl`, bedoeld om apparaten te herkennen aan hun vermogen en tijdstip: gemiddelde afname en teruglevering per fase (L1 tot L3), de gemiddelde spanning, de hoogste piek en de meterstanden aan het eind van de minuut. De volgorde van de velden staat bovenaan `server/minutestore.ts`. Dit is ongeveer 130 kB per dag.

Er wordt niets weggegooid. Lag de meting stil, dan legt de eerste nieuwe meting het hele gat vast als één regel (`gap: true`): de kWh kloppen dan nog steeds, alleen niet per kwartier.

Meten gebeurt alleen zolang er een proces draait. Dat kan op twee manieren:
- **Het dashboard zelf:** `npm run dev`.
- **De losse collector:** `npm run collect`. Hiervoor hoeft het dashboard niet open. Hij haalt ook het Adax-verbruik op als je dat hebt ingesteld.

Er verzamelt altijd maar één proces tegelijk. De andere leest mee en neemt het over zodra het eerste stopt.

Om de collector altijd te laten draaien zolang de Mac aan staat, staat er een launchd-bestand klaar in `scripts/launchd/`; installatie-instructies staan in het bestand zelf. Wil je ook meten als de Mac uit staat, dan heb je een apparaat nodig dat altijd aan is, zoals een Raspberry Pi of NAS met Node 22, of Home Assistant met de officiële Chargee-integratie.

### Verwarming (Adax)

De tab Verwarming laat het verbruik van je Adax-radiatoren per kwartier of per uur zien, met de kamertemperatuur erbij. Adax geeft zelf alleen dagtotalen van de laatste zeven dagen, dus de reeks per kwartier komt uit eigen metingen:
- Het dashboard (of `npm run collect`) leest de radiatoren elke minuut uit, net voor de hele minuut. De teller van Adax loopt binnen het klokuur op en wordt door de cloud maar om de paar minuten ververst, dus we bewaren elke nieuwe waarde met zijn eigen tijdstip. Draaien dashboard en collector tegelijk, dan meet er per minuut maar één (claimbestanden in `data/adax/claim/`). Geeft Adax een 429, dan wachten we 10 minuten.
- Elke meting blijft bewaard in `data/adax/uur.json`; kamertemperatuur en ingestelde temperatuur komen bij elke verandering, en anders om de vijf minuten, in `data/adax/klimaat/jjjj-mm.jsonl`.
- Een kwartier waarvan we geen meting hebben blijft een gat. De pagina legt de dagtotalen van Adax naast wat de kwartieren optellen, zodat zichtbaar is wat ontbreekt.
- Het dashboard moet minstens één keer per week draaien, anders valt een dag uit het zevendagenvenster van Adax.
- Gaten in de kwartieren worden aangevuld met een **schatting** (`server/adaxestimate.ts`), die los van de metingen bewaard en gestreept getoond wordt (velden `est` en `es` naast `wh` en `st` in `/api/adax/kwartieren`). Waar Adax een dagtotaal heeft (04:00 tot 04:00), verdelen we wat het dagtotaal meer meldt dan we gemeten hebben over de ontbrekende kwartieren, volgens het gebruikelijke dagverloop van die radiator. Zonder dagtotaal volgt de schatting dat dagverloop op het niveau van de gemeten kwartieren van die dag; een dag zonder één meting en zonder dagtotaal krijgt niets. Het dagverloop komt alleen uit metingen, nooit uit eerdere schattingen, en de gemiddelde dag gebruikt alleen metingen; het overzicht per dagdeel telt schattingen mee en toont ≈ als meer dan een kwart geschat is.
- Per minuut (de knop "Per minuut" bij "Een dag onder de loep", via `/api/adax/minuten?d=jjjj-mm-dd`) combineren we twee bronnen: de Adax-teller bepaalt de hoeveelheid energie per kwartier, de P1-minuutdata (`data/p1/minuut/`) bepaalt in welke minuten die werd afgenomen. Per radiator zoeken we zelf de P1-fase die het best bij de teller past; alleen bij een correlatie van minstens 0,5 op kwartierniveau gebruiken we de timing van P1, anders verdelen we het kwartier gelijkmatig. Elk kwartier klopt zo met Adax. Kwartieren zonder Adax-meting maar met P1 worden als schatting getoond.

De kaart "Verbruik per dag" gebruikt de dagtotalen van Adax zelf, dus die klopt ook als de laptop sliep. Een dag zonder bewaard dagtotaal blijft leeg. In euro's rekent hij tot de einddatum van je contract met je vaste tarief, daarna met de dynamische uurprijs (`/api/prices/uren`), gewogen naar het gemeten verbruik per uur.

### Waar blijft de stroom

Bovenaan de tab Verbruik staat het huisverbruik per week (kWh per dag), verdeeld in wat we meten (de Adax-radiatoren per kamer, uit hun dagtotalen) en wat we afleiden: de basis, aangenomen op het gemiddelde huisverbruik van juni tot en met augustus, en de rest als verschil. Gemeten posten staan effen, afgeleide gestreept. Het huisverbruik komt uit de meterstanden en de opwek van de omvormer. Het is bewust per week: per dag schommelt het verschil te veel, omdat de Adax-dag van 04:00 tot 04:00 loopt en de standen van de leverancier op hele kWh zijn afgerond.

### Kosten per maand

De kaart "Wat kost elke maand echt?" op het Overzicht rekent de laatste twaalf kalendermaanden na bij je contract van nu, tegen de beursprijs van elk uur en zonder saldering, en zet er je voorschot naast (`src/model/maandkosten.ts`). Maanden van voor de ingangsdatum zijn nagerekend met de tarieven van 2027; bovenaan staat wat je sinds de ingangsdatum echt kwijt bent. De kWh per dag komen uit de meterstanden, en voor de dagen daarna uit de P1-meter. Uren waarin de P1-meter niet liep, krijgen wat er van die dag overblijft, apart voor normaal en dal, verdeeld naar je gemiddelde dagverloop en de zon. Welk deel echt per uur gemeten is, staat onder de grafiek en in de tabel. Narekenen: `npx tsx scripts/check-maandkosten.ts` terwijl het dashboard draait.

### Jaren naast elkaar, per seizoen

De kaart bovenaan de tab Verbruik zet maximaal vier jaren naast elkaar: afname, huisverbruik, opwek of teruglevering per seizoen (`src/model/seizoenen.ts`). Loopt een seizoen nog, dan tellen alle jaren tot en met dezelfde datum. Een periode waarvan minder dan 95% van de dagen gemeten is, blijft weg. Daaronder staat wat elk jaar bij je gekozen contract zou kosten tegen de prijzen van de laatste twaalf maanden: de kWh van elke maand maal de gemiddelde prijs van die maand uit de kaart "Wat kost elke maand echt?". Dat is een schatting, bedoeld om het verschil in verbruik te zien zonder het verschil in prijs.

### Winterrisico en Daikin

De kaart "Wat als de winter tegenvalt?" op het Overzicht rekent de laatste twaalf maanden na met de gemiddelde prijzen uit je Zonneplan-aanbod (afname, teruglevering incl. zonnebonus, vaste kosten; energiebelasting en netbeheer zijn die van 2027) en vervangt de winterperiode (1 november tot nu) door die van eerdere jaren. Zo zie je hoeveel een winter met meer afname kost, en hoeveel achterstand je op het voorschot opbouwt. Het rekent met vaste gemiddelden per kWh, dus zonder prijsverschil per uur. Het standaardplan Airco gaat uit van een Daikin in de woonkamer die 85% van de woonkamerradiator overneemt: 55% van de radiatorwarmte (de woonkamer is ca. 65% van de gemeten Adax-stroom), SCOP 4,0. De mobiele airco zit al in het gemeten zomerverbruik; het plan "Koelen" telt alleen extra koeling.

### Tweede P1-meter (Zonneplan Connect)

De tab P1-meters legt een Zonneplan Connect naast de Sparky: beide meters bovenaan, daaronder de verschillen per dag en per uur, de meterstanden en de fasen. Beide lezen dezelfde slimme meter uit, dus dit controleert of het dashboard niets mist, niet of de slimme meter goed meet. Uren waarin de Sparky niet werd uitgelezen (laptop in slaap) staan er met alleen het cijfer van Zonneplan.

- De Connect heeft voor zover bekend geen lokale API. `server/zonneplan.ts` leest de uurcijfers terug via de API van de Zonneplan-app. Die is **onofficieel** en kan veranderen; de vorm komt uit de open integratie `fsaris/home-assistant-zonneplan-one`.
- Koppelen doe je zelf, eenmalig: `npm run zonneplan:login`. Je e-mailadres wordt niet bewaard; de toegangssleutel staat in `data/zonneplan/koppeling.json` (niet in git, alleen voor jou leesbaar). Verwijder dat bestand om te ontkoppelen.
- Elke 10 minuten halen we vandaag op, en oudere dagen (tot 30 dagen terug) tot ze ruim na afloop compleet zijn. De koppeling leest alleen.
- Vergelijken gaat op meterstanden: tussen twee hele uren waarvan we de stand kennen, klopt het totaal ook als er daartussen niet gemeten is.
- De uurcijfers verdelen ook de meetgrafiek op de tab Nu (`fillHours` in `server/p1store.ts`): elk uur dat Zonneplan kent krijgt dat totaal, de vorm binnen het uur blijft van de Sparky. Dat gebeurt alleen bij het uitlezen; de opgeslagen metingen in `data/p1/` blijven ongewijzigd. Zonder koppeling wordt een gat gelijkmatig verdeeld, zoals voorheen.

De meetgrafiek toont ook euro's (`src/lib/usageCost.ts`), met dezelfde regels als het model: tot de einddatum van je contract je vaste tarief met saldering, daarna je dynamische contract. Daar telt de beursprijs van het uur. Vaste kosten zitten er niet in.

### Thuisbatterij (Indevolt)

De tab Thuisbatterij leest een Indevolt uit via zijn lokale HTTP-API (poort 8080, zelf aan te zetten in de Indevolt-app). Geef de batterij in je router een vast IP-adres, zet dat als `INDEVOLT_HOST` in `.env` en herstart het dashboard en de collector. Zonder `INDEVOLT_HOST` toont de tab een verzonnen voorbeeld (`src/demo/battery.ts`); dat wordt nergens bewaard en telt nergens in mee.

- Het proces dat de P1-meter verzamelt, leest ook de batterij uit, elke 10 seconden met één vraag (`INDEVOLT_POLL_SECONDS` past dat aan, minimaal 5). De metingen staan in `data/indevolt/` (niet in git): per kwartier de lading en het gemiddelde vermogen, per dag geladen en geleverd uit de tellers van de batterij. Wat er tijdens een gat in de meting bijkwam, telt bij de dag waarop de meting weer begint.
- Rendement per vermogen en stand-by (`server/batterijmeting.ts`, bewaard in `data/indevolt/meting.json`, getoond over 30 dagen). Het rendement vergelijkt per vermogensklasse het vermogen aan het stopcontact met dat van de accu, alleen in metingen waarin het vermogen vrijwel gelijk bleef. Stand-by is wat de batterij in rust van het net vraagt, plus wat de lading zakt in rustperiodes van ruim 3 uur. Nog niet op een echt apparaat gecontroleerd.
- **Alleen lezen.** `server/indevolt.ts` bevat bewust geen schrijfopdrachten: de batterij regelt zichzelf.
- De datapunten komen uit de open client `indevolt-api` en de Home Assistant-integratie, voor de SolidFlex 2000 en 3000. Op een SolidFlex 3600 AC zijn ze nog niet gecontroleerd. Een datapunt dat ontbreekt, verschijnt als onbekend.

### Wasdroger (AEG)

Op de tab Apparaten staat de kaart Wasdroger: of hij draait, hoe vaak (vandaag, deze week, maand en jaar, en per dag, week of maand in een grafiek) en een schatting van het verbruik per beurt. De koppeling is de gratis Electrolux Group API (developer.electrolux.one): maak daar met je AEG-account een API-sleutel en een access- en refresh-token en zet ze in je lokale `.env` als `AEG_API_KEY`, `AEG_ACCESS_TOKEN` en `AEG_REFRESH_TOKEN`. Het dashboard en de collector meten dan elke minuut de status (één proces per minuut, via een claimbestand) en bewaren de wisselingen in `data/electrolux/` (niet in git). Een refresh-token werkt maar één keer: het nieuwe paar wordt in `data/electrolux/tokens.json` bewaard (alleen leesbaar voor jou) voordat het gebruikt wordt. Zet je nieuwe tokens in `.env`, dan begint de koppeling opnieuw. Zonder refresh-token werkt het tot het access token verloopt (ongeveer twaalf uur).

De droger meldt geen energie of vermogen. Het verbruik is daarom een schatting uit de P1-minuutdata: het gemiddelde vermogen van de fase die tijdens de beurt het meest stijgt, min de mediaan van de rustige minuten ervoor en erna (`server/dryerenergy.ts`). Radiatoren, boiler en inductieplaat op dezelfde fase maken dat onzuiver, dus elke beurt krijgt een kwaliteit (redelijk zeker of ruw). Beurten die de teller in de droger telde maar die we niet zagen draaien (laptop in slaap) staan apart als "niet gezien". Het verbruik per beurt vóór de eerste meting is niet te achterhalen. `scripts/electrolux-probe.ts` en `scripts/electrolux-watch.ts` zijn de verkenningsscripts.

### Jaarnota's

De PDF's staan in `data/jaarnotas/`, de relevante cijfers in `data/jaarnotas.json`: kWh, tarieven, vaste kosten en meterstanden, zonder naam, adres of IBAN. Beide staan in `.gitignore`. Bij een nieuwe nota voeg je een blok toe aan `notas`. Heb je de jaaropbrengst van je omvormer, zet die dan als `opwekOmvormer` bij de nota: dan is de opwek gemeten in plaats van geschat.

Gefactureerde termijnen (uit de termijnnota's in `data/jaarnotas/termijnen/`) staan onder `termijnen`. De eindafrekening telt die als betaald; voor maanden zonder termijnnota rekent hij met `contract.termijnbedrag`.

De kaart "Eindafrekening" op Gegevens (`src/model/settlement.ts`) neemt de meterstand op de einddatum van het oude contract (`/api/meterstand?t=...`) min de eindstand van de laatste nota. Is er rond middernacht niet gemeten, dan rekent de server terug vanaf de eerstvolgende meting, met de uurcijfers van de tweede meter; de standen staan dan als "ca." op het scherm. Zonder meterdata valt de kaart terug op het model. Voeg je de eindnota toe aan `notas`, dan verdwijnt de kaart.

Met een volledig kalenderjaar in `data/maanden.json` ("Maanden 2025") kloppen de jaartotalen exact, en bepaalt het seizoenspatroon hoeveel van het verbruik verwarming is. In "Stroom per maand" staan de gemeten maanden als streepjes naast het model. Nieuwe maanden voeg je gewoon toe aan dat bestand.

Het dashboard stemt opwek en verbruik zo af dat afname én teruglevering van de gekozen nota kloppen. Na een wijziging in ligging, locatie of weerjaar gebeurt dat opnieuw. Na het aanpassen van het aantal panelen of het vermogen per paneel doe je het via de knop in het jaarnota-paneel.

## Structuur

- `server/`: Node-server zonder dependencies (draait TypeScript direct), haalt prijzen en PVGIS op en leest de Sparky uit.
- `src/model/`: het rekenmodel. Het is los te testen met `npm run check` en `npx tsx scripts/check-notas.ts`.
  - `profiles.ts`: verbruiksvormen.
  - `simulate.ts`: uur-simulatie met batterij, auto en afschakelen.
  - `costs.ts`: kosten met en zonder saldering.
  - `defaults.ts`: tarieven met bron.
- `src/components/`: het dashboard; grafieken zijn eigen SVG-componenten.
- `src/index.css` en `src/styles/modern.css`: de opmaak. `modern.css` is de moderne laag (kleuren, zijbalk, kaarten) en komt als laatste, bovenop `index.css`.

## Belangrijkste aannames

Alle aannames en bronnen staan ook onderaan in het dashboard.

- Verbruiksprofielen zijn gemodelleerd, niet gemeten. Zodra er een paar weken Chargee-historie is, kunnen ze daarop worden afgesteld.
- Het slim laden van de auto kent prijzen en zon 24 uur vooruit. De slimme batterij plant met de prijzen en de zon van het hele jaar vooraf (dynamisch programmeren, inclusief rendement en vermogen). Dat is optimistisch: een echte batterij kent de toekomst niet.
- Het oude contract en de eindafrekening rekenen met de tarieven van de laatste jaarnota; je contract van nu met de tarieven uit `ZONNEPLAN` in `src/model/defaults.ts`. Controleer die met je eigen contract.
- Zonneplan rekent per kwartier af, het dashboard met het gemiddelde per uur. De nota wijkt daardoor iets af.
- Energiebelasting 2027 is € 0,1065 per kWh en de vermindering € 628,69, allebei incl. btw (Belastingplan 2027, aangenomen op 15 december 2026).
