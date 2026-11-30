import type { StyleBreakdown } from '../../../shared/types'

const t = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** What a reference edit did and why, as the study found it. */
export function Breakdown({ b, compact }: { b: StyleBreakdown; compact?: boolean }) {
  return (
    <div className={`breakdown ${compact ? 'compact' : ''}`}>
      <p className="bd-why">{b.why}</p>
      <dl>
        <div><dt>Hook</dt><dd>{b.hook.what}{b.hook.why ? <em> · {b.hook.why}</em> : null}</dd></div>
        <div><dt>Pacing</dt><dd>{b.pacing}</dd></div>
        <div><dt>Captions</dt><dd>{b.captions}</dd></div>
        <div><dt>Look</dt><dd>{b.look}</dd></div>
      </dl>
      {b.retentionTactics.length > 0 && (
        <>
          <h5>What keeps people watching</h5>
          <ul>{b.retentionTactics.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </>
      )}
      {b.recipe.length > 0 && (
        <>
          <h5>Recipe (applied with Auto edit)</h5>
          <ol>{b.recipe.map((x, i) => <li key={i}>{x}</li>)}</ol>
        </>
      )}
      {!compact && b.structure.length > 0 && (
        <>
          <h5>Structure</h5>
          <ul>{b.structure.map((x, i) => <li key={i}><code>{t(x.start)}–{t(x.end)}</code> <strong>{x.part}</strong>: {x.what}</li>)}</ul>
        </>
      )}
      {!compact && b.shots.length > 0 && (
        <>
          <h5>Shot by shot</h5>
          <table className="bd-shots">
            <tbody>
              {b.shots.map((x, i) => (
                <tr key={i}><td><code>{t(x.start)}</code></td><td>{x.what}</td><td><strong>{x.technique}</strong></td><td className="muted">{x.why}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!compact && b.textOverlays.length > 0 && (
        <>
          <h5>On-screen text</h5>
          <ul>{b.textOverlays.map((x, i) => <li key={i}><code>{t(x.start)}</code> “{x.text}” · {x.position}, {x.animation} · <span className="muted">{x.purpose}</span></li>)}</ul>
        </>
      )}
      {!compact && b.soundDesign.length > 0 && (
        <>
          <h5>Sound design</h5>
          <ul>{b.soundDesign.slice(0, 20).map((x, i) => <li key={i}><code>{t(x.time)}</code> {x.kind} · <span className="muted">{x.why}</span></li>)}</ul>
        </>
      )}
    </div>
  )
}
