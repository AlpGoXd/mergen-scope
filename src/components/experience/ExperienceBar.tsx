import type { ReactNode } from 'react';
import { BrandMark } from '../layout/BrandMark';
import { experienceModes, type ExperienceMode } from './experience-mode';
import './experience.css';

const labels = { beginner: 'Beginner', intermediate: 'Intermediate', expert: 'Expert' };
const hints = {
  beginner: 'Find the best measured antenna match',
  intermediate: 'Inspect reflection and transmission by frequency',
  expert: 'Open the full chart and analysis workspace',
};

export function ExperienceBar({ mode, onChange, reader, compact = false }: { mode: ExperienceMode; onChange: (next: ExperienceMode) => void; reader?: ReactNode; compact?: boolean }) {
  return <header className={compact ? 'experience-dock' : 'experience-bar'}>
    {!compact && (mode === 'expert'
      ? <div className="experience-context">Chart and analysis workspace</div>
      : <div className="experience-brand"><BrandMark /><strong>Mergen <span className="topbar-brand-scope">Scope</span></strong><span>VNA workspace</span></div>)}
    {reader}
    <div className="experience-modes" role="group" aria-label="Experience level">
      {experienceModes.map(level => <button key={level} type="button" aria-pressed={mode === level}
        onClick={() => onChange(level)} title={hints[level]}>{labels[level]}</button>)}
    </div>
  </header>;
}
