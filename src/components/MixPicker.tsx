import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Star, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { hexToRgb, linearToSrgb, srgbToLinear, type TargetMaterial } from '../lib/colors';
import type { FavoriteMix } from '../lib/assignment';
import {
  MAX_MIX_COMPONENTS,
  buildMixedEntry,
  closestMixedWeights,
  colorCode,
  mixedRecipeKey,
  normalizeMixedComponents,
  snapMixedWeights,
  type MixedComponent,
} from '../lib/mixing';
import type { TargetHead } from '../lib/threeMf';

interface Props {
  sourceId: number;
  sourceColor: string;
  sourceMaterial: TargetMaterial;
  heads: TargetHead[];
  disabledHeads: number[];
  initialComponents?: MixedComponent[];
  favorites: FavoriteMix[];
  onSaveFavorite?: (components: MixedComponent[]) => void;
  onRemoveFavorite?: (key: string) => void;
  onApply: (components: MixedComponent[]) => void;
}

interface Draft {
  heads: number[];
  weights: number[];
}

interface PickerInfo {
  cssW: number;
  cssH: number;
  dpr: number;
  heads: number[];
  vertices: [number, number][];
  off: HTMLCanvasElement;
}

const LOG_FLOOR = Math.log(1e-4);
const LOG_LUT_SIZE = 4096;
const LOG_LUT = new Uint8Array(LOG_LUT_SIZE);
for (let i = 0; i < LOG_LUT_SIZE; i++) {
  const logValue = LOG_FLOOR + (i / (LOG_LUT_SIZE - 1)) * -LOG_FLOOR;
  LOG_LUT[i] = Math.max(0, Math.min(255, Math.round(linearToSrgb(Math.exp(logValue)) * 255)));
}
const LOG_SPAN = -LOG_FLOOR;

function logToByte(logValue: number): number {
  const index = Math.round(((logValue - LOG_FLOOR) / LOG_SPAN) * (LOG_LUT_SIZE - 1));
  return LOG_LUT[index < 0 ? 0 : index >= LOG_LUT_SIZE ? LOG_LUT_SIZE - 1 : index];
}

const MAX_PRESETS = 16;

function combinations(list: number[], size: number, limit: number): number[][] {
  const result: number[][] = [];
  const walk = (start: number, current: number[]) => {
    if (result.length >= limit) return;
    if (current.length === size) {
      result.push([...current]);
      return;
    }
    for (let i = start; i < list.length && result.length < limit; i++) {
      current.push(list[i]);
      walk(i + 1, current);
      current.pop();
    }
  };
  walk(0, []);
  return result;
}

function presetCombos(heads: readonly TargetHead[], disabledHeads: readonly number[]): number[][] {
  const candidates = heads.map((_, index) => index).filter((index) => !disabledHeads.includes(index));
  const groups = new Map<TargetMaterial, number[]>();
  for (const index of candidates) {
    const material = heads[index].material;
    const group = groups.get(material) ?? [];
    group.push(index);
    groups.set(material, group);
  }
  const combos: number[][] = [];
  for (const group of groups.values()) {
    if (combos.length >= MAX_PRESETS) break;
    if (group.length >= 3) {
      const pool = group.length > 5 ? group.slice(0, 5) : group;
      const pairBudget = Math.min(6, MAX_PRESETS - combos.length);
      combos.push(...combinations(pool, 2, pairBudget));
      if (combos.length < MAX_PRESETS) {
        combos.push(...combinations(pool, MAX_MIX_COMPONENTS, MAX_PRESETS - combos.length));
      }
    } else if (group.length === 2) {
      combos.push([...group]);
    }
  }
  return combos.slice(0, MAX_PRESETS);
}

