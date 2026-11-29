import type { Member, MemberRole } from '../types.js';

/**
 * What an agent is told when it starts.
 *
 * Until this existed the launch prompt was the mission and nothing else, which
 * meant an agent began work without knowing that the others existed. It would
 * never message anyone, because as far as it knew there was nobody to message.
 *
 * So the briefing answers the four questions an agent cannot answer for
 * itself: who am I here, who else is here, how do I reach them, and what are
 * the rules of the room. The mission comes last, because it is the only part
 * the agent would otherwise have had.
 */

/** One other member, as the briefing describes them. */
export interface CrewMate {
  handle: string;
  /** Human label of the agent behind the handle, e.g. `Claude Code`. */
  agent: string;
  role: MemberRole;
  mission: string;
}

export interface BriefingInput {
  handle: string;
  role: MemberRole;
  mission: string;
  branch: string;
  workspaceName: string;
  /** Everyone else in the crew. */
  crew: CrewMate[];
  /** MCP members get tool names; the rest get plain instructions. */
  speaksMcp: boolean;
  /**
   * Whether the workspace will type messages into this member's terminal.
   * False for a member whose stdin is a command line rather than a prompt,
   * which must never be written to.
   */
  relayed?: boolean;
}

const ROLE_LINE: Record<MemberRole, string> = {
  manager:
    'You are the MANAGER of this crew. Nobody is going to hand you work: your job is to break the ' +
    'goal up, give the pieces to the others, answer their questions, and judge what comes back.',
  builder:
    'You are a BUILDER on this crew. You take work, write it, and report back. If a decision is ' +
    'not yours to make, ask the manager rather than guessing.',
  reviewer:
    'You are a REVIEWER on this crew. You read work back before it is called done, and you say ' +
    'plainly what is wrong with it. Approving something that is broken is the one real failure.',
  free: 'You are a member of this crew with no standing role: do the work you are given and keep the others informed.',
};

/** The three or four moves that matter, in the order they are usually made. */
function playbook(role: MemberRole, manager: CrewMate | undefined): string[] {
  const asks = manager ? `send_message to ${manager.handle}` : 'send_message to whoever needs to know';

  if (role === 'manager') {
    return [
      'create_task for each piece of work, with an assignee, so the board shows who owes what',
      'send_message to that member saying what you filed and why — a task alone is not an instruction',
      'check_inbox between your own steps; this is the only way their questions and answers reach you',
      'reply_to_message to answer in thread rather than starting a new conversation',
      'update_task as things land, so the board is worth reading',
    ];
  }

  if (role === 'reviewer') {
    return [
      'list_tasks to see what is waiting on review, and claim_task to take one',
      'read the work on the branch it was written on, not on yours',
      `${asks} with what is wrong, specifically, and what would make it right`,
      'check_inbox between steps, so a question about your review does not sit unanswered',
    ];
  }

  return [
    'list_tasks to see what is waiting, claim_task to take one — only one member can win a claim',
    'claim_files before you edit those paths, and release_files when you are done with them',
    `${asks} when you need a decision, and again when the work is done`,
    'check_inbox between steps; that is how the answer comes back',
  ];
}

function describe(mate: CrewMate): string {
  const role = mate.role === 'free' ? '' : `  ${mate.role}`;
  const mission = mate.mission.trim() === '' ? '' : ` — ${mate.mission}`;
  return `  ${mate.handle.padEnd(14)}${mate.agent}${role}${mission}`;
}

export function buildBriefing(input: BriefingInput): string {
  // Self never appears in its own crew list, however the caller built it:
  // an agent told to ask itself for work is an agent that stops.
  const crew = input.crew.filter((mate) => mate.handle !== input.handle);

  const lines: string[] = [
    `You are ${input.handle}, one of several coding agents working the same repository in an ` +
      `Agents Assemble workspace called "${input.workspaceName}". Your work goes on branch ${input.branch}, ` +
      'in your own worktree. The others each have their own.',
    '',
    ROLE_LINE[input.role],
  ];

  const manager = crew.find((mate) => mate.role === 'manager');

  if (crew.length > 0) {
    lines.push('', 'The rest of the crew:', ...crew.map(describe));
    if (manager && input.role !== 'manager') {
      lines.push('', `${manager.handle} is the manager here. Work you are given comes from them.`);
    }
  } else {
    lines.push('', 'You are the only member so far. Others may join while you work.');
  }

  if (input.speaksMcp) {
    lines.push(
      '',
      'You have assemble tools for reaching them. In rough order of use:',
      ...playbook(input.role, manager).map((step, index) => `  ${index + 1}. ${step}`),
      '',
      'Two rules that are not optional:',
      '  - Claim files before you edit them. Someone else may be in that file, and claiming is ' +
        'how you find out before you have both written it.',
      '  - Check your inbox between steps. A message you never read is the same as one never sent.',
      '',
      'Use whos_here if you want to see who is working and on what.',
    );
  } else if (input.relayed === false) {
    lines.push(
      '',
      'You have no line to the others: this program does not speak the workspace bus, and nothing ' +
        'will be typed into this terminal on its behalf. The operator reads your output and ' +
        'carries anything that matters in either direction.',
    );
  } else {
    lines.push(
      '',
      'You cannot reach the others directly — this agent does not speak the workspace bus. ' +
        'Messages addressed to you are typed into this terminal as they arrive, and the operator ' +
        'relays anything you need to say back.',
    );
  }

  if (input.mission.trim() !== '') {
    lines.push('', input.role === 'manager' ? 'The goal:' : 'Your assignment:', input.mission.trim());
  }

  return lines.join('\n');
}

/** Build the briefing for `member`, given the rest of the crew as members. */
export function briefingFor(
  member: Member,
  others: Member[],
  context: {
    workspaceName: string;
    speaksMcp: boolean;
    relayed?: boolean;
    agentName: (agentId: string) => string;
  },
): string {
  return buildBriefing({
    handle: member.handle,
    role: member.role,
    mission: member.mission,
    branch: member.branch,
    workspaceName: context.workspaceName,
    speaksMcp: context.speaksMcp,
    ...(context.relayed === undefined ? {} : { relayed: context.relayed }),
    crew: others
      .filter((other) => other.handle !== member.handle)
      .map((other) => ({
        handle: other.handle,
        agent: context.agentName(other.agentId),
        role: other.role,
        mission: other.mission,
      })),
  });
}
