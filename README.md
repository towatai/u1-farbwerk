# U1 Farbwerk

Browser-Konverter fÃ¼r MakerWorld- und Bambu-Studio-3MF-Projekte auf den **Snapmaker U1**. Farben werden auf die vier DruckkÃ¶pfe T1 bis T4 verteilt, das Ergebnis ist ein Projekt fÃ¼r den normalen **OrcaSlicer 2.5.5 oder neuer**.

Die Datei bleibt auf dem Rechner. Es gibt keinen Server, keinen Upload und keine Telemetrie.

## Docker

```bash
git clone https://github.com/towatai/u1-farbwerk.git
cd u1-farbwerk
docker compose up -d --build
```

Die App lÃ¤uft danach auf `http://<host>:8080`. Der Container nutzt einen unprivilegierten nginx, liefert nur die gebauten Dateien aus und enthÃ¤lt keine Datenbank. FÃ¼r die direkte U1-Synchronisierung aus dem Browser muss die Seite Ã¼ber `localhost` oder einen Hostnamen auf `.lan`/`.local` geÃ¶ffnet werden, damit die CORS-Regeln des U1 greifen.

## Proxmox LXC

Auf dem Proxmox-Host als root ausfÃ¼hren:

```bash
curl -fsSL https://raw.githubusercontent.com/towatai/u1-farbwerk/main/deploy/proxmox/create-u1-farbwerk-lxc.sh \
  -o create-u1-farbwerk-lxc.sh
bash create-u1-farbwerk-lxc.sh --hostname u1-farbwerk
```

Das Skript lÃ¤dt das neueste GitHub-Release inklusive SHA-256-PrÃ¼fung, erstellt einen unprivilegierten Debian-12-Container, installiert nginx und kopiert die App hinein. Es benÃ¶tigt weder einen lokalen Checkout noch Node.js auf dem Proxmox-Host. Mit `--release v1.0.0` lÃ¤sst sich ein bestimmter Release auswÃ¤hlen, mit `--repo OWNER/NAME` ein Fork. Weitere Optionen: `--ip`, `--storage`, `--bridge`, `--cores`, `--memory`, `--disk`.

Neue Releases werden Ã¼ber einen Git-Tag wie `v1.0.1` ausgelÃ¶st. Die GitHub-Action baut die App, erstellt `u1-farbwerk-dist.tar.gz` samt `.sha256` und hÃ¤ngt beides an das Release an.

## English

**U1 Farbwerk** is a browser-based converter for MakerWorld and Bambu Studio 3MF projects on the **Snapmaker U1**. It maps source colours to the U1 toolheads and writes a project for stock **OrcaSlicer 2.5.5 or newer**. Everything runs locally in your browser; the 3MF file never leaves your computer.

- Assign any number of source colours to the U1 toolheads; unused slots and free toolheads stay unassigned.
- Synchronise loaded colours and materials directly from the U1 via Moonraker, including toolhead modifications with more than four heads (preview and assignment; four-head output is supported by the bundled stock profiles).
- 3D preview with crisp painted colour boundaries and the final printhead colours, project thumbnails, German/English UI, multi-plate selection and automatic printer sync.
- Only 3MF projects are supported, not STL. The result is a 3MF project, not sliced G-code; check it in OrcaSlicer before printing.

Docker:

```bash
git clone https://github.com/towatai/u1-farbwerk.git
cd u1-farbwerk
docker compose up -d --build
```

Proxmox LXC, run as root on the Proxmox host:

```bash
curl -fsSL https://raw.githubusercontent.com/towatai/u1-farbwerk/main/deploy/proxmox/create-u1-farbwerk-lxc.sh \
  -o create-u1-farbwerk-lxc.sh
bash create-u1-farbwerk-lxc.sh --hostname u1-farbwerk
```

Direct printer sync from a browser tab works best via `localhost` or a `.lan`/`.local` hostname because of the U1's CORS policy.

## Starten

Voraussetzung: Node.js 20 oder neuer.

```bash
npm install
npm run dev
```

Danach die angezeigte Adresse im Browser Ã¶ffnen, Ã¼blicherweise `http://localhost:5173`.

FÃ¼r eine gebaute Fassung:

```bash
npm run build
npm run preview
```

Der Inhalt von `dist/` ist eine statische Website und kann auf jedem Webserver oder lokal ausgeliefert werden. Wegen der Modul-Worker und der Profildateien sollte sie Ã¼ber HTTP geladen werden, nicht direkt per `file://`.

## Bedienung

1. Eine `.3mf` aus MakerWorld, Bambu Studio oder einem kompatiblen Slicer ablegen.
2. Die verwendeten Quellfarben auf T1 bis T4 verteilen. Mehrere Quellfarben dÃ¼rfen auf demselben Druckkopf landen; sie drucken dann in der Farbe, die auf der Druckkopfkarte eingestellt ist.
   Nicht verwendete Quellslots sind standardmÃ¤ÃŸig keinem Druckkopf zugeordnet und erscheinen eingeklappt unter **Nicht verwendete Quellslots**. Wer sie doch einbeziehen will, kann sie dort mit **Einbeziehen** aktivieren.