function initialDraft(
  sourceColor: string,
  sourceMaterial: TargetMaterial,
  heads: readonly TargetHead[],
  disabledHeads: readonly number[],
  initialComponents: readonly MixedComponent[] | undefined,
): Draft {
  const initial = initialComponents ? normalizeMixedComponents(initialComponents) : [];
  if (initial.length >= 2 && initial.every((component) => component.head < heads.length && !disabledHeads.includes(component.head))) {
    const sorted = [...initial].sort((a, b) => a.head - b.head);
    return {
      heads: sorted.map((component) => component.head),
      weights: sorted.map((component) => component.ratio),
    };
  }
  const candidates = heads.map((_, index) => index).filter((index) => !disabledHeads.includes(index));
  let group = candidates.filter((index) => heads[index].material === sourceMaterial);
  if (group.length < 2) {
    const groups = new Map<TargetMaterial, number[]>();
    for (const index of candidates) {
      const material = heads[index].material;
      const list = groups.get(material) ?? [];
      list.push(index);
      groups.set(material, list);
    }
    let best: number[] = [];
    for (const list of groups.values()) {
      if (list.length >= 2 && list.length > best.length) best = list;
    }
    group = best.length >= 2 ? best : candidates;
  }
  const chosen = group.slice(0, Math.min(MAX_MIX_COMPONENTS, group.length));
  if (!chosen.length) return { heads: [], weights: [] };
  return { heads: chosen, weights: closestMixedWeights(sourceColor, heads, chosen) };
}

function pickerVertices(heads: readonly number[], width: number, height: number): [number, number][] {
  if (heads.length === 3) {
    return [
      [width / 2, 42],
      [46, height - 46],
      [width - 46, height - 46],
    ];
  }
  if (heads.length === 2) {
    return [
      [34, height / 2],
      [width - 34, height / 2],
    ];
  }
  return [[width / 2, height / 2]];
}

