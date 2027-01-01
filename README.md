# U1 Farbwerk

Browser-Konverter für MakerWorld- und Bambu-Studio-3MF-Projekte auf den **Snapmaker U1**. Farben werden auf die vier Druckköpfe T1 bis T4 verteilt, das Ergebnis ist ein Projekt für den normalen **OrcaSlicer 2.5.5 oder neuer**.

Die Datei bleibt auf dem Rechner. Es gibt keinen Server, keinen Upload und keine Telemetrie.

## Docker

```bash
git clone https://github.com/towatai/u1-farbwerk.git
cd u1-farbwerk
docker compose up -d --build
```

Die App läuft danach auf `http://<host>:8080`. Der Container nutzt einen unprivilegierten nginx, liefert nur die gebauten Dateien aus und enthält keine Datenbank. Für die direkte U1-Synchronisierung aus dem Browser muss die Seite über `localhost` oder einen Hostnamen auf `.lan`/`.local` geöffnet werden, damit die CORS-Regeln des U1 greifen.

## Proxmox LXC

Auf dem Proxmox-Host als root ausführen:

```bash
curl -fsSL https://raw.githubusercontent.com/towatai/u1-farbwerk/main/deploy/proxmox/create-u1-farbwerk-lxc.sh \
  -o create-u1-farbwerk-lxc.sh
bash create-u1-farbwerk-lxc.sh --ctid 120 --hostname u1-farbwerk
```

Das Skript lädt das neueste GitHub-Release inklusive SHA-256-Prüfung, erstellt einen unprivilegierten Debian-12-Container, installiert nginx und kopiert die App hinein. Es benötigt weder einen lokalen Checkout noch Node.js auf dem Proxmox-Host. Mit `--release v1.0.0` lässt sich ein bestimmter Release auswählen, mit `--repo OWNER/NAME` ein Fork. Weitere Optionen: `--ip`, `--storage`, `--bridge`, `--cores`, `--memory`, `--disk`.

Neue Releases werden über einen Git-Tag wie `v1.0.1` ausgelöst. Die GitHub-Action baut die App, erstellt `u1-farbwerk-dist.tar.gz` samt `.sha256` und hängt beides an das Release an.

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
bash create-u1-farbwerk-lxc.sh --ctid 120 --hostname u1-farbwerk
```

Direct printer sync from a normal browser tab works best via `localhost` or a `.lan`/`.local` hostname because of the U1's CORS policy. The optional Chrome extension (`npm run build:extension`) requests network permission for the printer address and works around that browser restriction.

## Starten

Voraussetzung: Node.js 20 oder neuer.

```bash
npm install
npm run dev
```

Danach die angezeigte Adresse im Browser öffnen, üblicherweise `http://localhost:5173`.

Für eine gebaute Fassung:

```bash
npm run build
npm run preview
```

Der Inhalt von `dist/` ist eine statische Website und kann auf jedem Webserver oder lokal ausgeliefert werden. Wegen der Modul-Worker und der Profildateien sollte sie über HTTP geladen werden, nicht direkt per `file://`.

## Bedienung

1. Eine `.3mf` aus MakerWorld, Bambu Studio oder einem kompatiblen Slicer ablegen.
2. Die verwendeten Quellfarben auf T1 bis T4 verteilen. Mehrere Quellfarben dürfen auf demselben Druckkopf landen; sie drucken dann in der Farbe, die auf der Druckkopfkarte eingestellt ist.
   Nicht verwendete Quellslots sind standardmäßig keinem Druckkopf zugeordnet und erscheinen eingeklappt unter **Nicht verwendete Quellslots**. Wer sie doch einbeziehen will, kann sie dort mit **Einbeziehen** aktivieren.
3. Farbe und Material je Druckkopf prüfen. Die Karten zeigen, welche Quellfarben zugeordnet sind. Ein Klick auf einen Quellchip übernimmt dessen Farbe und Material. Nicht belegte Druckköpfe bleiben leer und müssen nicht zugeordnet werden; das ist zum Beispiel bei drei Farben auf dem U1 der vierte Kopf.
4. **U1-Projekt erstellen** und die fertige `<name>_U1.3mf` herunterladen.
5. Das Ergebnis in OrcaSlicer ab 2.5.5 öffnen, die Vorschau prüfen und slicen.

## Sprache

Oben rechts schaltet **DE / EN** die Sprache mit einem Klick um. Beim ersten Besuch wird die Browsersprache erkannt: deutsche Varianten werden Deutsch, alle anderen Sprachen Englisch. Eine manuelle Auswahl bleibt im Browser gespeichert. Die gesamte Oberfläche, Meldungen und Fehlertipps sind auf Deutsch und Englisch verfügbar.

