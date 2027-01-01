import { describe, expect, it } from 'vitest';
import {
  countExtrudersFromObjects,
  fetchPrinterSlots,
  normalizePrinterAddress,
  parsePrinterColor,
  PrinterSyncError,
  slotsFromTaskConfig,
} from './printer';

const taskConfig = {
  filament_exist: [true, true, true, false],
  filament_type: ['PLA', 'PETG', 'ABS', ''],
  filament_sub_type: ['Matte', 'HF', 'Basic', ''],
  filament_vendor: ['Snapmaker', 'Generic', 'Snapmaker', ''],
  filament_color_rgba: ['C12E1FFF', '#0056B8FF', 'F2C230FF', '00000000'],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('U1 printer sync', () => {
  it('parses RGBA strings from print_task_config', () => {
    expect(parsePrinterColor('C12E1FFF')).toBe('#C12E1F');
    expect(parsePrinterColor('#0056b8ff')).toBe('#0056B8');
    expect(parsePrinterColor('112233')).toBe('#112233');
    expect(parsePrinterColor('')).toBeNull();
    expect(parsePrinterColor('nope')).toBeNull();
  });

  it('turns four slots into colours, materials and a present flag', () => {
    const slots = slotsFromTaskConfig(taskConfig);
    expect(slots).toHaveLength(4);
    expect(slots[0]).toMatchObject({ present: true, color: '#C12E1F', material: 'PLA', rawType: 'PLA', subType: 'Matte' });
    expect(slots[1]).toMatchObject({ present: true, color: '#0056B8', material: 'PETG' });
    expect(slots[2]).toMatchObject({ present: true, color: '#F2C230', material: 'ABS' });
    expect(slots[3]).toMatchObject({ present: false, color: null });
  });

  it('normalizes common printer address forms', () => {
    expect(normalizePrinterAddress('192.168.1.50')).toEqual({
      baseUrl: 'http://192.168.1.50',
      explicitPort: false,
      explicitScheme: false,
    });
    expect(normalizePrinterAddress('u1.local:7125/').baseUrl).toBe('http://u1.local:7125');
    expect(normalizePrinterAddress('http://u1.lan/').explicitPort).toBe(false);
    expect(() => normalizePrinterAddress('')).toThrow(PrinterSyncError);
  });

  it('counts the extruder objects a modified printer exposes', () => {
    expect(countExtrudersFromObjects(['toolhead', 'extruder', 'extruder1', 'extruder2', 'extruder3'])).toBe(4);
    expect(
      countExtrudersFromObjects(['extruder', 'extruder1', 'extruder2', 'extruder3', 'extruder4', 'extruder5', 'bed_mesh']),
    ).toBe(6);
    expect(countExtrudersFromObjects(['extruder1', 'extruder2'])).toBe(3);
    expect(countExtrudersFromObjects([])).toBe(0);
  });

  it('reads print_task_config and toolhead count from Moonraker', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      if (String(input).endsWith('/printer/objects/list')) {
        return jsonResponse({ result: { objects: ['extruder', 'extruder1', 'extruder2', 'extruder3'] } });
      }
      return jsonResponse({ result: { status: { print_task_config: taskConfig } } });
    }) as typeof fetch;
    const snapshot = await fetchPrinterSlots('192.168.1.50', '', fakeFetch);
    expect(snapshot.baseUrl).toBe('http://192.168.1.50');
    expect(snapshot.headCount).toBe(4);
    expect(snapshot.slots).toHaveLength(4);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('http://192.168.1.50/printer/objects/list');
    expect(calls[1].url).toBe('http://192.168.1.50/printer/objects/query?print_task_config');
    expect(calls[0].headers['X-Api-Key']).toBeUndefined();
  });

  it('supports toolhead modifications with more than four extruders', async () => {
    const six = {
      filament_exist: [true, true, true, true, true, true],
      filament_type: ['PLA', 'PETG', 'ABS', 'TPU', 'PLA', 'PETG'],
      filament_sub_type: ['', '', '', '', '', ''],
      filament_vendor: ['', '', '', '', '', ''],
      filament_color_rgba: ['111111FF', '222222FF', '333333FF', '444444FF', '555555FF', '666666FF'],
    };
    const fakeFetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/printer/objects/list')) {
        return jsonResponse({ result: { objects: ['extruder', 'extruder1', 'extruder2', 'extruder3', 'extruder4', 'extruder5'] } });
      }
      return jsonResponse({ result: { status: { print_task_config: six } } });
    }) as typeof fetch;
    const snapshot = await fetchPrinterSlots('u1.local', '', fakeFetch);
    expect(snapshot.headCount).toBe(6);
    expect(snapshot.slots).toHaveLength(6);
    expect(snapshot.slots[5]).toMatchObject({ index: 5, present: true, color: '#666666', material: 'PETG' });
  });

  it('keeps the extruder count when filament arrays contain extra logical colours', async () => {
    const fakeFetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/printer/objects/list')) {
        return jsonResponse({ result: { objects: ['extruder', 'extruder1', 'extruder2', 'extruder3'] } });
      }
      return jsonResponse({
        result: {
          status: {
            print_task_config: {
              ...taskConfig,
              filament_exist: Array.from({ length: 12 }, (_, i) => i < 4),
              filament_type: Array.from({ length: 12 }, () => 'PLA'),
              filament_color_rgba: Array.from({ length: 12 }, (_, i) => `${String(i).padStart(6, '0')}FF`),
            },
          },
        },
      });
    }) as typeof fetch;
    const snapshot = await fetchPrinterSlots('u1.local', '', fakeFetch);
    expect(snapshot.headCount).toBe(4);
    expect(snapshot.slots).toHaveLength(4);
  });

  it('falls back to port 7125 when port 80 is unreachable', async () => {
    const calls: string[] = [];
    const fakeFetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      if (String(input).startsWith('http://192.168.1.50/')) throw new TypeError('Failed to fetch');
      if (String(input).endsWith('/printer/objects/list')) {
        return jsonResponse({ result: { objects: ['extruder', 'extruder1', 'extruder2', 'extruder3'] } });
      }
      return jsonResponse({ result: { status: { print_task_config: taskConfig } } });
    }) as typeof fetch;
    const snapshot = await fetchPrinterSlots('192.168.1.50', 'secret', fakeFetch);
    expect(calls).toEqual([
      'http://192.168.1.50/printer/objects/list',
      'http://192.168.1.50:7125/printer/objects/list',
      'http://192.168.1.50:7125/printer/objects/query?print_task_config',
    ]);
    expect(snapshot.baseUrl).toBe('http://192.168.1.50:7125');
  });

  it('reports an empty printer and non-Moonraker replies clearly', async () => {
    const emptyFetch = (async () =>
      jsonResponse({
        result: {
          status: {
            print_task_config: {
              filament_exist: [false, false, false, false],
              filament_type: ['', '', '', ''],
              filament_color_rgba: ['', '', '', ''],
            },
          },
        },
      })) as typeof fetch;
    await expect(fetchPrinterSlots('u1.local', '', emptyFetch)).rejects.toMatchObject({ code: 'empty' });

    const htmlFetch = (async () => new Response('<html>not moonraker</html>', { status: 200 })) as typeof fetch;
    await expect(fetchPrinterSlots('u1.local', '', htmlFetch)).rejects.toMatchObject({ code: 'response' });
  });
});