3. Farbe und Material je Druckkopf prÃ¼fen. Die Karten zeigen, welche Quellfarben zugeordnet sind. Ein Klick auf einen Quellchip Ã¼bernimmt dessen Farbe und Material. Nicht belegte DruckkÃ¶pfe bleiben leer und mÃ¼ssen nicht zugeordnet werden; das ist zum Beispiel bei drei Farben auf dem U1 der vierte Kopf.
4. **U1-Projekt erstellen** und die fertige `<name>_U1.3mf` herunterladen.
5. Das Ergebnis in OrcaSlicer ab 2.5.5 Ã¶ffnen, die Vorschau prÃ¼fen und slicen.

## Sprache

Oben rechts schaltet **DE / EN** die Sprache mit einem Klick um. Beim ersten Besuch wird die Browsersprache erkannt: deutsche Varianten werden Deutsch, alle anderen Sprachen Englisch. Eine manuelle Auswahl bleibt im Browser gespeichert. Die gesamte OberflÃ¤che, Meldungen und Fehlertipps sind auf Deutsch und Englisch verfÃ¼gbar.

## Mit dem Drucker synchronisieren

Nach dem Laden der ersten 3MF und solange keine Druckeradresse gespeichert ist, erscheint auf dem Hauptbildschirm einmalig der Einrichtungsassistent **Snapmaker U1 verbinden**. Mit **SpÃ¤ter** lÃ¤sst er sich schlieÃŸen und wird dann nicht bei jedem weiteren Laden erneut angezeigt. Auf der Startseite vor dem Laden einer Datei erscheint er nicht. Das Synchronisierungsformular im Arbeitsbereich ist ohne gespeicherte Adresse direkt aufgeklappt.

Die in der U1 hinterlegten Farben und Materialien lassen sich direkt aus dem Drucker laden:

1. Die App Ã¼ber **`http://localhost:5173`** Ã¶ffnen. Der U1 erlaubt Browserzugriffe von `localhost`, aber nicht von `127.0.0.1`.
2. Im Abschnitt **Mit Snapmaker U1 synchronisieren** die Adresse des Druckers eintragen, zum Beispiel `192.168.1.50` oder `u1.local`. Optional ist ein API-SchlÃ¼ssel mÃ¶glich, falls Moonraker einen verlangt. Die Adresse wird im Browser gespeichert und bleibt auch nach dem SchlieÃŸen der Seite erhalten. Beim nÃ¤chsten Ã–ffnen erscheint **Gespeicherter U1** mit **Vom U1 laden** und **Ã„ndern**, sodass die Adresse nur bei Bedarf angepasst werden muss. Der API-SchlÃ¼ssel wird nicht gespeichert.
3. **Vom U1 laden** anklicken. Die App liest `/printer/objects/list` und zÃ¤hlt die dort gemeldeten Extruder-Objekte (`extruder`, `extruder1`, ...). So werden auch Modifikationen mit mehr als vier DruckkÃ¶pfen erkannt. Die Filamentdaten kommen aus `print_task_config` Ã¼ber Moonraker (`GET /printer/objects/query?print_task_config`), derselben Quelle, die auch OrcaSlicers U1-Agent nutzt.
4. Belegte DruckkÃ¶pfe erhalten Farbe und Material vom Drucker. Die OberflÃ¤che zeigt so viele DruckkÃ¶pfe, wie der Drucker meldet. Die Modellfarben werden so verteilt, dass mÃ¶glichst viele belegte DruckkÃ¶pfe zum Einsatz kommen und die Farben dabei insgesamt am besten passen. Nicht belegte DruckkÃ¶pfe bleiben gesperrt und mÃ¼ssen nicht zugeordnet werden.
5. Die 3D-Vorschau verwendet danach ausschlieÃŸlich die Farben der U1-DruckkÃ¶pfe. Die Quellfarben und ihre Zuordnung sind fÃ¼r den Normalfall eingeklappt und nur fÃ¼r manuelle Korrekturen gedacht.

Ist eine Druckeradresse gespeichert, versucht die App beim Laden einer 3MF automatisch zu synchronisieren. Ist der U1 dabei nicht erreichbar, bleibt das Projekt mit den Quellfarben bearbeitbar; die OberflÃ¤che bietet erneutes Laden, das Ã„ndern der Adresse und â€žOhne Synchronisierung fortfahrenâ€œ an.

**Ausgabe bei mehr als vier DruckkÃ¶pfen:** Die mitgelieferten OrcaSlicer-Standardprofile des U1 sind auf vier Extruder ausgelegt. Werden mehr DruckkÃ¶pfe erkannt, funktionieren Vorschau und Zuordnung fÃ¼r alle erkannten KÃ¶pfe, der 3MF-Export bleibt jedoch deaktiviert. FÃ¼r die Ausgabe mit einem solchen Mod benÃ¶tigt die App ein angepasstes Druckerprofil mit der passenden Anzahl Extruder.

UnterstÃ¼tzt werden die Materialprofile PLA, PETG, ABS und TPU. Meldet der U1 ein anderes Material, wird es auf das passende Grundprofil abgebildet (zum Beispiel PLA-CF auf PLA).

