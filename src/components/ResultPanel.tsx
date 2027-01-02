import { AlertTriangle, ArrowLeft, Download, ExternalLink, Info } from 'lucide-react';
import { useI18n } from '../i18n';
import { byteSizeLabel, type ConversionReport, type TargetHead } from '../lib/threeMf';

export interface OpenInOrcaState {
  busy: boolean;
  message: string | null;
  tone: 'ok' | 'error' | null;
}

interface Props {
  report: ConversionReport;
  heads: TargetHead[];
  url: string;
  onBack: () => void;
  onOpenInOrca: () => void;
  openInOrca: OpenInOrcaState;
  bridgeAvailable: boolean;
}

export function ResultPanel({ report, heads, url, onBack, onOpenInOrca, openInOrca, bridgeAvailable }: Props) {
  const { t } = useI18n();
  const notes = report.warnings.filter(Boolean);
  const plateLabel =
    report.plateIds.length === 1 ? t('common.plateOne') : t('common.plateMany', { count: report.plateIds.length });
  const isZip = report.outputName.toLowerCase().endsWith('.zip');
  return (
    <section className="side-panel result-panel" aria-labelledby="result-title">
      <div className="result-heading">
        <span className="result-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M4 10.5l4 4 8-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <div>
          <h2 id="result-title">{t('result.title')}</h2>
          <p>{t('result.body')}</p>
        </div>
      </div>

      <div className="result-file">
        <p className="result-file-name">{report.outputName}</p>
        <p className="result-file-meta">
          {t('result.meta', { size: byteSizeLabel(report.size), plates: plateLabel })}
        </p>
      </div>

      <div className="result-heads">
        {heads.map((head, index) => {
          const used = report.usedHeads.includes(index);
          return (
            <div key={index} className={`result-head${used ? '' : ' is-unused'}`}>
              <span className="result-head-swatch" style={{ backgroundColor: head.color }} aria-hidden="true" />
              <div>
                <p className="result-head-title">
                  T{index + 1} <span>{head.material}</span>
                </p>
                <p className="result-head-caption">{used ? t('result.used') : t('result.unused')}</p>
              </div>
            </div>
          );
        })}
      </div>

      {report.mixedFilaments.length ? (
        <div className="result-mixed">
          <p className="result-note-title">{t('result.mixedTitle')}</p>
          <div className="result-mixed-list">
            {report.mixedFilaments.map((mix, index) => (
              <div key={index} className="result-head">
                <span className="result-head-swatch" style={{ backgroundColor: mix.color }} aria-hidden="true" />
                <div>
                  <p className="result-head-title">
                    Mix <span>{mix.material}</span>
                  </p>
                  <p className="result-head-caption">
                    {mix.components
                      .map((component) => `T${component.head + 1} ${Math.round(component.ratio * 100)} %`)
                      .join(' + ')}
                    {mix.sourceIds.length
                      ? ` · ${t('result.mixedSources', { sources: mix.sourceIds.map((id) => `F${id}`).join(', ') })}`
                      : ''}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {report.mergedSources.length ? (
        <div className="result-note">
          <Info size={16} aria-hidden="true" />
          <div>
            <p className="result-note-title">{t('result.mergedTitle')}</p>
            <ul>
              {report.mergedSources.map((merge) => (
                <li key={merge.head}>
                  {t('result.mergedLine', {
                    head: merge.head + 1,
                    sources: merge.sourceIds.map((id) => `F${id}`).join(', '),
                  })}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {notes.length ? (
        <div className="result-warnings">
          <p className="result-note-title">
            <AlertTriangle size={15} aria-hidden="true" /> {t('result.warningsTitle')}
          </p>
          <ul>
            {notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="result-actions">
        <a className="button button-primary button-wide" href={url} download={report.outputName}>
          <Download size={17} aria-hidden="true" />
          <span>{t('result.download')}</span>
        </a>
        <button
          type="button"
          className="button button-quiet button-wide"
          onClick={onOpenInOrca}
          disabled={openInOrca.busy || isZip}
          title={isZip ? t('result.zipOpenNote') : bridgeAvailable ? t('result.openOrcaHint') : t('result.openOrcaUnavailable')}
        >
          {openInOrca.busy ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <ExternalLink size={16} aria-hidden="true" />
          )}
          <span>{openInOrca.busy ? t('result.openOrcaBusy') : t('result.openOrca')}</span>
        </button>
        <p className="result-open-hint">
          {isZip ? `${t('result.openOrcaHint')} ${t('result.zipOpenNote')}` : t('result.openOrcaHint')}
        </p>
        {openInOrca.message ? (
          <p className={`result-open-status${openInOrca.tone === 'error' ? ' is-error' : ''}`} role="status">
            {openInOrca.message}
          </p>
        ) : null}
        <button type="button" className="button button-quiet" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{t('result.back')}</span>
        </button>
      </div>
    </section>
  );
}
