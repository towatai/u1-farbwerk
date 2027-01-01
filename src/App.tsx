import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { version as appVersion } from '../package.json';
import {
  AlertTriangle,
  ArrowRight,
  FileBox,
  FolderOpen,
  Globe,
  ChevronDown,
  ChevronUp,
  Info,
  Layers,
  LockKeyhole,
  Printer,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { ModelViewer } from './components/ModelViewer';
import { PrintheadCard } from './components/PrintheadCard';
import { ResultPanel } from './components/ResultPanel';
import { SourceRow } from './components/SourceRow';
import { useI18n } from './i18n';
import type { Translate } from './i18n/messages';
import type { TargetMaterial } from './lib/colors';
import { applyPrinterToMapping } from './lib/mapping';
import {
  buildMixedEntry,
  mixedRecipeKey,
  type MixedComponent,
} from './lib/mixing';
import {
  fetchPrinterSlots,
  PrinterSyncError,
  summarizePrinterSlots,
  type PrinterSnapshot,
} from './lib/printer';
import {
  computePlateExportShifts,
  computePlateSourceUsage,
  loadModelScene,
  renderPlateGeometry,
  type ModelScene,
} from './lib/modelGeometry';
import { renderPlateThumbnail, type PlateThumbnail } from './lib/thumbnail';
import {
  buildU1Project,
  byteSizeLabel,
  defaultMapping,
  extensionOf,
  loadMaterialConfig,
  parseProject,
  suggestHeadForSource,
  ThreeMfError,
  UNASSIGNED,
  type ConversionReport,
  type ParsedProject,
  type SourceFilament,
  type TargetHead,
} from './lib/threeMf';

const EMPTY_HEADS: TargetHead[] = [
  { color: '#C45B2C', material: 'PLA' },
  { color: '#2C6E78', material: 'PLA' },
  { color: '#D7B33F', material: 'PLA' },
  { color: '#6F7D57', material: 'PLA' },
];

const MAX_FILE_BYTES = 320 * 1024 * 1024;
const PRINTER_STORAGE_KEY = 'u1-farbwerk-printer-address';
const PRINTER_PROFILE_STORAGE_KEY = 'u1-farbwerk-orca-printer-profile';
const SETUP_DISMISSED_KEY = 'u1-farbwerk-setup-dismissed';

function readPrinterProfileName(): string {
  try {
    return localStorage.getItem(PRINTER_PROFILE_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function rememberPrinterProfileName(value: string) {
  try {
    if (value.trim()) localStorage.setItem(PRINTER_PROFILE_STORAGE_KEY, value);
    else localStorage.removeItem(PRINTER_PROFILE_STORAGE_KEY);
  } catch {
    // Storage can be unavailable in private windows.
  }
}

function consumeOrcaProfileParam(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const value = url.searchParams.get('orcaProfile');
    if (value === null) return null;
    url.searchParams.delete('orcaProfile');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    const trimmed = value.trim();
    if (!trimmed) return null;
    rememberPrinterProfileName(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

const INITIAL_PROFILE_FROM_URL = consumeOrcaProfileParam();

function readSetupDismissed(): boolean {
  try {
    return localStorage.getItem(SETUP_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function markSetupDismissed(): void {
  try {
    localStorage.setItem(SETUP_DISMISSED_KEY, '1');
  } catch {
    // Without storage the assistant simply appears again on the next visit.
  }
}

function readRememberedAddress(): string {
  try {
    return localStorage.getItem(PRINTER_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

function rememberAddress(value: string) {
  const next = value.trim();
  if (!next) return;
  try {
    localStorage.setItem(PRINTER_STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable in private windows; the session still works.
  }
}

type Busy = 'loading' | 'converting' | null;

interface AppError {
  title: string;
  detail: string;
}

interface ResultState {
  report: ConversionReport;
  url: string;
}

interface CustomMix {
  key: string;
  components: MixedComponent[];
}

const tick = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function sourceSummary(project: ParsedProject, t: Translate): string {
  const used = project.filaments.filter((f) => f.used).length;
  const shown = used || project.filaments.length;
  return shown === 1 ? t('common.colorOne') : t('common.colorMany', { count: shown });
}

function fileError(error: unknown, t: Translate): AppError {
  if (error instanceof ThreeMfError) {
    const next: Record<ThreeMfError['code'], string> = {
      not_zip: t('error.notZipNext'),
      no_model: t('error.noModelNext'),
      no_settings: t('error.noSettingsNext'),
      bad_settings: t('error.badSettingsNext'),
    };
    return { title: t('error.readTitle'), detail: `${error.message} ${next[error.code]}` };
  }
  return { title: t('error.readTitle'), detail: t('error.genericDetail') };
}

export default function App() {
  const { t, locale, setPreference } = useI18n();
  const numberLocale = locale === 'de' ? 'de-DE' : 'en-US';
  const [project, setProject] = useState<ParsedProject | null>(null);
  const [scene, setScene] = useState<ModelScene | null>(null);
  const [mapping, setMapping] = useState<number[]>([]);
  const [heads, setHeads] = useState<TargetHead[]>(EMPTY_HEADS);
  const [previewPlateId, setPreviewPlateId] = useState<number | null>(null);
  const [plateMode, setPlateMode] = useState<'all' | 'selected'>('all');
  const [selectedPlateIds, setSelectedPlateIds] = useState<number[]>([]);
  const [preservePrinterProfile, setPreservePrinterProfile] = useState(true);
  const [printerProfileName, setPrinterProfileName] = useState(
    () => INITIAL_PROFILE_FROM_URL ?? readPrinterProfileName(),
  );
  const [customMixes, setCustomMixes] = useState<CustomMix[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [result, setResult] = useState<ResultState | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [viewerResetKey, setViewerResetKey] = useState(0);
  const [printer, setPrinter] = useState<PrinterSnapshot | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(() => !readRememberedAddress());
  const [savedAddress, setSavedAddress] = useState(readRememberedAddress);
  const [syncAddress, setSyncAddress] = useState(readRememberedAddress);
  const [syncKey, setSyncKey] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState<AppError | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const resultRef = useRef<ResultState | null>(null);
  resultRef.current = result;

  useEffect(() => {
    return () => {
      if (resultRef.current?.url) URL.revokeObjectURL(resultRef.current.url);
    };
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PRINTER_PROFILE_STORAGE_KEY) setPrinterProfileName(event.newValue ?? '');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    // Optional bridge started by the OrcaSlicer plugin: profile updates from
    // OrcaSlicer are picked up without opening the web page again.
    let cancelled = false;
    const poll = async () => {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 1500);
        const response = await fetch('http://127.0.0.1:47311/profile', {
          cache: 'no-store',
          signal: controller.signal,
        });
        window.clearTimeout(timer);
        if (!response.ok) return;
        const data = (await response.json()) as { name?: unknown };
        const name = typeof data.name === 'string' ? data.name.trim() : '';
        if (cancelled || !name) return;
        setPrinterProfileName((current) => {
          if (current === name) return current;
          rememberPrinterProfileName(name);
          return name;
        });
      } catch {
        // Plugin/bridge not running.
      }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  const closeSetup = useCallback(() => {
    markSetupDismissed();
    setSetupOpen(false);
  }, []);

  useEffect(() => {
    if (!setupOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSetup();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setupOpen, closeSetup]);

  const invalidateResult = useCallback(() => {
    setResult((current) => {
      if (current?.url) URL.revokeObjectURL(current.url);
      return null;
    });
  }, []);

  const resetProject = useCallback(() => {
    invalidateResult();
    setProject(null);
    setScene(null);
    setMapping([]);
    setHeads(EMPTY_HEADS);
    setCustomMixes([]);
    setPreviewPlateId(null);
    setPlateMode('all');
    setSelectedPlateIds([]);
    setError(null);
    setSyncError(null);
    setBusy(null);
  }, [invalidateResult]);

  const openFile = useCallback(
    async (file: File) => {
      setError(null);
      if (extensionOf(file.name) !== '3mf') {
        setError({ title: t('landing.only3mfTitle'), detail: t('landing.only3mfDetail') });
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        setError({
          title: t('landing.tooLargeTitle'),
          detail: t('landing.tooLargeDetail', { size: byteSizeLabel(MAX_FILE_BYTES) }),
        });
        return;
      }
      invalidateResult();
      setBusy('loading');
      await tick(40);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = parseProject(bytes, file.name, locale);
        let loadedScene: ModelScene | null = null;
        try {
          loadedScene = loadModelScene(parsed);
        } catch {
          parsed.warnings.push(t('error.noPreviewWarning'));
        }
        const defaults = defaultMapping(parsed.filaments);
        const plateIds = parsed.plates.map((plate) => plate.id);
        setProject(parsed);
        setScene(loadedScene);
        setPrinter(null);
        setMapping(defaults.mapping);
        setHeads(defaults.heads);
        setCustomMixes([]);
        setPreviewPlateId(plateIds[0] ?? null);
        setPlateMode('all');
        setSelectedPlateIds(plateIds);
        setViewerResetKey((key) => key + 1);
        setSyncOpen(!savedAddress);
        setSyncNotice(null);
        setSyncError(null);
        if (savedAddress) {
          // A remembered printer is tried automatically with the same timeout
          // as the manual sync. The U1 can take a moment to answer, especially
          // while a large model is being prepared for the preview.
          void syncFromPrinter(savedAddress, { project: parsed, mapping: defaults.mapping });
        } else if (!readSetupDismissed()) {
          // The assistant belongs to the workspace: it opens after the first
          // 3MF is loaded, not on the empty landing page.
          setSetupOpen(true);
        }
      } catch (err) {
        setError(fileError(err, t));
      } finally {
        setBusy(null);
      }
    },
    [invalidateResult, savedAddress, t, locale],
  );

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void openFile(file);
  };

  const plateIds = useMemo(() => project?.plates.map((plate) => plate.id) ?? [], [project]);
  const multiPlate = plateIds.length > 1;
  const outputPlateIds = useMemo(
    () =>
      multiPlate && plateMode === 'selected'
        ? selectedPlateIds.filter((id) => plateIds.includes(id))
        : plateIds,
    [multiPlate, plateMode, selectedPlateIds, plateIds],
  );
  const noPlateSelected = multiPlate && plateMode === 'selected' && outputPlateIds.length === 0;

  const mixedPalette = useMemo(
    () => customMixes.map((mix) => buildMixedEntry(heads, mix.components, mix.key)),
    [customMixes, heads],
  );
  const targetColors = useMemo(
    () => [...heads.map((head) => head.color), ...mixedPalette.map((entry) => entry.color)],
    [heads, mixedPalette],
  );

  const previewData = useMemo(() => {
    if (!scene || !project) return null;
    return renderPlateGeometry(scene, project, previewPlateId, mapping, targetColors, {
      limit: 3_000_000,
    });
  }, [scene, project, previewPlateId, mapping, targetColors]);

  const previewOutOfBed = useMemo(() => {
    const bbox = previewData?.bbox;
    if (!bbox) return false;
    const eps = 0.5;
    return (
      bbox.min[0] < -eps ||
      bbox.min[1] < -eps ||
      bbox.max[0] > 270 + eps ||
      bbox.max[1] > 271 + eps ||
      bbox.min[2] < -0.5 ||
      bbox.max[2] > 270.5
    );
  }, [previewData]);

  const usedFilaments = useMemo(() => project?.filaments.filter((f) => f.used) ?? [], [project]);
  const activeSources = useMemo(
    () => (project ? project.filaments.filter((f) => (mapping[f.index] ?? UNASSIGNED) >= 0) : []),
    [project, mapping],
  );
  const inactiveSources = useMemo(
    () => (project ? project.filaments.filter((f) => (mapping[f.index] ?? UNASSIGNED) < 0) : []),
    [project, mapping],
  );
  const plateSourceUsage = useMemo(
    () => (scene && project ? computePlateSourceUsage(scene, project) : new Map<number, Set<number>>()),
    [scene, project],
  );
  // The source colour list follows the plate selected in the preview tabs
  // (P1, P2, ...), not the export selection in "Selected only".
  const previewScopedColors = useMemo<Set<number> | null>(() => {
    if (!multiPlate || previewPlateId === null) return null;
    return new Set(plateSourceUsage.get(previewPlateId) ?? []);
  }, [multiPlate, previewPlateId, plateSourceUsage]);
  const displayedActiveSources = useMemo(
    () =>
      previewScopedColors === null
        ? activeSources
        : activeSources.filter((source) => !source.used || previewScopedColors.has(source.id)),
    [activeSources, previewScopedColors],
  );
  const usedCount = usedFilaments.length;
  const disabledHeads = useMemo(
    () => (printer ? printer.slots.filter((slot) => !slot.present).map((slot) => slot.index) : []),
    [printer],
  );
  const headLimitExceeded = Boolean(printer && printer.headCount > 4);
  const mergedCount = useMemo(() => {
    if (!project) return 0;
    return heads.map((_, head) => head).reduce((sum, head) => {
      const count = usedFilaments.filter((f) => mapping[f.index] === head).length;
      return sum + Math.max(0, count - 1);
    }, 0);
  }, [project, usedFilaments, mapping, heads]);

  const assignSource = (sourceIndex: number, target: number) => {
    if (!project) return;
    const source = project.filaments[sourceIndex];
    const previous = mapping[sourceIndex];
    if (previous === target) return;
    const targetHadSource = mapping.some((head, index) => index !== sourceIndex && head === target);
    setMapping((current) => current.map((head, index) => (index === sourceIndex ? target : head)));
    // With a synchronized printer the loaded colours and materials are fixed.
    // Reassigning a source colour adopts the target head's loaded filament
    // instead of overwriting the head with the source colour.
    if (target < 4 && !targetHadSource && !printer) {
      setHeads((current) => current.map((head, index) => (index === target ? { color: source.color, material: source.material } : head)));
    }
    invalidateResult();
  };

  const includeSource = (source: SourceFilament) => {
    if (!project) return;
    const target = suggestHeadForSource(source.index, source.color, mapping, heads.map((head) => head.color));
    const targetHadSource = mapping.some((head, index) => index !== source.index && head === target);
    setMapping((current) => current.map((head, index) => (index === source.index ? target : head)));
    if (target < 4 && !targetHadSource && !printer) {
      setHeads((current) => current.map((head, index) => (index === target ? { color: source.color, material: source.material } : head)));
    }
    invalidateResult();
  };

  const excludeSource = (sourceIndex: number) => {
    const source = project?.filaments[sourceIndex];
    if (!source || source.used) return;
    setMapping((current) => current.map((head, index) => (index === sourceIndex ? UNASSIGNED : head)));
    invalidateResult();
  };

  const syncFromPrinter = async (
    addressOverride?: string,
    context?: { project: ParsedProject; mapping: number[]; timeoutMs?: number },
  ) => {
    if (syncBusy) return;
    const targetProject = context?.project ?? project;
    const targetMapping = context?.mapping ?? mapping;
    const timeoutMs = context?.timeoutMs ?? 6500;
    const targetAddress = (addressOverride ?? syncAddress).trim();
    setSyncAddress(targetAddress);
    // Remember the address as soon as a sync is attempted, even when the printer
    // is currently offline. It stays available across page reloads.
    if (targetAddress) {
      rememberAddress(targetAddress);
      setSavedAddress(targetAddress);
    }
    setSyncBusy(true);
    setSyncError(null);
    try {
      const snapshot = await fetchPrinterSlots(targetAddress, syncKey, fetch, timeoutMs, locale);
      setSyncAddress(snapshot.baseUrl);
      rememberAddress(snapshot.baseUrl);
      setSavedAddress(snapshot.baseUrl);
      setPrinter(snapshot);
      setSyncOpen(false);
      let assignedHeadCount: number | null = null;
      if (targetProject) {
        const applied = applyPrinterToMapping(targetProject.filaments, targetMapping, snapshot.slots);
        setHeads(applied.heads);
        setMapping(applied.mapping);
        setCustomMixes([]);
        assignedHeadCount = new Set(
          applied.mapping.filter((head, sourceIndex) => head >= 0 && targetProject.filaments[sourceIndex]?.used),
        ).size;
        invalidateResult();
      }
      const occupied = snapshot.slots.filter((slot) => slot.present).length;
      let notice = t('sync.noticeBase', {
        headCount: snapshot.headCount,
        occupied,
        slots: summarizePrinterSlots(snapshot.slots, locale),
      });
      if (assignedHeadCount !== null) {
        const free = occupied - assignedHeadCount;
        notice += ` ${
          free === 0
            ? t('sync.noticeAssignedAll', { assigned: assignedHeadCount })
            : free === 1
              ? t('sync.noticeAssignedFreeOne', { assigned: assignedHeadCount })
              : t('sync.noticeAssignedFreeMany', { assigned: assignedHeadCount, free })
        }`;
      }
      setSyncNotice(notice);
    } catch (err) {
      if (err instanceof PrinterSyncError) {
        setSyncError({ title: t('sync.errorTitle'), detail: [err.message, err.hint].filter(Boolean).join(' ') });
      } else {
        setSyncError({ title: t('sync.errorTitle'), detail: t('sync.genericError') });
      }
    } finally {
      setSyncBusy(false);
    }
  };

  const disconnectPrinter = () => {
    setPrinter(null);
    setSyncKey('');
    setSyncError(null);
    setSyncNotice(null);
    if (project) {
      const defaults = defaultMapping(project.filaments);
      setMapping(defaults.mapping);
      setHeads(defaults.heads);
      setCustomMixes([]);
      invalidateResult();
    }
  };

  const changeHeadColor = (index: number, color: string) => {
    setHeads((current) => current.map((head, i) => (i === index ? { ...head, color } : head)));
    invalidateResult();
  };

  const changeHeadMaterial = (index: number, material: TargetMaterial) => {
    const nextHeads = heads.map((head, i) => (i === index ? { ...head, material } : head));
    const nextPalette = customMixes.map((mix) => buildMixedEntry(nextHeads, mix.components, mix.key));
    setHeads(nextHeads);
    setMapping((current) =>
      current.map((target) => (target >= 4 && !nextPalette[target - 4]?.available ? UNASSIGNED : target)),
    );
    invalidateResult();
  };

  const assignMixedSource = (sourceIndex: number, components: MixedComponent[]) => {
    if (!project) return;
    const entry = buildMixedEntry(heads, components);
    if (entry.components.length === 1) {
      // 100 % of one component is a pure printhead colour, not a mixed filament.
      const head = entry.components[0].head;
      setMapping((current) => current.map((target, index) => (index === sourceIndex ? head : target)));
      invalidateResult();
      return;
    }
    if (!entry.available) return;
    const key = mixedRecipeKey(entry.components);
    const existing = customMixes.findIndex((mix) => mix.key === key);
    let paletteIndex = existing;
    if (existing < 0) {
      paletteIndex = customMixes.length;
      setCustomMixes((current) => [...current, { key, components: entry.components }]);
    }
    setMapping((current) => current.map((target, index) => (index === sourceIndex ? paletteIndex + 4 : target)));
    invalidateResult();
  };

  const adoptSource = (index: number, sourceIndex: number) => {
    if (!project) return;
    const source = project.filaments[sourceIndex];
    setHeads((current) => current.map((head, i) => (i === index ? { color: source.color, material: source.material } : head)));
    invalidateResult();
  };

  const convert = async () => {
    if (!project || (printer && printer.headCount > 4) || noPlateSelected) return;
    setError(null);
    setBusy('converting');
    await tick(60);
    try {
      const config = await loadMaterialConfig(heads, fetch, document.baseURI, locale);
      const usedTargets = Array.from(new Set(usedFilaments.map((f) => mapping[f.index]).filter((target) => target >= 0)));
      const platesToConvert = multiPlate && plateMode === 'selected' ? outputPlateIds : plateIds;
      const plateFilterActive = platesToConvert.length > 0 && platesToConvert.length < plateIds.length;
      let thumbnails: Record<number, PlateThumbnail> | undefined;
      if (scene) {
        const rendered: Record<number, PlateThumbnail> = {};
        for (const id of platesToConvert) {
          const geometry = renderPlateGeometry(scene, project, id, mapping, targetColors, {
            limit: 2_000_000,
          });
          const thumb = await renderPlateThumbnail(geometry, 512);
          if (thumb) rendered[id] = thumb;
        }
        if (Object.keys(rendered).length) thumbnails = rendered;
      }
      // When only a subset of plates is exported, each selected plate is
      // renumbered and moved onto the U1 bed. Keeping every plate preserves
      // Bambu's multi-plate coordinate layout, which OrcaSlicer understands.
      const plateShifts =
        scene && plateFilterActive ? computePlateExportShifts(scene, project, platesToConvert) : undefined;
      const { output, report } = buildU1Project({
        bytes: new Uint8Array(),
        project,
        options: {
          mapping,
          heads,
          mixedTargets: mixedPalette.map((entry) => ({
            color: entry.color,
            material: entry.material,
            components: entry.components,
          })),
          preservePrinterProfile,
          printerProfileName: preservePrinterProfile ? printerProfileName.trim() : '',
          thumbnails,
          plateIds: plateFilterActive ? platesToConvert : undefined,
        },
        baseConfig: config,
        locale,
        plateShifts,
      });
      if (usedTargets.length === 0) {
        report.warnings.push(t('mapping.noUsedColors'));
      }
      const blob = new Blob([output as BlobPart], { type: 'model/3mf' });
      const url = URL.createObjectURL(blob);
      setResult({ report, url });
      setBusy(null);
    } catch (err) {
      setBusy(null);
      setError({
        title: t('error.convertTitle'),
        detail:
          err instanceof Error
            ? t('error.convertDetail', { message: err.message })
            : t('error.convertDetailGeneric'),
      });
    }
  };

  const loading = busy === 'loading';

  const renderSourceList = () => (
    <>
      <div className="source-heading">
        <h3>{t('sources.title')}</h3>
        <span>
          {t('sources.assigned', { active: displayedActiveSources.length })}
          {inactiveSources.length ? t('sources.unusedSuffix', { inactive: inactiveSources.length }) : ''}
        </span>
      </div>
      <ul className="source-list">
        {[...displayedActiveSources]
          .sort((a, b) => Number(b.used) - Number(a.used) || a.index - b.index)
          .map((source) => (
            <SourceRow
              key={source.index}
              source={source}
              target={mapping[source.index] ?? 0}
              heads={heads}
              mixedPalette={mixedPalette}
              disabledHeads={disabledHeads}
              onAssign={(target) => assignSource(source.index, target)}
              onAssignMix={(components) => assignMixedSource(source.index, components)}
              onRemove={source.used ? undefined : () => excludeSource(source.index)}
            />
          ))}
      </ul>

      {inactiveSources.length ? (
        <details className="unused-sources">
          <summary>
            <span>{t('unused.title')}</span>
            <span className="unused-count">{inactiveSources.length}</span>
          </summary>
          <p className="unused-hint">{t('unused.hint')}</p>
          <ul>
            {inactiveSources.map((source) => (
              <li key={source.index}>
                <span className="unused-swatch" style={{ backgroundColor: source.color }} aria-hidden="true" />
                <span className="unused-name">{t('source.label', { id: source.id })}</span>
                <span className="unused-type">{source.type}</span>
                <span className="unused-color">{source.color}</span>
                <button
                  type="button"
                  className="unused-include"
                  onClick={() => includeSource(source)}
                  aria-label={t('unused.includeAria', { id: source.id })}
                >
                  {t('unused.include')}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );

  return (
    <div
      className={`app${dragActive ? ' is-dragging' : ''}`}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragActive(true);
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragActive(false);
      }}
      onDrop={onDrop}
    >
      <header className="topbar">
        <div className="topbar-inner">
          <button type="button" className="brand" onClick={resetProject} aria-label={t('app.brandHome')}>
            <span className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </span>
            <span className="brand-name">U1 Farbwerk</span>
          </button>
          <div className="topbar-right">
            <div className="language-switch" role="group" aria-label={t('language.label')}>
              <Globe size={14} aria-hidden="true" />
              {(['de', 'en'] as const).map((code) => (
                <button
                  key={code}
                  type="button"
                  className={`language-option${locale === code ? ' is-active' : ''}`}
                  aria-pressed={locale === code}
                  onClick={() => setPreference(code)}
                >
                  {code.toUpperCase()}
                </button>
              ))}
            </div>
            <span className="target-badge" title={t('app.testedOrca')}>
              OrcaSlicer 2.5.0+
            </span>
          </div>
        </div>
      </header>

      <input
        ref={inputRef}
        type="file"
        accept=".3mf,model/3mf,application/vnd.ms-package.3dmanufacturing-3dmodel+xml"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void openFile(file);
        }}
      />

      {dragActive ? (
        <div className="drag-overlay" aria-hidden="true">
          <div className="drag-overlay-inner">
            <Upload size={28} />
            <p>3MF hier ablegen</p>
          </div>
        </div>
      ) : null}

      {!project ? (
        <main className="landing">
          <section className="intro" aria-labelledby="intro-title">
            <h1 id="intro-title">{t('landing.hero')}</h1>
            <p className="intro-copy">{t('landing.intro')}</p>
            <button type="button" className="dropzone" onClick={() => inputRef.current?.click()} disabled={loading}>
              <span className="dropzone-icon" aria-hidden="true">
                {loading ? <span className="spinner" /> : <FolderOpen size={26} />}
              </span>
              <span className="dropzone-copy">
                <span className="dropzone-title">{loading ? t('landing.loading') : t('landing.dropTitle')}</span>
                <span className="dropzone-sub">{t('landing.dropSub')}</span>
              </span>
              <span className="dropzone-action" aria-hidden="true">
                {t('landing.chooseFile')}
                <ArrowRight size={16} />
              </span>
            </button>
            {error ? (
              <div className="error-banner" role="alert">
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <p className="error-title">{error.title}</p>
                  <p className="error-detail">{error.detail}</p>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setError(null)}
                  aria-label={t('common.closeHint')}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            <p className="privacy-line">
              <LockKeyhole size={14} aria-hidden="true" />
              {t('landing.privacy')}
            </p>
          </section>

          <aside className="intro-aside" aria-label={t('landing.asideAria')}>
            <div className="aside-head">
              <p className="aside-title">{t('landing.asideTitle')}</p>
              <p className="aside-copy">{t('landing.asideCopy')}</p>
            </div>
            <div className="head-rail" aria-hidden="true">
              {EMPTY_HEADS.map((head, index) => (
                <div className="rail-slot" key={index}>
                  <span className="rail-number">T{index + 1}</span>
                  <span className="rail-bar" style={{ backgroundColor: head.color }} />
                </div>
              ))}
            </div>
            <dl className="fact-list">
              <div>
                <dt>{t('landing.factTargetLabel')}</dt>
                <dd>{t('landing.factTargetValue')}</dd>
              </div>
              <div>
                <dt>{t('landing.factOutputLabel')}</dt>
                <dd>{t('landing.factOutputValue')}</dd>
              </div>
              <div>
                <dt>{t('landing.factMergeLabel')}</dt>
                <dd>{t('landing.factMergeValue')}</dd>
              </div>
            </dl>
          </aside>
        </main>
      ) : (
        <main className="workspace">
          <section className="file-bar" aria-label={t('file.sectionAria')}>
            <div className="file-identity">
              <span className="file-icon" aria-hidden="true">
                <FileBox size={18} />
              </span>
              <div>
                <h1 className="file-name">{project.fileName}</h1>
                <p className="file-meta">
                  {byteSizeLabel(project.size)}
                  <span className="meta-sep" aria-hidden="true" />
                  {t('file.source', { source: project.sourcePrinter })}
                  <span className="meta-sep" aria-hidden="true" />
                  {sourceSummary(project, t)}
                  {plateIds.length ? (
                    <>
                      <span className="meta-sep" aria-hidden="true" />
                      {plateIds.length === 1
                        ? t('common.plateOne')
                        : t('common.plateMany', { count: plateIds.length })}
                    </>
                  ) : null}
                </p>
              </div>
            </div>
            <div className="file-facts" aria-label={t('file.factsAria')}>
              <div>
                <span className="fact-number">{project.totalTriangles.toLocaleString(numberLocale)}</span>
                <span className="fact-label">{t('file.faces')}</span>
              </div>
              <div>
                <span className="fact-number">{usedCount}</span>
                <span className="fact-label">{t('file.colors')}</span>
              </div>
              <div>
                <span className="fact-number">{mergedCount}</span>
                <span className="fact-label">{t('file.merges')}</span>
              </div>
            </div>
          </section>

          <button
            type="button"
            className="replace-drop"
            onClick={() => inputRef.current?.click()}
            aria-label={t('app.dropAria')}
          >
            <span className="replace-drop-icon" aria-hidden="true">
              <Upload size={16} />
            </span>
            <span>
              <strong>{t('app.dropTitle')}</strong> {t('app.dropBody')}
            </span>
          </button>

          {error ? (
            <div className="error-banner workspace-error" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              <div>
                <p className="error-title">{error.title}</p>
                <p className="error-detail">{error.detail}</p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setError(null)}
                aria-label={t('common.closeHint')}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div className="workspace-grid">
            <section className="viewer-panel" aria-label={t('viewer.sectionAria')}>
              <div className="viewer-head">
                <div className="viewer-heading">
                  <Layers size={17} aria-hidden="true" />
                  <h2>
                    {previewPlateId
                      ? project.plates.find((p) => p.id === previewPlateId)?.name ||
                        t('lib.plateFallback', { id: previewPlateId })
                      : t('viewer.modelPreview')}
                  </h2>
                </div>
                {plateIds.length > 1 ? (
                  <div className="plate-tabs" role="tablist" aria-label={t('viewer.plateTabsAria')}>
                    {project.plates.map((plate) => (
                      <button
                        key={plate.id}
                        type="button"
                        role="tab"
                        aria-selected={previewPlateId === plate.id}
                        className={`plate-tab${previewPlateId === plate.id ? ' is-active' : ''}`}
                        onClick={() => setPreviewPlateId(plate.id)}
                      >
                        P{plate.id}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              {multiPlate ? (
                <div className="plate-selection">
                  <div className="plate-selection-row">
                    <span className="plate-selection-label">{t('plates.outputLabel')}</span>
                    <div className="plate-mode" role="group" aria-label={t('plates.outputLabel')}>
                      <button
                        type="button"
                        className={`plate-mode-button${plateMode === 'all' ? ' is-active' : ''}`}
                        aria-pressed={plateMode === 'all'}
                        onClick={() => {
                          setPlateMode('all');
                          invalidateResult();
                        }}
                      >
                        {t('plates.modeAll')}
                      </button>
                      <button
                        type="button"
                        className={`plate-mode-button${plateMode === 'selected' ? ' is-active' : ''}`}
                        aria-pressed={plateMode === 'selected'}
                        onClick={() => {
                          setPlateMode('selected');
                          invalidateResult();
                        }}
                      >
                        {t('plates.modeSelected')}
                      </button>
                    </div>
                  </div>
                  {plateMode === 'selected' ? (
                    <div className="plate-choices" role="group" aria-label={t('plates.chooseAria')}>
                      {project.plates.map((plate) => {
                        const checked = selectedPlateIds.includes(plate.id);
                        return (
                          <label key={plate.id} className={`plate-choice${checked ? ' is-selected' : ''}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedPlateIds((current) =>
                                  current.includes(plate.id)
                                    ? current.filter((id) => id !== plate.id)
                                    : [...current, plate.id],
                                );
                                invalidateResult();
                              }}
                            />
                            <span className="plate-choice-id">P{plate.id}</span>
                            <span className="plate-choice-name">{plate.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <ModelViewer data={previewData} resetKey={`${previewPlateId ?? 'all'}-${viewerResetKey}`} />

              <div className="viewer-foot">
                <div className="viewer-legend">
                  {heads.map((_, index) => {
                    const active = mapping.some((target, sourceIndex) => target === index && project.filaments[sourceIndex]?.used);
                    return (
                      <span key={index} className={`legend-item${active ? '' : ' is-muted'}`}>
                        <span className="legend-dot" style={{ backgroundColor: heads[index].color }} aria-hidden="true" />
                        T{index + 1}
                        <span className="legend-material">{heads[index].material}</span>
                      </span>
                    );
                  })}
                </div>
                <span className="viewer-plate-count">
                  {printer
                    ? t('viewer.previewWithU1')
                    : plateIds.length
                      ? t('common.plateInProject', {
                          plates:
                            plateIds.length === 1
                              ? t('common.plateOne')
                              : t('common.plateMany', { count: plateIds.length }),
                        })
                      : t('viewer.allObjects')}
                </span>
              </div>

              {previewOutOfBed ? (
                <div className="viewer-warnings">
                  <p>
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span>{t('viewer.outOfBed')}</span>
                  </p>
                </div>
              ) : null}
            </section>

            {result ? (
              <ResultPanel report={result.report} heads={heads} url={result.url} onBack={invalidateResult} />
            ) : (
              <section className="side-panel" aria-labelledby="mapping-title">
                <div className="side-heading">
                  <h2 id="mapping-title">{t('mapping.title')}</h2>
                  <p>{t('mapping.subtitle')}</p>
                </div>

                <div className="printer-sync">
                  {printer ? (
                    <div className="sync-status">
                      <div className="sync-status-row">
                        <span className="sync-icon" aria-hidden="true">
                          <Printer size={17} />
                        </span>
                        <div className="sync-status-copy">
                          <p className="sync-title">{t('sync.connectedTitle')}</p>
                          <p className="sync-address">{printer.baseUrl.replace(/^https?:\/\//, '')}</p>
                        </div>
                        <div className="sync-actions">
                          <button
                            type="button"
                            className="button button-quiet button-small"
                            onClick={() => void syncFromPrinter()}
                            disabled={syncBusy}
                          >
                            {syncBusy ? <span className="spinner" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                            <span>{t('sync.refresh')}</span>
                          </button>
                          <button
                            type="button"
                            className="button button-quiet button-small"
                            onClick={disconnectPrinter}
                            disabled={syncBusy}
                          >
                            {t('sync.disconnect')}
                          </button>
                        </div>
                      </div>
                      {syncNotice ? <p className="sync-notice">{syncNotice}</p> : null}
                      {syncError ? (
                        <div className="sync-error" role="alert">
                          <AlertTriangle size={15} aria-hidden="true" />
                          <div>
                            <p className="error-title">{syncError.title}</p>
                            <p className="error-detail">{syncError.detail}</p>
                            <button type="button" className="sync-dismiss" onClick={() => setSyncError(null)}>
                              {t('sync.dismiss')}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : savedAddress && !syncOpen ? (
                    <div className="sync-remembered">
                      <div className="sync-remembered-row">
                        <span className="sync-toggle-icon" aria-hidden="true">
                          <Printer size={17} />
                        </span>
                        <span className="sync-toggle-copy">
                          <span className="sync-toggle-title">{t('sync.rememberedTitle')}</span>
                          <span className="sync-toggle-sub">{savedAddress.replace(/^https?:\/\//, '')}</span>
                        </span>
                        <div className="sync-actions">
                          <button
                            type="button"
                            className="button button-primary button-small"
                            onClick={() => void syncFromPrinter(savedAddress)}
                            disabled={syncBusy}
                          >
                            {syncBusy ? <span className="spinner spinner-light" aria-hidden="true" /> : <Printer size={14} aria-hidden="true" />}
                            <span>{syncBusy ? t('sync.loading') : t('sync.load')}</span>
                          </button>
                          <button
                            type="button"
                            className="button button-quiet button-small"
                            onClick={() => {
                              setSyncAddress(savedAddress);
                              setSyncError(null);
                              setSyncOpen(true);
                            }}
                            disabled={syncBusy}
                          >
                            {t('sync.change')}
                          </button>
                        </div>
                      </div>
                      {syncError ? (
                        <div className="sync-error" role="alert">
                          <AlertTriangle size={15} aria-hidden="true" />
                          <div>
                            <p className="error-title">{syncError.title}</p>
                            <p className="error-detail">{syncError.detail}</p>
                            <button type="button" className="sync-dismiss" onClick={() => setSyncError(null)}>
                              {t('sync.dismiss')}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      {!savedAddress ? (
                        <button
                          type="button"
                          className="sync-toggle"
                          aria-expanded={syncOpen}
                          aria-controls="printer-sync-form"
                          onClick={() => setSyncOpen((open) => !open)}
                        >
                          <span className="sync-toggle-icon" aria-hidden="true">
                            <Printer size={17} />
                          </span>
                          <span className="sync-toggle-copy">
                            <span className="sync-toggle-title">{t('sync.toggleTitle')}</span>
                            <span className="sync-toggle-sub">{t('sync.toggleSub')}</span>
                          </span>
                          {syncOpen ? <ChevronUp size={17} aria-hidden="true" /> : <ChevronDown size={17} aria-hidden="true" />}
                        </button>
                      ) : null}
                      {syncOpen ? (
                        <form
                          id="printer-sync-form"
                          className="sync-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void syncFromPrinter();
                          }}
                        >
                          {savedAddress ? <p className="sync-form-title">{t('sync.editingTitle')}</p> : null}
                          <div className="sync-fields">
                            <label className="sync-field">
                              <span>{t('sync.addressLabel')}</span>
                              <input
                                type="text"
                                name="printer-address"
                                inputMode="url"
                                autoComplete="off"
                                spellCheck={false}
                                placeholder={t('sync.addressPlaceholder')}
                                value={syncAddress}
                                onChange={(event) => setSyncAddress(event.target.value)}
                              />
                            </label>
                            <label className="sync-field">
                              <span>{t('sync.apiKeyLabel')}</span>
                              <input
                                type="password"
                                name="printer-key"
                                autoComplete="off"
                                placeholder={t('sync.apiKeyPlaceholder')}
                                value={syncKey}
                                onChange={(event) => setSyncKey(event.target.value)}
                              />
                            </label>
                          </div>
                          {typeof location !== 'undefined' && location.hostname === '127.0.0.1' ? (
                            <p className="sync-origin-hint">
                              {t('sync.originBeforeLocalhost')}
                              <code>localhost</code>
                              {t('sync.originAfterLocalhost')}
                              <code>127.0.0.1</code>
                              {t('sync.originAfterIp')}
                              <a href={`http://localhost:${location.port || '5173'}${location.pathname}`}>
                                http://localhost:{location.port || '5173'}/
                              </a>
                              .
                            </p>
                          ) : null}
                          {syncError ? (
                            <div className="sync-error" role="alert">
                              <AlertTriangle size={15} aria-hidden="true" />
                              <div>
                                <p className="error-title">{syncError.title}</p>
                                <p className="error-detail">{syncError.detail}</p>
                              </div>
                            </div>
                          ) : null}
                          <div className="sync-form-actions">
                            {savedAddress ? (
                              <button
                                type="button"
                                className="button button-quiet"
                                onClick={() => {
                                  setSyncAddress(savedAddress);
                                  setSyncError(null);
                                  setSyncOpen(false);
                                }}
                                disabled={syncBusy}
                              >
                                {t('sync.cancel')}
                              </button>
                            ) : null}
                            <button type="submit" className="button button-primary" disabled={syncBusy}>
                              {syncBusy ? <span className="spinner spinner-light" aria-hidden="true" /> : <Printer size={15} aria-hidden="true" />}
                              <span>{syncBusy ? t('sync.loading') : t('sync.load')}</span>
                            </button>
                          </div>
                        </form>
                      ) : null}
                    </>
                  )}
                </div>

                <div className="head-grid">
                  {heads.map((_, index) => (
                    <PrintheadCard
                      key={index}
                      index={index}
                      head={heads[index]}
                      printerEmpty={Boolean(printer && !printer.slots[index]?.present)}
                      printerLoaded={Boolean(printer && printer.slots[index]?.present)}
                      assigned={project.filaments.filter((filament) => mapping[filament.index] === index)}
                      onColorChange={(color) => changeHeadColor(index, color)}
                      onMaterialChange={(material) => changeHeadMaterial(index, material)}
                      canAdoptSource={!printer}
                      onAdoptSource={(source) => adoptSource(index, source.index)}
                    />
                  ))}
                </div>

                {printer ? (
                  <details className="source-section source-details">
                    <summary>
                      <span className="source-details-title">{t('mapping.sourcesAndAssignment')}</span>
                      <span className="source-details-meta">
                        {t('mapping.sourcesAssigned', {
                          active: displayedActiveSources.length,
                          heads: printer.slots.filter((slot) => slot.present).length,
                        })}
                      </span>
                    </summary>
                    <p className="source-details-hint">{t('mapping.sourcesHint')}</p>
                    {renderSourceList()}
                  </details>
                ) : (
                  <div className="source-section">{renderSourceList()}</div>
                )}

                <div className="side-notes">
                  {noPlateSelected ? (
                    <p className="side-note side-note-warn">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>{t('plates.selectNone')}</span>
                    </p>
                  ) : null}
                  {headLimitExceeded ? (
                    <p className="side-note side-note-warn">
                      <AlertTriangle size={15} aria-hidden="true" />
                      <span>{t('mapping.headLimit', { headCount: printer?.headCount ?? 0 })}</span>
                    </p>
                  ) : null}
                  {heads.some((_, index) => !project.filaments.some((filament) => mapping[filament.index] === index)) ? (
                    <p className="side-note">
                      <Info size={15} aria-hidden="true" />
                      <span>{t('mapping.noModelColorNote')}</span>
                    </p>
                  ) : null}
                  {mergedCount > 0 ? (
                    <p className="side-note">
                      <Info size={15} aria-hidden="true" />
                      <span>{t('mapping.mergedNote')}</span>
                    </p>
                  ) : null}
                </div>

                <div className="convert-area">
                  <label className="keep-profile-option">
                    <input
                      type="checkbox"
                      checked={preservePrinterProfile}
                      onChange={(event) => {
                        setPreservePrinterProfile(event.target.checked);
                        invalidateResult();
                      }}
                    />
                    <span>{t('mapping.keepPrinterProfile')}</span>
                  </label>
                  {preservePrinterProfile ? (
                    <label className="profile-name-field">
                      <span>{t('mapping.orcaPrinterProfileName')}</span>
                      <input
                        type="text"
                        value={printerProfileName}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={t('mapping.orcaPrinterProfilePlaceholder')}
                        onChange={(event) => {
                          setPrinterProfileName(event.target.value);
                          rememberPrinterProfileName(event.target.value);
                          invalidateResult();
                        }}
                      />
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className="button button-primary button-wide button-large"
                    onClick={() => void convert()}
                    disabled={busy === 'converting' || headLimitExceeded || noPlateSelected}
                  >
                    {busy === 'converting' ? <span className="spinner spinner-light" aria-hidden="true" /> : null}
                    <span>
                      {headLimitExceeded
                        ? t('mapping.headLimitButton')
                        : busy === 'converting'
                          ? t('mapping.converting')
                          : t('mapping.convert')}
                    </span>
                  </button>
                  <p className="convert-hint">{t('mapping.convertHint')}</p>
                </div>
              </section>
            )}
          </div>
        </main>
      )}

      <footer className="app-footer">
        <span>
          © {new Date().getFullYear()}{' '}
          <a href="https://github.com/towatai" target="_blank" rel="noreferrer noopener">
            towatai
          </a>
        </span>
        <span className="app-footer-meta">
          <span>{t('footer.version', { version: appVersion })}</span>
          <a href="https://github.com/towatai/u1-farbwerk" target="_blank" rel="noreferrer noopener">
            {t('footer.source')}
          </a>
        </span>
      </footer>

      {busy === 'loading' && project ? (
        <div className="busy-overlay" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>{t('landing.loading')}</span>
        </div>
      ) : null}

      {setupOpen ? (
        <div
          className="setup-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeSetup();
          }}
        >
          <section className="setup-modal" role="dialog" aria-modal="true" aria-labelledby="setup-title">
            <button
              type="button"
              className="icon-button setup-close"
              onClick={closeSetup}
              aria-label={t('common.closeHint')}
            >
              <X size={18} aria-hidden="true" />
            </button>
            <div className="setup-modal-head">
              <span className="setup-modal-icon" aria-hidden="true">
                <Printer size={34} />
              </span>
              <div>
                <h2 id="setup-title">{printer ? t('setup.connectedTitle') : t('setup.modalTitle')}</h2>
                <p>
                  {printer
                    ? t('setup.connectedBody', {
                        headCount: printer.headCount,
                        occupied: printer.slots.filter((slot) => slot.present).length,
                      })
                    : t('setup.modalBody')}
                </p>
              </div>
            </div>

            {printer ? (
              <div className="setup-modal-actions">
                <button type="button" className="button button-primary" onClick={closeSetup}>
                  {t('setup.done')}
                </button>
              </div>
            ) : (
              <form
                className="setup-modal-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void syncFromPrinter();
                }}
              >
                <div className="sync-fields">
                  <label className="sync-field">
                    <span>{t('sync.addressLabel')}</span>
                    <input
                      type="text"
                      name="setup-printer-address"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      autoFocus
                      placeholder={t('sync.addressPlaceholder')}
                      value={syncAddress}
                      onChange={(event) => setSyncAddress(event.target.value)}
                    />
                  </label>
                  <label className="sync-field">
                    <span>{t('sync.apiKeyLabel')}</span>
                    <input
                      type="password"
                      name="setup-printer-key"
                      autoComplete="off"
                      placeholder={t('sync.apiKeyPlaceholder')}
                      value={syncKey}
                      onChange={(event) => setSyncKey(event.target.value)}
                    />
                  </label>
                </div>
                {typeof location !== 'undefined' && location.hostname === '127.0.0.1' ? (
                  <p className="sync-origin-hint">
                    {t('sync.originBeforeLocalhost')}
                    <code>localhost</code>
                    {t('sync.originAfterLocalhost')}
                    <code>127.0.0.1</code>
                    {t('sync.originAfterIp')}
                    <a href={`http://localhost:${location.port || '5173'}${location.pathname}`}>
                      http://localhost:{location.port || '5173'}/
                    </a>
                    .
                  </p>
                ) : null}
                {syncError ? (
                  <div className="sync-error" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <div>
                      <p className="error-title">{syncError.title}</p>
                      <p className="error-detail">{syncError.detail}</p>
                    </div>
                  </div>
                ) : null}
                <div className="setup-modal-actions">
                  <button type="button" className="button button-quiet" onClick={closeSetup} disabled={syncBusy}>
                    {t('setup.later')}
                  </button>
                  <button type="submit" className="button button-primary" disabled={syncBusy}>
                    {syncBusy ? <span className="spinner spinner-light" aria-hidden="true" /> : <Printer size={15} aria-hidden="true" />}
                    <span>{syncBusy ? t('sync.loading') : t('setup.connect')}</span>
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
