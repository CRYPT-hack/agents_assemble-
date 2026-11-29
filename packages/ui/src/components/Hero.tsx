import { useState } from 'react';
import type { JSX } from 'react';

import type { Agent, MemberRole } from '../types';

export interface CrewSeat {
  agentId: string;
  role: MemberRole;
}

interface Props {
  agents: Agent[];
  busy: boolean;
  repoRoot?: string;
  baseBranch?: string;
  onKickoff(idea: string, crew: CrewSeat[]): void;
}

const ROLES: Array<{ id: MemberRole; label: string; blurb: string }> = [
  { id: 'manager', label: 'manager', blurb: 'breaks the idea up and hands it out' },
  { id: 'builder', label: 'builder', blurb: 'takes the work and writes it' },
  { id: 'reviewer', label: 'reviewer', blurb: 'reads it back before it is called done' },
  { id: 'free', label: 'no role', blurb: 'works alone on what you say' },
];

/** The crew most people want, when the agents for it are installed. */
function defaultSeats(agents: Agent[]): CrewSeat[] {
  const has = (id: string): boolean => agents.some((agent) => agent.id === id);
  const first = agents[0]?.id ?? 'claude';

  return [
    { agentId: has('claude') ? 'claude' : first, role: 'manager' },
    { agentId: has('codex') ? 'codex' : (agents[1]?.id ?? first), role: 'builder' },
  ];
}

/**
 * What you see before there is a crew.
 *
 * Not a marketing panel — a launcher. The drawing is the same shape the canvas
 * will take once agents are running, so the first thing the operator sees is
 * the mental model, and the form under it is how they get there.
 */
