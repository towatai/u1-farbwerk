# U1 Farbwerk

[Deutsch](#deutsch) · [English](#english)

## Screenshots

![U1 Farbwerk mit Demo-Projekt und Farbzuordnung](docs/screenshots/workspace.png)

*Demo-Projekt mit Farbzuordnung in der breiten Arbeitsansicht · Demo project with colour assignment in the wide workspace view*

![U1 Farbwerk Ergebnisansicht](docs/screenshots/result.png)

*Fertiges U1-Projekt zum Herunterladen · Finished U1 project ready to download*

*Die Screenshots werden bei UI-Änderungen auf `main` automatisch per GitHub Actions aktualisiert. · The screenshots are refreshed automatically by GitHub Actions when UI changes reach `main`.*

## Deutsch

Browser-Konverter für MakerWorld- und Bambu-Studio-3MF-Projekte auf dem **Snapmaker U1**. Farben werden auf die vier Druckköpfe T1 bis T4 verteilt, das Ergebnis ist ein Projekt für den normalen **OrcaSlicer ab 2.5.0** (getestet mit **2.5.5 oder neuer**).

Die Datei bleibt auf dem Rechner. Es gibt keinen Server, keinen Upload und keine Telemetrie.

### Docker

```bash
git clone https://github.com/towatai/u1-farbwerk.git
cd u1-farbwerk
docker compose up -d --build
```

Die App läuft danach auf `http://<host>:8080`. Der Container nutzt einen unprivilegierten nginx, liefert nur die gebauten Dateien aus und enthält keine Datenbank. Für die direkte U1-Synchronisierung aus dem Browser muss die Seite über `localhost` oder einen Hostnamen auf `.lan`/`.local` geöffnet werden, damit die CORS-Regeln des U1 greifen.

### Proxmox LXC

Auf dem Proxmox-Host als root ausführen:

```bash
curl -fsSL "https://raw.githubusercontent.com/towatai/u1-farbwerk/main/deploy/proxmox/create-u1-farbwerk-lxc.sh?nocache=$(date +%s)" \
  -o create-u1-farbwerk-lxc.sh
bash create-u1-farbwerk-lxc.sh --hostname u1-farbwerk
```

Das Skript lädt das neueste GitHub-Release inklusive SHA-256-Prüfung, erstellt einen unprivilegierten Debian-12-Container, installiert nginx und kopiert die App hinein. Es benötigt weder einen lokalen Checkout noch Node.js auf dem Proxmox-Host. Mit `--release v1.0.0` lässt sich ein bestimmter Release auswählen, mit `--repo OWNER/NAME` ein Fork. Weitere Optionen: `--hostname`, `--ip`, `--storage`, `--template-store`, `--bridge`, `--cores`, `--memory`, `--disk`.

Neue Releases werden über einen Git-Tag wie `v1.0.1` ausgelöst. Die GitHub-Action baut die App, erstellt `u1-farbwerk-dist.tar.gz` samt `.sha256` und hängt beides an das Release an.

Im Container ist der Befehl `update` installiert. Er lädt das neueste Release, prüft die SHA-256-Summe und ersetzt die App-Dateien:

```bash
pct exec <CTID> -- update          # vom Proxmox-Host aus
update                             # oder direkt in der Container-Konsole
update v1.0.3                      # bestimmtes Release installieren
```

### Bedienung

1. Eine `.3mf` aus MakerWorld, Bambu Studio oder einem kompatiblen Slicer ablegen.
2. Die verwendeten Quellfarben auf T1 bis T4 verteilen. Mehrere Quellfarben dürfen auf demselben Druckkopf landen; sie drucken dann in der Farbe, die auf der Druckkopfkarte eingestellt ist.
   Nicht verwendete Quellslots sind standardmäßig keinem Druckkopf zugeordnet und erscheinen eingeklappt unter **Nicht verwendete Quellslots**. Wer sie doch einbeziehen will, kann sie dort mit **Einbeziehen** aktivieren.
3. Farbe und Material je Druckkopf prüfen. Die Karten zeigen, welche Quellfarben zugeordnet sind. Ein Klick auf einen Quellchip übernimmt dessen Farbe und Material. Nicht belegte Druckköpfe bleiben leer und müssen nicht zugeordnet werden; das ist zum Beispiel bei drei Farben auf dem U1 der vierte Kopf.
4. **U1-Projekt erstellen** und die fertige `<name>_U1.3mf` herunterladen.
5. Das Ergebnis in OrcaSlicer ab 2.5.0 (getestet mit 2.5.5+) öffnen, die Vorschau prüfen und slicen. Mit dem OrcaSlicer-Plugin kann die fertige 3MF auch direkt über **In OrcaSlicer öffnen** übergeben werden.

**Weitere Funktionen im Arbeitsbereich:**

- **Farben automatisch zuordnen** mit den Strategien *Maximale Farbtreue* (nutzt Druckköpfe, vorhandene Mischungen, Favoriten und automatisch berechnete Mischziele) oder *Minimale Druckköpfe*.
- **Rückgängig / Wiederherstellen / Alles zurücksetzen** für Zuordnung und Mischfarben.
- **Mapping exportieren/importieren (JSON)** zum Wiederherstellen einer Farbzuordnung inklusive Mischrezepten und Pro-Platte-Zuordnungen.
- **Mischfavoriten** werden lokal im Browser gespeichert; beim Synchronisieren mit dem U1 zeigt die App passende Favoriten als Vorschlag an.
- **Mischfarben-Picker als Dialog:** Öffnet sich über der Seite (auf breiten Bildschirmen zweispaltig) statt die Quellliste nach unten zu verlängern; die Schnellauswahl ist nach 2 und 3 Druckköpfen getrennt. Die Quellfarben-Zuordnung bleibt standardmäßig ausgeklappt.
- **Farbzuordnung pro Platte:** Jede Platte kann eine eigene Zuordnung nutzen. Unterscheiden sich die Zuordnungen der exportierten Platten, entsteht eine ZIP-Datei mit einem eigenen 3MF je Platte.
- **Export-Profile** (*Standard*, *Minimal*, *Benutzerdefiniert*) mit Optionen für nur verwendete Platten, Miniaturen (auch ohne Hintergrund) und Entfernen von Creator-Metadaten. Die Auswahl bleibt im Browser gespeichert.
- **Prüfung vor dem Export:** Hinweise auf nicht zugeordnete Quellen, ungültige Mischungen, doppelte Farben, Farbkonflikte, Objekte außerhalb des U1-Bettes und fehlende Druckerprofile.
- **Vorschaumodus** zwischen gemischter Zielfarbe und sichtbaren Komponenten-Schichten für Mischfarben.
- **Benutzerdefiniertes Druckerprofil** mit frei wählbarer Druckkopfanzahl (4–32); bei mehr als vier Druckköpfen werden die Profil-Arrays dynamisch erweitert. In OrcaSlicer muss dafür ein passendes Druckerprofil mit derselben Anzahl Extruder gewählt sein.
- **Breitenregler „Breite“ oben rechts:** Passt die maximale Arbeitsbereichsbreite manuell an (960–2800 px). Auf breiten Bildschirmen werden Vorschau, Zuordnung und Export automatisch nebeneinander angeordnet; die gewählte Breite wird im Browser gespeichert.

### Benutzerdefiniertes Druckerprofil

Standardmäßig ist die Option **Benutzerdefiniertes Druckerprofil in OrcaSlicer behalten** aktiv. Trage im Feld **Name des Druckerprofils in OrcaSlicer** den exakten Namen deines Profils ein, zum Beispiel `Snapmaker U1 (0.4 nozzle) Custom`. Beim Öffnen der 3MF verwendet OrcaSlicer dann dieses Profil, ohne die Modell- und Farbanpassungen zurückzusetzen. Bleibt das Feld leer, wird keine feste Profilreferenz eingebettet. Zum Verwenden des mitgelieferten Standardprofils die Option deaktivieren.

### OrcaSlicer-Plugin (Profil automatisch übernehmen)

In `orca-plugin/u1_farbwerk_profile.py` liegt ein optionales Plugin für OrcaSlicer ab 2.5.0 (getestet mit 2.5.5+). Es fügt den Tab **U1 Farbwerk** hinzu und kann:

- das aktuell in OrcaSlicer gewählte Druckerprofil im Hintergrund an die Web-App übergeben (lokaler Bridge-Endpunkt `127.0.0.1:47311`; die geöffnete App fragt ihn automatisch ab, ohne dass sich die Website öffnet),
- eine fertige 3MF über **In OrcaSlicer öffnen** annehmen (`POST /open`), optional auf das gewählte Druckerprofil anpassen und über die `.3mf`-Dateizuordnung des Betriebssystems öffnen (dafür muss die App-Adresse im Plugin passend gesetzt sein),
- bestehende 3MF-Dateien nachträglich auf das aktuell gewählte Druckerprofil umschreiben und als Download bereitstellen.

Installation: In OrcaSlicer unter **Datei → Plugins** die Datei `orca-plugin/u1_farbwerk_profile.py` installieren (alternativ in einen eigenen Unterordner unter `orca_plugins/` kopieren). Im Plugin-Tab muss die Adresse der selbstgehosteten U1-Farbwerk-App eingetragen werden; es gibt keinen Standardwert. Die Adresse muss auf die tatsächlich im Browser geöffnete U1-Farbwerk-Installation zeigen (z. B. `http://192.168.1.50/` oder `http://<host>:8080/`); sie wird für die Schaltfläche **Website öffnen** und als erlaubte Herkunft für die Hintergrund-Übergabe verwendet. Für die Hintergrund-Übergabe muss U1 Farbwerk im Browser geöffnet sein; die App übernimmt den Profilnamen automatisch und speichert ihn im Browser. Die Bridge gibt den Profilnamen nur an die konfigurierte App-Adresse frei (CORS), nicht an beliebige Websites.

### Farben mischen

In jeder Quellfarbe öffnet der **Mix**-Button einen Mischfarben-Picker. Aus den geladenen Farben der vier Druckköpfe werden nur Mischungen aus Druckköpfen mit demselben Material angeboten. Es lassen sich 2–3 Komponenten kombinieren (OrcaSlicer-Limit):

- **Schnellauswahl** für drei von vier Druckköpfen (z. B. CMY, CMK, CYK, MYK),
- freie Auswahl von 2–3 Druckköpfen,
- **Color-Picker der erreichbaren Mischungen:** Gradientskala bei 2 Komponenten, Farbdreieck bei 3 Komponenten. Klicken oder Ziehen legt die Mischung fest.
- **Feinabstimmung** über Regler und Zahlenfelder; die Verhältnisse rasten im 1-%-Raster. Aktive Komponenten nutzen mindestens 10 % (OrcaSlicer-Limit), 0 % entfernt eine Komponente; 100 % bleibt eine reine Druckkopffarbe.
- **Favoriten** für häufig genutzte Mischungen mit einem Klick speichern und in der Mischliste wiederverwenden.

Die gewählte Mischfarbe wird beim Export als virtuelles Filament (Mixed Filament) in die 3MF geschrieben. OrcaSlicer ab 2.5.0 (getestet mit 2.5.5+) druckt die Komponenten abwechselnd in dünnen Teilschichten; der Export aktiviert dafür **Mischfarben-Unterschicht** (`enable_mixed_color_sublayer`).

Die im Tool angezeigte Mischfarbe ist eine subtraktive Näherung. In OrcaSlicer und im Druck erscheint die Mischung als feines Streifenmuster, besonders bei weit auseinanderliegenden Komponentenfarben. Für möglichst gleichmäßige Ergebnisse eignen sich ähnliche Farben und eine kleinere Schichthöhe. Die Auswahl gilt pro Quellfarbe; freies Malen neuer Farben direkt im Modell ist nicht enthalten.

### Sprache

Oben rechts schaltet **DE / EN** die Sprache mit einem Klick um. Beim ersten Besuch wird die Browsersprache erkannt: deutsche Varianten werden Deutsch, alle anderen Sprachen Englisch. Eine manuelle Auswahl bleibt im Browser gespeichert. Die gesamte Oberfläche, Meldungen und Fehlertipps sind auf Deutsch und Englisch verfügbar.

### Mit dem Drucker synchronisieren

Nach dem Laden der ersten 3MF und solange keine Druckeradresse gespeichert ist, erscheint auf dem Hauptbildschirm einmalig der Einrichtungsassistent **Snapmaker U1 verbinden**. Mit **Später** lässt er sich schließen und wird dann nicht bei jedem weiteren Laden erneut angezeigt. Auf der Startseite vor dem Laden einer Datei erscheint er nicht. Das Synchronisierungsformular im Arbeitsbereich ist ohne gespeicherte Adresse direkt aufgeklappt.

Die in der U1 hinterlegten Farben und Materialien lassen sich direkt aus dem Drucker laden:

1. Die App über **`http://localhost:5173`** öffnen. Der U1 erlaubt Browserzugriffe von `localhost`, aber nicht von `127.0.0.1`.
2. Im Abschnitt **Mit Snapmaker U1 synchronisieren** die Adresse des Druckers eintragen, zum Beispiel `192.168.1.50` oder `u1.local`. Optional ist ein API-Schlüssel möglich, falls Moonraker einen verlangt. Die Adresse wird im Browser gespeichert und bleibt auch nach dem Schließen der Seite erhalten. Beim nächsten Öffnen erscheint **Gespeicherter U1** mit **Vom U1 laden** und **Ändern**, sodass die Adresse nur bei Bedarf angepasst werden muss. Der API-Schlüssel wird nicht gespeichert.
3. **Vom U1 laden** anklicken. Die App liest `/printer/objects/list` und zählt die dort gemeldeten Extruder-Objekte (`extruder`, `extruder1`, ...). So werden auch Modifikationen mit mehr als vier Druckköpfen erkannt. Die Filamentdaten kommen aus `print_task_config` über Moonraker (`GET /printer/objects/query?print_task_config`), derselben Quelle, die auch OrcaSlicers U1-Agent nutzt.
4. Belegte Druckköpfe erhalten Farbe und Material vom Drucker. Die Oberfläche zeigt so viele Druckköpfe, wie der Drucker meldet. Die Modellfarben werden so verteilt, dass möglichst viele belegte Druckköpfe zum Einsatz kommen und die Farben dabei insgesamt am besten passen. Nicht belegte Druckköpfe bleiben gesperrt und müssen nicht zugeordnet werden.
5. Die 3D-Vorschau verwendet danach ausschließlich die Farben der U1-Druckköpfe. Die Quellfarben und ihre Zuordnung sind für den Normalfall eingeklappt und nur für manuelle Korrekturen gedacht.

Ist eine Druckeradresse gespeichert, versucht die App beim Laden einer 3MF automatisch zu synchronisieren. Ist der U1 dabei nicht erreichbar, bleibt das Projekt mit den Quellfarben bearbeitbar; die Oberfläche bietet erneutes Laden, das Ändern der Adresse und „Ohne Synchronisierung fortfahren“ an.

**Ausgabe bei mehr als vier Druckköpfen:** Die mitgelieferten OrcaSlicer-Standardprofile des U1 sind auf vier Extruder ausgelegt. Werden mehr Druckköpfe erkannt (oder im Export-Profil benutzerdefiniert gewählt), unterstützt die App Vorschau, Zuordnung und Export für alle diese Köpfe und erweitert die Profil-Arrays dynamisch. In OrcaSlicer muss dafür ein passendes benutzerdefiniertes Druckerprofil mit derselben Anzahl Extruder gewählt sein.

Unterstützt werden die Materialprofile PLA, PETG, ABS und TPU. Meldet der U1 ein anderes Material, wird es auf das passende Grundprofil abgebildet (zum Beispiel PLA-CF auf PLA).

Die direkte Abfrage funktioniert nur, wenn der Browser den Drucker im lokalen Netzwerk erreichen darf. Bei geänderter `moonraker.conf` können alternative CORS-Regeln nötig sein. Die App sendet nur eine Leseanfrage und ändert nichts am Drucker.

### Was die Konvertierung macht

- liest Objekte, Platten, Filamente und aufgemalte Flächen (`paint_color`) aus dem Quellprojekt,
- lässt ungenutzte Quellslots und freie U1-Druckköpfe unzugeordnet,
- schreibt alle Objekt-, Teil- und Farbverweise auf die vier U1-Slots und die verwendeten Mischfilamente um,
- legt verwendete Mischfarben als virtuelle Filamente mit Komponenten und Teilschicht-Verhältnissen an,
- ersetzt die Druckereinstellungen vollständig durch die U1-Standardprofile aus OrcaSlicer 2.5.5 (0,4 mm Düsen, 0,20 mm Standard),
- verwendet je Druckkopf eines von vier Materialprofilen: Generic PLA, Generic PETG, Snapmaker ABS oder Generic TPU,
- übernimmt die Objektpositionen unverändert,
- entfernt printerspezifische Platteneinstellungen wie den By-Object-Druckmodus des Quellherstellers sowie objektspezifische Stützstruktur-Überschreibungen,
- erzeugt eine Vorschau der Platten aus der aktuellen Farbzuordnung,
- lässt die Quelldatei unangetastet.

### Grenzen

- **Nur 3MF.** STL wird nicht unterstützt, weil STL keine Farben oder Projektstruktur enthält.
- **Standard vier Druckköpfe.** Werden mehr Druckköpfe verwendet, muss in OrcaSlicer ein passendes Druckerprofil mit derselben Anzahl Extruder existieren. Bei mehr als vier verwendeten Quellfarben werden diese wie bisher auf die verfügbaren Druckköpfe und Mischfarben verteilt.
- **Keine automatische Neuanordnung.** Objekte behalten ihre Position aus dem Quellprojekt. Wenn ein Modell für ein größeres Bambu-Bett gedacht ist, müssen die Objekte in OrcaSlicer auf das U1-Bett gezogen werden.
- **Kein Creator-Tuning.** Prozess- und Filamenteinstellungen des Erstellers werden nicht übernommen. Es gelten die U1-Standardprofile.
- **Farbverläufe und Spezialfilamente** werden als einfache Farbe behandelt.
- **Mischfarben sind Näherungen.** OrcaSlicer druckt die Komponenten in abwechselnden Teilschichten statt sie physisch zu mischen. Das Ergebnis kann je nach Schichthöhe und Farbabstand sichtbar gestreift wirken. Mischbar sind nur geladene Filamente desselben Materials; die angezeigte Zielfarbe ist nur eine Vorschau.
- **Vorschau-Limit:** Die 3D-Vorschau stellt bis zu 3.000.000 Flächen dar (inklusive der aus Farbbäumen erzeugten Unterdreiecke), die Projektminiaturen bis zu 2.000.000. Darüber wird die Vorschau gekürzt; die Konvertierung bleibt vollständig.
- **Mehrere Platten:** Bei Projekten mit mehreren Platten lässt sich wählen, ob **alle Platten** oder **nur ausgewählte Platten** exportiert werden. Die Vorschau zentriert jede Platte einzeln auf dem U1-Bett, damit auch weiter entfernte Platten vollständig sichtbar sind. Die angezeigten Quellfarben richten sich nach der in der Vorschau gewählten Platte (P1, P2 usw.), unabhängig von der Exportauswahl. Werden nur einzelne Platten exportiert, werden sie im Ergebnis fortlaufend nummeriert und auf das U1-Bett verschoben; beim Export aller Platten bleibt die Bambu-Plattenanordnung erhalten. Bei aktivierter **Farbzuordnung pro Platte** mit unterschiedlichen Zuordnungen erzeugt der Export eine ZIP-Datei mit je einem 3MF pro Platte.
- Das Ergebnis ersetzt keine Prüfung in OrcaSlicer. Vor dem Druck besonders auf Farbzuordnung, Material, Stützstrukturen und Bauraum achten.
- Es werden nur übliche Projekt-3MFs von Bambu Studio, MakerWorld und OrcaSlicer unterstützt. Reine Geometrie-3MFs ohne Projekteinstellungen werden als ein Filament auf T1 vorbereitet.

### Profile

Unter `public/u1-configs/` liegen die vier homogenen U1-Standardprofile aus OrcaSlicer 2.5.5 (PLA, PETG, ABS, TPU). Die Kombinationen für die Druckköpfe werden beim Laden im Browser aus diesen vier Basisprofilen zusammengesetzt; dadurch müssen nicht mehr 256 einzelne Dateien mitgeliefert werden. Die Profile stammen aus dem Open-Source-Projekt OrcaSlicer und stehen unter AGPL-3.0. Der Anwendungscode in diesem Projekt steht unter MIT, siehe `LICENSE`.

### Technik

- Vite, React, TypeScript
- Three.js für Vorschau und Projektminiaturen
- fflate für 3MF-Archive
- Web Worker für 3MF-Parsing, Vorschau-Geometrie und Platten-Berechnungen
- Playwright + GitHub Actions aktualisieren die README-Screenshots automatisch bei UI-Änderungen
- OrcaSlicer-2.5.5-Profile für den Snapmaker U1

Keine Verbindung zu Bambu Lab, MakerWorld, Snapmaker oder OrcaSlicer; die Namen werden nur zur Beschreibung der Kompatibilität genannt.

## English

Browser-based converter for MakerWorld and Bambu Studio 3MF projects on the **Snapmaker U1**. Colours are distributed across the four toolheads T1 to T4, and the result is a project for stock **OrcaSlicer 2.5.0+** (tested with **2.5.5 or newer**).

The file stays on your computer. There is no server, no upload and no telemetry.

### Docker

```bash
git clone https://github.com/towatai/u1-farbwerk.git
cd u1-farbwerk
docker compose up -d --build
```

The app is then available at `http://<host>:8080`. The container uses an unprivileged nginx, serves only the built files and contains no database. For direct U1 sync from the browser, the page must be opened via `localhost` or a `.lan`/`.local` hostname so that the U1's CORS rules apply.

### Proxmox LXC

Run as root on the Proxmox host:

```bash
curl -fsSL "https://raw.githubusercontent.com/towatai/u1-farbwerk/main/deploy/proxmox/create-u1-farbwerk-lxc.sh?nocache=$(date +%s)" \
  -o create-u1-farbwerk-lxc.sh
bash create-u1-farbwerk-lxc.sh --hostname u1-farbwerk
```

The script downloads the latest GitHub release including SHA-256 verification, creates an unprivileged Debian 12 container, installs nginx and copies in the app. It requires neither a local checkout nor Node.js on the Proxmox host. `--release v1.0.0` selects a specific release, `--repo OWNER/NAME` a fork. Further options: `--hostname`, `--ip`, `--storage`, `--template-store`, `--bridge`, `--cores`, `--memory`, `--disk`.

New releases are triggered by a Git tag such as `v1.0.1`. The GitHub Action builds the app, creates `u1-farbwerk-dist.tar.gz` including `.sha256` and attaches both to the release.

The container has an `update` command installed. It downloads the latest release, verifies the SHA-256 checksum and replaces the app files:

```bash
pct exec <CTID> -- update          # from the Proxmox host
update                             # or directly in the container console
update v1.0.3                      # install a specific release
```

### Usage

1. Drop a `.3mf` from MakerWorld, Bambu Studio or a compatible slicer.
2. Assign the source colours in use to T1 to T4. Multiple source colours may map to the same toolhead; they then print in the colour set on the toolhead card.
   Unused source slots are assigned to no toolhead by default and appear collapsed under **Nicht verwendete Quellslots** (unused source slots). To include them anyway, enable them there with **Einbeziehen** (include).
3. Check the colour and material for each toolhead. The cards show which source colours are assigned. Clicking a source chip applies its colour and material. Unused toolheads stay empty and do not need to be assigned; for three colours on the U1, that is the fourth head, for example.
4. Click **U1-Projekt erstellen** (Create U1 project) and download the resulting `<name>_U1.3mf`.
5. Open the result in OrcaSlicer 2.5.0+ (tested with 2.5.5+), check the preview and slice. With the OrcaSlicer plugin, the finished 3MF can also be handed over directly via **Open in OrcaSlicer**.

**Additional workspace features:**

- **Assign colours automatically** with the strategies *Maximum colour fidelity* (uses printheads, existing mixtures, favourites and automatically calculated mixture targets) or *Minimum printheads*.
- **Undo / Redo / Reset all** for assignment and mixed colours.
- **Export/import mapping (JSON)** to restore a colour assignment including mixture recipes and per-plate assignments.
- **Mix favourites** are stored locally in the browser; when syncing with the U1, the app suggests matching favourites.
- **Mix picker dialog:** Opens above the page (two columns on wide screens) instead of lengthening the source list downwards; quick selection is separated into 2- and 3-printhead groups. The source assignment section stays expanded by default.
- **Per-plate colour assignment:** every plate can use its own assignment. If the assignments of exported plates differ, export produces a ZIP with one 3MF per plate.
- **Export profiles** (*Standard*, *Minimal*, *Custom*) with options for used plates only, thumbnails (also without background) and removing creator metadata. The selection is stored in the browser.
- **Pre-export check:** hints for unassigned sources, invalid mixtures, duplicate colours, colour conflicts, objects outside the U1 bed and missing printer profiles.
- **Preview mode** between blended target colour and visible component layers for mixed colours.
- **Custom printer profile** with a freely selectable printhead count (4–32); above four printheads the profile arrays are extended dynamically. OrcaSlicer needs a matching custom printer profile with the same number of extruders.
- **“Width” slider at the top right:** manually adjusts the maximum workspace width (960–2800 px). On wide screens preview, assignment and export are placed side by side automatically; the chosen width is stored in the browser.

### Custom printer profile

The option **Keep custom printer profile in OrcaSlicer** is enabled by default. Enter the exact name of your profile in the **Printer profile name in OrcaSlicer** field, for example `Snapmaker U1 (0.4 nozzle) Custom`. When opening the 3MF, OrcaSlicer then uses that profile without resetting the model and colour adjustments. If the field is empty, no fixed profile reference is embedded. Disable the option to use the bundled stock profile.

### OrcaSlicer plugin (automatic profile sync)

`orca-plugin/u1_farbwerk_profile.py` is an optional plugin for OrcaSlicer 2.5.0+ (tested with 2.5.5+). It adds a **U1 Farbwerk** tab and can:

- provide the currently selected OrcaSlicer printer profile to the web app in the background (local bridge endpoint `127.0.0.1:47311`; the open app polls it automatically without opening the website),
- accept a finished 3MF via **Open in OrcaSlicer** (`POST /open`), optionally patch it to the selected printer profile and open it through the operating system's `.3mf` file association (the plugin's app address must match),
- rewrite an existing 3MF so it references the currently selected printer profile and offer the result as a download.

