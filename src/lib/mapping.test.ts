import { describe, expect, it } from 'vitest';
import { applyPrinterToMapping } from './mapping';
import type { PrinterSlot } from './printer';
import type { SourceFilament } from './threeMf';

function filament(index: number, color: string, used = true): SourceFilament {
  return {
    index,
    id: index + 1,
    color,
    type: 'PLA',
    material: 'PLA',
    name: `Source ${index + 1}`,
    vendor: '',
    used,
    usage: { paintedTriangles: used ? 100 + index : 0, paintedLeaves: 0, objectRefs: used ? 1 : 0 },
  };
}

function slot(index: number, color: string | null, material: PrinterSlot['material'], present = true): PrinterSlot {
  return { index, present, color, material, rawType: material, subType: '', vendor: '' };
}

describe('mapping to loaded U1 heads', () => {
  it('uses all four heads when four model colours meet four loaded heads', () => {
    const filaments = [
      filament(0, '#FF6A13'),
      filament(1, '#F7C5B1'),
      filament(2, '#F1F2EA'),
      filament(3, '#13291E'),
    ];
    const slots = [
      slot(0, '#E2DEDB', 'PLA'),
      slot(1, '#080A0D', 'PLA'),
      slot(2, '#F4C032', 'PLA'),
      slot(3, '#E72F1D', 'PLA'),
    ];
    const { mapping, heads } = applyPrinterToMapping(filaments, [0, 1, 2, 3], slots);
    expect(mapping.slice().sort()).toEqual([0, 1, 2, 3]);
    expect(new Set(mapping).size).toBe(4);
    // Orange and dark green are closest to the red and black heads.
    expect(mapping[0]).toBe(3);
    expect(mapping[3]).toBe(1);
    expect(heads.map((head) => head.color)).toEqual(['#E2DEDB', '#080A0D', '#F4C032', '#E72F1D']);
  });

  it('only targets occupied heads and keeps unused palette slots inactive', () => {
    const filaments = [
      filament(0, '#101010'),
      filament(1, '#F0F0F0'),
      filament(2, '#C02020'),
      filament(3, '#2040C0'),
      filament(4, '#E0C020', false),
    ];
    const current = [0, 1, 2, 3, -1];
    const slots = [
      slot(0, '#151515', 'PLA'),
      slot(1, '#F5F5F5', 'PETG'),
      slot(2, '#C82828', 'ABS'),
      slot(3, '#888888', 'PLA', false),
    ];
    const { mapping, heads } = applyPrinterToMapping(filaments, current, slots);
    expect(mapping[4]).toBe(-1);
    expect(mapping.slice(0, 4).every((head) => head >= 0 && head <= 2)).toBe(true);
    expect(new Set(mapping.slice(0, 4)).size).toBe(3);
    expect(heads[2].material).toBe('ABS');
    expect(heads[3].color).toBe('#8D8982');
  });

  it('handles a modified printer with six toolheads', () => {
    const filaments = [filament(0, '#E02020'), filament(1, '#20A040'), filament(2, '#2050E0'), filament(3, '#E0D020')];
    const slots = [
      slot(0, '#111111', 'PLA'),
      slot(1, '#EFEFEF', 'PLA'),
      slot(2, '#E62222', 'PETG'),
      slot(3, '#22A844', 'PLA'),
      slot(4, '#2255E6', 'ABS'),
      slot(5, '#E6D622', 'TPU'),
    ];
    const { mapping, heads } = applyPrinterToMapping(filaments, [0, 1, 2, 3], slots);
    expect(heads).toHaveLength(6);
    expect(mapping).toEqual([2, 3, 4, 5]);
    expect(heads[4]).toMatchObject({ color: '#2255E6', material: 'ABS' });
  });

  it('sends extra colours to the nearest occupied head', () => {
    const filaments = [filament(0, '#F5F5F5'), filament(1, '#101010'), filament(2, '#F08080'), filament(3, '#F06060')];
    const slots = [slot(0, '#FFFFFF', 'PLA'), slot(1, '#000000', 'PLA'), slot(2, null, 'PLA', false), slot(3, null, 'PLA', false)];
    const { mapping } = applyPrinterToMapping(filaments, [0, 1, 2, 3], slots);
    expect(mapping).toEqual([0, 1, 0, 0]);
  });
});
