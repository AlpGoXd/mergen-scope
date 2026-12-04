import { useState, type ReactNode } from 'react';
import { exampleSweep } from '../../demo/vna-example';
import { useFileDispatch, useFileState } from '../../stores/file-store';
import { GuidedSweep, type GuidedReading } from './GuidedSweep';
import type { ExperienceMode } from './experience-mode';

function ExamplePreview() {
  // The axes span 27–30 MHz and 1:1–5:1 SWR.
  const curve = exampleSweep.map(({ mhz, swr }) => `${24 + (mhz - 27) / 3 * 280},${101 - (swr - 1) / 4 * 84}`).join(' ');
  return <svg className="sweep-preview" viewBox="0 0 330 130" role="img" aria-label="Synthetic SWR curve from 27 to 30 MHz">
    {[17, 59, 101].map((y, i) => <g key={y}><line x1="24" x2="304" y1={y} y2={y} /><text x="14" y={y + 4} textAnchor="end">{5 - i * 2}</text></g>)}
    {[24, 117.333, 210.667, 304].map((x, i) => <g key={x}><line x1={x} x2={x} y1="17" y2="101" /><text x={x} y="121" textAnchor="middle">{27 + i}</text></g>)}
    <polyline points={curve} fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinejoin="round" />
  </svg>;
}

interface GuidedWorkspaceProps {
  mode: ExperienceMode;
  reader: ReactNode;
  onOpen: () => void;
  onExample: () => void;
  onExpert: () => void;
}

export function GuidedWorkspace({ mode, reader, onOpen, onExample, onExpert }: GuidedWorkspaceProps) {
  const { files, importErrors } = useFileState();
  const dispatch = useFileDispatch();
  const latest = files.at(-1);
  const [cursor, setCursor] = useState<{ fileId: string; reading: GuidedReading }>();
  const [selection, setSelection] = useState<{ id: string; latestId: string }>();
  const file = latest && selection?.latestId === String(latest.id)
    ? files.find(item => String(item.id) === selection.id) ?? latest : latest;

  if (mode === 'expert') return null;
  return <main className="guided-workspace" aria-label="Sweep inspection">
    <div className="guided-page">
      {importErrors.map(error => <div role="alert" className="guided-error" key={error.id}>
        <span><strong>{error.fileName}</strong> · {error.message}</span>
        <button type="button" onClick={() => dispatch({ type: 'DISMISS_IMPORT_ERROR', payload: { id: error.id } })}>Dismiss</button>
      </div>)}
      {!file ? <div className="sweep-welcome">
        <div className="sweep-start">
          <h1>{mode === 'beginner' ? 'Check your antenna match' : 'Inspect a network sweep'}</h1>
          <p>{mode === 'beginner'
            ? 'Open a sweep to find its lowest SWR and check the match at your operating frequency.'
            : 'Open a sweep to read SWR, return loss, phase, or forward transmission at a measured frequency.'}</p>
          <div className="sweep-actions"><button className="sweep-primary" type="button" onClick={onOpen}>Open measurement…</button>{reader}</div>
          <small>Or drop a NanoVNA Touchstone file here (.s1p, .s2p).</small>
        </div>
        <section className="sweep-example" aria-label="Example sweep">
          <header><strong>10 m antenna</strong><span>Synthetic example</span></header>
          <ExamplePreview />
          <div><span>SWR · Frequency (MHz)</span><button type="button" onClick={onExample}>Try example <span aria-hidden="true">→</span></button></div>
        </section>
      </div> : <>
        <div className="sweep-filebar">
          <div className="sweep-file">
            <span className="sweep-file-label">{files.length === 1 ? 'Open measurement' : 'Selected measurement'}</span>
            {files.length === 1 ? <strong>{file.fileName}</strong> :
              <select aria-label="Selected measurement" value={String(file.id)} onChange={event => {
                if (latest) setSelection({ id: event.target.value, latestId: String(latest.id) });
              }}>{files.map(item => <option key={item.id} value={String(item.id)}>{item.fileName}</option>)}</select>}
          </div>
          <div className="sweep-actions">{reader}<button className="sweep-secondary" type="button" onClick={onOpen}>Open measurement…</button></div>
        </div>
        {file.touchstoneNetwork
          ? <GuidedSweep key={file.id} mode={mode} file={{ ...file, touchstoneNetwork: file.touchstoneNetwork }}
              reading={cursor?.fileId === String(file.id) ? cursor.reading : undefined}
              onRead={reading => setCursor({ fileId: String(file.id), reading })} />
          : <section className="sweep-other">
              <h1>{file.error ? 'This file could not be read' : 'View this file in Expert'}</h1>
              <p>{file.error ?? 'This file has no VNA network sweep. Its available traces and analysis tools are in the Expert workspace.'}</p>
              <button type="button" className="sweep-secondary" onClick={onExpert}>Open Expert workspace</button>
            </section>}
      </>}
    </div>
  </main>;
}
