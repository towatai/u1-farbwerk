import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { hexToRgb, type TargetMaterial } from '../lib/colors';
import {
  buildMixedEntry,
  closestMixedWeights,
  colorCode,
  normalizeMixedComponents,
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

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function combinations(list: number[], size: number): number[][] {
  const result: number[][] = [];
  const walk = (start: number, current: number[]) => {
    if (current.length === size) {
      result.push([...current]);
      return;
    }
    for (let i = start; i < list.length; i++) {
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
    if (group.length >= 3) combos.push(...combinations(group, 3));
    else if (group.length === 2) combos.push([...group]);
  }
  return combos;
}

function initialDraft(
  sourceColor: string,
  sourceMaterial: TargetMaterial,
  heads: readonly TargetHead[],
  disabledHeads: readonly number[],
  initialComponents: readonly MixedComponent[] | undefined,
): Draft {
  const initial = initialComponents ? normalizeMixedComponents(initialComponents) : [];
  if (initial.length >= 2) {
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
  const chosen = group.slice(0, Math.min(3, group.length));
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
  const draggingRef = useRef(false);

  const presets = useMemo(() => presetCombos(heads, disabledHeads), [heads, disabledHeads]);
  const selectedHeads = draft.heads;
  const weights = draft.weights;
  const selectedMaterial = selectedHeads.length ? heads[selectedHeads[0]]?.material : undefined;
  const rawComponents = selectedHeads.map((head, index) => ({ head, ratio: weights[index] ?? 0 }));
  const totalWeight = rawComponents.reduce((sum, component) => sum + component.ratio, 0) || 1;
  // Treat a component below 0.5 % as absent so dragging to a triangle corner or
  // gradient end yields a clean 100 % pure printhead colour.
  const components = rawComponents.filter((component) => component.ratio / totalWeight >= 0.005);
  const entry = buildMixedEntry(heads, components.length ? components : rawComponents);
  const isPureColor = entry.components.length === 1;
  const canApply = isPureColor || (entry.components.length >= 2 && entry.available);
  const canvasHeight = selectedHeads.length === 3 ? 280 : selectedHeads.length === 2 ? 72 : 92;

  useEffect(() => {
    const onResize = () => setSizeTick((tick) => tick + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const buildGamut = () => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const cssW = Math.max(220, Math.round(wrap.clientWidth || 360));
    const cssH = canvasHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);

    const off = document.createElement('canvas');
    off.width = cssW;
    off.height = cssH;
    const octx = off.getContext('2d');
    if (!octx) return;
    const image = octx.createImageData(cssW, cssH);
    const data = image.data;
    const floor = 1e-4;
    const logLin = selectedHeads.map((head) =>
      hexToRgb(heads[head]?.color ?? '#000000').map((c) => Math.log(Math.max(floor, srgbToLinear(c)))),
    );
    const toByte = (value: number) =>
      Math.max(0, Math.min(255, Math.round(linearToSrgb(Math.exp(value)) * 255)));
    const writeColor = (index: number, r: number, g: number, b: number) => {
      data[index] = toByte(r);
      data[index + 1] = toByte(g);
      data[index + 2] = toByte(b);
      data[index + 3] = 255;
    };

    if (selectedHeads.length === 1) {
      const color = hexToRgb(heads[selectedHeads[0]]?.color ?? '#8D8982');
      for (let i = 0; i < data.length; i += 4) {
        data[i] = Math.round(color[0] * 255);
        data[i + 1] = Math.round(color[1] * 255);
        data[i + 2] = Math.round(color[2] * 255);
        data[i + 3] = 255;
      }
    } else if (selectedHeads.length === 2) {
      for (let x = 0; x < cssW; x++) {
        const t = x / Math.max(1, cssW - 1);
        const w0 = 1 - t;
        const w1 = t;
        const r = w0 * logLin[0][0] + w1 * logLin[1][0];
        const g = w0 * logLin[0][1] + w1 * logLin[1][1];
        const b = w0 * logLin[0][2] + w1 * logLin[1][2];
        for (let y = 0; y < cssH; y++) writeColor((y * cssW + x) * 4, r, g, b);
      }
    } else if (selectedHeads.length >= 3) {
      const [v0, v1, v2] = pickerVertices(selectedHeads, cssW, cssH);
      const denom = (v1[1] - v2[1]) * (v0[0] - v2[0]) + (v2[0] - v1[0]) * (v0[1] - v2[1]);
      for (let y = 0; y < cssH; y++) {
        for (let x = 0; x < cssW; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const w0 = ((v1[1] - v2[1]) * (px - v2[0]) + (v2[0] - v1[0]) * (py - v2[1])) / denom;
          const w1 = ((v2[1] - v0[1]) * (px - v2[0]) + (v0[0] - v2[0]) * (py - v2[1])) / denom;
          const w2 = 1 - w0 - w1;
          if (w0 < -0.002 || w1 < -0.002 || w2 < -0.002) continue;
          const r = w0 * logLin[0][0] + w1 * logLin[1][0] + w2 * logLin[2][0];
          const g = w0 * logLin[0][1] + w1 * logLin[1][1] + w2 * logLin[2][1];
          const b = w0 * logLin[0][2] + w1 * logLin[1][2] + w2 * logLin[2][2];
          writeColor((y * cssW + x) * 4, r, g, b);
        }
      }
    }
    octx.putImageData(image, 0, 0);
    infoRef.current = {
      cssW,
      cssH,
      dpr,
      heads: [...selectedHeads],
      vertices: pickerVertices(selectedHeads, cssW, cssH),
      off,
    };
  };

  const paintOverlay = () => {
    const info = infoRef.current;
    const canvas = canvasRef.current;
    if (!info || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(info.dpr, 0, 0, info.dpr, 0, 0);
    ctx.clearRect(0, 0, info.cssW, info.cssH);
    ctx.drawImage(info.off, 0, 0, info.cssW, info.cssH);

    const { heads: pickerHeads, vertices, cssW, cssH } = info;
    const safeWeights =
      weights.length === pickerHeads.length
        ? weights
        : pickerHeads.map(() => 1 / Math.max(1, pickerHeads.length));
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
      mx += v[0] * (safeWeights[index] ?? 0);
      my += v[1] * (safeWeights[index] ?? 0);
    });
    ctx.beginPath();
    ctx.arc(mx, my, 8, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#26221d';
    ctx.stroke();
    void cssW;
    void cssH;
  };

  useEffect(() => {
    buildGamut();
    paintOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedHeads.join(','), heads, sizeTick]);

  useEffect(() => {
    paintOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weights.join(','), selectedHeads.join(','), heads, sizeTick]);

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
      if (selectedHeads.length >= 3) return;
      if (disabledHeads.includes(head)) return;
      if (selectedMaterial && heads[head].material !== selectedMaterial) return;
      chooseHeads([...selectedHeads, head]);
    }
  };

  const weightsFromEvent = (event: React.PointerEvent<HTMLCanvasElement>): number[] | null => {
    const info = infoRef.current;
    if (!info) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = (event.clientX - rect.left) * (info.cssW / rect.width);
    const y = (event.clientY - rect.top) * (info.cssH / rect.height);
    const list = info.heads;
    if (list.length <= 1) return [1];
    if (list.length === 2) {
      const [v0, v1] = info.vertices;
      const t = Math.max(0, Math.min(1, (x - v0[0]) / (v1[0] - v0[0] || 1)));
      return [1 - t, t];
    }
    const [v0, v1, v2] = info.vertices;
    const denom = (v1[1] - v2[1]) * (v0[0] - v2[0]) + (v2[0] - v1[0]) * (v0[1] - v2[1]) || 1;
    let w0 = ((v1[1] - v2[1]) * (x - v2[0]) + (v2[0] - v1[0]) * (y - v2[1])) / denom;
    let w1 = ((v2[1] - v0[1]) * (x - v2[0]) + (v0[0] - v2[0]) * (y - v2[1])) / denom;
    let w2 = 1 - w0 - w1;
    w0 = Math.max(0, w0);
    w1 = Math.max(0, w1);
    w2 = Math.max(0, w2);
    const sum = w0 + w1 + w2;
    if (sum <= 0) return [1 / 3, 1 / 3, 1 / 3];
    return [w0 / sum, w1 / sum, w2 / sum];
  };

  const applyWeights = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const next = weightsFromEvent(event);
    if (!next) return;
    setDraft((current) => ({ heads: current.heads, weights: next }));
  };

  const applyMix = () => {
    if (!canApply) return;
    onApply(entry.components);
  };

  return (
    <div className="mix-picker">
      <p className="mix-picker-title">{t('mix.chooseFor', { id: sourceId })}</p>
      <p className="mix-picker-hint">{t('mix.hint')}</p>

      {presets.length ? (
        <>
          <p className="mix-picker-label">{t('mix.quickLabel')}</p>
          <div className="mix-presets" role="group" aria-label={t('mix.quickLabel')}>
            {presets.map((combo) => {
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
            })}
          </div>
        </>
      ) : null}

      <p className="mix-picker-label">{t('mix.componentsLabel')}</p>
      <div className="mix-chips" role="group" aria-label={t('mix.componentsLabel')}>
        {heads.map((head, index) => {
          const active = selectedHeads.includes(index);
          const unavailable = disabledHeads.includes(index);
          const wrongMaterial = Boolean(selectedMaterial && head.material !== selectedMaterial && !active);
          const maxReached = selectedHeads.length >= 3 && !active;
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
            applyWeights(event);
          }}
          onPointerMove={(event) => {
            if (!draggingRef.current) return;
            applyWeights(event);
          }}
          onPointerUp={(event) => {
            draggingRef.current = false;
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

      <div className="mix-picker-actions">
        <button type="button" className="button button-primary" onClick={applyMix} disabled={!canApply}>
          {t('mix.apply')}
        </button>
      </div>
      <p className="mix-picker-note">{t('mix.notes')}</p>
    </div>
  );
}