Installation: in OrcaSlicer open **File → Plugins** and install `orca-plugin/u1_farbwerk_profile.py` (or copy it into its own subfolder under `orca_plugins/`). In the plugin tab, enter the address of the self-hosted U1 Farbwerk app; there is no default value. It must match the U1 Farbwerk installation actually opened in the browser (e.g. `http://192.168.1.50/` or `http://<host>:8080/`); it is used for the **Website öffnen** button and as the allowed origin for the background handoff. For the background handoff, U1 Farbwerk must be open in the browser; the app picks up the profile name automatically and stores it in the browser. The bridge only exposes the profile name to the configured app address (CORS), not to arbitrary websites.

### Mixing colours

In each source colour, the **Mix** button opens a mixed-colour picker. From the loaded colours of the four toolheads, only mixtures of toolheads with the same material are offered. 2–3 components can be combined (OrcaSlicer limit):

- **Quick selection** for three of four printheads (e.g. CMY, CMK, CYK, MYK),
- free selection of 2–3 printheads,
- **colour picker of the achievable mixtures:** a gradient bar for 2 components and a colour triangle for 3 components. Clicking or dragging sets the mixture.
- **fine tuning** with sliders and numeric fields; ratios snap to the 1 % grid. Active components use at least 10 % (OrcaSlicer limit), 0 % removes a component; 100 % stays a pure printhead colour.
- **favourites** to save frequently used mixtures with one click and reuse them from the mixture list.

