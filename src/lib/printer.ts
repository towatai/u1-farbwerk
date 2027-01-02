import { translator, type Locale } from '../i18n/messages';
import { materialFromType, normalizeHex, type TargetMaterial } from './colors';

export interface PrinterSlot {
  index: number;
  present: boolean;
  color: string | null;
  material: TargetMaterial;
  /** Filament type reported by the printer, for example PLA, PETG or PLA-CF. */
  rawType: string;
  subType: string;
  vendor: string;
}

export interface PrinterSnapshot {
  baseUrl: string;
  slots: PrinterSlot[];
  /** Number of physical toolheads reported by the printer (Klipper extruder objects). */
  headCount: number;
}

export const MAX_PRINTER_HEADS = 32;
const EMPTY_SLOT_COLOR = '#8D8982';
const MAX_RESPONSE_BYTES = 512 * 1024;

export class PrinterSyncError extends Error {
  code: 'address' | 'network' | 'timeout' | 'http' | 'response' | 'empty';
  hint?: string;
  constructor(code: PrinterSyncError['code'], message: string, hint?: string) {
    super(message);
    this.name = 'PrinterSyncError';
    this.code = code;
    this.hint = hint;
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/** print_task_config stores RRGGBBAA (sometimes with a leading #). */
export function parsePrinterColor(value: unknown): string | null {
  const raw = asString(value).trim().replace(/^#/, '').replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{8}$/.test(raw)) return normalizeHex(raw.slice(0, 6));
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return normalizeHex(raw);
  return null;
}

/**
 * Counts the physical Klipper extruder objects. A stock U1 has "extruder" plus
 * "extruder1" through "extruder3"; toolhead modifications expose more objects.
 */
export function countExtrudersFromObjects(objects: unknown): number {
  const names = asArray(objects).map(asString);
  let highest = 0;
  let hasBase = false;
  for (const name of names) {
    if (name === 'extruder') {
      hasBase = true;
      continue;
    }
    const match = /^extruder(\d+)$/.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]) + 1);
  }
  return Math.min(MAX_PRINTER_HEADS, hasBase ? Math.max(1, highest) : highest);
}

/** Turns a Moonraker print_task_config object into one slot per physical toolhead. */
export function slotsFromTaskConfig(config: Record<string, unknown>, headCount = 4): PrinterSlot[] {
  const exist = asArray(config.filament_exist);
  const types = asArray(config.filament_type);
  const subTypes = asArray(config.filament_sub_type);
  const vendors = asArray(config.filament_vendor);
  const colors = asArray(config.filament_color_rgba);
  const count = Math.max(1, Math.min(MAX_PRINTER_HEADS, Math.floor(headCount) || 4));
  const slots: PrinterSlot[] = [];
  for (let i = 0; i < count; i++) {
    const color = parsePrinterColor(colors[i]);
    const rawType = asString(types[i]);
    const rawExist = exist[i];
    let present: boolean;
    if (i < exist.length) {
      if (typeof rawExist === 'string') {
        const normalized = rawExist.trim().toLowerCase();
        present = normalized !== '' && normalized !== '0' && normalized !== 'false';
      } else if (typeof rawExist === 'number') {
        present = rawExist !== 0;
      } else {
        present = Boolean(rawExist);
      }
    } else {
      present = color !== null || rawType !== '';
    }
    const base = rawType.toUpperCase().split(/[\s-]/)[0];
    slots.push({
      index: i,
      present,
      color: present ? (color ?? EMPTY_SLOT_COLOR) : null,
      material: materialFromType(base),
      rawType: rawType || 'PLA',
      subType: asString(subTypes[i]),
      vendor: asString(vendors[i]),
    });
  }
  return slots;
}

export interface ParsedAddress {
  baseUrl: string;
  explicitPort: boolean;
  explicitScheme: boolean;
}

