export type Locale = 'de' | 'en';
export const LOCALES: readonly Locale[] = ['de', 'en'];
export type LanguagePreference = 'auto' | Locale;

/**
 * Picks the first supported browser language in the user's preference order.
 * German variants map to German; English variants and all unsupported
 * languages fall back to English.
 */
export function detectLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const lower = language.trim().toLowerCase();
    if (lower === 'de' || lower.startsWith('de-') || lower.startsWith('de_')) return 'de';
    if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) return 'en';
  }
  return 'en';
}

const de = {
  'common.closeHint': 'Hinweis schließen',
  'footer.version': 'Version {version}',
  'footer.source': 'Quellcode auf GitHub',
  'common.byteB': '{value} B',
  'common.byteKB': '{value} KB',
  'common.byteMB': '{value} MB',
  'common.plateOne': '1 Platte',
  'common.plateMany': '{count} Platten',
  'common.plateInProject': '{plates} im Projekt',
  'plates.outputLabel': 'Platten für den Export',
  'plates.modeAll': 'Alle Platten',
  'plates.modeSelected': 'Nur ausgewählte',
  'plates.chooseAria': 'Platten für den Export auswählen',
  'plates.selectNone': 'Wähle mindestens eine Platte für den Export aus.',
  'common.colorOne': '1 Farbe',
  'common.colorMany': '{count} Farben',

  'language.label': 'Sprache',
  'language.auto': 'Automatisch (Browser)',
  'language.de': 'Deutsch',
  'language.en': 'English',

  'landing.hero': 'Vier Farben.\nVier Druckköpfe.',
  'landing.intro':
    'Ein 3MF von MakerWorld für den Snapmaker U1 vorbereiten. Farben auf T1 bis T4 verteilen und als Projekt für OrcaSlicer speichern.',
  'landing.dropTitle': '3MF hier ablegen',
  'landing.dropSub': 'Oder klicken, um eine Datei auszuwählen',
  'landing.loading': '3MF wird gelesen…',
  'landing.chooseFile': 'Datei wählen',
  'landing.privacy': 'Die Datei bleibt auf diesem Rechner. Verarbeitet wird alles im Browser.',
  'landing.asideAria': 'Was der Konverter macht',
  'landing.asideTitle': 'Aus Bambu-Projekt wird U1-Projekt',
  'landing.asideCopy': 'Die Datei wird neu aufgebaut, nicht nur umbenannt.',
  'landing.factTargetLabel': 'Ziel',
  'landing.factTargetValue':
    'Snapmaker U1 mit 0,4-mm-Düsen und Profil 0,20 mm als Ausgangsbasis. Düse und Profil lassen sich im Slicer ändern.',
  'landing.factOutputLabel': 'Ausgabe',
  'landing.factOutputValue': '3MF-Projekt für OrcaSlicer ab 2.5.0 (getestet mit 2.5.5+)',
  'landing.factMergeLabel': 'Mehr als vier Farben',
  'landing.factMergeValue': 'Werden auf die vier Druckköpfe zusammengeführt',
  'landing.only3mfTitle': 'Nur 3MF-Projekte',
  'landing.only3mfDetail': 'Wähle eine .3mf-Datei aus MakerWorld, Bambu Studio oder einem kompatiblen Slicer.',
  'landing.tooLargeTitle': 'Die Datei ist zu groß',
  'landing.tooLargeDetail': 'Maximal {size} werden im Browser verarbeitet.',

  'app.brandHome': 'U1 Farbwerk, zur Startseite',
  'app.testedOrca': 'Getestet mit OrcaSlicer 2.5.5 und neuer',
  'app.otherFile': 'Andere Datei',
  'app.dropAria': 'Neue 3MF hier ablegen oder klicken, um eine Datei auszuwählen',
  'app.dropTitle': 'Neue 3MF laden',
  'app.dropBody': 'Datei hier ablegen oder klicken zum Auswählen',

  'error.readTitle': 'Das 3MF konnte nicht gelesen werden',
  'error.notZipNext': 'Zippe die Datei erneut oder lade sie noch einmal direkt von MakerWorld herunter.',
  'error.noModelNext': 'Das Archiv enthält kein 3D-Modell. Handelt es sich um ein Projekt-3MF aus Bambu Studio?',
  'error.noSettingsNext': 'Die Projekteinstellungen fehlen. Lade das 3MF erneut aus dem Slicer herunter.',
  'error.badSettingsNext': 'Die Projekteinstellungen sind beschädigt. Lade die Datei erneut herunter.',
  'error.genericDetail':
    'Die Datei ist möglicherweise beschädigt oder unvollständig. Lade sie erneut herunter und versuche es noch einmal.',
  'error.noPreviewWarning':
    'Die 3D-Vorschau konnte für dieses Projekt nicht aufgebaut werden. Die Konvertierung ist weiterhin möglich.',
  'error.convertTitle': 'Die Konvertierung ist fehlgeschlagen',
  'error.convertDetail': '{message} Versuche es erneut oder wähle eine andere Datei.',
  'error.convertDetailGeneric': 'Versuche es erneut oder wähle eine andere Datei.',

  'file.sectionAria': 'Geöffnetes Projekt',
  'file.factsAria': 'Projektumfang',
  'file.source': 'Quelle: {source}',
  'file.faces': 'Flächen',
  'file.colors': 'Farben',
  'file.merges': 'Zusammenführungen',

  'viewer.sectionAria': '3D-Vorschau',
  'viewer.modelPreview': 'Modellvorschau',
  'viewer.plateTabsAria': 'Platte in der Vorschau',
  'viewer.previewWithU1': 'Vorschau mit den Farben vom U1',
  'viewer.allObjects': 'Alle Objekte',
  'viewer.outOfBed':
    'Mindestens ein Objekt liegt außerhalb des U1-Bettes (270 × 270 mm). Die Konvertierung übernimmt die Positionen unverändert. Verschiebe solche Objekte in OrcaSlicer auf die Platte.',
  'viewer.canvasAria': '3D-Vorschau des Modells mit den U1-Farben',
  'viewer.resetView': 'Ansicht zurücksetzen',
  'viewer.hint': 'Ziehen zum Drehen, Rad zum Zoomen',
  'viewer.truncated': 'Vorschau für große Modelle gekürzt. Die Konvertierung bleibt vollständig.',
  'viewer.fallbackTitle': 'Für dieses Projekt konnte keine 3D-Vorschau erstellt werden.',
  'viewer.fallbackBody': 'Die Farben und Druckköpfe lassen sich trotzdem zuordnen und konvertieren.',

  'mapping.title': 'Farben auf Druckköpfe legen',
  'mapping.subtitle': 'Nur verwendete Quellfarben brauchen einen Druckkopf. Nicht verwendete Slots bleiben unberührt.',
  'mapping.sourcesAndAssignment': 'Quellfarben und Zuordnung',
  'mapping.sourcesAssigned': '{active} auf {heads} Druckköpfe verteilt',
  'mapping.sourcesHint':
    'Die Vorschau verwendet die Farben der U1-Druckköpfe. Öffne diesen Bereich nur, um die Zuordnung manuell zu ändern.',
  'mapping.headLimit':
    'Der Drucker meldet {headCount} Druckköpfe. Die mitgelieferten OrcaSlicer-Standardprofile des U1 sind auf vier Druckköpfe ausgelegt. Vorschau und Zuordnung funktionieren, für die Ausgabe eines 3MF mit mehr als vier Druckköpfen wird ein angepasstes Druckerprofil benötigt.',
  'mapping.noModelColorNote':
    'Druckköpfe ohne Modellfarbe bleiben ungenutzt. Welche Quellfarbe auf welchem Kopf landet, lässt sich unter „Quellfarben und Zuordnung“ ändern.',
  'mapping.mergedNote':
    'Mehrere Quellfarben teilen sich einen Druckkopf. Alles, was auf demselben Kopf landet, druckt in dessen Farbe.',
  'mapping.convert': 'U1-Projekt erstellen',
  'mapping.converting': 'U1-Projekt wird erstellt…',
  'mapping.headLimitButton': 'Mehr als vier Druckköpfe',
  'mapping.convertHint':
    'Die Druckeinstellungen basieren auf OrcaSlicer 2.5.5; kompatibel ab 2.5.0 (getestet mit 2.5.5+). Die Vorschau vor dem Slicen prüfen.',
  'mapping.keepPrinterProfile': 'Benutzerdefiniertes Druckerprofil in OrcaSlicer behalten',
  'mapping.orcaPrinterProfileName': 'Name des Druckerprofils in OrcaSlicer',
  'mapping.orcaPrinterProfilePlaceholder': 'z. B. Snapmaker U1 (0.4 nozzle) Custom',
  'mapping.noUsedColors':
    'Im Projekt wurde keine verwendete Quellfarbe erkannt. Alle Objekte verwenden die Farbe von T1.',

  'setup.cta': 'U1 einrichten',
  'setup.calloutTitle': 'Noch kein U1 verbunden',
  'setup.calloutBody': 'Verbinde deinen U1 einmal. Danach werden Farben und Materialien beim Laden automatisch übernommen.',
  'setup.modalTitle': 'Snapmaker U1 verbinden',
  'setup.modalBody':
    'Trage die Adresse deines U1 im lokalen Netzwerk ein. Die Farben und Materialien der Druckköpfe werden direkt vom Drucker gelesen.',
  'setup.connect': 'Verbinden',
  'setup.later': 'Später',
  'setup.connectedTitle': 'U1 verbunden',
  'setup.connectedBody': '{headCount} Druckköpfe erkannt, {occupied} belegt.',
  'setup.done': 'Fertig',
  'sync.connectedTitle': 'Mit U1 synchronisiert',
  'sync.refresh': 'Aktualisieren',
  'sync.disconnect': 'Trennen',
  'sync.dismiss': 'Ohne Synchronisierung fortfahren',
  'sync.errorTitle': 'U1 nicht synchronisiert',
  'sync.genericError': 'Der Drucker konnte nicht gelesen werden. Prüfe Adresse und Netzwerk und versuche es erneut.',
  'sync.rememberedTitle': 'Gespeicherter U1',
  'sync.load': 'Vom U1 laden',
  'sync.change': 'Ändern',
  'sync.loading': 'Wird geladen…',
  'sync.editingTitle': 'Druckeradresse ändern',
  'sync.cancel': 'Abbrechen',
  'sync.toggleTitle': 'Mit Snapmaker U1 synchronisieren',
  'sync.toggleSub': 'Farben und Materialien der Druckköpfe vom Drucker laden',
  'sync.addressLabel': 'Adresse des U1',
  'sync.addressPlaceholder': '192.168.1.50 oder u1.local',
  'sync.apiKeyLabel': 'API-Schlüssel (optional)',
  'sync.apiKeyPlaceholder': 'nur falls gesetzt',
  'sync.originBeforeLocalhost': 'Der U1 erlaubt Browserzugriffe von ',
  'sync.originAfterLocalhost': ', aber nicht von ',
  'sync.originAfterIp': '. Öffne die App für den Sync über ',
  'sync.noticeBase': '{headCount} Druckköpfe erkannt, {occupied} belegt ({slots}).',
  'sync.noticeAssignedFreeOne': '{assigned} davon erhalten Modellfarben, 1 bleibt frei.',
  'sync.noticeAssignedFreeMany': '{assigned} davon erhalten Modellfarben, {free} bleiben frei.',
  'sync.noticeAssignedAll': '{assigned} davon erhalten Modellfarben, alle belegt.',

  'head.aria': 'Druckkopf T{index}',
  'head.materialForShort': 'Material für T{index}',
  'head.materialFor': 'Material für Druckkopf T{index}',
  'head.chooseColor': 'Farbe für T{index} wählen',
  'head.colorFor': 'Farbe für Druckkopf T{index}',
  'head.printerEmpty': 'am Drucker nicht belegt',
  'head.printerColorFixed': 'Farbe kommt vom U1 und ist beim Synchronisieren festgelegt',
  'head.noModelColorAssigned': 'keine Modellfarbe zugeordnet',
  'head.free': 'nicht belegt',
  'head.sourceOne': '1 Quellfarbe',
  'head.sourceMany': '{count} Quellfarben',
  'head.noUsedSource': 'keine verwendete Quelle',
  'head.noModelColorTitle': 'Keine Modellfarbe zugeordnet',
  'head.noAssignmentNeeded': 'Keine Zuordnung nötig',
  'head.chipTitle': 'Farbe und Material von Quelle {id} übernehmen',
  'head.mismatchSame': 'Quelle nutzt {materials}. Gedruckt wird mit {material}.',
  'head.mismatchDifferent': 'Quelle nutzt {materials}. Gedruckt wird mit {material}. Material weicht ab.',

  'source.paintedOne': '1 bemalte Fläche',
  'source.paintedMany': '{count} bemalte Flächen',
  'source.objectOne': '1 Objekt',
  'source.objectMany': '{count} Objekte',
  'source.unused': 'nicht verwendet',
  'source.label': 'Quelle {id}',
  'source.targetGroupAria': 'Druckkopf für Quelle {id}',
  'source.targetAria': 'Quelle {id} auf Druckkopf T{head} legen',
  'source.targetDisabledTitle': 'T{head} ist am Drucker nicht belegt',
  'source.removeAria': 'Quelle {id} ausblenden',
  'source.removeTitle': 'Quelle ausblenden',
  'source.mix': 'Mix',
  'source.mixAria': 'Mischfarbe für Quelle {id} wählen',
  'source.mixTitle': 'Mischfarbe aus den geladenen Filamenten wählen',
  'mix.chooseFor': 'Mischfarbe für Quelle {id}',
  'mix.hint': 'Nur Druckköpfe mit demselben Material lassen sich mischen.',
  'mix.label': '{components}',
  'mix.swatchAria': 'Mischfarbe {label} für Quelle {id} wählen',
  'mix.none': 'Keine Mischung möglich: Dafür müssen mindestens zwei Druckköpfe dasselbe Material haben.',
  'mix.unavailable': 'Unterschiedliches Material – nicht mischbar',
  'mix.quickLabel': 'Schnellauswahl (3 von 4 Druckköpfen)',
  'mix.componentsLabel': 'Komponenten (2–3 Druckköpfe)',
  'mix.pickerLabel': 'Mischfarben-Picker aus den ausgewählten Druckköpfen – klicken oder ziehen',
  'mix.pickerAria': 'Mischfarben-Picker für Quelle {id}',
  'mix.apply': 'Mischung übernehmen',
  'mix.minTwo': 'Mindestens 2 Druckköpfe auswählen.',
  'mix.materialMismatchTitle': 'Material passt nicht zu den ausgewählten Komponenten',
  'mix.maxThree': 'Maximal 3 Komponenten pro Mischung (OrcaSlicer-Limit).',
  'mix.notes':
    'Der Picker zeigt nur Mischungen aus den ausgewählten Druckköpfen: bei 2 Druckköpfen eine Gradientskala, bei 3 ein Dreieck. Eine Ecke bzw. 100 % einer Komponente wird als reine Druckkopffarbe übernommen. Die Farbe ist eine subtraktive Näherung; OrcaSlicer druckt die Komponenten in abwechselnden Teilschichten.',

  'unused.title': 'Nicht verwendete Quellslots',
  'unused.hint':
    'Diese Slots kommen im Modell nicht vor. Sie sind keinem Druckkopf zugeordnet und müssen auch keinem zugeordnet werden.',
  'unused.include': 'Einbeziehen',
  'unused.includeAria': 'Quelle {id} einbeziehen',

  'sources.title': 'Quellfarben',
  'sources.assigned': '{active} zugeordnet',
  'sources.unusedSuffix': ', {inactive} nicht verwendet',

  'result.title': 'Fertig für OrcaSlicer',
  'result.body':
    'Das Projekt liegt als U1-3MF bereit. Öffne es in OrcaSlicer ab 2.5.0 (getestet mit 2.5.5+) und prüfe die Vorschau vor dem Slicen.',
  'result.meta': '{size}, {plates}, OrcaSlicer 2.5.0+',
  'result.used': 'verwendet',
  'result.unused': 'nicht verwendet',
  'result.mergedTitle': 'Zusammengeführte Quellfarben',
  'result.mergedLine': 'T{head}: Quelle {sources}',
  'result.mixedTitle': 'Gemischte Farben',
  'result.mixedSources': 'Quelle {sources}',
  'result.warningsTitle': 'Hinweise',
  'result.download': 'U1-3MF herunterladen',
  'result.back': 'Zuordnung ändern',

  'lib.plateFallback': 'Platte {id}',
  'lib.defaultPlateName': 'Platte 1',
  'lib.parse.notZip': 'Die Datei ist kein lesbares 3MF-Archiv.',
  'lib.parse.noModel': 'Im 3MF fehlt das 3D-Modell (3D/3dmodel.model).',
  'lib.parse.oddSettings':
    'Die Projekteinstellungen sind ungewöhnlich aufgebaut. Die Farben wurden aus dem Modell gelesen.',
  'lib.parse.unreadableSettings':
    'Die Projekteinstellungen konnten nicht gelesen werden. Die Farben wurden aus dem Modell gelesen.',
  'lib.parse.invalidPaintOne': '1 bemalte Fläche konnte nicht sicher gelesen werden und bleibt unverändert.',
  'lib.parse.invalidPaintMany':
    '{count} bemalte Flächen konnten nicht sicher gelesen werden und bleiben unverändert.',
  'lib.parse.noProject': 'Das 3MF enthält keine Projekteinstellungen. Es wird als einzelnes Filament auf T1 vorbereitet.',
  'lib.parse.noPlates': 'Im Projekt wurden keine Platten gefunden. Alle Objekte landen auf einer Platte.',
  'lib.build.headCount': 'Die Filamentliste konnte nicht auf vier Druckköpfe gesetzt werden.',
  'lib.profile.loadFailed': 'Das U1-Profil für {key} konnte nicht geladen werden.',

  'printer.addressEmpty': 'Gib die Adresse des U1 ein, zum Beispiel 192.168.1.50 oder u1.local.',
  'printer.addressInvalid': 'Die Adresse ist keine gültige IP-Adresse oder kein gültiger Hostname.',
  'printer.addressScheme': 'Für den U1 wird eine HTTP- oder HTTPS-Adresse benötigt.',
  'printer.addressHost': 'In der Adresse fehlt der Hostname oder die IP.',
  'printer.hintLocalhost':
    'Öffne diese Seite für den Druckersync über http://localhost:5173. Der U1 erlaubt Browserzugriffe von localhost, aber nicht von 127.0.0.1.',
  'printer.hintNetwork':
    'Prüfe, ob der U1 eingeschaltet und im selben Netzwerk ist. Falls die Seite nicht über localhost oder eine .lan-Adresse geladen wurde, blockiert der Drucker möglicherweise den Browserzugriff (CORS).',
  'printer.timeout': 'Der U1 hat innerhalb von 6,5 Sekunden nicht geantwortet.',
  'printer.unreachable': 'Der U1 war unter dieser Adresse nicht erreichbar.',
  'printer.httpError': 'Der U1 hat die Anfrage mit HTTP {status} beantwortet.{body}',
  'printer.noMoonraker':
    'Unter dieser Adresse antwortet kein Moonraker. Prüfe die IP und den Port (standardmäßig 80 oder 7125).',
  'printer.noFilamentData': 'Moonraker hat keine Filamentdaten für die Druckköpfe geliefert.',
  'printer.empty': 'Der U1 meldet keinen belegten Druckkopf. Lege zuerst Filament ein oder trage es am Drucker ein.',
  'printer.noOccupied': 'Keine belegten Druckköpfe',
} as const;

