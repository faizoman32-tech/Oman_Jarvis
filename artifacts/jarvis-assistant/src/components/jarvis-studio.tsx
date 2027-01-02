import { JarvisCharacter, type CharacterKind } from './jarvis-character';

const team: Array<{ kind: CharacterKind; name: string; skill: string; prompt: string }> = [
  { kind: 'blue', name: 'Writer', skill: 'Draft & edit', prompt: 'Help me write a clear message.' },
  { kind: 'green', name: 'Research', skill: 'Explore & compare', prompt: 'Help me research a topic. Ask me what I need.' },
  { kind: 'pink', name: 'Planner', skill: 'Organize tasks', prompt: 'Help me plan my priorities for today.' },
  { kind: 'yellow', name: 'Numbers', skill: 'Calculate & review', prompt: 'Help me work through a calculation.' },
  { kind: 'orange', name: 'Builder', skill: 'Code & create', prompt: 'Help me plan a small app.' },
];

export function JarvisStudio({ compact, status, onPrompt, onOpenAgent }: { compact: boolean; status: string; onPrompt: (prompt: string) => void; onOpenAgent: () => void }) {
  return (
    <section className={`jarvis-studio ${compact ? 'jarvis-studio--compact' : ''}`} aria-label="Jarvis workspace">
      <div className="studio-hero">
        <div className="studio-hero-copy">
          <div className="studio-status"><span className={`studio-dot ${status === 'error' ? 'studio-dot--error' : ''}`} /> {status === 'online' ? 'Ready to help' : status}</div>
          <h1>Jarvis<span>.</span></h1>
          <p>Your personal AI workspace.</p>
        </div>
        {!compact && <div className="studio-hero-art"><JarvisCharacter kind="pink" /></div>}
        <span className="studio-orbit studio-orbit--one" aria-hidden="true" />
        <span className="studio-orbit studio-orbit--two" aria-hidden="true" />
      </div>
      {!compact && (
        <div className="studio-team">
          <div className="studio-team-heading"><h2>Meet your toolkit</h2><span>Choose a starting point</span></div>
          <div className="studio-team-grid">
            {team.map(person => (
              <button key={person.kind} type="button" className={`studio-card studio-card--${person.kind}`} onClick={() => person.kind === 'orange' ? onOpenAgent() : onPrompt(person.prompt)}>
                <JarvisCharacter kind={person.kind} className="studio-character" />
                <span className="studio-card-name">{person.name}</span>
                <span className="studio-card-skill">{person.skill}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