export function normalizePrinterAddress(input: string, locale: Locale = 'de'): ParsedAddress {
  const t = translator(locale);
  let value = input.trim();
  if (!value) {
    throw new PrinterSyncError('address', t('printer.addressEmpty'));
  }
  const explicitScheme = /^https?:\/\//i.test(value);
  if (!explicitScheme) value = `http://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PrinterSyncError('address', t('printer.addressInvalid'));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PrinterSyncError('address', t('printer.addressScheme'));
  }
  if (!url.hostname) {
    throw new PrinterSyncError('address', t('printer.addressHost'));
  }
  const path = url.pathname.replace(/\/+$/, '');
  return {
    baseUrl: `${url.origin}${path === '/' ? '' : path}`,
    explicitPort: url.port !== '',
    explicitScheme,
  };
}

interface Deadline {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
}

function createDeadline(timeoutMs: number, externalSignal?: AbortSignal): Deadline {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function readTextLimited(response: Response, maxBytes: number, tooLargeMessage: string): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    if (text.length > maxBytes) throw new PrinterSyncError('response', tooLargeMessage);
    return text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let total = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        throw new PrinterSyncError('response', tooLargeMessage);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return text;
}

async function fetchText(
  url: string,
  apiKey: string,
  deadline: Deadline,
  maxBytes: number,
  tooLargeMessage: string,
  fetchImpl: typeof fetch,
): Promise<{ response: Response; text: string }> {
  const headers: Record<string, string> = {};
  if (apiKey && apiKey !== '88888888') headers['X-Api-Key'] = apiKey;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers,
    signal: deadline.signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
  const text = await readTextLimited(response, maxBytes, tooLargeMessage);
  return { response, text };
}

function networkHint(locale: Locale): string | undefined {
  const t = translator(locale);
  if (typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === '::1')) {
    return t('printer.hintLocalhost');
  }
  return t('printer.hintNetwork');
}

/**
 * Reads the toolhead slots from the U1's Moonraker API.
 * print_task_config is the same object OrcaSlicer's U1 agent uses.
 */
export async function fetchPrinterSlots(
  address: string,
  apiKey = '',
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6500,
  locale: Locale = 'de',
  externalSignal?: AbortSignal,
): Promise<PrinterSnapshot> {
  const t = translator(locale);
  const parsed = normalizePrinterAddress(address, locale);
  const candidates = [parsed.baseUrl];
  if (!parsed.explicitPort) {
    try {
      const fallback = new URL(parsed.baseUrl);
      fallback.port = '7125';
      candidates.push(fallback.origin);
    } catch {
      // ignore malformed fallback; the first URL was already validated
    }
  }

  const queryPath = '/printer/objects/query?print_task_config';
  const tooLarge = t('printer.responseTooLarge');
  const deadline = createDeadline(timeoutMs, externalSignal);
  let lastError: PrinterSyncError | null = null;
  try {
    for (const baseUrl of candidates) {
      try {
        // Klipper's object list names every physical extruder, including modified
        // printers with more than the stock four toolheads.
        let objectHeadCount = 0;
        const list = await fetchText(`${baseUrl}/printer/objects/list`, apiKey, deadline, MAX_RESPONSE_BYTES, tooLarge, fetchImpl);
        if (list.response.ok) {
          try {
            const listData = JSON.parse(list.text) as { result?: { objects?: unknown } };
            objectHeadCount = countExtrudersFromObjects(listData?.result?.objects);
          } catch {
            // Older or unusual firmware: fall back to the length of the filament arrays below.
          }
        }

        const query = await fetchText(`${baseUrl}${queryPath}`, apiKey, deadline, MAX_RESPONSE_BYTES, tooLarge, fetchImpl);
        if (!query.response.ok) {
          const body = query.text.slice(0, 140);
          lastError = new PrinterSyncError(
            'http',
            t('printer.httpError', { status: query.response.status, body: body ? ` ${body}` : '' }),
          );
          continue;
        }
        let data: unknown;
        try {
          data = JSON.parse(query.text);
        } catch {
          lastError = new PrinterSyncError('response', t('printer.noMoonraker'));
          continue;
        }
        const status = (data as { result?: { status?: Record<string, unknown> } })?.result?.status;
        const config = status?.print_task_config;
        if (!config || typeof config !== 'object') {
          lastError = new PrinterSyncError('response', t('printer.noFilamentData'));
          continue;
        }
        const record = config as Record<string, unknown>;
        const arrayHeadCount = Math.max(
          asArray(record.filament_exist).length,
          asArray(record.filament_type).length,
          asArray(record.filament_color_rgba).length,
        );
        // Prefer the extruder objects. Filament arrays can hold extra logical
        // colours (multiACE); they must not turn into phantom printheads.
        const headCount = Math.max(1, Math.min(MAX_PRINTER_HEADS, objectHeadCount || arrayHeadCount || 4));
        const slots = slotsFromTaskConfig(record, headCount);
        if (!slots.some((slot) => slot.present)) {
          throw new PrinterSyncError('empty', t('printer.empty'));
        }
        return { baseUrl, slots, headCount };
      } catch (err) {
        if (err instanceof PrinterSyncError) {
          if (err.code === 'empty') throw err;
          lastError = err;
          if (externalSignal?.aborted || deadline.timedOut()) break;
          continue;
        }
        const name = (err as { name?: string })?.name;
        const nextError =
          name === 'AbortError' || deadline.timedOut()
            ? new PrinterSyncError('timeout', t('printer.timeout'), networkHint(locale))
            : new PrinterSyncError('network', t('printer.unreachable'), networkHint(locale));
        if (!lastError || lastError.code === 'network') lastError = nextError;
        if (externalSignal?.aborted || deadline.timedOut()) break;
      }
    }
  } finally {
    deadline.cleanup();
  }
  if (externalSignal?.aborted) {
    const error = new Error('Aborted');
    error.name = 'AbortError';
    throw error;
  }
  throw lastError ?? new PrinterSyncError('network', t('printer.unreachable'), networkHint(locale));
}

export function summarizePrinterSlots(slots: readonly PrinterSlot[], locale: Locale = 'de'): string {
  const populated = slots.filter((slot) => slot.present);
  if (!populated.length) return translator(locale)('printer.noOccupied');
  return populated.map((slot) => `T${slot.index + 1} ${slot.rawType}`).join(', ');
}