export type MessageKey = keyof typeof de;

const en: Record<MessageKey, string> = {
  'common.closeHint': 'Dismiss message',
  'footer.version': 'Version {version}',
  'footer.source': 'Source on GitHub',
  'common.byteB': '{value} B',
  'common.byteKB': '{value} KB',
  'common.byteMB': '{value} MB',
  'common.plateOne': '1 plate',
  'common.plateMany': '{count} plates',
  'common.plateInProject': '{plates} in project',
  'plates.outputLabel': 'Plates to export',
  'plates.modeAll': 'All plates',
  'plates.modeSelected': 'Selected only',
  'plates.chooseAria': 'Choose plates to export',
  'plates.selectNone': 'Select at least one plate to export.',
  'common.colorOne': '1 colour',
  'common.colorMany': '{count} colours',

  'language.label': 'Language',
  'language.auto': 'Automatic (browser)',
  'language.de': 'Deutsch',
  'language.en': 'English',

  'landing.hero': 'Four colours.\nFour printheads.',
  'landing.intro':
    'Prepare a MakerWorld 3MF for the Snapmaker U1. Assign colours to T1 to T4 and save the project for OrcaSlicer.',
  'landing.dropTitle': 'Drop 3MF here',
  'landing.dropSub': 'Or click to choose a file',
  'landing.loading': 'Reading 3MF…',
  'landing.chooseFile': 'Choose file',
  'landing.privacy': 'The file stays on this computer. Everything is processed in your browser.',
  'landing.asideAria': 'What the converter does',
  'landing.asideTitle': 'Turn a Bambu project into a U1 project',
  'landing.asideCopy': 'The file is rebuilt from the ground up, not just renamed.',
  'landing.factTargetLabel': 'Target',
  'landing.factTargetValue':
    'Snapmaker U1 with 0.4 mm nozzles and the 0.20 mm profile as a starting point. Nozzle and profile can be changed in the slicer.',
  'landing.factOutputLabel': 'Output',
  'landing.factOutputValue': '3MF project for OrcaSlicer 2.5.0+ (tested with 2.5.5+)',
  'landing.factMergeLabel': 'More than four colours',
  'landing.factMergeValue': 'Merged onto the four printheads',
  'landing.only3mfTitle': '3MF projects only',
  'landing.only3mfDetail': 'Choose a .3mf file from MakerWorld, Bambu Studio or a compatible slicer.',
  'landing.tooLargeTitle': 'The file is too large',
  'landing.tooLargeDetail': 'The browser processes files up to {size}.',

  'app.brandHome': 'U1 Farbwerk, go to home',
  'app.testedOrca': 'Tested with OrcaSlicer 2.5.5 and newer',
  'app.otherFile': 'Other file',
  'app.dropAria': 'Drop another 3MF here or click to choose a file',
  'app.dropTitle': 'Load new 3MF',
  'app.dropBody': 'Drop a file here or click to choose',

  'error.readTitle': 'The 3MF could not be read',
  'error.notZipNext': 'Zip the file again or download it directly from MakerWorld once more.',
  'error.noModelNext': 'The archive contains no 3D model. Is this a project 3MF from Bambu Studio?',
  'error.noSettingsNext': 'The project settings are missing. Download the 3MF from the slicer again.',
  'error.badSettingsNext': 'The project settings are damaged. Download the file again.',
  'error.genericDetail': 'The file may be damaged or incomplete. Download it again and try once more.',
  'error.noPreviewWarning': 'The 3D preview could not be built for this project. Conversion is still possible.',
  'error.convertTitle': 'Conversion failed',
  'error.convertDetail': '{message} Try again or choose another file.',
  'error.convertDetailGeneric': 'Try again or choose another file.',

  'file.sectionAria': 'Open project',
  'file.factsAria': 'Project scope',
  'file.source': 'Source: {source}',
  'file.faces': 'Faces',
  'file.colors': 'Colours',
  'file.merges': 'Merges',

  'viewer.sectionAria': '3D preview',
  'viewer.modelPreview': 'Model preview',
  'viewer.plateTabsAria': 'Plate in preview',
  'viewer.previewWithU1': 'Preview with colours from the U1',
  'viewer.allObjects': 'All objects',
  'viewer.outOfBed':
    'At least one object is outside the U1 bed (270 × 270 mm). Conversion keeps the positions unchanged. Move such objects onto the plate in OrcaSlicer.',
  'viewer.canvasAria': '3D preview of the model with the U1 colours',
  'viewer.resetView': 'Reset view',
  'viewer.hint': 'Drag to rotate, scroll to zoom',
  'viewer.truncated': 'Preview shortened for a large model. Conversion remains complete.',
  'viewer.fallbackTitle': 'A 3D preview could not be created for this project.',
  'viewer.fallbackBody': 'You can still assign colours and printheads and convert the project.',

  'mapping.title': 'Assign colours to printheads',
  'mapping.subtitle': 'Only source colours that are used need a printhead. Unused slots stay untouched.',
  'mapping.sourcesAndAssignment': 'Source colours and assignment',
  'mapping.sourcesAssigned': '{active} spread across {heads} printheads',
  'mapping.sourcesHint':
    'The preview uses the colours of the U1 printheads. Open this section only to change the assignment manually.',
  'mapping.headLimit':
    'The printer reports {headCount} printheads. The bundled OrcaSlicer stock profiles for the U1 are designed for four printheads. Preview and assignment work, but exporting a 3MF with more than four printheads requires an adapted printer profile.',
  'mapping.noModelColorNote':
    'Printheads without a model colour stay unused. You can change which source colour goes onto which head under “Source colours and assignment”.',
  'mapping.mergedNote':
    'Several source colours share one printhead. Everything that ends up on the same head prints in that head’s colour.',
  'mapping.convert': 'Create U1 project',
  'mapping.converting': 'Creating U1 project…',
  'mapping.headLimitButton': 'More than four printheads',
  'mapping.convertHint':
    'Print settings are based on OrcaSlicer 2.5.5; compatible with 2.5.0+ (tested with 2.5.5+). Check the preview before slicing.',
  'mapping.keepPrinterProfile': 'Keep custom printer profile in OrcaSlicer',
  'mapping.orcaPrinterProfileName': 'Printer profile name in OrcaSlicer',
  'mapping.orcaPrinterProfilePlaceholder': 'e.g. Snapmaker U1 (0.4 nozzle) Custom',
  'mapping.noUsedColors': 'No used source colour was detected in the project. All objects use the colour of T1.',

  'setup.cta': 'Set up U1',
  'setup.calloutTitle': 'No U1 connected yet',
  'setup.calloutBody': 'Connect your U1 once. After that, colours and materials are applied automatically when a file is loaded.',
  'setup.modalTitle': 'Connect Snapmaker U1',
  'setup.modalBody':
    'Enter your U1 address on the local network. Printhead colours and materials are read directly from the printer.',
  'setup.connect': 'Connect',
  'setup.later': 'Later',
  'setup.connectedTitle': 'U1 connected',
  'setup.connectedBody': '{headCount} printheads detected, {occupied} loaded.',
  'setup.done': 'Done',
  'sync.connectedTitle': 'Synced with U1',
  'sync.refresh': 'Refresh',
  'sync.disconnect': 'Disconnect',
  'sync.dismiss': 'Continue without syncing',
  'sync.errorTitle': 'U1 not synced',
  'sync.genericError': 'The printer could not be read. Check the address and network and try again.',
  'sync.rememberedTitle': 'Saved U1',
  'sync.load': 'Load from U1',
  'sync.change': 'Change',
  'sync.loading': 'Loading…',
  'sync.editingTitle': 'Change printer address',
  'sync.cancel': 'Cancel',
  'sync.toggleTitle': 'Sync with Snapmaker U1',
  'sync.toggleSub': 'Load printhead colours and materials from the printer',
  'sync.addressLabel': 'U1 address',
  'sync.addressPlaceholder': '192.168.1.50 or u1.local',
  'sync.apiKeyLabel': 'API key (optional)',
  'sync.apiKeyPlaceholder': 'only if one is set',
  'sync.originBeforeLocalhost': 'The U1 allows browser access from ',
  'sync.originAfterLocalhost': ', but not from ',
  'sync.originAfterIp': '. Open the app for syncing via ',
  'sync.noticeBase': '{headCount} printheads detected, {occupied} loaded ({slots}).',
  'sync.noticeAssignedFreeOne': '{assigned} of them receive model colours, 1 stays free.',
  'sync.noticeAssignedFreeMany': '{assigned} of them receive model colours, {free} stay free.',
  'sync.noticeAssignedAll': '{assigned} of them receive model colours, all are assigned.',

  'head.aria': 'Printhead T{index}',
  'head.materialForShort': 'Material for T{index}',
  'head.materialFor': 'Material for printhead T{index}',
  'head.chooseColor': 'Choose colour for T{index}',
  'head.colorFor': 'Colour for printhead T{index}',
  'head.printerEmpty': 'not loaded on the printer',
  'head.printerColorFixed': 'Colour comes from the U1 and is fixed while synced',
  'head.noModelColorAssigned': 'no model colour assigned',
  'head.free': 'not assigned',
  'head.sourceOne': '1 source colour',
  'head.sourceMany': '{count} source colours',
  'head.noUsedSource': 'no used source',
  'head.noModelColorTitle': 'No model colour assigned',
  'head.noAssignmentNeeded': 'No assignment needed',
  'head.chipTitle': 'Use colour and material from source {id}',
  'head.mismatchSame': 'Source uses {materials}. Printing with {material}.',
  'head.mismatchDifferent': 'Source uses {materials}. Printing with {material}. Material differs.',

  'source.paintedOne': '1 painted face',
  'source.paintedMany': '{count} painted faces',
  'source.objectOne': '1 object',
  'source.objectMany': '{count} objects',
  'source.unused': 'unused',
  'source.label': 'Source {id}',
  'source.targetGroupAria': 'Printhead for source {id}',
  'source.targetAria': 'Assign source {id} to printhead T{head}',
  'source.targetDisabledTitle': 'T{head} is not loaded on the printer',
  'source.removeAria': 'Hide source {id}',
  'source.removeTitle': 'Hide source',
  'source.mix': 'Mix',
  'source.mixAria': 'Choose a mixed colour for source {id}',
  'source.mixTitle': 'Choose a mixed colour from the loaded filaments',
  'mix.chooseFor': 'Mixed colour for source {id}',
  'mix.hint': 'Only printheads with the same material can be mixed.',
  'mix.label': '{components}',
  'mix.swatchAria': 'Choose mixed colour {label} for source {id}',
  'mix.none': 'No mixing possible: at least two printheads must use the same material.',
  'mix.unavailable': 'Different materials – cannot be mixed',
  'mix.quickLabel': 'Quick selection (3 of 4 printheads)',
  'mix.componentsLabel': 'Components (2–3 printheads)',
  'mix.pickerLabel': 'Mixed-colour picker from the selected printheads – click or drag',
  'mix.pickerAria': 'Mixed-colour picker for source {id}',
  'mix.apply': 'Use mixture',
  'mix.minTwo': 'Select at least 2 printheads.',
  'mix.materialMismatchTitle': 'Material does not match the selected components',
  'mix.maxThree': 'At most 3 components per mixture (OrcaSlicer limit).',
  'mix.notes':
    'The picker shows only mixtures of the selected printheads: a gradient bar for 2 printheads and a triangle for 3. A corner or 100 % of one component is applied as a pure printhead colour. The colour is a subtractive approximation; OrcaSlicer prints the components in alternating sublayers.',

  'unused.title': 'Unused source slots',
  'unused.hint':
    'These slots do not occur in the model. They are not assigned to a printhead and do not need to be assigned.',
  'unused.include': 'Include',
  'unused.includeAria': 'Include source {id}',

  'sources.title': 'Source colours',
  'sources.assigned': '{active} assigned',
  'sources.unusedSuffix': ', {inactive} unused',

  'result.title': 'Ready for OrcaSlicer',
  'result.body':
    'The project is ready as a U1 3MF. Open it in OrcaSlicer 2.5.0+ (tested with 2.5.5+) and check the preview before slicing.',
  'result.meta': '{size}, {plates}, OrcaSlicer 2.5.0+',
  'result.used': 'used',
  'result.unused': 'unused',
  'result.mergedTitle': 'Merged source colours',
  'result.mergedLine': 'T{head}: source {sources}',
  'result.mixedTitle': 'Mixed colours',
  'result.mixedSources': 'source {sources}',
  'result.warningsTitle': 'Notes',
  'result.download': 'Download U1 3MF',
  'result.back': 'Change assignment',

  'lib.plateFallback': 'Plate {id}',
  'lib.defaultPlateName': 'Plate 1',
  'lib.parse.notZip': 'The file is not a readable 3MF archive.',
  'lib.parse.noModel': 'The 3D model (3D/3dmodel.model) is missing from the 3MF.',
  'lib.parse.oddSettings': 'The project settings have an unusual structure. Colours were read from the model.',
  'lib.parse.unreadableSettings': 'The project settings could not be read. Colours were read from the model.',
  'lib.parse.invalidPaintOne': '1 painted face could not be read safely and stays unchanged.',
  'lib.parse.invalidPaintMany': '{count} painted faces could not be read safely and stay unchanged.',
  'lib.parse.noProject': 'The 3MF contains no project settings. It is prepared as a single filament on T1.',
  'lib.parse.noPlates': 'No plates were found in the project. All objects are placed on one plate.',
  'lib.build.headCount': 'The filament list could not be set to four printheads.',
  'lib.profile.loadFailed': 'The U1 profile for {key} could not be loaded.',

  'printer.addressEmpty': 'Enter the U1 address, for example 192.168.1.50 or u1.local.',
  'printer.addressInvalid': 'The address is not a valid IP address or hostname.',
  'printer.addressScheme': 'The U1 needs an HTTP or HTTPS address.',
  'printer.addressHost': 'The address is missing a hostname or IP.',
  'printer.hintLocalhost':
    'Open this page for printer sync via http://localhost:5173. The U1 allows browser access from localhost, but not from 127.0.0.1.',
  'printer.hintNetwork':
    'Check that the U1 is switched on and on the same network. If the page was not loaded via localhost or a .lan address, the printer may block browser access (CORS).',
  'printer.timeout': 'The U1 did not respond within 6.5 seconds.',
  'printer.unreachable': 'The U1 was not reachable at this address.',
  'printer.httpError': 'The U1 answered the request with HTTP {status}.{body}',
  'printer.noMoonraker': 'No Moonraker is responding at this address. Check the IP and port (80 or 7125 by default).',
  'printer.noFilamentData': 'Moonraker did not provide filament data for the printheads.',
  'printer.empty': 'The U1 reports no loaded printhead. Load filament or set it up on the printer first.',
  'printer.noOccupied': 'No loaded printheads',
};

export const catalogs: Record<Locale, Record<MessageKey, string>> = { de, en };

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  let text = catalogs[locale][key] ?? de[key] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

export function translator(locale: Locale): Translate {
  return (key, params) => translate(locale, key, params);
}