The chosen mixed colour is written to the 3MF as a virtual filament (Mixed Filament). OrcaSlicer 2.5.0+ (tested with 2.5.5+) prints the components in alternating thin sublayers; the export enables **mixed colour sublayer** (`enable_mixed_color_sublayer`) for this.

The mixed colour shown in the tool is a subtractive approximation. In OrcaSlicer and in the print it appears as a fine stripe pattern, especially when the component colours differ strongly. For the most even result, use similar colours and a smaller layer height. The selection applies per source colour; freehand painting of new colours directly on the model is not included.

### Language

At the top right, **DE / EN** switches the language with a single click. On first visit the browser language is detected: German variants use German, all other languages use English. A manual choice is stored in the browser. The entire interface, messages and error hints are available in German and English.

### Syncing with the printer

After loading the first 3MF, and as long as no printer address is stored, the setup assistant **Snapmaker U1 verbinden** (Connect Snapmaker U1) appears once on the main screen. With **Später** (Later) it can be dismissed and will not be shown again on every subsequent load. It does not appear on the start page before a file is loaded. The sync form in the workspace is expanded directly when no address is stored.

The colours and materials configured on the U1 can be loaded directly from the printer:

1. Open the app via **`http://localhost:5173`**. The U1 allows browser access from `localhost`, but not from `127.0.0.1`.
2. In the **Mit Snapmaker U1 synchronisieren** (Sync with Snapmaker U1) section, enter the printer's address, for example `192.168.1.50` or `u1.local`. An API key is optional if Moonraker requires one. The address is stored in the browser and persists after closing the page. On the next visit, **Gespeicherter U1** (Saved U1) appears with **Vom U1 laden** (Load from U1) and **Ändern** (Change), so the address only needs adjusting when necessary. The API key is not stored.
3. Click **Vom U1 laden** (Load from U1). The app reads `/printer/objects/list` and counts the extruder objects reported there (`extruder`, `extruder1`, ...). This also detects modifications with more than four toolheads. The filament data comes from `print_task_config` via Moonraker (`GET /printer/objects/query?print_task_config`), the same source used by OrcaSlicer's U1 agent.
4. Assigned toolheads receive their colour and material from the printer. The interface shows as many toolheads as the printer reports. The model colours are distributed so that as many assigned toolheads as possible are used and the colours match as well as possible overall. Unassigned toolheads stay locked and do not need to be assigned.
5. The 3D preview then uses only the colours of the U1 toolheads. The source colours and their assignment are collapsed in the normal case and intended only for manual corrections.

