# PILSEN TACTICAL DISPATCH

3D cyber-dispečink Plzně nad **reálnými daty**: živé polohy vozidel PMDP,
oficiální databáze zastávek s odjezdovými tabulemi, sdílená elektrokola
Pilsen Bike se stavem baterie a dojezdem, živé městské webkamery
a multimodální plánovač, který počítá se skutečným zpožděním spojů.

```
MapLibre GL (3D zástavba, vektorové dlaždice)
      + deck.gl (vozidla, stopy, predikce, heatmapa, trasy)
      + vlastní engine (interpolace pohybu, multimodální routing)
```

---

## Rychlý start

```bash
npm install
npm run dev          # http://localhost:5173
```

Build a náhled produkční verze:

```bash
npm run build
npm run preview      # http://localhost:4173
```

Aplikace se rozjede **bez jediného API klíče a bez proxy**. Pro velkoplošnou
obrazovku přidej `?kiosk=1` — přeskočí úvodní obrazovku.

---

## Datové zdroje — vše reálné a veřejné

Klíčové zjištění při stavbě: všechny potřebné zdroje jsou veřejné a posílají
`Access-Control-Allow-Origin: *`, takže je prohlížeč čte přímo.

| Zdroj | Endpoint | Co dává |
|---|---|---|
| **Živý provoz PMDP** | `jizdnirady.pmdp.cz/signalr` — hub `provozHub` | polohy ~110–130 vozidel, azimut, zpoždění, linka, kurz, poslední a následující zastávka, nízkopodlažnost, klimatizace |
| **Zastávky PMDP** | `GET /zastavky/zastavky` | 325 zastávek: název (žádná bez názvu), souřadnice sloupků, **bezbariérovost**, kompletní seznam obsluhujících linek se směry |
| **Odjezdová tabule** | `POST /odjezdy/vyhledat` | živé odjezdy se **zpožděním**, celá trasa každého spoje se všemi zastávkami a časy |
| **Vedení linek** | `POST /provoz/linkovevedeni` | oficiální geometrie tratí po úsecích + zastávkové sloupky s azimutem |
| **Trasa spoje** | `POST /provoz/trasaspoje` | přesná trasa konkrétního vozu (pro Target Tracking a snap na trasu) |
| **Pilsen Bike** | `pmdpbike.admin.freebike.com/api/gbfs/v30` | **GBFS 3.0**: 151 stanovišť, ~290 elektrokol, u každého `current_range_meters` (a `current_fuel_percent`, který je ale
jen totéž číslo v procentech) |
| **Zóny kol** | `/gbfs/v30/geofencing_zones` | 3 zákazové zóny + provozní oblast systému |
| **Infotexty zastávek** | `POST /odjezdy/infotextyzastavky` | výluky a dočasné změny u konkrétní zastávky |
| **Webkamery** | `cdn.streaming.cesnet.cz` / `wowza2.plzen.eu` | 12 **živých HLS streamů** městského kamerového systému |
| **POI + podklad** | Overpass, OpenFreeMap, Nominatim | obchody, úřady, ZČU, nemocnice; vektorové dlaždice |

Naměřeno při ověření z prohlížeče: `STOPS 325 · DEPARTURES ok · LINE 38 sekcí ·
PATH 17 zastávek/130 bodů · SIGNALR 108 vozidel · BIKES 151 stanovišť/291 kol,
Ø baterie 47 % · CAMS 12/12 živých` — bez jediné CORS chyby.

### Dvě věci, které bylo nutné obejít

1. **CORS preflight.** POSTy s JSON tělem prohlížeč nepustí: server odpovídá
   na `OPTIONS` redirectem a přesměrování na preflightu je zakázané. Řešeno
   posíláním jako `application/x-www-form-urlencoded` s tečkovou notací
   (`Stop.StopId=46`) — to je „simple request“, projde bez preflightu
   a ASP.NET si vnořené objekty naváže sám.
