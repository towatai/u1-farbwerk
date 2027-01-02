import { colorDistance, labOf } from './colors';
import type { PrinterSlot } from './printer';
import { UNASSIGNED, type SourceFilament, type TargetHead } from './threeMf';

const EMPTY_SLOT_COLOR = '#8D8982';

/**
 * Adopts the loaded colours and materials from the printer.
 *
 * Every source colour is kept active, but as many sources as possible get
 * their own occupied printhead. The best total matching is chosen by
 * perceptual colour distance, so four model colours and four loaded heads use
 * all four heads instead of merging two colours and leaving one head empty.
 * Extra sources join the head that fits them best overall.
 */
export function applyPrinterToMapping(
  filaments: readonly SourceFilament[],
  currentMapping: readonly number[],
  slots: readonly PrinterSlot[],
): { mapping: number[]; heads: TargetHead[] } {
  const heads: TargetHead[] = slots.map((slot) => ({
    color: slot.present && slot.color ? slot.color : EMPTY_SLOT_COLOR,
    material: slot.present ? slot.material : 'PLA',
  }));
  const mapping = new Array<number>(filaments.length).fill(UNASSIGNED);
  const occupied = slots.filter((slot) => slot.present).map((slot) => slot.index);
  const active = filaments.filter((filament) => (currentMapping[filament.index] ?? UNASSIGNED) >= 0);
  if (!occupied.length || !active.length) return { mapping, heads };

  // Precompute the full colour-distance matrix once instead of recomputing
  // Lab conversions inside every permutation leaf.
  const activeLabs = active.map((source) => labOf(source.color));
  const headLabs = new Map<number, readonly [number, number, number]>();
  for (const head of occupied) {
    const color = heads[head]?.color ?? EMPTY_SLOT_COLOR;
    headLabs.set(head, labOf(color));
  }
  const costMatrix: number[][] = active.map((_, row) =>
    occupied.map((head) => {
      const a = activeLabs[row];
      const b = headLabs.get(head)!;
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }),
  );
  const headBits = new Map<number, number>();
  const headSlots = new Map<number, number>();
  occupied.forEach((head, index) => {
    headBits.set(head, 1 << index);
    headSlots.set(head, index);
  });

  // Prefer using as many occupied heads as possible, then the smallest total
  // perceptual colour distance to the loaded colours. Small setups are
  // enumerated exactly; heavily modified printers use a greedy fallback.
  const searchSize = Math.pow(occupied.length, active.length);
  if (searchSize <= 200_000) {
    let bestAssignment: number[] = active.map(() => occupied[0]);
    let bestUsed = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    const candidate = new Array<number>(active.length).fill(occupied[0]);
    const evaluate = (position: number) => {
      if (position < active.length) {
        for (const head of occupied) {
          candidate[position] = head;
          evaluate(position + 1);
        }
        return;
      }
      let usedMask = 0;
      let cost = 0;
      for (let i = 0; i < active.length; i++) {
        const head = candidate[i];
        cost += costMatrix[i][headSlots.get(head)!] ?? 0;
        usedMask |= headBits.get(head)!;
      }
      // popcount for up to 32 heads
      let used = 0;
      let bits = usedMask;
      while (bits) {
        bits &= bits - 1;
        used++;
      }
      if (used > bestUsed || (used === bestUsed && cost < bestCost - 1e-9)) {
        bestUsed = used;
        bestCost = cost;
        bestAssignment = candidate.slice();
      }
    };
    evaluate(0);
    active.forEach((source, i) => {
      mapping[source.index] = bestAssignment[i];
    });
    return { mapping, heads };
  }

  const freeHeads = new Set(occupied);
  const ordered = [...active].sort(
    (a, b) =>
      b.usage.paintedTriangles + b.usage.objectRefs - (a.usage.paintedTriangles + a.usage.objectRefs) || a.index - b.index,
  );
  for (const source of ordered) {
    const pool = freeHeads.size ? [...freeHeads] : occupied;
    let best = pool[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const head of pool) {
      const distance = colorDistance(source.color, heads[head]?.color ?? EMPTY_SLOT_COLOR);
      if (distance < bestDistance - 1e-9) {
        bestDistance = distance;
        best = head;
      }
    }
    mapping[source.index] = best;
    freeHeads.delete(best);
  }
  return { mapping, heads };
}
