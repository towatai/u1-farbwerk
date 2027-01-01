import { AlertTriangle, Check } from 'lucide-react';
import { useI18n } from '../i18n';
import { TARGET_MATERIALS, type TargetMaterial } from '../lib/colors';
import type { SourceFilament, TargetHead } from '../lib/threeMf';

interface Props {
  index: number;
  head: TargetHead;
  assigned: SourceFilament[];
  printerEmpty?: boolean;
  /** True while this head carries a filament reported by the synchronized printer. */
  printerLoaded?: boolean;
  /** Source chips are only clickable without a printer sync, so loaded colours cannot be overwritten accidentally. */
  canAdoptSource?: boolean;
  onColorChange: (color: string) => void;
  onMaterialChange: (material: TargetMaterial) => void;
  onAdoptSource: (source: SourceFilament) => void;
}

export function PrintheadCard({
  index,
  head,
  assigned,
  printerEmpty = false,
  printerLoaded = false,
  canAdoptSource = true,
  onColorChange,
  onMaterialChange,
  onAdoptSource,
}: Props) {
  const { t } = useI18n();
  const assignedUsed = assigned.filter((source) => source.used);
  const sourceMaterials = Array.from(new Set(assignedUsed.map((source) => source.material)));
  const mismatch = sourceMaterials.length > 0 && sourceMaterials.some((material) => material !== head.material);
  const materialDiffers = sourceMaterials.length > 0 && sourceMaterials.some((material) => material !== head.material);

  return (
    <article
      className={`head-card${assigned.length === 0 ? ' is-empty' : ''}${printerEmpty ? ' is-printer-empty' : ''}`}
      aria-label={t('head.aria', { index: index + 1 })}
    >
      <div className="head-card-top">
        <span className="head-tag">T{index + 1}</span>
        <label className="head-material">
          <span className="sr-only">{t('head.materialForShort', { index: index + 1 })}</span>
          <select
            value={head.material}
            onChange={(event) => onMaterialChange(event.target.value as TargetMaterial)}
            aria-label={t('head.materialFor', { index: index + 1 })}
          >
            {TARGET_MATERIALS.map((material) => (
              <option key={material} value={material}>
                {material}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="head-color-row">
        <label
          className={`head-swatch${printerLoaded || printerEmpty ? ' is-readonly' : ''}`}
          style={{ backgroundColor: head.color }}
        >
          <span className="sr-only">{t('head.chooseColor', { index: index + 1 })}</span>
          <input
            type="color"
            value={head.color}
            disabled={printerLoaded || printerEmpty}
            onChange={(event) => onColorChange(event.target.value.toUpperCase())}
            aria-label={t('head.colorFor', { index: index + 1 })}
            title={printerLoaded ? t('head.printerColorFixed') : printerEmpty ? t('head.printerEmpty') : undefined}
          />
        </label>
        <div className="head-color-meta">
          <span className="head-color-hex">{head.color}</span>
          <span className="head-color-caption">
            {printerEmpty
              ? t('head.printerEmpty')
              : assigned.length === 0
                ? printerLoaded
                  ? t('head.noModelColorAssigned')
                  : t('head.free')
                : assignedUsed.length === 1
                  ? t('head.sourceOne')
                  : assignedUsed.length > 1
                    ? t('head.sourceMany', { count: assignedUsed.length })
                    : t('head.noUsedSource')}
          </span>
        </div>
        {assignedUsed.length ? <Check size={15} className="head-used-mark" aria-hidden="true" /> : null}
      </div>

      <div className="head-sources">
        {assigned.length ? (
          assigned.map((source) =>
            canAdoptSource ? (
              <button
                key={source.id}
                type="button"
                className="source-chip"
                onClick={() => onAdoptSource(source)}
                title={t('head.chipTitle', { id: source.id })}
              >
                <span className="source-chip-dot" style={{ backgroundColor: source.color }} aria-hidden="true" />
                <span>F{source.id}</span>
              </button>
            ) : (
              <span key={source.id} className="source-chip source-chip-static">
                <span className="source-chip-dot" style={{ backgroundColor: source.color }} aria-hidden="true" />
                <span>F{source.id}</span>
              </span>
            ),
          )
        ) : (
          <span className="head-empty">
            {printerLoaded ? t('head.noModelColorTitle') : t('head.noAssignmentNeeded')}
          </span>
        )}
      </div>

      {mismatch ? (
        <p className="head-mismatch">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>
            {t(materialDiffers ? 'head.mismatchDifferent' : 'head.mismatchSame', {
              materials: sourceMaterials.join(' / '),
              material: head.material,
            })}
          </span>
        </p>
      ) : null}
    </article>
  );
}
