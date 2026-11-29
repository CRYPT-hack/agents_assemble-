import { AssembleError, type Member, type MemberRole, type Task, type Workspace } from '@assemble/core';

import type { Runtime } from './runtime.js';

/**
 * Starting a crew on one idea.
 *
 * The alternative is what this replaces: enlist an agent, write it a mission,
 * enlist another, write it a different mission, and discover that you have
 * done the decomposition yourself and the manager has nothing to manage.
 *
 * Here the operator says the goal once and who is to play what. Three details
 * make the difference between that working and not:
 *
 *  1. Everyone is enlisted before anyone is started, so each briefing can name
 *     the whole crew. An agent started first would be told it was alone.
 *  2. The manager starts last, so the others are already listening when it
 *     begins handing work out.
 *  3. The idea reaches the manager as a message as well as a briefing, because
 *     a message is a thing it can reply to and the crew can follow.
 */

export interface KickoffMember {
  agentId: string;
  role?: MemberRole;
  handle?: string;
}

export interface KickoffOptions {
  /** What the crew is being asked to do, in the operator's own words. */
  idea: string;
  crew: KickoffMember[];
  /** Launch the agents. False prepares the worktrees and stops there. */
  start?: boolean;
}

export interface KickoffResult {
  members: Member[];
  manager?: Member;
  task?: Task;
}

export async function kickoff(
  workspace: Workspace,
  runtime: Runtime,
  options: KickoffOptions,
): Promise<KickoffResult> {
  const idea = options.idea.trim();
  if (idea === '') throw new AssembleError('invalid', 'Say what the crew is for');
  if (options.crew.length === 0) throw new AssembleError('invalid', 'A crew needs at least one agent');

  const managers = options.crew.filter((entry) => entry.role === 'manager');
  if (managers.length > 1) {
    throw new AssembleError('invalid', 'A crew has one manager, or none', {
      managers: managers.map((entry) => entry.agentId),
    });
  }

  // Enlist everyone first. A briefing is written when a member starts, and it
  // can only name the crew that exists by then.
  const members: Member[] = [];
  for (const entry of options.crew) {
    const result = await workspace.crew.enlist({
      agentId: entry.agentId,
      mission: idea,
      role: entry.role ?? 'builder',
      ...(entry.handle ? { handle: entry.handle } : {}),
    });
    members.push(result.member);
  }

  const manager = members.find((member) => member.role === 'manager');

  // The goal, on the board, in the manager's name: something for the crew to
  // hang the rest of the work off, and something the operator can watch move.
  const task = manager
    ? workspace.board.create({
        title: idea.split('\n')[0]?.slice(0, 200) ?? idea.slice(0, 200),
        body: idea,
        createdBy: 'workspace',
        assignee: manager.handle,
        labels: ['goal'],
      })
    : undefined;

  if (manager) {
    workspace.bus.send({
      from: 'workspace',
      to: [manager.handle],
      subject: 'you are running this one',
      body: [
        idea,
        '',
        `Your crew: ${members
          .filter((member) => member.handle !== manager.handle)
          .map((member) => `${member.handle} (${member.role})`)
          .join(', ')}.`,
        'Break this up, give out the pieces, and keep them moving. They are listening.',
      ].join('\n'),
      priority: 'high',
      ...(task ? { taskId: task.id } : {}),
    });
  }

  if (options.start !== false) {
    // Builders and reviewers first: by the time the manager delegates, the
    // members it is delegating to are up and can be knocked on.
    for (const member of members.filter((candidate) => candidate.role !== 'manager')) {
      await runtime.start(member.handle);
    }
    if (manager) await runtime.start(manager.handle);
  }

  return {
    members: members.map((member) => workspace.crew.require(member.handle)),
    ...(manager ? { manager: workspace.crew.require(manager.handle) } : {}),
    ...(task ? { task } : {}),
  };
}