2. **SignalR 2.x.** PMDP jede na starém ASP.NET SignalR bez ESM klienta.
   V `PmdpService` je proto vlastní long-polling klient na ~120 řádcích
   (`negotiate → connect → start → Registrace → poll`), s watchdogem
   a automatickým obnovením spojení.

### Co se nepublikuje

- **Obsazenost vozidel** PMDP nezveřejňuje — v telemetrii proto není a nic se
  nedomýšlí.
- **Rychlost vozidel** feed také neposílá; dopočítává se z posunu mezi
  hlášeními a je tak označená v UI.
- **Zpoždění** je v minutové rezoluci (přepočítané na sekundy).
- **Vlaky ČD / RegioJet a Arriva** nemají veřejný feed — v aplikaci nejsou.
  Dispečink zobrazuje městskou dopravu PMDP.

---

## Co je v aplikaci

### 3D dispečerský model

- Plzeň v 3D, střed na náměstí Republiky, nakloněná kamera, extrudovaná zástavba.
- Vozidla jako **procedurální 3D modely podle druhu dopravy**: tramvaj je
  článková s měchovým kloubem a sběračem, trolejbus má dvě sběrací tyče dozadu,
  autobus klimatizaci na střeše. Rozměry odpovídají skutečným vozům; od zoomu
  15,4 je měřítko 1:1, z dálky se model nadsazuje.
- Trasy linek podle oficiálního vedení PMDP (240 úseků).

### Target tracking

Klik na vozidlo otevře telemetrii: rychlost, kurz, zpoždění v sekundách,
zda vůz jede po známé trase spoje, seznam následujících zastávek s časy
posunutými o aktuální zpoždění, evidenční číslo, nízkopodlažnost, klimatizace.
`F` zapne third-person follow cam.

### Zastávky s živou tabulí

Klik na zastávku ukáže odjezdovou tabuli, která se sama obnovuje po 30 s:
linka, cíl, čas, zpoždění v minutách i sekundách, „za X min“, noční linka,
vysokopodlažní spoj. Vedle toho kompletní seznam obsluhujících linek se všemi
směry a informace o bezbariérovosti.

### Zóny Pilsen Bike a hranice provozní oblasti

Feed `geofencing_zones` nese dvě věci a obě jsou závazné:

- **Provozní oblast** — polygon o 106 bodech kolem Plzně. `global_rules`
  mají mimo zóny **všechno zakázané** (`ride_start`, `ride_end`
  i `ride_through`), takže za hranicí se nesmí ani jet, nejen zaparkovat.
  V mapě je hranice vykreslená výrazným obrysem a okolí ztlumené, aby bylo
  na první pohled vidět, kam až se smí. Limit systému je 25 km/h.
- **3 zákazové ostrůvky uvnitř** (Teplárna+OCÚ Západ, Hl.n. 01, Hl.n. 02) —
  červené plochy s popiskem, zákaz jízdy i vrácení.

Plánovač hlídá **celou jízdu, ne jen její konce**: při hledání vzorkuje
spojnici mezi stanovišti, u vybraného itineráře pak projde skutečnou trasu
po ulicích. Když by vedla ven z oblasti nebo přes zákazovou zónu, úsek se
označí a varování se objeví i v souhrnu varianty.

### Volná kola mimo stanoviště

Kola, která nestojí u žádného stanoviště (typicky 7–15 kusů), se vykreslují
zvlášť — fialový kroužek s procentem baterie. Červený obrys znamená, že kolo
stojí mimo povolenou oblast.

### Pilsen Bike — dojezd a provoz

V horní liště je vedle průměrného dojezdu i odhad **kol právě v pohybu**.
GBFS výpůjčky nezveřejňuje — vypůjčené kolo z feedu prostě zmizí — takže
se počítá jako rozdíl proti nejvyššímu zaznamenanému stavu flotily. Dokud
aplikace nezažije vyšší stav, ukazuje `—` místo aby tvrdila „nikdo nejede“.

### Pilsen Bike — dojezd