## Mit dem Drucker synchronisieren

Nach dem Laden der ersten 3MF und solange keine Druckeradresse gespeichert ist, erscheint auf dem Hauptbildschirm einmalig der Einrichtungsassistent **Snapmaker U1 verbinden**. Mit **Später** lässt er sich schließen und wird dann nicht bei jedem weiteren Laden erneut angezeigt. Auf der Startseite vor dem Laden einer Datei erscheint er nicht. Das Synchronisierungsformular im Arbeitsbereich ist ohne gespeicherte Adresse direkt aufgeklappt.

Die in der U1 hinterlegten Farben und Materialien lassen sich direkt aus dem Drucker laden:

1. Die App über **`http://localhost:5173`** öffnen. Der U1 erlaubt Browserzugriffe von `localhost`, aber nicht von `127.0.0.1`.
2. Im Abschnitt **Mit Snapmaker U1 synchronisieren** die Adresse des Druckers eintragen, zum Beispiel `192.168.1.50` oder `u1.local`. Optional ist ein API-Schlüssel möglich, falls Moonraker einen verlangt. Die Adresse wird im Browser gespeichert und bleibt auch nach dem Schließen der Seite erhalten. Beim nächsten Öffnen erscheint **Gespeicherter U1** mit **Vom U1 laden** und **Ändern**, sodass die Adresse nur bei Bedarf angepasst werden muss. Der API-Schlüssel wird nicht gespeichert.
3. **Vom U1 laden** anklicken. Die App liest `/printer/objects/list` und zählt die dort gemeldeten Extruder-Objekte (`extruder`, `extruder1`, ...). So werden auch Modifikationen mit mehr als vier Druckköpfen erkannt. Die Filamentdaten kommen aus `print_task_config` über Moonraker (`GET /printer/objects/query?print_task_config`), derselben Quelle, die auch OrcaSlicers U1-Agent nutzt.
4. Belegte Druckköpfe erhalten Farbe und Material vom Drucker. Die Oberfläche zeigt so viele Druckköpfe, wie der Drucker meldet. Die Modellfarben werden so verteilt, dass möglichst viele belegte Druckköpfe zum Einsatz kommen und die Farben dabei insgesamt am besten passen. Nicht belegte Druckköpfe bleiben gesperrt und müssen nicht zugeordnet werden.
5. Die 3D-Vorschau verwendet danach ausschließlich die Farben der U1-Druckköpfe. Die Quellfarben und ihre Zuordnung sind für den Normalfall eingeklappt und nur für manuelle Korrekturen gedacht.

Ist eine Druckeradresse gespeichert, versucht die App beim Laden einer 3MF automatisch zu synchronisieren. Ist der U1 dabei nicht erreichbar, bleibt das Projekt mit den Quellfarben bearbeitbar; die Oberfläche bietet erneutes Laden, das Ändern der Adresse und „Ohne Synchronisierung fortfahren“ an.

**Ausgabe bei mehr als vier Druckköpfen:** Die mitgelieferten OrcaSlicer-Standardprofile des U1 sind auf vier Extruder ausgelegt. Werden mehr Druckköpfe erkannt, funktionieren Vorschau und Zuordnung für alle erkannten Köpfe, der 3MF-Export bleibt jedoch deaktiviert. Für die Ausgabe mit einem solchen Mod benötigt die App ein angepasstes Druckerprofil mit der passenden Anzahl Extruder.

Unterstützt werden die Materialprofile PLA, PETG, ABS und TPU. Meldet der U1 ein anderes Material, wird es auf das passende Grundprofil abgebildet (zum Beispiel PLA-CF auf PLA).

Die direkte Abfrage funktioniert nur, wenn der Browser den Drucker im lokalen Netzwerk erreichen darf. Bei geänderter `moonraker.conf` können alternative CORS-Regeln nötig sein. Die App sendet nur eine Leseanfrage und ändert nichts am Drucker.

## Was die Konvertierung macht

