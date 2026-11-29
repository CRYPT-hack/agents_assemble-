import { resolveAgent, type Workspace } from '@assemble/core';

import type { Runtime } from './runtime.js';

/**
 * Waking an agent that has been spoken to.
 *
 * This is the piece that makes a crew a crew. Everything else -- mailboxes,
 * threads, the board -- is storage, and storage is passive: an agent reads its
 * inbox only if it decides to, and a coding agent that has finished its turn
 * has stopped deciding anything. Mail piles up beside an idle process and the
 * conversation the operator was promised never happens.
 *
 * So when something is addressed to a running member, a line is typed into its
 * terminal. That is the whole mechanism, and it is enough, because a line of
 * input is exactly what an agent is waiting for.
 *
 * It wakes a member for two things only: a message sent to it by name, and a
 * task put in its name. Broadcasts and channel chatter do not wake anybody --
 * every agent woken by every message would be a room where nobody can think,
 * and on metered models it would be a room that bills for it.
 */

/** How long a member is left alone after being woken. */
const QUIET_MS = 5000;

/** The most of one message that is worth typing at somebody. */
const RELAY_LIMIT = 240;

/**
 * Flatten text to something safe to type at a terminal.
 *
 * Every newline written to a pty is a line submitted to whatever is reading
 * it. A message relayed with its paragraphs intact is a message submitted a
 * paragraph at a time, which is how a shell ends up sitting on a continuation
 * prompt and an agent ends up answering half a question.
 */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > RELAY_LIMIT ? `${flat.slice(0, RELAY_LIMIT - 1)}\u2026` : flat;
}

interface Pending {
  messages: number;
  from: Set<string>;
  tasks: string[];
}

export interface NudgerOptions {
  pollMs?: number;
  quietMs?: number;
}

export class Nudger {
  private cursor: number;
  private timer?: NodeJS.Timeout;
  private readonly pending = new Map<string, Pending>();
  private readonly lastWoken = new Map<string, number>();

  private readonly pollMs: number;
  private readonly quietMs: number;

  constructor(
    private readonly workspace: Workspace,
    private readonly runtime: Runtime,
    options: NudgerOptions = {},
  ) {
    this.cursor = workspace.events.latestSeq();
    this.pollMs = options.pollMs ?? 500;
    this.quietMs = options.quietMs ?? QUIET_MS;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Read what happened, then wake whoever it happened to. */
  tick(): void {
    this.collect();
    this.deliver();
  }

  private collect(): void {
    const events = this.workspace.events.since(this.cursor, 200);

    for (const event of events) {
      this.cursor = Math.max(this.cursor, event.seq);
      const payload = (event.payload ?? {}) as Record<string, unknown>;

      if (event.type === 'message.sent' && payload['kind'] === 'direct') {
        const to = Array.isArray(payload['to']) ? (payload['to'] as string[]) : [];
        for (const handle of to) {
          if (handle === event.actor) continue;
          const pending = this.take(handle);
          pending.messages += 1;
          pending.from.add(event.actor);
        }
        continue;
      }

      if (event.type === 'task.created' || event.type === 'task.updated') {
        const assignee = payload['assignee'];
        const taskId = payload['taskId'];

        // Claiming your own task is not news to you.
        if (typeof assignee === 'string' && assignee !== '' && assignee !== event.actor && typeof taskId === 'string') {
          this.take(assignee).tasks.push(taskId);
        }
      }
    }
  }

  private take(handle: string): Pending {
    const existing = this.pending.get(handle);
    if (existing) return existing;

    const fresh: Pending = { messages: 0, from: new Set(), tasks: [] };
    this.pending.set(handle, fresh);
    return fresh;
  }

  private deliver(): void {
    const now = Date.now();

    for (const [handle, pending] of [...this.pending]) {
      // Nothing to wake. A member that is not running will read its mail when
      // it starts, because the briefing tells it to.
      if (!this.runtime.isRunning(handle)) {
        this.pending.delete(handle);
        continue;
      }

      // Some members must never be typed at. `promptMode: 'none'` means this
      // member's stdin is not a prompt -- for a plain shell it is a command
      // line, and a message body written to it would be executed rather than
      // read. Their mail waits in the workspace for the operator to relay.
      if (!this.typeable(handle)) {
        this.pending.delete(handle);
        continue;
      }

      // Still inside its quiet window: hold what has arrived and fold it into
      // the next knock rather than typing at it twice.
      if (now - (this.lastWoken.get(handle) ?? 0) < this.quietMs) continue;

      const line = this.compose(handle, pending);
      this.pending.delete(handle);
      if (line === '') continue;

      try {
        this.runtime.write(handle, line);
        this.lastWoken.set(handle, now);
        this.workspace.events.append('member.nudged', handle, {
          messages: pending.messages,
          tasks: pending.tasks.length,
        });
      } catch {
        // It stopped between the check and the write. Nothing to do.
      }
    }
  }

  /**
   * What gets typed.
   *
   * An agent on the bus is told it has mail and left to fetch it, because
   * fetching marks it read and keeps one record of who read what. An agent
   * that cannot speak the bus is handed the mail itself -- it has no way to
   * ask for it, and mail it can never reach may as well not exist.
   */
  /** May the workspace put characters into this member's terminal at all? */
  private typeable(handle: string): boolean {
    const spec = this.specFor(handle);
    return spec !== undefined && spec.promptMode !== 'none';
  }

  private specFor(handle: string): ReturnType<typeof resolveAgent> | undefined {
    const member = this.workspace.crew.list().find((candidate) => candidate.handle === handle);
    if (!member) return undefined;
    return resolveAgent(member.agentId, this.workspace.config.agents?.[member.agentId] ?? {});
  }

  private compose(handle: string, pending: Pending): string {
    const member = this.workspace.crew.list().find((candidate) => candidate.handle === handle);
    if (!member) return '';

    const spec = resolveAgent(member.agentId, this.workspace.config.agents?.[member.agentId] ?? {});
    const parts: string[] = [];

    if (pending.messages > 0) {
      const who = [...pending.from].join(', ');

      if (spec.speaksMcp) {
        const unread = this.workspace.bus.unreadCount(handle);
        parts.push(
          `[assemble] ${unread === 1 ? '1 message' : `${unread} messages`} waiting for you from ${who}. ` +
            'Call check_inbox to read them, then answer with reply_to_message.',
        );
      } else {
        // It cannot fetch its own mail, so it is handed the mail -- one line
        // each, because a newline typed at a terminal is a submitted line.
        for (const item of this.workspace.bus.readInbox(handle, 5)) {
          parts.push(`[assemble] ${item.from} says: ${oneLine(`${item.subject} ${item.body}`)}`);
        }
      }
    }

    for (const taskId of pending.tasks) {
      const task = this.workspace.board.list().find((candidate) => candidate.id === taskId);
      if (!task) continue;

      parts.push(
        spec.speaksMcp
          ? `[assemble] task assigned to you: ${task.title} (${task.id}). Call list_tasks for the detail.`
          : `[assemble] work assigned to you: ${task.title}`,
      );
    }

    if (parts.length === 0) return '';
    return `\n${parts.join('\n')}\n`;
  }
}