If a printer address is stored, the app automatically tries to sync when a 3MF is loaded. If the U1 is unreachable, the project remains editable with the source colours; the interface offers retrying, changing the address and "Continue without sync".

**Output with more than four toolheads:** The bundled OrcaSlicer stock profiles for the U1 are designed for four extruders. If more toolheads are detected (or selected as a custom count in the export profile), the app supports preview, assignment and export for all of them and extends the profile arrays dynamically. OrcaSlicer needs a matching custom printer profile with the same number of extruders.

The supported material profiles are PLA, PETG, ABS and TPU. If the U1 reports another material, it is mapped to the matching base profile (for example PLA-CF to PLA).

Direct querying only works if the browser is allowed to reach the printer on the local network. Modified `moonraker.conf` may require alternative CORS rules. The app only sends a read request and does not change anything on the printer.

### What the conversion does

- reads objects, plates, filaments and painted areas (`paint_color`) from the source project,
- leaves unused source slots and free U1 toolheads unassigned,
- rewrites all object, part and colour references to the four U1 slots and the mixed filaments in use,
- creates used mixed colours as virtual filaments with their components and sublayer ratios,
- fully replaces the printer settings with the U1 stock profiles from OrcaSlicer 2.5.5 (0.4 mm nozzles, 0.20 mm standard),
- uses one of four material profiles per toolhead: Generic PLA, Generic PETG, Snapmaker ABS or Generic TPU,
- keeps object positions unchanged,
- removes printer-specific plate settings such as the source manufacturer's by-object print mode and per-object support overrides,
- generates a preview of the plates from the current colour assignment,
- leaves the source file untouched.

