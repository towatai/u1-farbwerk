import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { unzipSync, zipSync } from 'fflate';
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
  MoveHorizontal,
  Printer,
  Redo2,
  RefreshCw,
  RotateCcw,
  Undo2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { PrintheadCard } from './components/PrintheadCard';
import { ResultPanel, type OpenInOrcaState } from './components/ResultPanel';
import { SourceRow } from './components/SourceRow';
import { useI18n } from './i18n';
import type { Translate } from './i18n/messages';
import {
  DEFAULT_HEADS,
  MappingImportError,
  activeMappingFor,
  autoAssignProject,
  buildMappingExportFile,
  clampHeadCount,
  cloneAssignment,
  createDefaultHeads,
  defaultExportSettings,
  ensurePlateMappings,
  exportPresetSettings,
  mappingMaxTarget,
  parseMappingImport,
  sanitizeExportSettings,
  sanitizeFavoriteList,
  validateSetup,
  type AssignmentState,
  type AutoStrategy,
  type ExportPreset,
  type ExportSettings,
  type FavoriteMix,
  type PreviewMode,
} from './lib/assignment';
import { colorDistance, type TargetMaterial } from './lib/colors';
import { applyPrinterToMapping } from './lib/mapping';
import {
  MAX_MIXES,
  buildMixedEntry,
  mixedRecipeKey,
  mixedComponentsLabel,
  normalizeMixedComponents,
  type MixedComponent,
  type MixedPaletteEntry,
} from './lib/mixing';
import {
  MAX_PRINTER_HEADS,
  fetchPrinterSlots,
  normalizePrinterAddress,
  PrinterSyncError,
  summarizePrinterSlots,
  type PrinterSnapshot,
} from './lib/printer';
import { colorizeFlattenedPlate, type FlattenedPlate } from './lib/modelGeometry';
import {
  MAX_PROJECT_BYTES,
  buildU1ProjectAsync,
  byteSizeLabel,
  defaultMapping,
  extensionOf,
  loadMaterialConfig,
  suggestHeadForSource,
  ThreeMfError,
  UNASSIGNED,
  type ConversionReport,
  type MixedTarget,
  type ParsedProject,
  type SourceFilament,
  type TargetHead,
} from './lib/threeMf';

const ModelViewer = lazy(() =>
  import('./components/ModelViewer').then((module) => ({ default: module.ModelViewer })),
);

const MAX_FILE_BYTES = MAX_PROJECT_BYTES;
const PRINTER_STORAGE_KEY = 'u1-farbwerk-printer-address';
const PRINTER_PROFILE_STORAGE_KEY = 'u1-farbwerk-orca-printer-profile';
const SETUP_DISMISSED_KEY = 'u1-farbwerk-setup-dismissed';
const FAVORITES_STORAGE_KEY = 'u1-farbwerk-mix-favorites';
const EXPORT_SETTINGS_STORAGE_KEY = 'u1-farbwerk-export-settings';
const LAYOUT_WIDTH_STORAGE_KEY = 'u1-farbwerk-layout-width';
const MAX_MAPPING_FILE_BYTES = 512 * 1024;
const DEFAULT_CONTAINER_WIDTH = 1840;
const DEFAULT_MAX_CONTAINER_WIDTH = 2400;
const MIN_CONTAINER_WIDTH = 960;
const MAX_CONTAINER_WIDTH = 2800;
const CONTAINER_WIDTH_STEP = 20;
const WIDE_LAYOUT_MIN_WIDTH = 1500;
const NARROW_LAYOUT_MAX_WIDTH = 1180;
const COMPACT_LAYOUT_MAX_WIDTH = 1040;

function clampContainerWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONTAINER_WIDTH;
  return Math.max(MIN_CONTAINER_WIDTH, Math.min(MAX_CONTAINER_WIDTH, Math.round(value)));
}

function defaultContainerWidth(): number {
  const viewport = typeof window !== 'undefined' ? window.innerWidth : 1920;
  return clampContainerWidth(
    Math.min(DEFAULT_MAX_CONTAINER_WIDTH, Math.max(DEFAULT_CONTAINER_WIDTH, viewport - 96)),
  );
}

function readContainerWidth(): number {
  try {
    const raw = localStorage.getItem(LAYOUT_WIDTH_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampContainerWidth(parsed);
    }
  } catch {
    // Storage can be unavailable in private windows.
  }
  return defaultContainerWidth();
}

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

function readFavorites(): FavoriteMix[] {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw || raw.length > 64 * 1024) return [];
    return sanitizeFavoriteList(JSON.parse(raw));
  } catch {
    return [];
  }
}

function readExportSettings(): ExportSettings {
  try {
    const raw = localStorage.getItem(EXPORT_SETTINGS_STORAGE_KEY);
    if (!raw || raw.length > 4096) return defaultExportSettings();
    return sanitizeExportSettings(JSON.parse(raw));
  } catch {
    return defaultExportSettings();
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
  blob: Blob;
}

function tick(ms = 30) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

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
      too_large: t('error.tooLargeNext'),
    };
    return { title: t('error.readTitle'), detail: `${error.message} ${next[error.code]}` };
  }
  return { title: t('error.readTitle'), detail: t('error.genericDetail') };
}

function mappingErrorMessage(error: unknown, t: Translate): string {
  if (error instanceof MappingImportError) {
    if (error.code === 'version') return t('mappingError.version');
    if (error.code === 'mapping' || error.code === 'project') return t('mappingError.mapping');
    return t('mappingError.format');
  }
  return t('mappingError.format');
}

function headColorOrDefault(index: number): TargetHead {
  return { ...DEFAULT_HEADS[index % DEFAULT_HEADS.length] };
}

function paletteTargets(mixedPalette: readonly MixedPaletteEntry[]): MixedTarget[] {
  return mixedPalette.map((entry) => ({
    color: entry.color,
    material: entry.material,
    components: entry.components,
  }));
}

function isThreeMfErrorCode(code: string | null): code is ThreeMfError['code'] {
  return (
    code === 'not_zip' ||
    code === 'no_model' ||
    code === 'no_settings' ||
    code === 'bad_settings' ||
    code === 'too_large'
  );
}

interface WorkerLoadResult {
  project: ParsedProject;
  hasScene: boolean;
}

interface WorkerUsageResult {
  available: boolean;
  usage: [number, number[]][];
}

interface WorkerFlattenResult {
  available: boolean;
  flattened: FlattenedPlate | null;
}

interface WorkerShiftsResult {
  available: boolean;
  shifts: [number, [number, number]][];
}

type WorkerRequestKind = 'load' | 'usage' | 'flatten' | 'shifts';