- liest Objekte, Platten, Filamente und aufgemalte Flächen (`paint_color`) aus dem Quellprojekt,
- lässt ungenutzte Quellslots und freie U1-Druckköpfe unzugeordnet,
- schreibt alle Objekt-, Teil- und Farbverweise auf die vier U1-Slots um,
- ersetzt die Druckereinstellungen vollständig durch die U1-Standardprofile aus OrcaSlicer 2.5.5 (0,4 mm Düsen, 0,20 mm Standard),
- verwendet je Druckkopf eines von vier Materialprofilen: Generic PLA, Generic PETG, Snapmaker ABS oder Generic TPU,
- übernimmt die Objektpositionen unverändert,
- entfernt printerspezifische Platteneinstellungen wie den By-Object-Druckmodus des Quellherstellers,
- erzeugt eine Vorschau der Platten aus der aktuellen Farbzuordnung,
- lässt die Quelldatei unangetastet.

## Grenzen

- **Nur 3MF.** STL wird nicht unterstützt, weil STL keine Farben oder Projektstruktur enthält.
- **Maximal vier Druckköpfe.** Bei mehr als vier verwendeten Farben muss das Modell auf vier Farben reduziert werden. Das ist im Konverter ausdrücklich Teil der Zuordnung.
- **Keine automatische Neuanordnung.** Objekte behalten ihre Position aus dem Quellprojekt. Wenn ein Modell für ein größeres Bambu-Bett gedacht ist, müssen die Objekte in OrcaSlicer auf das U1-Bett gezogen werden.
- **Kein Creator-Tuning.** Prozess- und Filamenteinstellungen des Erstellers werden nicht übernommen. Es gelten die U1-Standardprofile.
- **Farbverläufe und Spezialfilamente** werden als einfache Farbe behandelt.
- **Vorschau-Limit:** Die 3D-Vorschau stellt bis zu 3.000.000 Flächen dar (inklusive der aus Farbbäumen erzeugten Unterdreiecke), die Projektminiaturen bis zu 2.000.000. Darüber wird die Vorschau gekürzt; die Konvertierung bleibt vollständig.
- **Mehrere Platten:** Bei Projekten mit mehreren Platten lässt sich wählen, ob **alle Platten** oder **nur ausgewählte Platten** exportiert werden. Die Vorschau zentriert jede Platte einzeln auf dem U1-Bett, damit auch weiter entfernte Platten vollständig sichtbar sind. Die angezeigten Quellfarben richten sich nach der in der Vorschau gewählten Platte (P1, P2 usw.), unabhängig von der Exportauswahl. Werden nur einzelne Platten exportiert, werden sie im Ergebnis fortlaufend nummeriert und auf das U1-Bett verschoben; beim Export aller Platten bleibt die Bambu-Plattenanordnung erhalten.
- Das Ergebnis ersetzt keine Prüfung in OrcaSlicer. Vor dem Druck besonders auf Farbzuordnung, Material, Stützstrukturen und Bauraum achten.
- Es werden nur übliche Projekt-3MFs von Bambu Studio, MakerWorld und OrcaSlicer unterstützt. Reine Geometrie-3MFs ohne Projekteinstellungen werden als ein Filament auf T1 vorbereitet.

## Profile

Die 256 Projektkonfigurationen unter `public/u1-configs/` sind fertig enthalten: die U1-Standardprofile aus OrcaSlicer 2.5.5 für jede Kombination aus PLA, PETG, ABS und TPU auf den vier Druckköpfen. Die Profile stammen aus dem Open-Source-Projekt OrcaSlicer und stehen unter AGPL-3.0. Der Anwendungscode in diesem Projekt steht unter MIT, siehe `LICENSE`.

## Chrome-Erweiterung

```bash
npm run build:extension
```

Danach in Chrome, Edge oder Brave unter `chrome://extensions` den Entwicklermodus aktivieren, **Entpackte Erweiterung laden** wählen und den Ordner `chrome-extension/` auswählen. Ein Klick auf das Symbol öffnet U1 Farbwerk in einem Tab.

Die Erweiterung fordert keine breiten Website-Berechtigungen bei der Installation. Beim ersten Verbinden mit dem U1 fragt sie gezielt die Netzwerkberechtigung für die eingetragene Druckeradresse ab. Damit funktioniert die Synchronisierung auch von einer `chrome-extension://`-Seite aus, ohne dass der U1 CORS-Zugriff für diese Herkunft erlauben muss. Die Konvertierung selbst bleibt vollständig lokal.

## Technik

- Vite, React, TypeScript
- Three.js für Vorschau und Projektminiaturen
- fflate für 3MF-Archive
- OrcaSlicer-2.5.5-Profile für den Snapmaker U1

Keine Verbindung zu Bambu Lab, MakerWorld, Snapmaker oder OrcaSlicer; die Namen werden nur zur Beschreibung der Kompatibilität genannt.