export function MixPicker({
  sourceId,
  sourceColor,
  sourceMaterial,
  heads,
  disabledHeads,
  initialComponents,
  favorites,
  onSaveFavorite,
  onRemoveFavorite,
  onApply,
}: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<Draft>(() =>
    initialDraft(sourceColor, sourceMaterial, heads, disabledHeads, initialComponents),
  );
  const [sizeTick, setSizeTick] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const infoRef = useRef<PickerInfo | null>(null);
  const gamutCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const draggingRef = useRef(false);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);
  const frameRef = useRef(0);

  const presets = useMemo(() => presetCombos(heads, disabledHeads), [heads, disabledHeads]);
  const selectedHeads = draft.heads;
  const weights = draft.weights;
  const selectedMaterial = selectedHeads.length ? heads[selectedHeads[0]]?.material : undefined;
  const rawComponents = selectedHeads.map((head, index) => ({ head, ratio: weights[index] ?? 0 }));
  const totalWeight = rawComponents.reduce((sum, component) => sum + component.ratio, 0) || 1;
  // Treat a component below 0.5 % as absent so a pure corner stays a pure printhead colour.
  const components = rawComponents.filter((component) => component.ratio / totalWeight >= 0.005);
  const entry = buildMixedEntry(heads, components.length ? components : rawComponents);
  const isPureColor = entry.components.length === 1;
  const canApply = isPureColor || (entry.components.length >= 2 && entry.available);
  const canvasHeight = selectedHeads.length === 3 ? 280 : selectedHeads.length === 2 ? 72 : 92;
  const headsKey = heads.map((head) => `${head.color}:${head.material}`).join('|');
  const selectedHeadsKey = selectedHeads.join(',');
  const weightsKey = weights.map((weight) => weight.toFixed(4)).join(',');

  const favoriteEntries = useMemo(
    () =>
      favorites.map((favorite) => {
        const favoriteComponents = normalizeMixedComponents(favorite.components);
        const favoriteEntry = buildMixedEntry(heads, favoriteComponents);
        const usable =
          favoriteEntry.available &&
          favoriteComponents.every((component) => !disabledHeads.includes(component.head));
        return { favorite, components: favoriteComponents, entry: favoriteEntry, usable };
      }),
    [favorites, heads, disabledHeads],
  );
  const currentKey = mixedRecipeKey(entry.components);
  const savedFavorite = entry.components.length >= 2 && favorites.some((favorite) => favorite.key === currentKey);

  useEffect(() => {
    let timer = 0;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSizeTick((tick) => tick + 1), 150);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const cssW = Math.max(220, Math.round(wrap.clientWidth || 360));
    const cssH = canvasHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);

    const cacheKey = `${selectedHeadsKey}|${selectedHeads.map((head) => heads[head]?.color ?? '').join(',')}|${cssW}x${cssH}`;
    const cache = gamutCacheRef.current;
    let off = cache.get(cacheKey);
    if (!off) {
      off = document.createElement('canvas');
      off.width = cssW;
      off.height = cssH;
      const octx = off.getContext('2d');
      if (!octx) return;
      const image = octx.createImageData(cssW, cssH);
      const data = image.data;
      const logLin = selectedHeads.map((head) =>
        hexToRgb(heads[head]?.color ?? '#000000').map((c) => Math.log(Math.max(1e-4, srgbToLinear(c)))),
      );

      if (selectedHeads.length === 1) {
        const [r, g, b] = hexToRgb(heads[selectedHeads[0]]?.color ?? '#8D8982');
        const bytes = [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
        for (let i = 0; i < data.length; i += 4) {
          data[i] = bytes[0];
          data[i + 1] = bytes[1];
          data[i + 2] = bytes[2];
          data[i + 3] = 255;
        }
      } else if (selectedHeads.length === 2) {
        const columns = new Uint8Array(cssW * 3);
        for (let x = 0; x < cssW; x++) {
          const tCol = x / Math.max(1, cssW - 1);
          const w0 = 1 - tCol;
          columns[x * 3] = logToByte(w0 * logLin[0][0] + tCol * logLin[1][0]);
          columns[x * 3 + 1] = logToByte(w0 * logLin[0][1] + tCol * logLin[1][1]);
          columns[x * 3 + 2] = logToByte(w0 * logLin[0][2] + tCol * logLin[1][2]);
        }
        for (let y = 0; y < cssH; y++) {
          let index = y * cssW * 4;
          for (let x = 0; x < cssW; x++) {
            data[index] = columns[x * 3];
            data[index + 1] = columns[x * 3 + 1];
            data[index + 2] = columns[x * 3 + 2];
            data[index + 3] = 255;
            index += 4;
          }
        }
      } else if (selectedHeads.length >= 3) {
        const [v0, v1, v2] = pickerVertices(selectedHeads, cssW, cssH);
        const denom = (v1[1] - v2[1]) * (v0[0] - v2[0]) + (v2[0] - v1[0]) * (v0[1] - v2[1]);
        const a0 = logLin[0][0], a1 = logLin[0][1], a2 = logLin[0][2];
        const b0 = logLin[1][0] - a0, b1 = logLin[1][1] - a1, b2 = logLin[1][2] - a2;
        const c0 = logLin[2][0] - a0, c1 = logLin[2][1] - a1, c2 = logLin[2][2] - a2;
        const invDenom = 1 / denom;
        for (let y = 0; y < cssH; y++) {
          const py = y + 0.5;
          for (let x = 0; x < cssW; x++) {
            const px = x + 0.5;
            const w0 = ((v1[1] - v2[1]) * (px - v2[0]) + (v2[0] - v1[0]) * (py - v2[1])) * invDenom;
            const w1 = ((v2[1] - v0[1]) * (px - v2[0]) + (v0[0] - v2[0]) * (py - v2[1])) * invDenom;
            const w2 = 1 - w0 - w1;
            if (w0 < -0.002 || w1 < -0.002 || w2 < -0.002) continue;
            const index = (y * cssW + x) * 4;
            data[index] = logToByte(a0 + w1 * b0 + w2 * c0);
            data[index + 1] = logToByte(a1 + w1 * b1 + w2 * c1);
            data[index + 2] = logToByte(a2 + w1 * b2 + w2 * c2);
            data[index + 3] = 255;
          }
        }
      }
      octx.putImageData(image, 0, 0);
      if (cache.size >= 8) {
        const first = cache.keys().next().value;
        if (first !== undefined) cache.delete(first);
      }
      cache.set(cacheKey, off);
    }
    infoRef.current = {
      cssW,
      cssH,
      dpr,
      heads: [...selectedHeads],
      vertices: pickerVertices(selectedHeads, cssW, cssH),
      off,
    };
  }, [selectedHeadsKey, heads, canvasHeight, sizeTick]);

  const paintOverlay = useCallback(() => {
    const info = infoRef.current;
    const canvas = canvasRef.current;
    if (!info || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(info.dpr, 0, 0, info.dpr, 0, 0);
    ctx.clearRect(0, 0, info.cssW, info.cssH);
    ctx.drawImage(info.off, 0, 0, info.cssW, info.cssH);

    const { heads: pickerHeads, vertices } = info;
    const currentWeights = weights.length === pickerHeads.length
      ? weights
      : pickerHeads.map(() => 1 / Math.max(1, pickerHeads.length));
    const total = currentWeights.reduce((sum, weight) => sum + weight, 0) || 1;
    const centroid: [number, number] = [
      vertices.reduce((sum, v) => sum + v[0], 0) / Math.max(1, vertices.length),
      vertices.reduce((sum, v) => sum + v[1], 0) / Math.max(1, vertices.length),
    ];
    ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    vertices.forEach((v, index) => {
      // Place corner labels outside the gamut so they do not cover any colours.
      const dx = v[0] - centroid[0];
      const dy = v[1] - centroid[1];
      const len = Math.hypot(dx, dy) || 1;
      const offset = pickerHeads.length === 2 ? 18 : 24;
      const lx = v[0] + (dx / len) * offset;
      const ly = v[1] + (dy / len) * offset;
      const text = `T${pickerHeads[index] + 1}`;
      const width = ctx.measureText(text).width + 14;
      ctx.fillStyle = 'rgba(255,253,248,0.9)';
      ctx.beginPath();
      ctx.roundRect(lx - width / 2, ly - 11, width, 22, 7);
      ctx.fill();
      ctx.fillStyle = '#26221d';
      ctx.fillText(text, lx - width / 2 + 7, ly + 0.5);
    });

    let mx = 0;
    let my = 0;
    vertices.forEach((v, index) => {
      mx += v[0] * ((currentWeights[index] ?? 0) / total);
      my += v[1] * ((currentWeights[index] ?? 0) / total);
    });
    ctx.beginPath();
    ctx.arc(mx, my, 8, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#26221d';
    ctx.stroke();
  }, [weights]);

  useEffect(() => {
    paintOverlay();
  }, [paintOverlay, selectedHeadsKey, weightsKey, headsKey, sizeTick]);

  const chooseHeads = (nextHeads: number[]) => {
    const sorted = [...nextHeads].sort((a, b) => a - b);
    setDraft({ heads: sorted, weights: closestMixedWeights(sourceColor, heads, sorted) });
  };

  const toggleHead = (head: number) => {
    const active = selectedHeads.includes(head);
    if (active) {
      if (selectedHeads.length <= 1) return;
      chooseHeads(selectedHeads.filter((h) => h !== head));
    } else {
      if (selectedHeads.length >= MAX_MIX_COMPONENTS) return;
      if (disabledHeads.includes(head)) return;
      if (selectedMaterial && heads[head].material !== selectedMaterial) return;
      chooseHeads([...selectedHeads, head]);
    }
  };

  const setPercent = (index: number, rawValue: number) => {
    const count = selectedHeads.length;
    if (count <= 1) return;
    const clamped = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawValue) ? rawValue : 0)));
    const currentTotal = weights.reduce((sum, weight) => sum + (Number.isFinite(weight) && weight > 0 ? weight : 0), 0) || 1;
    const pct = weights.map((weight) => ((Number.isFinite(weight) && weight > 0 ? weight : 0) / currentTotal) * 100);
    const next = [...pct];
    next[index] = clamped;
    const remaining = 100 - clamped;
    const others = Array.from({ length: count }, (_, i) => i).filter((i) => i !== index);
    if (others.length === 1) {
      next[others[0]] = remaining;
    } else if (others.length >= 2) {
      const otherSum = others.reduce((sum, i) => sum + pct[i], 0);
      let firstShare: number;
      if (otherSum > 0) {
        firstShare = (pct[others[0]] / otherSum) * remaining;
      } else {
        firstShare = remaining / 2;
      }
      firstShare = Math.max(0, Math.min(remaining, firstShare));
      next[others[0]] = firstShare;
      next[others[others.length - 1]] = remaining - firstShare;
    }
    const total = next.reduce((sum, value) => sum + value, 0) || 1;
    const snapped = snapMixedWeights(next.map((value) => value / total));
    setDraft({ heads: selectedHeads, weights: snapped });
  };

  const applyWeightsAt = (clientX: number, clientY: number) => {
    const info = infoRef.current;
    const canvas = canvasRef.current;
    if (!info || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = (clientX - rect.left) * (info.cssW / rect.width);
    const y = (clientY - rect.top) * (info.cssH / rect.height);
    const list = info.heads;
    let next: number[];
    if (list.length <= 1) next = [1];
    else if (list.length === 2) {
      const [v0, v1] = info.vertices;
      const tValue = Math.max(0, Math.min(1, (x - v0[0]) / (v1[0] - v0[0] || 1)));
      next = [1 - tValue, tValue];
    } else {
      const [v0, v1, v2] = info.vertices;
      const denom = (v1[1] - v2[1]) * (v0[0] - v2[0]) + (v2[0] - v1[0]) * (v0[1] - v2[1]) || 1;
      let w0 = ((v1[1] - v2[1]) * (x - v2[0]) + (v2[0] - v1[0]) * (y - v2[1])) / denom;
      let w1 = ((v2[1] - v0[1]) * (x - v2[0]) + (v0[0] - v2[0]) * (y - v2[1])) / denom;
      let w2 = 1 - w0 - w1;
      w0 = Math.max(0, w0);
      w1 = Math.max(0, w1);
      w2 = Math.max(0, w2);
      const sum = w0 + w1 + w2;
      next = sum <= 0 ? [1 / 3, 1 / 3, 1 / 3] : [w0 / sum, w1 / sum, w2 / sum];
    }
    const snapped = list.length > 1 ? snapMixedWeights(next) : next;
    setDraft((current) => ({ heads: current.heads, weights: snapped }));
  };

  const schedulePointer = (clientX: number, clientY: number) => {
    pendingPointerRef.current = { x: clientX, y: clientY };
    if (frameRef.current) return;
    const run = () => {
      frameRef.current = 0;
      const pending = pendingPointerRef.current;
      if (!pending) return;
      pendingPointerRef.current = null;
      applyWeightsAt(pending.x, pending.y);
    };
    if (typeof requestAnimationFrame === 'function') frameRef.current = requestAnimationFrame(run);
    else run();
  };

  useEffect(() => {
    return () => {
      if (frameRef.current && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameRef.current);
    };
  }, []);

  const applyMix = () => {
    if (!canApply) return;
    onApply(entry.components);
  };

  const saveFavorite = () => {
    if (!onSaveFavorite || entry.components.length < 2 || savedFavorite) return;
    onSaveFavorite(entry.components);
  };

  const normalizedPercents = rawComponents.map((component) => Math.round((component.ratio / totalWeight) * 100));
  const pairPresets = presets.filter((combo) => combo.length === 2);
  const triplePresets = presets.filter((combo) => combo.length === 3);

  const renderPresetButton = (combo: number[]) => {
    const active =
      combo.length === selectedHeads.length && combo.every((head) => selectedHeads.includes(head));
    const codes = combo.map((head) => colorCode(heads[head].color)).join('');
    const title = combo.map((head) => `T${head + 1} ${heads[head].color}`).join(' + ');
    return (
      <button
        key={combo.join('-')}
        type="button"
        className={`mix-preset${active ? ' is-active' : ''}`}
        title={title}
        onClick={() => chooseHeads(combo)}
      >
        {codes} · T{combo.map((head) => head + 1).join('+T')}
      </button>
    );
  };

  return (
    <div className="mix-picker">
      <div className="mix-picker-head">
        <p className="mix-picker-title">{t('mix.chooseFor', { id: sourceId })}</p>
        <p className="mix-picker-hint">{t('mix.hint')}</p>
      </div>
      <div className="mix-picker-body">
        <div className="mix-picker-primary">

      {presets.length ? (
        <>
          <p className="mix-picker-label">{t('mix.quickLabel')}</p>
          <div className="mix-quick">
            {pairPresets.length ? (
              <div className="mix-preset-group">
                <p className="mix-preset-group-label">{t('mix.quickPairs')}</p>
                <div
                  className="mix-presets"
                  role="group"
                  aria-label={`${t('mix.quickLabel')} – ${t('mix.quickPairs')}`}
                >
                  {pairPresets.map(renderPresetButton)}
                </div>
              </div>
            ) : null}
            {triplePresets.length ? (
              <div className="mix-preset-group">
                <p className="mix-preset-group-label">{t('mix.quickTriples')}</p>
                <div
                  className="mix-presets"
                  role="group"
                  aria-label={`${t('mix.quickLabel')} – ${t('mix.quickTriples')}`}
                >
                  {triplePresets.map(renderPresetButton)}
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      <p className="mix-picker-label">{t('mix.componentsLabel')}</p>
      <div className="mix-chips" role="group" aria-label={t('mix.componentsLabel')}>
        {heads.map((head, index) => {
          const active = selectedHeads.includes(index);
          const unavailable = disabledHeads.includes(index);
          const wrongMaterial = Boolean(selectedMaterial && head.material !== selectedMaterial && !active);
          const maxReached = selectedHeads.length >= MAX_MIX_COMPONENTS && !active;
          const disabled = unavailable || wrongMaterial || maxReached;
          const title = unavailable
            ? t('source.targetDisabledTitle', { head: index + 1 })
            : wrongMaterial
              ? t('mix.materialMismatchTitle')
              : maxReached
                ? t('mix.maxThree')
                : undefined;
          return (
            <button
              key={index}
              type="button"
              className={`mix-chip${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => toggleHead(index)}
              disabled={disabled}
              title={title}
            >
              <span className="mix-chip-dot" style={{ backgroundColor: head.color }} aria-hidden="true" />
              <span>T{index + 1}</span>
            </button>
          );
        })}
      </div>

      <p className="mix-picker-label">{t('mix.pickerLabel')}</p>
      <div className="mix-canvas-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="mix-canvas"
          style={{ height: `${canvasHeight}px` }}
          aria-label={t('mix.pickerAria', { id: sourceId })}
          onPointerDown={(event) => {
            draggingRef.current = true;
            if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
            applyWeightsAt(event.clientX, event.clientY);
          }}
          onPointerMove={(event) => {
            if (!draggingRef.current) return;
            schedulePointer(event.clientX, event.clientY);
          }}
          onPointerUp={(event) => {
            draggingRef.current = false;
            if (pendingPointerRef.current) {
              const pending = pendingPointerRef.current;
              pendingPointerRef.current = null;
              applyWeightsAt(pending.x, pending.y);
            }
            if (event.currentTarget.releasePointerCapture) {
              try {
                event.currentTarget.releasePointerCapture(event.pointerId);
              } catch {
                // ignore
              }
            }
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
            pendingPointerRef.current = null;
          }}
        />
      </div>

      <div className="mix-picker-preview">
        <span className="mix-picker-swatch" style={{ backgroundColor: entry.color }} aria-hidden="true" />
        <div className="mix-picker-meta">
          <strong>
            {entry.components.length
              ? entry.components
                  .map((component) =>
                    isPureColor
                      ? `T${component.head + 1} 100 %`
                      : `T${component.head + 1} ${Math.max(1, Math.round(component.ratio * 100))} %`,
                  )
                  .join(' + ')
              : t('mix.minTwo')}
          </strong>
          <span>{entry.color}</span>
        </div>
      </div>
        </div>

        <div className="mix-picker-secondary">
      {selectedHeads.length >= 2 ? (
        <div className="mix-fine-tune" aria-label={t('mix.fineTuneLabel')}>
          {selectedHeads.map((head, index) => (
            <div className="mix-fine-row" key={head}>
              <span className="mix-fine-head">
                <span className="mix-chip-dot" style={{ backgroundColor: heads[head].color }} aria-hidden="true" />
                T{head + 1}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={normalizedPercents[index] ?? 0}
                aria-label={t('mix.percentAria', { head: head + 1 })}
                onChange={(event) => setPercent(index, Number(event.target.value))}
              />
              <span className="mix-fine-number">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={normalizedPercents[index] ?? 0}
                  aria-label={t('mix.percentAria', { head: head + 1 })}
                  onChange={(event) => setPercent(index, Number(event.target.value))}
                />
                <span>%</span>
              </span>
            </div>
          ))}
          <p className="mix-picker-note">{t('mix.gridNote')}</p>
        </div>
      ) : null}

      <div className="mix-picker-actions">
        <button type="button" className="button button-primary" onClick={applyMix} disabled={!canApply}>
          {t('mix.apply')}
        </button>
        {onSaveFavorite ? (
          <button
            type="button"
            className="button button-quiet"
            onClick={saveFavorite}
            disabled={entry.components.length < 2 || savedFavorite}
            title={savedFavorite ? t('mix.favoriteSaved') : t('mix.saveFavorite')}
          >
            <Star size={14} aria-hidden="true" />
            <span>{savedFavorite ? t('mix.favoriteSaved') : t('mix.saveFavorite')}</span>
          </button>
        ) : null}
      </div>

      {favoriteEntries.length ? (
        <div className="mix-favorites">
          <p className="mix-picker-label">{t('mix.favoritesLabel')}</p>
          <div className="mix-favorite-list">
            {favoriteEntries.map(({ favorite, components: favoriteComponents, entry: favoriteEntry, usable }) => (
              <span
                key={favorite.key}
                className={`mix-favorite${usable ? '' : ' is-unavailable'}`}
                title={usable ? favoriteEntry.color : t('mix.unavailable')}
              >
                <button
                  type="button"
                  className="mix-favorite-apply"
                  disabled={!usable}
                  onClick={() => {
                    if (!usable) return;
                    setDraft({
                      heads: favoriteComponents.map((component) => component.head),
                      weights: favoriteComponents.map((component) => component.ratio),
                    });
                  }}
                >
                  <span
                    className="mix-chip-dot"
                    style={{ backgroundColor: favoriteEntry.color }}
                    aria-hidden="true"
                  />
                  <span>
                    {favoriteComponents
                      .map((component) => `T${component.head + 1} ${Math.round(component.ratio * 100)}%`)
                      .join(' + ')}
                  </span>
                </button>
                {onRemoveFavorite ? (
                  <button
                    type="button"
                    className="mix-favorite-remove"
                    onClick={() => onRemoveFavorite(favorite.key)}
                    aria-label={t('mix.removeFavorite')}
                    title={t('mix.removeFavorite')}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <p className="mix-picker-note">{t('mix.notes')}</p>
        </div>
      </div>
    </div>
  );
}