export default function App() {
  const { t, locale, setPreference } = useI18n();
  const numberLocale = locale === 'de' ? 'de-DE' : 'en-US';
  const [project, setProject] = useState<ParsedProject | null>(null);
  const [sceneAvailable, setSceneAvailable] = useState(false);
  const [plateSourceUsage, setPlateSourceUsage] = useState<Map<number, Set<number>>>(() => new Map());
  const [previewFlattened, setPreviewFlattened] = useState<FlattenedPlate | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [assignment, setAssignment] = useState<AssignmentState>(() => ({
    baseMapping: [],
    heads: createDefaultHeads(4),
    customMixes: [],
    perPlate: false,
    plateMappings: {},
  }));
  const [previewPlateId, setPreviewPlateId] = useState<number | null>(null);
  const [plateMode, setPlateMode] = useState<'all' | 'selected'>('all');
  const [selectedPlateIds, setSelectedPlateIds] = useState<number[]>([]);
  const [preservePrinterProfile, setPreservePrinterProfile] = useState(true);
  const [printerProfileName, setPrinterProfileName] = useState(
    () => INITIAL_PROFILE_FROM_URL ?? readPrinterProfileName(),
  );
  const [profileMode, setProfileMode] = useState<'standard' | 'custom'>('standard');
  const [customHeadCount, setCustomHeadCount] = useState(4);
  const [customHeadDraft, setCustomHeadDraft] = useState('4');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('blend');
  const [favorites, setFavorites] = useState<FavoriteMix[]>(readFavorites);
  const [exportSettings, setExportSettings] = useState<ExportSettings>(readExportSettings);
  const [autoStrategy, setAutoStrategy] = useState<AutoStrategy>('fidelity');
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [result, setResult] = useState<ResultState | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [openInOrcaState, setOpenInOrcaState] = useState<OpenInOrcaState>({ busy: false, message: null, tone: null });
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
  const [bridgeAvailable, setBridgeAvailable] = useState(false);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });
  const [containerWidth, setContainerWidth] = useState(readContainerWidth);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1920,
  );

  const inputRef = useRef<HTMLInputElement>(null);
  const mappingInputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const resultRef = useRef<ResultState | null>(null);
  resultRef.current = result;
  const busyRef = useRef<Busy>(null);
  busyRef.current = busy;
  const assignmentRef = useRef(assignment);
  assignmentRef.current = assignment;
  const projectRef = useRef<ParsedProject | null>(project);
  projectRef.current = project;
  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;
  const printerProfileNameRef = useRef(printerProfileName);
  printerProfileNameRef.current = printerProfileName;
  const lastBridgeProfileRef = useRef<string | null>(null);
  const profileFocusedRef = useRef(false);
  const historyPastRef = useRef<AssignmentState[]>([]);
  const historyFutureRef = useRef<AssignmentState[]>([]);
  const loadGenRef = useRef(0);
  const syncGenRef = useRef(0);
  const convertGenRef = useRef(0);
  const syncAbortRef = useRef<AbortController | null>(null);
  const syncBusyRef = useRef(false);
  const workerRef = useRef<Worker | null>(null);
  const workersRef = useRef<Set<Worker>>(new Set());
  const workerPendingRef = useRef<
    Map<number, { worker: Worker; resolve: (value: unknown) => void; reject: (reason: unknown) => void }>
  >(new Map());
  const workerRequestIdRef = useRef(0);
  const flattenCacheRef = useRef<Map<string, FlattenedPlate>>(new Map());

  const disposeWorker = (worker: Worker | null) => {
    if (!worker) return;
    worker.terminate();
    workersRef.current.delete(worker);
    const error = new Error('Worker terminated');
    for (const [id, pending] of [...workerPendingRef.current.entries()]) {
      if (pending.worker !== worker) continue;
      workerPendingRef.current.delete(id);
      pending.reject(error);
    }
  };

  const disposeAllWorkers = () => {
    for (const worker of [...workersRef.current]) disposeWorker(worker);
    workerRef.current = null;
    flattenCacheRef.current.clear();
  };

  const workerRequest = <T,>(
    worker: Worker,
    type: WorkerRequestKind,
    payload: Record<string, unknown> = {},
    transfer: Transferable[] = [],
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++workerRequestIdRef.current;
      workerPendingRef.current.set(id, {
        worker,
        resolve: (value) => resolve(value as T),
        reject,
      });
      worker.postMessage({ id, type, ...payload }, transfer);
    });

  const spawnProjectWorker = (): Worker => {
    const worker = new Worker(new URL('./workers/project.worker.ts', import.meta.url), { type: 'module' });
    workersRef.current.add(worker);
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        id: number;
        ok: boolean;
        result?: unknown;
        error?: { code: string | null; message: string };
      };
      const pending = workerPendingRef.current.get(data.id);
      if (!pending) return;
      workerPendingRef.current.delete(data.id);
      if (data.ok) {
        pending.resolve(data.result);
        return;
      }
      const code = data.error?.code ?? null;
      const message = data.error?.message ?? 'Worker error';
      pending.reject(isThreeMfErrorCode(code) ? new ThreeMfError(code, message) : new Error(message));
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || 'Worker error');
      for (const [id, pending] of [...workerPendingRef.current.entries()]) {
        if (pending.worker !== worker) continue;
        workerPendingRef.current.delete(id);
        pending.reject(error);
      }
    };
    return worker;
  };

  const loadPlateUsage = async (worker: Worker, loadGen: number) => {
    try {
      const result = await workerRequest<WorkerUsageResult>(worker, 'usage');
      if (loadGen !== loadGenRef.current) return;
      setPlateSourceUsage(
        result.available
          ? new Map(result.usage.map(([plateId, filaments]) => [plateId, new Set(filaments)]))
          : new Map(),
      );
    } catch {
      if (loadGen === loadGenRef.current) setPlateSourceUsage(new Map());
    }
  };

  const ensureFlattenedPlate = async (
    worker: Worker,
    plateId: number | null,
    loadGen: number,
  ): Promise<FlattenedPlate | null> => {
    const key = plateId === null ? 'all' : String(plateId);
    const cached = flattenCacheRef.current.get(key);
    if (cached) return cached;
    try {
      const result = await workerRequest<WorkerFlattenResult>(worker, 'flatten', { plateId, limit: 3_000_000 });
      if (loadGen !== loadGenRef.current) return null;
      if (result.available && result.flattened) {
        flattenCacheRef.current.set(key, result.flattened);
        return result.flattened;
      }
    } catch {
      // Worker may have been replaced by a newer project load.
    }
    return null;
  };

  const requestPlateShifts = async (
    worker: Worker,
    plateIdsForShifts?: readonly number[],
  ): Promise<Map<number, [number, number]> | undefined> => {
    try {
      const result = await workerRequest<WorkerShiftsResult>(worker, 'shifts', {
        plateIds: plateIdsForShifts ? [...plateIdsForShifts] : undefined,
      });
      if (result.available) return new Map(result.shifts);
    } catch {
      // Empty map fallback; export still works without bed recentering.
    }
    return undefined;
  };

  const invalidateResult = useCallback(() => {
    convertGenRef.current++;
    const current = resultRef.current;
    if (current?.url) URL.revokeObjectURL(current.url);
    resultRef.current = null;
    setResult(null);
    setOpenInOrcaState({ busy: false, message: null, tone: null });
    if (busyRef.current === 'converting') {
      busyRef.current = null;
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    setCustomHeadDraft(String(customHeadCount));
  }, [customHeadCount]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Persist favourites and export profile settings locally.
  useEffect(() => {
    try {
      localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites));
    } catch {
      // ignore storage errors
    }
  }, [favorites]);

  useEffect(() => {
    try {
      localStorage.setItem(EXPORT_SETTINGS_STORAGE_KEY, JSON.stringify(exportSettings));
    } catch {
      // ignore storage errors
    }
  }, [exportSettings]);

  useEffect(() => {
    return () => {
      if (resultRef.current?.url) URL.revokeObjectURL(resultRef.current.url);
      syncAbortRef.current?.abort();
      disposeAllWorkers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PRINTER_PROFILE_STORAGE_KEY) {
        const nextName = event.newValue ?? '';
        if (printerProfileNameRef.current !== nextName) {
          setPrinterProfileName(nextName);
          invalidateResult();
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [invalidateResult]);

  useEffect(() => {
    // Optional bridge started by the OrcaSlicer plugin: profile updates from
    // OrcaSlicer are picked up without opening the web page again.
    let cancelled = false;
    let timer = 0;
    let controller: AbortController | null = null;
    let failures = 0;
    const poll = async (): Promise<number> => {
      controller = new AbortController();
      const abortTimer = window.setTimeout(() => controller?.abort(), 1500);
      try {
        const response = await fetch('http://127.0.0.1:47311/profile', {
          cache: 'no-store',
          signal: controller.signal,
          credentials: 'omit',
          redirect: 'error',
        });
        if (!response.ok) throw new Error('http');
        const text = await response.text();
        if (text.length > 4096) throw new Error('large');
        const data = JSON.parse(text) as { name?: unknown };
        const name = typeof data.name === 'string' ? data.name.trim().slice(0, 200) : '';
        failures = 0;
        setBridgeAvailable(true);
        if (!cancelled && name && !profileFocusedRef.current && lastBridgeProfileRef.current !== name) {
          lastBridgeProfileRef.current = name;
          if (printerProfileNameRef.current !== name) {
            rememberPrinterProfileName(name);
            setPrinterProfileName(name);
            invalidateResult();
          }
        } else if (!name) {
          lastBridgeProfileRef.current = null;
        }
        return 2000;
      } catch {
        failures++;
        setBridgeAvailable(false);
        return Math.min(30000, 2000 * Math.pow(2, Math.min(failures, 4)));
      } finally {
        window.clearTimeout(abortTimer);
      }
    };
    const run = async () => {
      const delay = await poll();
      if (!cancelled) timer = window.setTimeout(run, delay);
    };
    void run();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [invalidateResult]);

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

  const applyAssignmentState = useCallback(
    (next: AssignmentState, recordHistory: boolean) => {
      const previous = assignmentRef.current;
      if (recordHistory) {
        historyPastRef.current.push(cloneAssignment(previous));
        if (historyPastRef.current.length > 60) historyPastRef.current.shift();
        historyFutureRef.current = [];
      }
      assignmentRef.current = next;
      setAssignment(next);
      setHistoryCounts({
        undo: historyPastRef.current.length,
        redo: historyFutureRef.current.length,
      });
    },
    [],
  );

  const commitAssignment = useCallback(
    (updater: (current: AssignmentState) => AssignmentState, options?: { history?: boolean; invalidate?: boolean }) => {
      const previous = assignmentRef.current;
      const next = updater(previous);
      if (next === previous) return;
      applyAssignmentState(next, options?.history !== false);
      if (options?.invalidate !== false) invalidateResult();
    },
    [applyAssignmentState, invalidateResult],
  );

  const resetProject = useCallback(() => {
    loadGenRef.current++;
    syncGenRef.current++;
    convertGenRef.current++;
    syncAbortRef.current?.abort();
    syncAbortRef.current = null;
    syncBusyRef.current = false;
    busyRef.current = null;
    invalidateResult();
    disposeAllWorkers();
    setProject(null);
    projectRef.current = null;
    setSceneAvailable(false);
    setPlateSourceUsage(new Map());
    setPreviewFlattened(null);
    setPreviewLoading(false);
    const fresh: AssignmentState = {
      baseMapping: [],
      heads: createDefaultHeads(4),
      customMixes: [],
      perPlate: false,
      plateMappings: {},
    };
    assignmentRef.current = fresh;
    setAssignment(fresh);
    historyPastRef.current = [];
    historyFutureRef.current = [];
    setHistoryCounts({ undo: 0, redo: 0 });
    setPreviewPlateId(null);
    setPlateMode('all');
    setSelectedPlateIds([]);
    setPrinter(null);
    setPreservePrinterProfile(true);
    setProfileMode('standard');
    setCustomHeadCount(4);
    setPreviewMode('blend');
    setError(null);
    setStatusMessage(null);
    setSyncError(null);
    setSyncNotice(null);
    setSyncBusy(false);
    setBusy(null);
    setSetupOpen(false);
  }, [invalidateResult]);

  const currentMapping = activeMappingFor(assignment, assignment.perPlate, previewPlateId);

  const syncFromPrinter = async (
    addressOverride?: string,
    context?: { project: ParsedProject; mapping: number[]; timeoutMs?: number },
  ) => {
    if (syncBusyRef.current) return;
    const targetProject = context?.project ?? projectRef.current;
    const startAssignment = assignmentRef.current;
    const targetMapping = context?.mapping ?? activeMappingFor(startAssignment, startAssignment.perPlate, previewPlateId);
    const timeoutMs = context?.timeoutMs ?? 6500;
    const rawAddress = (addressOverride ?? syncAddress).trim();
    let parsedAddress;
    try {
      parsedAddress = normalizePrinterAddress(rawAddress, locale);
    } catch (err) {
      setSyncError(
        err instanceof PrinterSyncError
          ? { title: t('sync.errorTitle'), detail: [err.message, err.hint].filter(Boolean).join(' ') }
          : { title: t('sync.errorTitle'), detail: t('sync.genericError') },
      );
      return;
    }
    const targetAddress = parsedAddress.baseUrl;
    if (!targetAddress) return;
    syncGenRef.current++;
    const syncGen = syncGenRef.current;
    syncAbortRef.current?.abort();
    const controller = new AbortController();
    syncAbortRef.current = controller;
    syncBusyRef.current = true;
    setSyncAddress(targetAddress);
    rememberAddress(targetAddress);
    setSavedAddress(targetAddress);
    setSyncBusy(true);
    setSyncError(null);
    setStatusMessage(null);
    try {
      const snapshot = await fetchPrinterSlots(targetAddress, syncKey, fetch, timeoutMs, locale, controller.signal);
      if (syncGen !== syncGenRef.current || controller.signal.aborted) return;
      if (targetProject && targetProject !== projectRef.current) return;
      if (targetProject && assignmentRef.current !== startAssignment) {
        setSyncNotice(t('sync.noticeChanged'));
        return;
      }
      setSyncAddress(snapshot.baseUrl);
      rememberAddress(snapshot.baseUrl);
      setSavedAddress(snapshot.baseUrl);
      setPrinter(snapshot);
      setSyncOpen(false);
      let assignedHeadCount: number | null = null;
      let nextHeads: TargetHead[] | null = null;
      if (targetProject) {
        const applied = applyPrinterToMapping(targetProject.filaments, targetMapping, snapshot.slots);
        const nextAssignment: AssignmentState = {
          baseMapping: applied.mapping,
          heads: applied.heads,
          customMixes: [],
          perPlate: false,
          plateMappings: {},
        };
        commitAssignment(() => nextAssignment, { history: true, invalidate: true });
        nextHeads = applied.heads;
        assignedHeadCount = new Set(
          applied.mapping.filter((head, sourceIndex) => head >= 0 && targetProject.filaments[sourceIndex]?.used),
        ).size;
        const headCount = applied.heads.length;
        if (headCount > 4) {
          setProfileMode('custom');
          setCustomHeadCount(headCount);
        } else {
          setProfileMode('standard');
          setCustomHeadCount(4);
        }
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
      const suggestionHeads = nextHeads ?? assignmentRef.current.heads;
      const matchingFavorites = favoritesRef.current.filter((favorite) => {
        const components = normalizeMixedComponents(favorite.components);
        if (components.length < 2) return false;
        const compatible = components.every((component) => {
          const slot = snapshot.slots[component.head];
          const head = suggestionHeads[component.head];
          return Boolean(slot?.present && head && head.material === slot.material);
        });
        return compatible && buildMixedEntry(suggestionHeads, components).available;
      }).length;
      if (matchingFavorites > 0) {
        notice += ` ${t('favorites.suggestionNotice', { count: matchingFavorites })}`;
      }
      setSyncNotice(notice);
    } catch (err) {
      if (syncGen !== syncGenRef.current || controller.signal.aborted) return;
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (err instanceof PrinterSyncError) {
        setSyncError({ title: t('sync.errorTitle'), detail: [err.message, err.hint].filter(Boolean).join(' ') });
      } else {
        setSyncError({ title: t('sync.errorTitle'), detail: t('sync.genericError') });
      }
    } finally {
      if (syncGen === syncGenRef.current) {
        syncBusyRef.current = false;
        setSyncBusy(false);
      }
    }
  };

  const openFile = async (file: File) => {
    setError(null);
    setStatusMessage(null);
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
    const loadGen = ++loadGenRef.current;
    syncGenRef.current++;
    syncAbortRef.current?.abort();
    syncAbortRef.current = null;
    syncBusyRef.current = false;
    setSyncBusy(false);
    invalidateResult();
    setBusy('loading');
    await tick(40);
    if (loadGen !== loadGenRef.current) return;
    let loadingWorker: Worker | null = null;
    try {
      const arrayBuffer = await file.arrayBuffer();
      if (loadGen !== loadGenRef.current) return;
      loadingWorker = spawnProjectWorker();
      const loaded = await workerRequest<WorkerLoadResult>(
        loadingWorker,
        'load',
        { bytes: new Uint8Array(arrayBuffer), fileName: file.name, locale },
        [arrayBuffer],
      );
      if (loadGen !== loadGenRef.current) {
        disposeWorker(loadingWorker);
        return;
      }
      const worker = loadingWorker;
      loadingWorker = null;
      const parsed = loaded.project;
      if (!loaded.hasScene) parsed.warnings.push(t('error.noPreviewWarning'));
      const defaults = defaultMapping(parsed.filaments);
      const loadedPlateIds = parsed.plates.map((plate) => plate.id);
      const initialAssignment: AssignmentState = {
        baseMapping: defaults.mapping,
        heads: defaults.heads,
        customMixes: [],
        perPlate: false,
        plateMappings: {},
      };
      disposeWorker(workerRef.current);
      workerRef.current = worker;
      flattenCacheRef.current.clear();
      projectRef.current = parsed;
      assignmentRef.current = initialAssignment;
      historyPastRef.current = [];
      historyFutureRef.current = [];
      setHistoryCounts({ undo: 0, redo: 0 });
      setProject(parsed);
      setSceneAvailable(loaded.hasScene);
      setPlateSourceUsage(new Map());
      setPreviewFlattened(null);
      setPreviewLoading(loaded.hasScene);
      setPrinter(null);
      setAssignment(initialAssignment);
      setPreviewPlateId(loadedPlateIds[0] ?? null);
      setPlateMode('all');
      setSelectedPlateIds(loadedPlateIds);
      setViewerResetKey((key) => key + 1);
      setProfileMode('standard');
      setCustomHeadCount(4);
      setPreviewMode('blend');
      setSyncOpen(!savedAddress);
      setSyncNotice(null);
      setSyncError(null);
      if (loaded.hasScene) void loadPlateUsage(worker, loadGen);
      if (savedAddress) {
        void syncFromPrinter(savedAddress, { project: parsed, mapping: defaults.mapping });
      } else if (!readSetupDismissed()) {
        setSetupOpen(true);
      }
    } catch (err) {
      if (loadingWorker) disposeWorker(loadingWorker);
      if (loadGen !== loadGenRef.current) return;
      setError(fileError(err, t));
    } finally {
      if (loadGen === loadGenRef.current) setBusy(null);
    }
  };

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
  const mixedPalette = useMemo(
    () => assignment.customMixes.map((mix) => buildMixedEntry(assignment.heads, mix.components, mix.key)),
    [assignment.customMixes, assignment.heads],
  );
  const usedFilaments = useMemo(() => project?.filaments.filter((f) => f.used) ?? [], [project]);
  const activeSources = useMemo(
    () => (project ? project.filaments.filter((f) => (currentMapping[f.index] ?? UNASSIGNED) >= 0) : []),
    [project, currentMapping],
  );
  const inactiveSources = useMemo(
    () => (project ? project.filaments.filter((f) => (currentMapping[f.index] ?? UNASSIGNED) < 0) : []),
    [project, currentMapping],
  );
  const previewScopedColors = useMemo<Set<number> | null>(() => {
    if (!multiPlate || previewPlateId === null || plateSourceUsage.size === 0) return null;
    return new Set(plateSourceUsage.get(previewPlateId) ?? []);
  }, [multiPlate, previewPlateId, plateSourceUsage]);

  useEffect(() => {
    if (!project || !sceneAvailable) {
      setPreviewFlattened(null);
      setPreviewLoading(false);
      return;
    }
    const key = previewPlateId === null ? 'all' : String(previewPlateId);
    const cached = flattenCacheRef.current.get(key);
    if (cached) {
      setPreviewFlattened(cached);
      setPreviewLoading(false);
      return;
    }
    const worker = workerRef.current;
    if (!worker) {
      setPreviewFlattened(null);
      setPreviewLoading(false);
      return;
    }
    const loadGen = loadGenRef.current;
    let cancelled = false;
    setPreviewLoading(true);
    void ensureFlattenedPlate(worker, previewPlateId, loadGen).then((flattened) => {
      if (cancelled || loadGen !== loadGenRef.current) return;
      setPreviewFlattened(flattened);
      setPreviewLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, previewPlateId, sceneAvailable]);
  const displayedActiveSources = useMemo(
    () =>
      previewScopedColors === null
        ? activeSources
        : activeSources.filter((source) => !source.used || previewScopedColors.has(source.id)),
    [activeSources, previewScopedColors],
  );
  const sortedDisplayedSources = useMemo(
    () =>
      [...displayedActiveSources].sort((a, b) => Number(b.used) - Number(a.used) || a.index - b.index),
    [displayedActiveSources],
  );

  const mappingForPlate = useCallback(
    (plateIdForMapping: number | null, state: AssignmentState = assignmentRef.current): number[] => {
      if (!state.perPlate || plateIdForMapping === null) return state.baseMapping;
      return state.plateMappings[plateIdForMapping] ?? state.baseMapping;
    },
    [],
  );

  const filteredPlateIds = useMemo(() => {
    if (!project || !exportSettings.onlyUsedPlates) return outputPlateIds;
    const kept = outputPlateIds.filter((plateId) => {
      const plate = project.plates.find((entry) => entry.id === plateId);
      if (!plate) return false;
      if (!plate.objectIds.length) return false;
      const mapping = mappingForPlate(plateId, assignment);
      const usage = plateSourceUsage.get(plateId);
      if (!usage || usage.size === 0) return true;
      for (const filamentId of usage) {
        const filament = project.filaments[filamentId - 1];
        if (filament?.used && (mapping[filament.index] ?? UNASSIGNED) >= 0) return true;
      }
      return false;
    });
    return kept.length ? kept : outputPlateIds;
  }, [project, exportSettings.onlyUsedPlates, outputPlateIds, plateSourceUsage, assignment, mappingForPlate]);

  const noPlateSelected =
    (multiPlate && plateMode === 'selected' && outputPlateIds.length === 0) ||
    (plateIds.length > 0 && filteredPlateIds.length === 0);
  const activePlateCount = filteredPlateIds.length;
  const perPlateExportConflict = useMemo(() => {
    if (!assignment.perPlate || filteredPlateIds.length < 2) return false;
    const keys = new Set(
      filteredPlateIds.map((plateId) => JSON.stringify(mappingForPlate(plateId, assignment))),
    );
    return keys.size > 1;
  }, [assignment, filteredPlateIds, mappingForPlate]);
  const effectivePerPlateExport = perPlateExportConflict;

  const disabledHeads = useMemo(
    () => (printer ? printer.slots.filter((slot) => !slot.present).map((slot) => slot.index) : []),
    [printer],
  );
  const usedCount = usedFilaments.length;
  const mergedCount = useMemo(() => {
    if (!project) return 0;
    const counts = new Map<number, number>();
    const headCount = assignment.heads.length;
    for (const filament of usedFilaments) {
      const target = currentMapping[filament.index];
      if (target === undefined || target < 0 || target >= headCount) continue;
      counts.set(target, (counts.get(target) ?? 0) + 1);
    }
    let total = 0;
    for (const count of counts.values()) total += Math.max(0, count - 1);
    return total;
  }, [project, usedFilaments, currentMapping, assignment.heads]);

  const previewData = useMemo(() => {
    if (!previewFlattened) return null;
    return colorizeFlattenedPlate(
      previewFlattened,
      { headColors: assignment.heads.map((head) => head.color), mixed: mixedPalette },
      currentMapping,
      previewMode,
    );
  }, [previewFlattened, assignment.heads, mixedPalette, currentMapping, previewMode]);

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

  const validationPlateMappings = useMemo(() => {
    if (!project || !assignment.perPlate || plateIds.length < 2) return undefined;
    const ids = filteredPlateIds.length ? filteredPlateIds : plateIds;
    return ids.map((plateId) => ({ plateId, mapping: mappingForPlate(plateId, assignment) }));
  }, [project, assignment, plateIds, filteredPlateIds, mappingForPlate]);

  const validationIssues = useMemo(
    () =>
      validateSetup({
        project,
        heads: assignment.heads,
        mapping: currentMapping,
        plateMappings: validationPlateMappings,
        customMixes: assignment.customMixes,
        disabledHeads,
        previewOutOfBed,
        printerProfileName,
        preservePrinterProfile,
        perPlateExport: effectivePerPlateExport,
      }),
    [
      project,
      assignment.heads,
      currentMapping,
      validationPlateMappings,
      assignment.customMixes,
      disabledHeads,
      previewOutOfBed,
      printerProfileName,
      preservePrinterProfile,
      effectivePerPlateExport,
    ],
  );
  const validationHasErrors = validationIssues.some((issue) => issue.severity === 'error');

  const compatibleFavorites = useMemo(() => {
    if (!project) return [];
    return favorites
      .map((favorite) => {
        const components = normalizeMixedComponents(favorite.components);
        const entry = buildMixedEntry(assignment.heads, components);
        if (!entry.available) return null;
        if (
          printer &&
          components.some((component) => {
            const slot = printer.slots[component.head];
            return !slot?.present;
          })
        ) {
          return null;
        }
        return { favorite, components, entry };
      })
      .filter((entry): entry is { favorite: FavoriteMix; components: MixedComponent[]; entry: MixedPaletteEntry } => Boolean(entry));
  }, [project, favorites, assignment.heads, printer]);

  const applyMixToSource = (sourceIndex: number, components: MixedComponent[]) => {
    if (!project) return;
    const entry = buildMixedEntry(assignmentRef.current.heads, components);
    if (!entry.components.length) return;
    const headCount = assignmentRef.current.heads.length;
    if (entry.components.length === 1) {
      const head = entry.components[0].head;
      commitAssignment((current) => {
        const updateMapping = (mapping: number[]) =>
          mapping.map((target, index) => (index === sourceIndex ? head : target));
        if (current.perPlate && previewPlateId !== null) {
          return {
            ...current,
            plateMappings: {
              ...current.plateMappings,
              [previewPlateId]: updateMapping(current.plateMappings[previewPlateId] ?? current.baseMapping),
            },
          };
        }
        return { ...current, baseMapping: updateMapping(current.baseMapping) };
      });
      return;
    }
    if (!entry.available) return;
    const key = mixedRecipeKey(entry.components);
    commitAssignment((current) => {
      let mixes = current.customMixes;
      let paletteIndex = mixes.findIndex((mix) => mix.key === key);
      if (paletteIndex < 0) {
        if (mixes.length >= MAX_MIXES) return current;
        paletteIndex = mixes.length;
        mixes = [...mixes, { key, components: entry.components }];
      }
      const target = headCount + paletteIndex;
      const updateMapping = (mapping: number[]) =>
        mapping.map((currentTarget, index) => (index === sourceIndex ? target : currentTarget));
      if (current.perPlate && previewPlateId !== null) {
        return {
          ...current,
          customMixes: mixes,
          plateMappings: {
            ...current.plateMappings,
            [previewPlateId]: updateMapping(current.plateMappings[previewPlateId] ?? current.baseMapping),
          },
        };
      }
      return { ...current, customMixes: mixes, baseMapping: updateMapping(current.baseMapping) };
    });
  };

  const assignSource = (sourceIndex: number, target: number) => {
    if (!project) return;
    const source = project.filaments[sourceIndex];
    const previous = currentMapping[sourceIndex];
    if (previous === target) return;
    const targetHadSource = currentMapping.some((head, index) => index !== sourceIndex && head === target);
    commitAssignment((current) => {
      const mapping = currentMapping.map((head, index) => (index === sourceIndex ? target : head));
      const headCount = current.heads.length;
      const heads = target < headCount && !targetHadSource && !printer
        ? current.heads.map((head, index) => (index === target ? { color: source.color, material: source.material } : head))
        : current.heads;
      if (current.perPlate && previewPlateId !== null) {
        return {
          ...current,
          heads,
          plateMappings: { ...current.plateMappings, [previewPlateId]: mapping },
        };
      }
      return { ...current, heads, baseMapping: mapping };
    });
  };

  const includeSource = (source: SourceFilament) => {
    if (!project) return;
    const target = suggestHeadForSource(
      source.index,
      source.color,
      currentMapping,
      assignmentRef.current.heads.map((head) => head.color),
    );
    const targetHadSource = currentMapping.some((head, index) => index !== source.index && head === target);
    commitAssignment((current) => {
      const mapping = currentMapping.map((head, index) => (index === source.index ? target : head));
      const heads = target < current.heads.length && !targetHadSource && !printer
        ? current.heads.map((head, index) => (index === target ? { color: source.color, material: source.material } : head))
        : current.heads;
      if (current.perPlate && previewPlateId !== null) {
        return {
          ...current,
          heads,
          plateMappings: { ...current.plateMappings, [previewPlateId]: mapping },
        };
      }
      return { ...current, heads, baseMapping: mapping };
    });
  };

  const excludeSource = (sourceIndex: number) => {
    const source = project?.filaments[sourceIndex];
    if (!source || source.used) return;
    commitAssignment((current) => {
      const mapping = currentMapping.map((head, index) => (index === sourceIndex ? UNASSIGNED : head));
      if (current.perPlate && previewPlateId !== null) {
        return {
          ...current,
          plateMappings: { ...current.plateMappings, [previewPlateId]: mapping },
        };
      }
      return { ...current, baseMapping: mapping };
    });
  };

  const disconnectPrinter = () => {
    syncGenRef.current++;
    syncAbortRef.current?.abort();
    syncBusyRef.current = false;
    setSyncBusy(false);
    setPrinter(null);
    setSyncKey('');
    setSyncError(null);
    setSyncNotice(null);
    setProfileMode('standard');
    setCustomHeadCount(4);
    if (project) {
      const defaults = defaultMapping(project.filaments);
      commitAssignment(
        () => ({
          baseMapping: defaults.mapping,
          heads: defaults.heads,
          customMixes: [],
          perPlate: false,
          plateMappings: {},
        }),
        { history: true, invalidate: true },
      );
    }
  };

  const changeHeadColor = (index: number, color: string) => {
    if (!assignmentRef.current.heads[index]) return;
    commitAssignment((current) => ({
      ...current,
      heads: current.heads.map((head, i) => (i === index ? { ...head, color } : head)),
    }));
  };

  const changeHeadMaterial = (index: number, material: TargetMaterial) => {
    commitAssignment((current) => {
      const nextHeads = current.heads.map((head, i) => (i === index ? { ...head, material } : head));
      const nextPalette = current.customMixes.map((mix) => buildMixedEntry(nextHeads, mix.components, mix.key));
      const headCount = nextHeads.length;
      const fixMapping = (mapping: number[]) =>
        mapping.map((target) => (target >= headCount && !nextPalette[target - headCount]?.available ? UNASSIGNED : target));
      return {
        ...current,
        heads: nextHeads,
        baseMapping: fixMapping(current.baseMapping),
        plateMappings: Object.fromEntries(
          Object.entries(current.plateMappings).map(([plateId, mapping]) => [plateId, fixMapping(mapping)]),
        ),
      };
    });
  };

  const assignMixedSource = (sourceIndex: number, components: MixedComponent[]) => {
    applyMixToSource(sourceIndex, components);
  };

  const adoptSource = (index: number, sourceIndex: number) => {
    if (!project) return;
    const source = project.filaments[sourceIndex];
    commitAssignment((current) => ({
      ...current,
      heads: current.heads.map((head, i) => (i === index ? { color: source.color, material: source.material } : head)),
    }));
  };

  const applyHeadCount = (mode: 'standard' | 'custom', rawCount: number) => {
    const nextCount = mode === 'standard' ? 4 : clampHeadCount(rawCount);
    setProfileMode(mode);
    setCustomHeadCount(nextCount);
    setCustomHeadDraft(String(nextCount));
    if (!project) return;
    const currentHeads = assignmentRef.current.heads;
    if (currentHeads.length === nextCount) return;
    commitAssignment((current) => {
      const defaultHeads = createDefaultHeads(nextCount);
      const printerSlots = printer ? printer.slots.slice(0, nextCount) : [];
      const nextHeads: TargetHead[] = Array.from({ length: nextCount }, (_, index) => {
        const slot = printerSlots[index];
        if (slot) {
          return {
            color: slot.present && slot.color ? slot.color : headColorOrDefault(index).color,
            material: slot.present ? slot.material : 'PLA',
          };
        }
        const existing = current.heads[index];
        if (existing) return { color: existing.color, material: existing.material };
        return defaultHeads[index] ?? headColorOrDefault(index);
      });
      let mapping: number[];
      if (printer && printerSlots.length === nextCount) {
        const defaults = defaultMapping(project.filaments, nextCount);
        mapping = applyPrinterToMapping(project.filaments, defaults.mapping, printerSlots).mapping;
      } else {
        mapping = project.filaments.map((filament) => {
          if (!filament.used) return UNASSIGNED;
          let best = 0;
          let bestDistance = Number.POSITIVE_INFINITY;
          for (let head = 0; head < nextHeads.length; head++) {
            const distance = colorDistance(filament.color, nextHeads[head].color);
            if (distance < bestDistance) {
              bestDistance = distance;
              best = head;
            }
          }
          return best;
        });
      }
      return {
        heads: nextHeads,
        baseMapping: mapping,
        customMixes: [],
        perPlate: false,
        plateMappings: {},
      };
    });
  };

  const commitHeadCountDraft = () => {
    const parsed = Number(customHeadDraft);
    if (Number.isInteger(parsed) && parsed >= 4 && parsed <= MAX_PRINTER_HEADS) {
      applyHeadCount('custom', parsed);
    } else {
      setCustomHeadDraft(String(customHeadCount));
    }
  };

  const runAutoAssign = () => {
    if (!project) return;
    const current = assignmentRef.current;
    const resultAuto = autoAssignProject({
      filaments: project.filaments,
      heads: current.heads,
      customMixes: current.customMixes,
      favorites: favoritesRef.current,
      disabledHeads,
      strategy: autoStrategy,
    });
    commitAssignment((stateNow) => {
      if (stateNow.perPlate && previewPlateId !== null) {
        return {
          ...stateNow,
          customMixes: resultAuto.customMixes,
          plateMappings: { ...stateNow.plateMappings, [previewPlateId]: resultAuto.mapping },
        };
      }
      return { ...stateNow, customMixes: resultAuto.customMixes, baseMapping: resultAuto.mapping };
    });
    setStatusMessage(t(autoStrategy === 'minimal' ? 'auto.doneMinimal' : 'auto.doneFidelity'));
  };

  const syncProfileForHeadCount = (headCountNow: number) => {
    if (headCountNow > 4) {
      setProfileMode('custom');
      setCustomHeadCount(headCountNow);
    } else {
      setProfileMode('standard');
      setCustomHeadCount(4);
    }
  };

  const undoAssignment = () => {
    const previous = historyPastRef.current.pop();
    if (!previous) return;
    historyFutureRef.current.push(cloneAssignment(assignmentRef.current));
    applyAssignmentState(previous, false);
    syncProfileForHeadCount(previous.heads.length);
    invalidateResult();
    setStatusMessage(null);
  };

  const redoAssignment = () => {
    const next = historyFutureRef.current.pop();
    if (!next) return;
    historyPastRef.current.push(cloneAssignment(assignmentRef.current));
    applyAssignmentState(next, false);
    syncProfileForHeadCount(next.heads.length);
    invalidateResult();
    setStatusMessage(null);
  };

  const resetAssignment = () => {
    if (!project) return;
    commitAssignment((stateNow) => {
      const defaults = defaultMapping(project.filaments, stateNow.heads.length);
      let heads = defaults.heads;
      let mapping = defaults.mapping;
      if (printer && printer.slots.length === heads.length) {
        const applied = applyPrinterToMapping(project.filaments, mapping, printer.slots);
        heads = applied.heads;
        mapping = applied.mapping;
      }
      return {
        baseMapping: mapping,
        heads,
        customMixes: [],
        perPlate: false,
        plateMappings: {},
      };
    });
    setPreviewMode('blend');
    setStatusMessage(t('history.resetDone'));
  };

  const saveFavorite = (components: MixedComponent[]) => {
    const normalized = normalizeMixedComponents(components);
    if (normalized.length < 2 || normalized.length > 3) return;
    const key = mixedRecipeKey(normalized);
    if (!key) return;
    setFavorites((current) => {
      if (current.some((favorite) => favorite.key === key)) return current;
      return sanitizeFavoriteList([...current, { key, components: normalized }]);
    });
    setStatusMessage(t('mix.favoriteSaved'));
  };

  const removeFavorite = (key: string) => {
    setFavorites((current) => current.filter((favorite) => favorite.key !== key));
  };

  const applyFavoriteSuggestion = (components: MixedComponent[], entry: MixedPaletteEntry) => {
    if (!project) return;
    const candidates = project.filaments.filter(
      (filament) => filament.used && (currentMapping[filament.index] ?? UNASSIGNED) >= 0,
    );
    const pool = candidates.length ? candidates : project.filaments;
    if (!pool.length) return;
    let best = pool[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const source of pool) {
      const distance = colorDistance(source.color, entry.color);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = source;
      }
    }
    applyMixToSource(best.index, components);
    setStatusMessage(t('favorites.applied', { id: best.id }));
  };

  const exportMapping = () => {
    if (!project) return;
    const current = assignmentRef.current;
    const text = buildMappingExportFile({
      heads: current.heads,
      baseMapping: current.baseMapping,
      customMixes: current.customMixes,
      perPlate: current.perPlate,
      plateMappings: current.plateMappings,
      preservePrinterProfile,
      printerProfileName,
    });
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const stem = project.fileName.replace(/\.3mf$/i, '');
    anchor.href = url;
    anchor.download = `${stem}_mapping.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMessage(t('mappingFile.exported'));
  };

  const importMapping = async (file: File) => {
    if (!project) return;
    setError(null);
    const startLoadGen = loadGenRef.current;
    const targetProject = project;
    const targetPlateIds = [...plateIds];
    try {
      if (file.size > MAX_MAPPING_FILE_BYTES) {
        throw new MappingImportError('format', 'Mapping file too large');
      }
      const text = await file.text();
      if (startLoadGen !== loadGenRef.current || projectRef.current !== targetProject) return;
      const imported = parseMappingImport(text, targetProject, targetPlateIds);
      commitAssignment(() => imported.assignment, { history: true, invalidate: true });
      setPreservePrinterProfile(imported.preservePrinterProfile);
      setPrinterProfileName(imported.printerProfileName);
      rememberPrinterProfileName(imported.printerProfileName);
      syncProfileForHeadCount(imported.assignment.heads.length);
      setStatusMessage(t('mappingFile.imported'));
    } catch (err) {
      if (startLoadGen !== loadGenRef.current || projectRef.current !== targetProject) return;
      setError({
        title: t('mappingFile.import'),
        detail: t('mappingFile.importFailed', { message: mappingErrorMessage(err, t) }),
      });
    }
  };

  const openInOrca = async () => {
    const current = resultRef.current;
    if (!current || current.report.outputName.toLowerCase().endsWith('.zip')) return;
    let exceedsBridgeLimits = current.blob.size > 128 * 1024 * 1024;
    if (!exceedsBridgeLimits) {
      try {
        let entryCount = 0;
        let totalUncompressed = 0;
        const bytes = new Uint8Array(await current.blob.arrayBuffer());
        unzipSync(bytes, {
          filter: (file) => {
            entryCount++;
            totalUncompressed += file.originalSize;
            if (
              entryCount > 512 ||
              file.originalSize > 64 * 1024 * 1024 ||
              totalUncompressed > 128 * 1024 * 1024 ||
              (file.size > 0 && file.originalSize / file.size > 500)
            ) {
              exceedsBridgeLimits = true;
            }
            return false;
          },
        });
      } catch {
        exceedsBridgeLimits = true;
      }
    }
    if (exceedsBridgeLimits) {
      setOpenInOrcaState({ busy: false, message: t('result.openOrcaTooLarge'), tone: 'error' });
      return;
    }
    setOpenInOrcaState({ busy: true, message: null, tone: null });
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 30000);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(current.report.outputName),
      };
      if (preservePrinterProfile && printerProfileName.trim()) {
        headers['X-Printer-Profile'] = encodeURIComponent(printerProfileName.trim());
      }
      const response = await fetch('http://127.0.0.1:47311/open', {
        method: 'POST',
        headers,
        body: current.blob,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      const text = await response.text();
      let data: { ok?: unknown; error?: unknown } | null = null;
      try {
        data = JSON.parse(text.slice(0, 4096)) as { ok?: unknown; error?: unknown };
      } catch {
        data = null;
      }
      if (response.ok && data?.ok) {
        setOpenInOrcaState({ busy: false, message: t('result.openOrcaSuccess'), tone: 'ok' });
      } else {
        const message = typeof data?.error === 'string' ? data.error.slice(0, 120) : `HTTP ${response.status}`;
        setOpenInOrcaState({
          busy: false,
          message: t('result.openOrcaFailed', { message }),
          tone: 'error',
        });
      }
    } catch {
      setOpenInOrcaState({ busy: false, message: t('result.openOrcaUnavailable'), tone: 'error' });
    } finally {
      window.clearTimeout(timer);
    }
  };

  const convert = async () => {
    if (!project || busy === 'converting' || busyRef.current === 'converting' || noPlateSelected || validationHasErrors) return;
    const convertGen = ++convertGenRef.current;
    const currentProject = project;
    const currentSceneAvailable = sceneAvailable;
    const currentWorker = workerRef.current;
    const currentLoadGen = loadGenRef.current;
    const currentAssignment = cloneAssignment(assignmentRef.current);
    const currentSettings = { ...exportSettings };
    const currentPlateIds = [...filteredPlateIds];
    const currentUsedFilaments = usedFilaments;
    const currentPreserve = preservePrinterProfile;
    const currentProfileName = printerProfileName.trim();
    const currentLocale = locale;
    setError(null);
    setStatusMessage(null);
    setOpenInOrcaState({ busy: false, message: null, tone: null });
    busyRef.current = 'converting';
    setBusy('converting');
    await tick(60);
    if (convertGen !== convertGenRef.current) return;
    try {
      const heads = currentAssignment.heads;
      const headCount = heads.length;
      const customMixes = currentAssignment.customMixes;
      const mixedPalette = customMixes.map((mix) => buildMixedEntry(heads, mix.components, mix.key));
      const mixedTargets = paletteTargets(mixedPalette);
      const mappingFor = (plateId: number | null): number[] =>
        currentAssignment.perPlate && plateId !== null
          ? currentAssignment.plateMappings[plateId] ?? currentAssignment.baseMapping
          : currentAssignment.baseMapping;
      const platesToConvert = currentPlateIds;
      if (!platesToConvert.length && currentProject.plates.length > 0) throw new Error(t('plates.selectNone'));
      const maxTarget = mappingMaxTarget(headCount, customMixes.length);
      const normalizedMapping = (mapping: number[]) =>
        mapping.map((target) => (Number.isInteger(target) && target >= UNASSIGNED && target <= maxTarget ? target : UNASSIGNED));
      const mappingsByPlate = new Map<number, number[]>();
      for (const plateId of platesToConvert) {
        mappingsByPlate.set(plateId, normalizedMapping(mappingFor(plateId)));
      }
      const distinctMappings = new Set([...mappingsByPlate.values()].map((mapping) => JSON.stringify(mapping)));
      const multiMapping = currentAssignment.perPlate && distinctMappings.size > 1;

      const materialBundle = await loadMaterialConfig(heads, fetch, document.baseURI, currentLocale);
      if (convertGen !== convertGenRef.current) return;

      const thumbnailsByPlate = new Map<number, Record<number, { light: Uint8Array; dark?: Uint8Array }>>();
      if (currentSettings.thumbnails && currentSceneAvailable && currentWorker) {
        const { renderPlateThumbnail } = await import('./lib/thumbnail');
        if (convertGen !== convertGenRef.current) return;
        for (const plateId of platesToConvert) {
          const flattened = await ensureFlattenedPlate(currentWorker, plateId, currentLoadGen);
          if (convertGen !== convertGenRef.current) return;
          if (!flattened) continue;
          const mapping = mappingsByPlate.get(plateId) ?? currentAssignment.baseMapping;
          const renderData = colorizeFlattenedPlate(
            flattened,
            { headColors: heads.map((head) => head.color), mixed: mixedPalette },
            mapping,
            'blend',
            2_000_000,
          );
          const thumb = await renderPlateThumbnail(renderData, 512, {
            transparent: currentSettings.transparentThumbnails,
          });
          if (convertGen !== convertGenRef.current) return;
          if (thumb) thumbnailsByPlate.set(plateId, { [plateId]: thumb });
          await tick(0);
        }
      }
      if (convertGen !== convertGenRef.current) return;

      const effectiveMappings = mappingsByPlate.size
        ? [...mappingsByPlate.values()]
        : [currentAssignment.baseMapping];
      const usedTargets = new Set<number>();
      for (const mapping of effectiveMappings) {
        for (const filament of currentUsedFilaments) {
          const target = mapping[filament.index];
          if (target !== undefined && target >= 0) usedTargets.add(target);
        }
      }
      const baseOptions = {
        heads,
        mixedTargets,
        preservePrinterProfile: currentPreserve,
        printerProfileName: currentPreserve ? currentProfileName : '',
        stripCreatorMetadata: currentSettings.stripCreatorMetadata,
      };

      let blob: Blob;
      let report: ConversionReport;
      if (multiMapping) {
        const zipEntries: Record<string, Uint8Array> = {};
        const subReports: ConversionReport[] = [];
        const plateNames: string[] = [];
        for (const plateId of platesToConvert) {
          const mapping = mappingsByPlate.get(plateId) ?? currentAssignment.baseMapping;
          const plateShifts =
            currentSceneAvailable && currentWorker
              ? await requestPlateShifts(currentWorker, [plateId])
              : undefined;
          if (convertGen !== convertGenRef.current) return;
          const thumbnails = thumbnailsByPlate.get(plateId);
          const built = await buildU1ProjectAsync({
            project: currentProject,
            options: {
              ...baseOptions,
              mapping,
              thumbnails,
              plateIds: [plateId],
            },
            baseConfig: materialBundle.baseConfig,
            materialConfigs: materialBundle.materialConfigs,
            locale: currentLocale,
            plateShifts,
          });
          if (convertGen !== convertGenRef.current) return;
          const stem = built.report.outputName.replace(/_U1\.3mf$/i, '');
          const entryName = `${stem}_P${plateId}_U1.3mf`;
          zipEntries[entryName] = built.output;
          subReports.push(built.report);
          plateNames.push(entryName);
        }
        // Inner 3MF archives are already compressed; store the outer ZIP.
        const zipped = zipSync(zipEntries, { level: 0 });
        const first = subReports[0];
        const usedHeads = [...new Set(subReports.flatMap((entry) => entry.usedHeads))].sort((a, b) => a - b);
        const warnings = [...new Set(subReports.flatMap((entry) => entry.warnings))];
        if (usedTargets.size === 0) warnings.push(t('mapping.noUsedColors'));
        warnings.push(t('export.zipWarning'));
        const mixedFilaments = new Map<string, ConversionReport['mixedFilaments'][number]>();
        for (const entry of subReports) {
          for (const mix of entry.mixedFilaments) {
            const key = JSON.stringify(mix);
            if (!mixedFilaments.has(key)) mixedFilaments.set(key, mix);
          }
        }
        const mergedByHead = new Map<number, Set<number>>();
        for (const entry of subReports) {
          for (const merge of entry.mergedSources) {
            const set = mergedByHead.get(merge.head) ?? new Set<number>();
            for (const id of merge.sourceIds) set.add(id);
            mergedByHead.set(merge.head, set);
          }
        }
        const mergedSources = [...mergedByHead.entries()]
          .map(([head, ids]) => ({ head, sourceIds: [...ids].sort((a, b) => a - b) }))
          .sort((a, b) => a.head - b.head);
        const stem = currentProject.fileName.replace(/\.3mf$/i, '');
        const outputName = `${stem}_U1_Platten.zip`;
        report = {
          fileName: first.fileName,
          size: zipped.byteLength,
          usedHeads,
          mergedSources,
          mixedFilaments: [...mixedFilaments.values()],
          warnings,
          plateIds: platesToConvert,
          invalidPaintCount: subReports.reduce((sum, entry) => sum + entry.invalidPaintCount, 0),
          outputName,
        };
        void plateNames;
        blob = new Blob([zipped as BlobPart], { type: 'application/zip' });
      } else {
        const singleMapping = [...mappingsByPlate.values()][0] ?? currentAssignment.baseMapping;
        const plateFilterActive =
          currentProject.plates.length > 0 &&
          platesToConvert.length > 0 &&
          platesToConvert.length < currentProject.plates.length;
        const plateShifts =
          currentSceneAvailable && currentWorker && plateFilterActive
            ? await requestPlateShifts(currentWorker, platesToConvert)
            : undefined;
        if (convertGen !== convertGenRef.current) return;
        const thumbnails = currentSettings.thumbnails
          ? Object.assign({}, ...platesToConvert.map((plateId) => thumbnailsByPlate.get(plateId) ?? {}))
          : undefined;
        const built = await buildU1ProjectAsync({
          project: currentProject,
          options: {
            ...baseOptions,
            mapping: singleMapping,
            thumbnails: Object.keys(thumbnails ?? {}).length ? thumbnails : undefined,
            plateIds: plateFilterActive ? platesToConvert : undefined,
          },
          baseConfig: materialBundle.baseConfig,
          materialConfigs: materialBundle.materialConfigs,
          locale: currentLocale,
          plateShifts,
        });
        if (convertGen !== convertGenRef.current) return;
        report = built.report;
        if (usedTargets.size === 0) report.warnings.push(t('mapping.noUsedColors'));
        blob = new Blob([built.output as BlobPart], { type: 'model/3mf' });
      }
      if (convertGen !== convertGenRef.current) return;
      const url = URL.createObjectURL(blob);
      const previous = resultRef.current;
      if (previous?.url) URL.revokeObjectURL(previous.url);
      const nextResult: ResultState = { report, url, blob };
      resultRef.current = nextResult;
      setResult(nextResult);
      setOpenInOrcaState({ busy: false, message: null, tone: null });
      busyRef.current = null;
      setBusy(null);
    } catch (err) {
      if (convertGen !== convertGenRef.current) return;
      busyRef.current = null;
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
  const localOrigin = useMemo(() => {
    if (typeof location === 'undefined') return null;
    try {
      const url = new URL(location.href);
      url.hostname = 'localhost';
      url.search = '';
      url.hash = '';
      return url;
    } catch {
      return null;
    }
  }, []);

  const effectiveLayoutWidth = Math.min(containerWidth, viewportWidth);
  const wideWorkspace = effectiveLayoutWidth >= WIDE_LAYOUT_MIN_WIDTH && !result;
  const narrowWorkspace = effectiveLayoutWidth < NARROW_LAYOUT_MAX_WIDTH;
  const compactLayout = effectiveLayoutWidth < COMPACT_LAYOUT_MAX_WIDTH;
  const containerStyle = { '--container': `${containerWidth}px` } as CSSProperties;

  const changeContainerWidth = (value: number) => {
    const next = clampContainerWidth(value);
    setContainerWidth(next);
    try {
      localStorage.setItem(LAYOUT_WIDTH_STORAGE_KEY, String(next));
    } catch {
      // Storage can be unavailable in private windows.
    }
  };

  const resetContainerWidth = () => {
    setContainerWidth(defaultContainerWidth());
    try {
      localStorage.removeItem(LAYOUT_WIDTH_STORAGE_KEY);
    } catch {
      // Storage can be unavailable in private windows.
    }
  };

  const updateExportPreset = (preset: ExportPreset) => {
    setExportSettings((current) =>
      preset === 'custom' ? { ...current, preset: 'custom' } : exportPresetSettings(preset),
    );
    invalidateResult();
  };

  const updateExportOption = (
    key: 'onlyUsedPlates' | 'thumbnails' | 'transparentThumbnails' | 'stripCreatorMetadata',
    value: boolean,
  ) => {
    setExportSettings((current) => ({ ...current, [key]: value, preset: 'custom' }));
    invalidateResult();
  };

  const togglePerPlateMapping = (enabled: boolean) => {
    commitAssignment((current) => {
      if (enabled) {
        const maxTarget = mappingMaxTarget(current.heads.length, current.customMixes.length);
        const sourceCount = project?.filaments.length ?? current.baseMapping.length;
        return {
          ...current,
          perPlate: true,
          plateMappings: ensurePlateMappings(
            current.plateMappings,
            plateIds,
            current.baseMapping,
            sourceCount,
            maxTarget,
          ),
        };
      }
      const active = previewPlateId !== null ? current.plateMappings[previewPlateId] : undefined;
      return {
        ...current,
        perPlate: false,
        baseMapping: active ? [...active] : current.baseMapping,
        plateMappings: {},
      };
    });
  };

  const sourceHandlersRef = useRef({
    assignSource: (_sourceIndex: number, _target: number) => {},
    applyMix: (_components: MixedComponent[], _sourceIndex: number) => {},
    excludeSource: (_sourceIndex: number) => {},
    saveFavorite: (_components: MixedComponent[]) => {},
    removeFavorite: (_key: string) => {},
  });
  sourceHandlersRef.current = {
    assignSource: (sourceIndex, target) => assignSource(sourceIndex, target),
    applyMix: (components, sourceIndex) => applyMixToSource(sourceIndex, components),
    excludeSource: (sourceIndex) => excludeSource(sourceIndex),
    saveFavorite: (components) => saveFavorite(components),
    removeFavorite: (key) => removeFavorite(key),
  };
  const handleAssignSource = useCallback(
    (target: number, sourceIndex: number) => sourceHandlersRef.current.assignSource(sourceIndex, target),
    [],
  );
  const handleAssignMixSource = useCallback(
    (components: MixedComponent[], sourceIndex: number) => sourceHandlersRef.current.applyMix(components, sourceIndex),
    [],
  );
  const handleExcludeSource = useCallback(
    (sourceIndex: number) => sourceHandlersRef.current.excludeSource(sourceIndex),
    [],
  );
  const handleSaveFavorite = useCallback(
    (components: MixedComponent[]) => sourceHandlersRef.current.saveFavorite(components),
    [],
  );
  const handleRemoveFavorite = useCallback(
    (key: string) => sourceHandlersRef.current.removeFavorite(key),
    [],
  );

  const profileNameDisplay = (profile: string) => profile.replace(/^https?:\/\//, '');
  const currentProfileSelectValue = profileMode;
  const historyCanUndo = historyCounts.undo > 0;
  const historyCanRedo = historyCounts.redo > 0;

  const renderSourceTools = () => (
    <div className="source-tools">
      <div className="auto-assign-row">
        <label className="auto-strategy">
          <span className="sr-only">{t('auto.strategyLabel')}</span>
          <select
            value={autoStrategy}
            onChange={(event) => setAutoStrategy(event.target.value as AutoStrategy)}
            aria-label={t('auto.strategyLabel')}
          >
            <option value="fidelity">{t('auto.fidelity')}</option>
            <option value="minimal">{t('auto.minimal')}</option>
          </select>
        </label>
        <button type="button" className="button button-quiet button-small" onClick={runAutoAssign}>
          <Wand2 size={14} aria-hidden="true" />
          <span>{t('auto.assign')}</span>
        </button>
      </div>
      <p className="auto-hint">
        {t(autoStrategy === 'minimal' ? 'auto.minimalHint' : 'auto.fidelityHint')}
      </p>
      {multiPlate ? (
        <>
          <label className="per-plate-toggle">
            <input
              type="checkbox"
              checked={assignment.perPlate}
              onChange={(event) => togglePerPlateMapping(event.target.checked)}
            />
            <span>{t('plates.perPlateToggle')}</span>
          </label>
          {assignment.perPlate ? (
            <p className="source-tools-hint">
              {t('plates.perPlateHint')}
              {previewPlateId !== null ? ` ${t('plates.activeMappingHint', { plate: previewPlateId })}` : ''}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );

  const renderSourceList = () => (
    <>
      <div className="source-heading">
        <h3>{t('sources.title')}</h3>
        <span>
          {t('sources.assigned', { active: displayedActiveSources.length })}
          {inactiveSources.length ? t('sources.unusedSuffix', { inactive: inactiveSources.length }) : ''}
        </span>
      </div>
      {renderSourceTools()}
      <ul className="source-list">
        {sortedDisplayedSources.map((source) => (
          <SourceRow
            key={source.index}
            source={source}
            target={currentMapping[source.index] ?? UNASSIGNED}
            heads={assignment.heads}
            mixedPalette={mixedPalette}
            disabledHeads={disabledHeads}
            favorites={favorites}
            onAssign={handleAssignSource}
            onAssignMix={handleAssignMixSource}
            onSaveFavorite={handleSaveFavorite}
            onRemoveFavorite={handleRemoveFavorite}
            onRemove={source.used ? undefined : handleExcludeSource}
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

  const renderOriginHint = () =>
    typeof location !== 'undefined' && location.hostname === '127.0.0.1' && localOrigin ? (
      <p className="sync-origin-hint">
        {t('sync.originBeforeLocalhost')}
        <code>localhost</code>
        {t('sync.originAfterLocalhost')}
        <code>127.0.0.1</code>
        {t('sync.originAfterIp')}
        <a href={`${localOrigin.origin}${localOrigin.pathname}`}>{localOrigin.origin}/</a>.
      </p>
    ) : null;

  return (
    <div
      className={`app${dragActive ? ' is-dragging' : ''}${compactLayout ? ' is-compact' : ''}`}
      style={containerStyle}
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
            <div className="width-control" title={t('layout.widthAria')}>
              <MoveHorizontal size={14} aria-hidden="true" />
              <label className="width-label" htmlFor="layout-width-slider">
                {t('layout.widthLabel')}
              </label>
              <input
                id="layout-width-slider"
                type="range"
                min={MIN_CONTAINER_WIDTH}
                max={MAX_CONTAINER_WIDTH}
                step={CONTAINER_WIDTH_STEP}
                value={containerWidth}
                aria-label={t('layout.widthAria')}
                onChange={(event) => changeContainerWidth(Number(event.target.value))}
              />
              <span className="width-value">{containerWidth}px</span>
              <button
                type="button"
                className="width-reset"
                onClick={resetContainerWidth}
                aria-label={t('layout.resetWidth')}
                title={t('layout.resetWidth')}
              >
                <RotateCcw size={12} aria-hidden="true" />
              </button>
            </div>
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
      <input
        ref={mappingInputRef}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        tabIndex={-1}
        aria-label={t('mappingFile.importAria')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void importMapping(file);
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
              {DEFAULT_HEADS.map((head, index) => (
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

          <div
            className={`workspace-grid${wideWorkspace ? ' is-wide' : ''}${narrowWorkspace ? ' is-narrow' : ''}`}
          >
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

              {previewLoading && !previewData ? (
                <div className="viewer-shell">
                  <div className="viewer-fallback">
                    <span className="spinner" aria-hidden="true" />
                    <p>{t('viewer.loading')}</p>
                  </div>
                </div>
              ) : (
                <Suspense
                  fallback={
                    <div className="viewer-shell">
                      <div className="viewer-fallback">
                        <span className="spinner" aria-hidden="true" />
                      </div>
                    </div>
                  }
                >
                  <ModelViewer data={previewData} resetKey={`${previewPlateId ?? 'all'}-${viewerResetKey}`} />
                </Suspense>
              )}

              <div className="viewer-foot">
                <div className="viewer-foot-main">
                  <div
                    className="preview-mode"
                    role="group"
                    aria-label={t('viewer.previewModeAria')}
                  >
                    <button
                      type="button"
                      className={previewMode === 'blend' ? 'is-active' : ''}
                      aria-pressed={previewMode === 'blend'}
                      onClick={() => setPreviewMode('blend')}
                    >
                      {t('viewer.modeBlend')}
                    </button>
                    <button
                      type="button"
                      className={previewMode === 'layers' ? 'is-active' : ''}
                      aria-pressed={previewMode === 'layers'}
                      onClick={() => setPreviewMode('layers')}
                    >
                      {t('viewer.modeLayers')}
                    </button>
                  </div>
                  <div className="viewer-legend">
                    {assignment.heads.map((head, index) => {
                      const active = currentMapping.some(
                        (target, sourceIndex) => target === index && project.filaments[sourceIndex]?.used,
                      );
                      return (
                        <span key={index} className={`legend-item${active ? '' : ' is-muted'}`}>
                          <span className="legend-dot" style={{ backgroundColor: head.color }} aria-hidden="true" />
                          T{index + 1}
                          <span className="legend-material">{head.material}</span>
                        </span>
                      );
                    })}
                  </div>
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
              <ResultPanel
                report={result.report}
                heads={assignment.heads}
                url={result.url}
                onBack={invalidateResult}
                onOpenInOrca={() => void openInOrca()}
                openInOrca={openInOrcaState}
                bridgeAvailable={bridgeAvailable}
              />
            ) : (
              <div className="side-panels">
                <section className="side-panel mapping-panel" aria-labelledby="mapping-title">
                  <div className="side-heading">
                    <h2 id="mapping-title">{t('mapping.title')}</h2>
                    <p>{t('mapping.subtitle')}</p>
                  </div>

                <div className="assignment-toolbar">
                  <div className="history-buttons">
                    <button
                      type="button"
                      className="button button-quiet button-small"
                      onClick={undoAssignment}
                      disabled={!historyCanUndo}
                      title={t('history.undo')}
                    >
                      <Undo2 size={14} aria-hidden="true" />
                      <span>{t('history.undo')}</span>
                    </button>
                    <button
                      type="button"
                      className="button button-quiet button-small"
                      onClick={redoAssignment}
                      disabled={!historyCanRedo}
                      title={t('history.redo')}
                    >
                      <Redo2 size={14} aria-hidden="true" />
                      <span>{t('history.redo')}</span>
                    </button>
                    <button type="button" className="button button-quiet button-small" onClick={resetAssignment}>
                      <RotateCcw size={14} aria-hidden="true" />
                      <span>{t('history.reset')}</span>
                    </button>
                  </div>
                  <div className="mapping-file-buttons">
                    <button type="button" className="button button-quiet button-small" onClick={exportMapping}>
                      {t('mappingFile.export')}
                    </button>
                    <button
                      type="button"
                      className="button button-quiet button-small"
                      onClick={() => mappingInputRef.current?.click()}
                    >
                      {t('mappingFile.import')}
                    </button>
                  </div>
                </div>
                {statusMessage ? (
                  <p className="status-message" role="status">
                    {statusMessage}
                  </p>
                ) : null}

                <div className="printer-sync">
                  {printer ? (
                    <div className="sync-status">
                      <div className="sync-status-row">
                        <span className="sync-icon" aria-hidden="true">
                          <Printer size={17} />
                        </span>
                        <div className="sync-status-copy">
                          <p className="sync-title">{t('sync.connectedTitle')}</p>
                          <p className="sync-address">{profileNameDisplay(printer.baseUrl)}</p>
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
                          <span className="sync-toggle-sub">{profileNameDisplay(savedAddress)}</span>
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
                                onChange={(event) => {
                                  if (event.target.value !== syncAddress) setSyncKey('');
                                  setSyncAddress(event.target.value);
                                }}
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
                          {renderOriginHint()}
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
                                  setSyncKey('');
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
                  {assignment.heads.map((head, index) => (
                    <PrintheadCard
                      key={index}
                      index={index}
                      head={head}
                      printerEmpty={Boolean(printer && !printer.slots[index]?.present)}
                      printerLoaded={Boolean(printer && printer.slots[index]?.present)}
                      assigned={project.filaments.filter((filament) => currentMapping[filament.index] === index)}
                      onColorChange={(color) => changeHeadColor(index, color)}
                      onMaterialChange={(material) => changeHeadMaterial(index, material)}
                      canAdoptSource={!printer}
                      onAdoptSource={(source) => adoptSource(index, source.index)}
                    />
                  ))}
                </div>

                {printer && compatibleFavorites.length ? (
                  <div className="favorite-suggestions">
                    <p className="favorite-suggestions-title">{t('favorites.suggestionsTitle')}</p>
                    <div className="favorite-suggestion-list">
                      {compatibleFavorites.map(({ favorite, components, entry }) => (
                        <button
                          key={favorite.key}
                          type="button"
                          className="favorite-suggestion"
                          title={t('favorites.suggestionHint')}
                          onClick={() => applyFavoriteSuggestion(components, entry)}
                        >
                          <span
                            className="favorite-suggestion-dot"
                            style={{ backgroundColor: entry.color }}
                            aria-hidden="true"
                          />
                          <span>{mixedComponentsLabel(components)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {printer ? (
                  <details className="source-section source-details" open>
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
                  {assignment.heads.some((_, index) => !project.filaments.some((filament) => currentMapping[filament.index] === index)) ? (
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
                </section>

                <section className="side-panel export-panel" aria-labelledby="export-panel-title">
                  <div className="side-heading">
                    <h2 id="export-panel-title">{t('export.panelTitle')}</h2>
                    <p>{t('export.panelSubtitle')}</p>
                  </div>

                <details className="export-options">
                  <summary>
                    <span>
                      {t('export.profileLabel')}:{' '}
                      {exportSettings.preset === 'standard'
                        ? t('export.standard')
                        : exportSettings.preset === 'minimal'
                          ? t('export.minimal')
                          : t('export.custom')}
                    </span>
                  </summary>
                  <div className="export-options-body">
                    <label className="export-field">
                      <span>{t('profile.label')}</span>
                      <select
                        value={currentProfileSelectValue}
                        onChange={(event) => {
                          const mode = event.target.value as 'standard' | 'custom';
                          applyHeadCount(mode, mode === 'standard' ? 4 : customHeadCount);
                        }}
                      >
                        <option value="standard">{t('profile.standard')}</option>
                        <option value="custom">{t('profile.custom', { count: customHeadCount })}</option>
                      </select>
                    </label>
                    {profileMode === 'custom' ? (
                      <label className="export-field export-field-inline">
                        <span>{t('profile.customCount')}</span>
                        <input
                          type="number"
                          min={4}
                          max={MAX_PRINTER_HEADS}
                          step={1}
                          maxLength={2}
                          value={customHeadDraft}
                          onChange={(event) => setCustomHeadDraft(event.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
                          onBlur={commitHeadCountDraft}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              commitHeadCountDraft();
                            }
                          }}
                        />
                      </label>
                    ) : null}
                    {assignment.heads.length > 4 ? (
                      <p className="export-hint">{t('profile.dynamicHint', { count: assignment.heads.length })}</p>
                    ) : null}
                    <label className="export-field">
                      <span>{t('export.profileLabel')}</span>
                      <select
                        value={exportSettings.preset}
                        onChange={(event) => updateExportPreset(event.target.value as ExportPreset)}
                      >
                        <option value="standard">{t('export.standard')}</option>
                        <option value="minimal">{t('export.minimal')}</option>
                        <option value="custom">{t('export.custom')}</option>
                      </select>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={exportSettings.onlyUsedPlates}
                        onChange={(event) => updateExportOption('onlyUsedPlates', event.target.checked)}
                      />
                      <span>{t('export.onlyUsedPlates')}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={exportSettings.thumbnails}
                        onChange={(event) => updateExportOption('thumbnails', event.target.checked)}
                      />
                      <span>{t('export.thumbnails')}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={exportSettings.transparentThumbnails}
                        disabled={!exportSettings.thumbnails}
                        onChange={(event) => updateExportOption('transparentThumbnails', event.target.checked)}
                      />
                      <span>{t('export.transparent')}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={exportSettings.stripCreatorMetadata}
                        onChange={(event) => updateExportOption('stripCreatorMetadata', event.target.checked)}
                      />
                      <span>{t('export.stripMetadata')}</span>
                    </label>
                    <label className="check-row">
                      <input type="checkbox" checked disabled readOnly />
                      <span>{t('export.mixSupport')}</span>
                    </label>
                  </div>
                </details>

                <div className="validation-panel" aria-label={t('validation.title')}>
                  <p className="validation-title">{t('validation.title')}</p>
                  {validationIssues.length ? (
                    <ul>
                      {validationIssues.map((issue) => (
                        <li key={issue.id} className={`validation-item is-${issue.severity}`}>
                          {issue.severity === 'error' ? (
                            <AlertTriangle size={14} aria-hidden="true" />
                          ) : issue.severity === 'warn' ? (
                            <AlertTriangle size={14} aria-hidden="true" />
                          ) : (
                            <Info size={14} aria-hidden="true" />
                          )}
                          <span>{t(issue.key, issue.params)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="validation-ok">{t('validation.ok')}</p>
                  )}
                  {validationHasErrors ? <p className="validation-error">{t('validation.exportBlocked')}</p> : null}
                  {perPlateExportConflict ? <p className="export-hint">{t('export.zipWarning')}</p> : null}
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
                        onFocus={() => {
                          profileFocusedRef.current = true;
                        }}
                        onBlur={() => {
                          profileFocusedRef.current = false;
                        }}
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
                    disabled={busy === 'converting' || noPlateSelected || validationHasErrors}
                  >
                    {busy === 'converting' ? <span className="spinner spinner-light" aria-hidden="true" /> : null}
                    <span>{busy === 'converting' ? t('mapping.converting') : t('mapping.convert')}</span>
                  </button>
                  <p className="convert-hint">{t('mapping.convertHint')}</p>
                </div>
                </section>
              </div>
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
                      onChange={(event) => {
                        if (event.target.value !== syncAddress) setSyncKey('');
                        setSyncAddress(event.target.value);
                      }}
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
                {renderOriginHint()}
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
