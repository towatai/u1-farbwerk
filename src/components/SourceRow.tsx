import { useState } from 'react';
import { Palette, X } from 'lucide-react';
import { useI18n } from '../i18n';
import type { Translate } from '../i18n/messages';
import { readableTextOn } from '../lib/colors';
import type { MixedPaletteEntry } from '../lib/mixing';
import type { SourceFilament, TargetHead } from '../lib/threeMf';

interface Props {
  source: SourceFilament;
  target: number;
  heads: TargetHead[];
  mixedPalette?: MixedPaletteEntry[];
  disabledHeads?: number[];
  onAssign: (target: number) => void;
  onRemove?: () => void;
}

function usageLabel(source: SourceFilament, t: Translate, numberLocale: string): string {
  const parts: string[] = [];
  if (source.usage.paintedTriangles > 0) {
    parts.push(
      source.usage.paintedTriangles === 1
        ? t('source.paintedOne')
        : t('source.paintedMany', { count: source.usage.paintedTriangles.toLocaleString(numberLocale) }),
    );
  }
  if (source.usage.objectRefs > 0) {
    parts.push(
      source.usage.objectRefs === 1
        ? t('source.objectOne')
        : t('source.objectMany', { count: source.usage.objectRefs.toLocaleString(numberLocale) }),
    );
  }
  return parts.length ? parts.join(', ') : t('source.unused');
}

export function SourceRow({ source, target, heads, mixedPalette = [], disabledHeads = [], onAssign, onRemove }: Props) {
  const { t, locale } = useI18n();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const numberLocale = locale === 'de' ? 'de-DE' : 'en-US';
  const selectedMixed = target >= 4 ? mixedPalette[target - 4] : undefined;
  const availableMixes = mixedPalette
    .map((entry, index) => ({ entry, target: index + 4 }))
    .filter(({ entry }) => entry.available);
  const hasAvailableMix = availableMixes.length > 0;
  const mixLabel = (entry: MixedPaletteEntry) =>
    entry.components
      .map((component) => `T${component.head + 1} ${Math.round(component.ratio * 100)} %`)
      .join(' + ');
  return (
    <li className={`source-row${source.used ? '' : ' source-row-unused'}`}>
      <div className="source-identity">
        <span className="source-swatch" style={{ backgroundColor: source.color }} aria-hidden="true" />
        <div className="source-copy">
          <p className="source-title">
            <span>{t('source.label', { id: source.id })}</span>
            <span className="source-type">{source.type}</span>
          </p>
          <p className="source-meta">
            {source.color}, {usageLabel(source, t, numberLocale)}
          </p>
        </div>
      </div>
      <div className="source-targets" role="group" aria-label={t('source.targetGroupAria', { id: source.id })}>
        {heads.map((head, headIndex) => {
          const active = target === headIndex;
          const bg = head.color;
          const disabled = disabledHeads.includes(headIndex);
          return (
            <button
              key={headIndex}
              type="button"
              className={`target-button${active ? ' is-active' : ''}`}
              aria-pressed={active}
              aria-label={t('source.targetAria', { id: source.id, head: headIndex + 1 })}
              onClick={() => onAssign(headIndex)}
              disabled={disabled}
              title={disabled ? t('source.targetDisabledTitle', { head: headIndex + 1 }) : undefined}
              style={active ? { backgroundColor: bg, color: readableTextOn(bg), borderColor: bg } : undefined}
            >
              T{headIndex + 1}
            </button>
          );
        })}
        {hasAvailableMix ? (
          <button
            type="button"
            className={`target-button target-mix-toggle${selectedMixed ? ' is-active' : ''}`}
            aria-expanded={paletteOpen}
            aria-label={t('source.mixAria', { id: source.id })}
            title={t('source.mixTitle')}
            onClick={() => setPaletteOpen((open) => !open)}
            style={
              selectedMixed
                ? {
                    backgroundColor: selectedMixed.color,
                    color: readableTextOn(selectedMixed.color),
                    borderColor: selectedMixed.color,
                  }
                : undefined
            }
          >
            <Palette size={13} aria-hidden="true" />
            <span>{t('source.mix')}</span>
          </button>
        ) : null}
      </div>
      {paletteOpen ? (
        <div className="mix-palette">
          <p className="mix-palette-title">{t('mix.chooseFor', { id: source.id })}</p>
          <p className="mix-palette-hint">{t('mix.hint')}</p>
          <div className="mix-palette-grid" role="group" aria-label={t('mix.chooseFor', { id: source.id })}>
            {availableMixes.map(({ entry, target: mixTarget }) => {
              const active = target === mixTarget;
              const label = mixLabel(entry);
              return (
                <button
                  key={entry.key}
                  type="button"
                  className={`mix-swatch${active ? ' is-active' : ''}`}
                  style={{ backgroundColor: entry.color }}
                  aria-pressed={active}
                  aria-label={t('mix.swatchAria', { label, id: source.id })}
                  title={`${label} · ${entry.color}`}
                  onClick={() => {
                    onAssign(mixTarget);
                    setPaletteOpen(false);
                  }}
                />
              );
            })}
          </div>
          {!hasAvailableMix ? <p className="mix-palette-empty">{t('mix.none')}</p> : null}
        </div>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="source-remove"
          onClick={onRemove}
          aria-label={t('source.removeAria', { id: source.id })}
          title={t('source.removeTitle')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}