Stanoviště ukazuje počet elektrokol, volné doky a **detail každého kola**:
označení a zbývající dojezd v km, seřazeno od nejdelšího. V horní liště je
průměrný dojezd celé flotily.

Stav baterie v procentech se záměrně nikde neuvádí: kola mají
`max_range_meters` 100 km, takže procento nabití a kilometr dojezdu jsou totéž
číslo — psát obojí by byla duplicita. Uživatele zajímá, kam dojede.

### Celoobrazovková odjezdová tabule

Klávesa `B` nad vybranou zastávkou (nebo tlačítko v detailu) přepne dispečink
na velkou tabuli: linka, cíl, „přes“, čas, zpoždění, odpočet v minutách,
nízkopodlažnost a noční provoz. Obnovuje se po 20 s, odpočty tikají každou
sekundu. Nahoře se zobrazí i informační texty PMDP k zastávce (výluky,
přemístění), pokud nějaké běží.

### Multi-lock

Až 4 vozidla sledovaná současně (`M` nebo tlačítko v detailu). Každý uzamčený
vůz dostane v mapě oranžový prstenec s evidenčním číslem, počet je vidět
v horní liště.

### Alarmy

Pravidla nad živými daty, uložená v prohlížeči (`A` otevře panel):

| druh | co hlídá |
|---|---|
| **Odjezd** | „upozorni 5 min předtím, než pojede linka 4 ze Sadů Pětatřicátníků“ |
| **Příjezd vozu** | „až bude linka 2 do dvou minut u Mrakodrapu“ |
| **Zpoždění** | „až bude 16 mít přes 5 minut“ |
| **Kola** | „až se objeví aspoň jedno kolo“, „až jich tam bude 6“, „až tam bude kolo s dojezdem nad 50 km“ — podmínky se kombinují |

Každé pravidlo má časové okno **„počítá se až po HH:MM“** a **„nejpozději do“**,
volbu **jen první výskyt** (pak se samo vypne), jednorázový/opakovaný režim,
cooldown a výběr dnů v týdnu. Takže „první spoj po 6:00“ je otázka dvou
kliknutí. Alarm hlásí toastem, zvukem a volitelně systémovou notifikací.

### Webkamery

12 živých HLS streamů. Až 4 okna současně, přetahovatelná, s OSD
(název, timecode, souřadnice, stav přehrávače) a tlačítkem na zvětšení.
hls.js se natahuje líně — než otevřeš kameru, není potřeba.

### Trasy po skutečných cestách

Chůze a jízda na kole už nevedou vzdušnou čarou. Počítá je **OSRM** nad daty
OpenStreetMap přes veřejné instance komunity OSM (`routing.openstreetmap.de`,
profily `foot` a `bike`, obě s CORS):

- při **hledání** se jedním dotazem stáhne matice vzdáleností mezi uzly
  koridoru, takže Dijkstra pracuje s reálnými délkami místo odhadů;
- pro **vybraný itinerář** se dotáhne přesná geometrie, takže trasa v mapě
  vede po chodnících, stezkách a ulicích.

Cyklistická instance odpovídá na maticové dotazy trvale ~10 s (pěší pod
půl sekundou), proto se pro hledání používá pěší matice s korekcí 1,05 —
naměřený poměr cyklo/pěší po Plzni je 0,91–1,11 s mediánem 1,00, obojí vede
po stejné uliční síti. Vybraný úsek pak dostane přesnou cyklotrasu, takže
v zobrazené délce ani čase žádný odhad nezůstává.

Když OSRM nedopoví, plánovač spadne zpět na odhad a úsek se v souhrnu
označí jako „odhadem“ — nic se nepředstírá.

### Způsoby cesty

| režim | co dělá |
|---|---|
| **MHD + chůze** | tramvaje, trolejbusy, autobusy a pěší úseky |
| **MHD + Pilsen Bike** | kombinace se sdílenými elektrokoly a limiterem 15 minut |
| **Na vlastním kole** | celá trasa po cyklotrasách, bez stanovišť a bez limitu |
| **Jen pěšky** | od dveří ke dveřím po chodnících |