### Limitations

- **3MF only.** STL is not supported because STL contains no colours or project structure.
- **Four toolheads by default.** When using more printheads, OrcaSlicer needs a matching printer profile with the same number of extruders. With more than four source colours in use, they are distributed across the available printheads and mixed colours as before.
- **No automatic rearrangement.** Objects keep their position from the source project. If a model is intended for a larger Bambu bed, the objects must be dragged onto the U1 bed in OrcaSlicer.
- **No creator tuning.** The creator's process and filament settings are not adopted. The U1 stock profiles apply.
- **Colour gradients and special filaments** are treated as a single colour.
- **Mixed colours are approximations.** OrcaSlicer prints the components in alternating sublayers instead of physically mixing them. The result can look visibly striped depending on layer height and colour distance. Only loaded filaments of the same material can be mixed; the displayed target colour is a preview only.
- **Preview limit:** The 3D preview renders up to 3,000,000 faces (including sub-triangles generated from colour trees), the project thumbnails up to 2,000,000. Beyond that the preview is truncated; the conversion remains complete.
- **Multiple plates:** For projects with multiple plates, you can choose whether to export **all plates** or **only selected plates**. The preview centres each plate individually on the U1 bed so that distant plates are fully visible too. The source colours shown depend on the plate selected in the preview (P1, P2, etc.), independent of the export selection. If only individual plates are exported, they are numbered consecutively in the result and moved onto the U1 bed; when exporting all plates, the Bambu plate arrangement is preserved. With **colour assignment per plate** enabled and differing assignments, export creates a ZIP with one 3MF per plate.
- The result does not replace checking in OrcaSlicer. Before printing, pay particular attention to colour assignment, material, supports and build volume.
- Only common project 3MFs from Bambu Studio, MakerWorld and OrcaSlicer are supported. Geometry-only 3MFs without project settings are prepared as a single filament on T1.

### Profiles

`public/u1-configs/` contains the four homogeneous U1 stock profiles from OrcaSlicer 2.5.5 (PLA, PETG, ABS, TPU). Combinations for the printheads are composed in the browser from these four base profiles when loading, so 256 individual files no longer have to be shipped. The profiles come from the open-source OrcaSlicer project and are licensed under AGPL-3.0. The application code in this project is licensed under MIT, see `LICENSE`.

### Technical

- Vite, React, TypeScript
- Three.js for preview and project thumbnails
- fflate for 3MF archives
- Web Worker for 3MF parsing, preview geometry and plate calculations
- Playwright + GitHub Actions automatically refresh the README screenshots on UI changes
- OrcaSlicer 2.5.5 profiles for the Snapmaker U1

No affiliation with Bambu Lab, MakerWorld, Snapmaker or OrcaSlicer; the names are only mentioned to describe compatibility.
