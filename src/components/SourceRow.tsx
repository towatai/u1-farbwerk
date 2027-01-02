import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Palette, X } from 'lucide-react';
import { useI18n } from '../i18n';
import type { Translate } from '../i18n/messages';
import type { FavoriteMix } from '../lib/assignment';
import { readableTextOn } from '../lib/colors';
import type { MixedComponent, MixedPaletteEntry } from '../lib/mixing';
import type { SourceFilament, TargetHead } from '../lib/threeMf';
import { MixPicker } from './MixPicker';

interface Props {
  source: SourceFilament;
  target: number;
  heads: TargetHead[];
  mixedPalette?: MixedPaletteEntry[];
  disabledHeads?: number[];
  favorites?: FavoriteMix[];
  onAssign: (target: number, sourceIndex: number) => void;
  onAssignMix?: (components: MixedComponent[], sourceIndex: number) => void;
  onSaveFavorite?: (components: MixedComponent[]) => void;
  onRemoveFavorite?: (key: string) => void;
  onRemove?: (sourceIndex: number) => void;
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

function SourceRowComponent({
  source,
  target,
  heads,
  mixedPalette = [],
  disabledHeads = [],
  favorites = [],
  onAssign,
  onAssignMix,
  onSaveFavorite,
  onRemoveFavorite,
  onRemove,
}: Props) {
  const { t, locale } = useI18n();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const numberLocale = locale === 'de' ? 'de-DE' : 'en-US';
  const selectedMixed = target >= heads.length ? mixedPalette[target - heads.length] : undefined;
  const presentHeads = heads.map((_, index) => index).filter((index) => !disabledHeads.includes(index));
  const canMix =
    Boolean(onAssignMix) &&
    presentHeads.some((a, i) =>
      presentHeads.slice(i + 1).some((b) => heads[a].material === heads[b].material),
    );

  useEffect(() => {
    if (!paletteOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPaletteOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    closeButtonRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [paletteOpen]);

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
              onClick={() => onAssign(headIndex, source.index)}
              disabled={disabled}
              title={disabled ? t('source.targetDisabledTitle', { head: headIndex + 1 }) : undefined}
              style={active ? { backgroundColor: bg, color: readableTextOn(bg), borderColor: bg } : undefined}
            >
              T{headIndex + 1}
            </button>
          );
        })}
        {canMix ? (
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
      {paletteOpen && canMix && onAssignMix
        ? createPortal(
            <div
              className="mix-picker-dialog"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setPaletteOpen(false);
              }}
            >
              <div
                className="mix-picker-dialog-panel"
                role="dialog"
                aria-modal="true"
                aria-label={t('mix.chooseFor', { id: source.id })}
              >
                <button
                  ref={closeButtonRef}
                  type="button"
                  className="icon-button mix-picker-dialog-close"
                  onClick={() => setPaletteOpen(false)}
                  aria-label={t('common.closeHint')}
                  title={t('common.closeHint')}
                >
                  <X size={18} aria-hidden="true" />
                </button>
                <div className="mix-picker-dialog-content">
                  <MixPicker
                    key={`${target}-${heads.map((head) => `${head.color}:${head.material}`).join('|')}`}
                    sourceId={source.id}
                    sourceColor={source.color}
                    sourceMaterial={source.material}
                    heads={heads}
                    disabledHeads={disabledHeads}
                    initialComponents={selectedMixed?.available ? selectedMixed.components : undefined}
                    favorites={favorites}
                    onSaveFavorite={onSaveFavorite}
                    onRemoveFavorite={onRemoveFavorite}
                    onApply={(components) => {
                      onAssignMix(components, source.index);
                      setPaletteOpen(false);
                    }}
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      {onRemove ? (
        <button
          type="button"
          className="source-remove"
          onClick={() => onRemove(source.index)}
          aria-label={t('source.removeAria', { id: source.id })}
          title={t('source.removeTitle')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </li>
  );
}

export const SourceRow = memo(SourceRowComponent);
