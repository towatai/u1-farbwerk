import { X } from 'lucide-react';
import { useI18n } from '../i18n';
import type { Translate } from '../i18n/messages';
import { readableTextOn } from '../lib/colors';
import type { SourceFilament, TargetHead } from '../lib/threeMf';

interface Props {
  source: SourceFilament;
  target: number;
  heads: TargetHead[];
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

export function SourceRow({ source, target, heads, disabledHeads = [], onAssign, onRemove }: Props) {
  const { t, locale } = useI18n();
  const numberLocale = locale === 'de' ? 'de-DE' : 'en-US';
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
      </div>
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