### Vlastní poloha

Tlačítko `◉ POLOHA` (nebo `G`) zapne sledování přes `watchPosition` — v mapě
naskočí značka s kruhem přesnosti. V plánovači je `◉ ZAČÍT OD MÉ POLOHY`.

Geolocation API funguje **jen v zabezpečeném kontextu** (https nebo
localhost). Na NASu přes prosté http prohlížeč polohu nevydá a aplikace to
rovnou řekne, místo aby mlčela.

### Multimodální navigace

Plánovač si nejdřív stáhne **živý jízdní řád**: pro zastávky v koridoru mezi
startem a cílem (plus přestupní uzly) načte odjezdové tabule. Každá odpověď
obsahuje celou trasu spoje s časy, takže z ~25 dotazů vznikne 130–150 reálných
spojů včetně zpoždění. Druhá vlna doplní tabule zastávek, kam první vlna dojede
blízko cíle — bez ní by trasa končila zbytečně dlouhou chůzí.

Nad tím běží časově závislý Dijkstra se stavovými vrstvami
`(uzel, výpůjčky kola 0–2, sprinty 0–2)`.

**Limiter volných 15 minut:**

| | režim | chování |
|---|---|---|
| **A** | Bez omezení | jedna souvislá jízda libovolné délky |
| **B** | Max 1× 15 min zdarma | jediná výpůjčka, plánovaná na 14 min |
| **C** | Chain-riding 2× 15 min | dojet ke stojanu ve 14. minutě, zaparkovat, po prodlevě půjčit další kolo |
| **D** | Vypnuto | pouze MHD a chůze |

Při **chain-ridingu** se pokračuje **tím samým kolem**, pokud jeho zbývající
dojezd stačí na obě jízdy — u stojanu se jen zamkne a hned zase odemkne.
Prodleva je pak 45 s místo 120 s a nemusí se shánět jiné kolo. Plánovač to
v rozpisu úseků výslovně napíše.

**Popoběhnutí (sprint)** zvýší rychlost chůze na 11 km/h, omezeno rozpočtem
900 m a dvěma úseky; přestupní rezerva se přitom zkrátí ze 60 s na 25 s.

**Úseky MHD kopírují skutečné vedení spoje** — geometrie se bere
z `/provoz/trasaspoje` a vyřízne se kus mezi nástupní a výstupní zastávkou.
Žádné spojnice zastávek vzdušnou čarou.

Výsledkem je až **6 variant** pojmenovaných podle toho, co doopravdy obsahují
(MHD + KOLO, JEN MHD, JEN KOLO, NA VLASTNÍM KOLE, PĚŠKY), nejrychlejší je
označená. Vždycky se dopočítá i trasa od dveří ke dveřím pěšky a na kole —
večer a v noci se stane, že žádný spoj nevyhovuje, a bylo by k ničemu hlásit
jen „nenalezeno“, když se tam dá dojít.

Tlačítka **‹ DŘÍVĚJŠÍ SPOJE** a **POZDĚJŠÍ SPOJE ›** posouvají čas odjezdu
po čtvrthodinách a přepočítají trasu.

Kolo se nabídne jen tehdy, když jeho **baterie na daný úsek stačí** — plánovač
vybírá konkrétní kus podle stavu nabití a dojezdu.

Typický výpočet: ~3,5 s (z toho 3 s stahování živých tabulí), 150 reálných spojů.

### Klávesové zkratky

| | |
|---|---|
| `1`–`3` | tramvaje / trolejbusy / autobusy |
| `4` / `5` | Pilsen Bike / kamery |
| `H` / `T` | heatmapa / světelné stopy |
| `P` | plánovač · `F` sledovat cíl · `Esc` zrušit výběr |
| `A` / `B` / `M` | alarmy · tabule zastávky · multi-lock |
| `G` | sledovat mou polohu |
| `O` orbit · `L` / `R` skrýt panely | |