Die direkte Abfrage funktioniert nur, wenn der Browser den Drucker im lokalen Netzwerk erreichen darf. Bei geÃ¤nderter `moonraker.conf` kÃ¶nnen alternative CORS-Regeln nÃ¶tig sein. Die App sendet nur eine Leseanfrage und Ã¤ndert nichts am Drucker.

## Was die Konvertierung macht

- liest Objekte, Platten, Filamente und aufgemalte FlÃ¤chen (`paint_color`) aus dem Quellprojekt,
- lÃ¤sst ungenutzte Quellslots und freie U1-DruckkÃ¶pfe unzugeordnet,
- schreibt alle Objekt-, Teil- und Farbverweise auf die vier U1-Slots um,
- ersetzt die Druckereinstellungen vollstÃ¤ndig durch die U1-Standardprofile aus OrcaSlicer 2.5.5 (0,4 mm DÃ¼sen, 0,20 mm Standard),
- verwendet je Druckkopf eines von vier Materialprofilen: Generic PLA, Generic PETG, Snapmaker ABS oder Generic TPU,
- Ã¼bernimmt die Objektpositionen unverÃ¤ndert,
- entfernt printerspezifische Platteneinstellungen wie den By-Object-Druckmodus des Quellherstellers,
- erzeugt eine Vorschau der Platten aus der aktuellen Farbzuordnung,
- lÃ¤sst die Quelldatei unangetastet.

## Grenzen

- **Nur 3MF.** STL wird nicht unterstÃ¼tzt, weil STL keine Farben oder Projektstruktur enthÃ¤lt.
- **Maximal vier DruckkÃ¶pfe.** Bei mehr als vier verwendeten Farben muss das Modell auf vier Farben reduziert werden. Das ist im Konverter ausdrÃ¼cklich Teil der Zuordnung.
- **Keine automatische Neuanordnung.** Objekte behalten ihre Position aus dem Quellprojekt. Wenn ein Modell fÃ¼r ein grÃ¶ÃŸeres Bambu-Bett gedacht ist, mÃ¼ssen die Objekte in OrcaSlicer auf das U1-Bett gezogen werden.
- **Kein Creator-Tuning.** Prozess- und Filamenteinstellungen des Erstellers werden nicht Ã¼bernommen. Es gelten die U1-Standardprofile.
- **FarbverlÃ¤ufe und Spezialfilamente** werden als einfache Farbe behandelt.
- **Vorschau-Limit:** Die 3D-Vorschau stellt bis zu 3.000.000 FlÃ¤chen dar (inklusive der aus FarbbÃ¤umen erzeugten Unterdreiecke), die Projektminiaturen bis zu 2.000.000. DarÃ¼ber wird die Vorschau gekÃ¼rzt; die Konvertierung bleibt vollstÃ¤ndig.
- **Mehrere Platten:** Bei Projekten mit mehreren Platten lÃ¤sst sich wÃ¤hlen, ob **alle Platten** oder **nur ausgewÃ¤hlte Platten** exportiert werden. Die Vorschau zentriert jede Platte einzeln auf dem U1-Bett, damit auch weiter entfernte Platten vollstÃ¤ndig sichtbar sind. Die angezeigten Quellfarben richten sich nach der in der Vorschau gewÃ¤hlten Platte (P1, P2 usw.), unabhÃ¤ngig von der Exportauswahl. Werden nur einzelne Platten exportiert, werden sie im Ergebnis fortlaufend nummeriert und auf das U1-Bett verschoben; beim Export aller Platten bleibt die Bambu-Plattenanordnung erhalten.
- Das Ergebnis ersetzt keine PrÃ¼fung in OrcaSlicer. Vor dem Druck besonders auf Farbzuordnung, Material, StÃ¼tzstrukturen und Bauraum achten.
- Es werden nur Ã¼bliche Projekt-3MFs von Bambu Studio, MakerWorld und OrcaSlicer unterstÃ¼tzt. Reine Geometrie-3MFs ohne Projekteinstellungen werden als ein Filament auf T1 vorbereitet.

## Profile

Die 256 Projektkonfigurationen unter `public/u1-configs/` sind fertig enthalten: die U1-Standardprofile aus OrcaSlicer 2.5.5 fÃ¼r jede Kombination aus PLA, PETG, ABS und TPU auf den vier DruckkÃ¶pfen. Die Profile stammen aus dem Open-Source-Projekt OrcaSlicer und stehen unter AGPL-3.0. Der Anwendungscode in diesem Projekt steht unter MIT, siehe `LICENSE`.

## Technik

- Vite, React, TypeScript
- Three.js fÃ¼r Vorschau und Projektminiaturen
- fflate fÃ¼r 3MF-Archive
- OrcaSlicer-2.5.5-Profile fÃ¼r den Snapmaker U1

Keine Verbindung zu Bambu Lab, MakerWorld, Snapmaker oder OrcaSlicer; die Namen werden nur zur Beschreibung der KompatibilitÃ¤t genannt.