export function Hero({ agents, busy, repoRoot, baseBranch, onKickoff }: Props): JSX.Element {
  const [idea, setIdea] = useState('');
  const [seats, setSeats] = useState<CrewSeat[]>(() => defaultSeats(agents));

  // The agent list arrives a moment after the page does, so the default crew
  // is seeded again the first time it turns up.
  const [seeded, setSeeded] = useState(agents.length > 0);
  if (!seeded && agents.length > 0) {
    setSeats(defaultSeats(agents));
    setSeeded(true);
  }

  const managers = seats.filter((seat) => seat.role === 'manager').length;

  const setSeat = (index: number, patch: Partial<CrewSeat>): void => {
    setSeats((current) =>
      current.map((seat, at) => {
        // One manager, or none. Choosing a second moves the hat rather than
        // refusing the click.
        if (at !== index) {
          return patch.role === 'manager' && seat.role === 'manager' ? { ...seat, role: 'builder' } : seat;
        }
        return { ...seat, ...patch };
      }),
    );
  };

  const submit = (event: React.FormEvent): void => {
    event.preventDefault();
    if (idea.trim() === '' || seats.length === 0) return;
    onKickoff(idea.trim(), seats);
  };

  return (
    <div className="hero">
      <div className="hero-inner">
        <p className="hero-eyebrow">
          <span className="led live" /> workspace ready
          {baseBranch ? <span className="hero-branch">base {baseBranch}</span> : null}
        </p>

        <h1>
          Put every agent
          <br />
          in one room.
        </h1>

        <p className="hero-sub">
          Each one gets its own worktree, its own branch and its own terminal. The lines between them
          are the messages they send each other while they work — you watch the whole conversation
          from here. Paste or drop a screenshot anywhere on the page and it goes to an agent as a
          file it can open.
        </p>

        <form className="hero-launch" onSubmit={submit}>
          <label className="hero-label" htmlFor="idea">
            the idea
          </label>
          <textarea
            id="idea"
            className="hero-idea"
            rows={3}
            value={idea}
            placeholder="what should the crew build? say it once, in your own words"
            onChange={(event) => setIdea(event.target.value)}
          />

          <div className="hero-crewhead">
            <span className="hero-label">the crew</span>
            {managers === 0 ? (
              <span className="hero-warn">nobody is managing — they will each work alone</span>
            ) : (
              <span className="hint">the manager gets the idea and hands out the pieces</span>
            )}
          </div>

          <div className="seats">
            {seats.map((seat, index) => {
              const agent = agents.find((candidate) => candidate.id === seat.agentId);

              return (
                <div className="seat" key={index}>
                  <select
                    aria-label={`agent in seat ${index + 1}`}
                    value={seat.agentId}
                    onChange={(event) => setSeat(index, { agentId: event.target.value })}
                  >
                    {agents.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.name}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label={`role in seat ${index + 1}`}
                    value={seat.role}
                    onChange={(event) => setSeat(index, { role: event.target.value as MemberRole })}
                  >
                    {ROLES.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.label}
                      </option>
                    ))}
                  </select>

                  <span className="seat-blurb">
                    {agent && !agent.speaksMcp
                      ? 'runs, but cannot talk to the others'
                      : (ROLES.find((role) => role.id === seat.role)?.blurb ?? '')}
                  </span>

                  <button
                    type="button"
                    className="chip-x"
                    title="Remove this seat"
                    aria-label={`remove seat ${index + 1}`}
                    onClick={() => setSeats((current) => current.filter((_, at) => at !== index))}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>

          <div className="hero-row">
            <button
              type="button"
              className="ghost"
              onClick={() =>
                setSeats((current) => [...current, { agentId: agents[0]?.id ?? 'claude', role: 'builder' }])
              }
            >
              + another agent
            </button>

            <button className="primary" type="submit" disabled={busy || idea.trim() === '' || seats.length === 0}>
              {busy ? 'assembling…' : 'assemble the crew'}
            </button>
          </div>
        </form>

        <HeroDiagram />

        {repoRoot ? <p className="hero-foot">{repoRoot}</p> : null}
      </div>
    </div>
  );
}

/** The canvas, in miniature: a bus, three terminals, the lines between them. */
function HeroDiagram(): JSX.Element {
  return (
    <svg className="hero-diagram" viewBox="-6 0 626 210" role="img" aria-label="Three terminals linked to a shared bus">
      <defs>
        <marker id="hero-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--phos-dim)" />
        </marker>
      </defs>

      <path d="M 262 105 C 210 105, 200 42, 150 42" className="hero-line" markerEnd="url(#hero-arrow)" />
      <path d="M 262 105 C 220 105, 200 105, 150 105" className="hero-line" markerEnd="url(#hero-arrow)" />
      <path d="M 262 105 C 210 105, 200 168, 150 168" className="hero-line" markerEnd="url(#hero-arrow)" />
      <path d="M 358 105 C 410 105, 420 42, 470 42" className="hero-line" markerEnd="url(#hero-arrow)" />
      <path d="M 358 105 C 400 105, 420 105, 470 105" className="hero-line" markerEnd="url(#hero-arrow)" />

      {/* One agent talking straight to another, around the outside of the bus. */}
      <path
        d="M 40 64 C 6 92, 6 138, 40 146"
        className="hero-line talk"
        markerEnd="url(#hero-arrow)"
      />

      <MiniWindow x={20} y={20} label="claude" />
      <MiniWindow x={20} y={146} label="codex" />
      <MiniWindow x={20} y={83} label="gemini" />
      <MiniWindow x={470} y={20} label="aider" />
      <MiniWindow x={470} y={83} label="cursor" />

      <g transform="translate(262 82)">
        <rect width="96" height="46" rx="10" className="hero-hub" />
        <text x="48" y="21" textAnchor="middle" className="hero-hub-title">
          bus
        </text>
        <text x="48" y="34" textAnchor="middle" className="hero-hub-sub">
          mail · claims
        </text>
      </g>
    </svg>
  );
}

function MiniWindow({ x, y, label }: { x: number; y: number; label: string }): JSX.Element {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width="130" height="44" rx="7" className="hero-win" />
      <rect width="130" height="13" rx="7" className="hero-win-bar" />
      <circle cx="9" cy="6.5" r="2.2" fill="#ff5f57" />
      <circle cx="17" cy="6.5" r="2.2" fill="#febc2e" />
      <circle cx="25" cy="6.5" r="2.2" fill="#28c840" />
      <text x="65" y="9.5" textAnchor="middle" className="hero-win-title">
        {label}
      </text>
      <text x="8" y="27" className="hero-win-line">
        $ claim src/**
      </text>
      <text x="8" y="38" className="hero-win-line dim">
        granted
      </text>
    </g>
  );
}