Radarový sweep je ve výchozím stavu vypnutý (`VITE_RADAR=true` ho vrátí).

---

## Interpolace pohybu

PMDP posílá polohy po 10–30 s. `VehicleInterpolator` mezi nimi drží 60 FPS:

1. **Odhad rychlosti** z posledních dvou hlášení (feed rychlost neposílá).
2. **Dead reckoning** v hlášeném azimutu, stropovaný na 25 s.
3. **Snap na trasu** — trasa spoje z `/provoz/trasaspoje` se dotahuje pro
   **všechna** vozidla ve scéně (fronta s omezeným souběhem, do deseti sekund
   je pokrytá celá flotila). Vůz se pak pohybuje po vzdálenosti podél trasy,
   takže nesjede z kolejí a v zatáčkách nekrájí roh. Naměřeno: medián
   odchylky hlášené polohy od trasy 5 m.
4. **Vpřed a jen vpřed** — vykreslená poloha se nikdy nevrací. Když virtuální
   vůz předběhne ten skutečný, jen zpomalí (klidně až na nulu) a nechá se
   dohnat; když zaostává, zrychlí, ale se stropem zrychlení, takže neškubne.
   Novou jízdu pozná podle změny `ConnectionId`. Kdyby hlášení zůstalo přes
   45 s za vykreslenou polohou, geometrie se zahodí a jede se po syrových
   souřadnicích.

---

## Struktura

```
src/
├── main.js                    # boot, propojení, render smyčka
├── config.js                  # konfigurace + .env přebití
├── core/                      # EventBus, State, utils
├── api/
│   ├── PmdpService.js         # SignalR provozHub, zastávky, odjezdy, geometrie
│   ├── PilsenBikeService.js   # GBFS 3.0 — stanoviště, baterie, dojezd
│   ├── WebcamService.js       # katalog kamer + HLS přehrávání
│   ├── OverpassService.js     # POI z OSM
│   └── GeocodeService.js      # našeptávač (lokální + Nominatim)
├── engine/
│   ├── NetworkModel.js        # síť postavená z dat PMDP
│   ├── VehicleInterpolator.js # plynulý 60 FPS pohyb
│   ├── VehicleModels.js       # procedurální 3D modely vozidel
│   ├── Map3DController.js     # MapLibre styl + deck.gl vrstvy
│   └── MultimodalRouter.js    # plánovač nad živým jízdním řádem
├── ui/
│   ├── HUDManager.js          # lišty, vrstvy, feedy, FX, zkratky
│   ├── TargetTracker.js       # detail cíle + odjezdová tabule + baterie kol
│   ├── RoutePlannerUI.js      # zadání trasy a výpis variant
│   ├── WebcamViewer.js        # PIP okna kamer
│   ├── DepartureBoard.js      # celoobrazovková tabule zastávky
│   ├── AlarmPanel.js          # správa alarmů
│   └── AudioFX.js             # WebAudio efekty
└── styles/hud.css
```

Žádné externí assety — ikony, 3D modely vozidel i zvuky vznikají za běhu.

---

## Otevření bez serveru — jeden soubor

```bash
npm run build:single
```

Vznikne **`dist-single/pilsen-dispatch.html`** (~2,3 MB) — jediný soubor
s veškerým JS i CSS uvnitř. Jde ho zkopírovat kamkoli a otevřít dvojklikem,
z USB nebo ze sdílené složky na NASu.

Proč zvlášť: běžný build vydává `<script type="module">` a ES moduly prohlížeč
z `file://` odmítne načíst (origin je `null`) — po dvojkliku se nespustí vůbec
nic. Jednosouborová varianta se proto sestavuje jako klasický skript a vkládá
se až na konec `<body>`.

Co v souborovém režimu funguje a co ne:

| | |
|---|---|
| ✅ | živý provoz PMDP, zastávky a odjezdy, Pilsen Bike, kamery, mapové dlaždice, routování OSRM |
| ⚠️ | POI a našeptávač adres — Overpass a Nominatim potřebují proxy, aplikace to při startu oznámí |
| ⚠️ | vlastní poloha a systémové notifikace — vyžadují https nebo localhost |

