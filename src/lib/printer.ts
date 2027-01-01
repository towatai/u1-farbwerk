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
    const present = i < exist.length ? Boolean(exist[i]) : color !== null || rawType !== '';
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

interface ChromePermissionApi {
  contains: (permissions: { origins: string[] }) => Promise<boolean>;
  request: (permissions: { origins: string[] }) => Promise<boolean>;
}

/**
 * Inside the Chrome extension the printer origin needs an optional host
 * permission before the browser lets the page read Moonraker's response.
 * In a normal browser tab this is a no-op and CORS applies as usual.
 */
export async function ensurePrinterPermission(address: string, locale: Locale = 'de'): Promise<void> {
  const permissions = (globalThis as { chrome?: { permissions?: ChromePermissionApi } }).chrome?.permissions;
  if (!permissions || typeof permissions.request !== 'function' || typeof permissions.contains !== 'function') return;

  let pattern: string;
  try {
    const parsed = normalizePrinterAddress(address, locale);
    pattern = `${new URL(parsed.baseUrl).origin}/*`;
  } catch {
    // Invalid addresses are reported by fetchPrinterSlots with a precise message.
    return;
  }

  try {
    if (await permissions.contains({ origins: [pattern] })) return;
    const granted = await permissions.request({ origins: [pattern] });
    if (!granted) throw new Error('denied');
  } catch {
    throw new PrinterSyncError('network', translator(locale)('extension.permissionDenied'));
  }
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

async function fetchWithTimeout(url: string, apiKey: string, timeoutMs: number, fetchImpl: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (apiKey && apiKey !== '88888888') headers['X-Api-Key'] = apiKey;
    return await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
    });
  } finally {
    clearTimeout(timer);
  }
}

function networkHint(locale: Locale): string | undefined {
  const t = translator(locale);
  if (typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === '::1')) {
    return t('printer.hintLocalhost');
  }
  return t('printer.hintNetwork');
}

/**
 * Reads the four toolhead slots from the U1's Moonraker API.
 * print_task_config is the same object OrcaSlicer's U1 agent uses.
 */
export async function fetchPrinterSlots(
  address: string,
  apiKey = '',
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6500,
  locale: Locale = 'de',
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
  let lastError: PrinterSyncError | null = null;
  for (const baseUrl of candidates) {
    try {
      // Klipper's object list names every physical extruder, including modified
      // printers with more than the stock four toolheads.
      let objectHeadCount = 0;
      const listResponse = await fetchWithTimeout(`${baseUrl}/printer/objects/list`, apiKey, timeoutMs, fetchImpl);
      if (listResponse.ok) {
        try {
          const listData = (await listResponse.json()) as { result?: { objects?: unknown } };
          objectHeadCount = countExtrudersFromObjects(listData?.result?.objects);
        } catch {
          // Older or unusual firmware: fall back to the length of the filament arrays below.
        }
      }

      const response = await fetchWithTimeout(`${baseUrl}${queryPath}`, apiKey, timeoutMs, fetchImpl);
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        lastError = new PrinterSyncError(
          'http',
          t('printer.httpError', { status: response.status, body: body ? ` ${body.slice(0, 140)}` : '' }),
        );
        continue;
      }
      let data: unknown;
      try {
        data = await response.json();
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
      if (err instanceof PrinterSyncError) throw err;
      const name = (err as { name?: string })?.name;
      if (name === 'AbortError') {
        lastError = new PrinterSyncError('timeout', t('printer.timeout'), networkHint(locale));
      } else {
        lastError = new PrinterSyncError('network', t('printer.unreachable'), networkHint(locale));
      }
    }
  }
  throw lastError ?? new PrinterSyncError('network', t('printer.unreachable'), networkHint(locale));
}

export function summarizePrinterSlots(slots: readonly PrinterSlot[], locale: Locale = 'de'): string {
  const populated = slots.filter((slot) => slot.present);
  if (!populated.length) return translator(locale)('printer.noOccupied');
  return populated.map((slot) => `T${slot.index + 1} ${slot.rawType}`).join(', ');
}