---

## Nasazení na NAS (Docker)

Aplikace je bezstavová: žádná databáze, žádné klíče, žádné svazky.

```bash
git clone <repo> pilsen && cd pilsen
docker compose up -d --build
```

→ **http://\<adresa-nasu\>:8088**

Jiný port: `PORT=9000 docker compose up -d` nebo úprava `docker-compose.yml`.
Aktualizace: `git pull && docker compose up -d --build`.

Obraz je dvoufázový — Node sestaví statické soubory, nginx je servíruje
a zároveň dělá proxy pro Overpass a Nominatim. Výsledek má kolem 60 MB,
běží na jednom vlákně a v klidu se vejde do 32 MB RAM. Zdravotní kontrola
jede na `/healthz`.

### Synology / QNAP bez příkazové řádky

1. V Container Manageru (Synology) nebo Container Station (QNAP) založ projekt
   z `docker-compose.yml` v tomhle adresáři.
2. Případně nasměruj reverzní proxy NASu na kontejner — build používá relativní
   cesty, takže funguje i na podcestě typu `https://nas.local/pilsen/`.

### Bez Dockeru

```bash
npm ci && npm run build
```

Obsah `dist/` nakopíruj do Web Station / kamkoli, odkud NAS servíruje statické
soubory. Pak fungují **všechny** živé zdroje kromě POI a našeptávače adres —
Overpass a Nominatim totiž neposílají CORS hlavičky a potřebují proxy
z `deploy/nginx.conf`:

```nginx
location ~ ^/proxy/overpass/(.*)$  { proxy_pass https://overpass-api.de/$1$is_args$args; }
location ~ ^/proxy/nominatim/(.*)$ { proxy_pass https://nominatim.openstreetmap.org/$1$is_args$args; }
```

Pozor na tvar zápisu: s proměnnou v `proxy_pass` nginx nenahrazuje prefix
lokace sám, cestu je nutné doplnit přes `$1`.

### Co po http a co jen po https

Na `http://nas:8088` funguje všechno kromě **systémových notifikací** —
Notification API vyžaduje zabezpečený kontext. Alarmy se v takovém případě
hlásí toastem a zvukem a panel na to upozorní. Když NAS umí Let's Encrypt
nebo vlastní certifikát, pusť to přes https a notifikace naskočí.

Kamery jedou přes https i na http stránce (opačný směr by prohlížeč blokoval).

---

## Ladění z konzole

```js
PILSEN.state.vehicles                       // živá vozidla
PILSEN.pmdp.departures(PILSEN.network.stopByName('U Práce'))
PILSEN.bikes.fleetSummary()                 // stav flotily kol
await PILSEN.router.plan(
  { lon: 13.3897, lat: 49.7452, name: 'Hlavní nádraží' },
  { lon: 13.3513, lat: 49.7253, name: 'ZČU' },
  { bikePolicy: 'chain15', sprint: true },
)
```

---

## Známá omezení

- Plánovač je závislý na veřejném OSRM; při jeho výpadku spadne na odhad
  vzdušnou čarou a úseky se označí jako přibližné.
- Plánovač pracuje s výsečí jízdního řádu (spoje z okolí koridoru), ne
  s kompletním GTFS. Pro trasy mimo koridor může minout exotický přípoj.
- Souřadnice kamerových bodů jsou doplněné podle názvu stanoviště (provozovatel
  je nepublikuje), přesnost na desítky metrů.
- Aplikace potřebuje WebGL2. V softwarovém renderingu poběží kolem 3 FPS;
  MSAA se tam automaticky vypíná, protože multisamplovaný kontext vykresluje
  černou plochu.
- `.map-root` se stylují přes ID selektor záměrně: MapLibre dává kontejneru
  třídu `.maplibregl-map` s `position: relative`, která má stejnou specificitu
  a vkládá se později.
