import { invalid } from '../errors.js';
import { newId, nowIso } from '../ids.js';
import type { EventStore } from '../store/events.js';
import type { MemberStore } from '../store/members.js';
import type { InboxItem, MessageStore } from '../store/messages.js';
import type { Message, MessagePriority } from '../types.js';
import { Attachments as AttachmentsClass } from './attachments.js';

/** The slice of the attachment service the bus uses. */
type AttachmentsService = Pick<AttachmentsClass, 'peek' | 'bind' | 'decorate'>;

export const WORKSPACE_SENDER = 'workspace';

export interface SendOptions {
  from: string;
  /** Handles for a direct message. Omit for a broadcast. */
  to?: string[];
  /** Channel name. Mutually exclusive with `to`. */
  channel?: string;
  subject: string;
  /** Optional: a subject alone is a perfectly good message. */
  body?: string;
  priority?: MessagePriority;
  /**
   * Attachment ids to send along. Their paths are appended to the body, which
   * is how a picture reaches an agent that only knows how to read files.
   */
  attachments?: string[];
  /** Message being answered. Its thread is inherited. */
  replyTo?: string;
  taskId?: string;
}

/**
 * The agent-to-agent bus.
 *
 * Three shapes of traffic, one log: a direct message to named members, a
 * broadcast to everyone currently working, and a channel post to whoever
 * subscribed. Delivery is per-recipient, so an agent can drain its own inbox
 * without disturbing anyone else's, and nothing is lost when an agent is busy —
 * the mail waits in the database until it asks.
 */
export class Bus {
  /** Set by the workspace once both exist; the bus works without it. */
  private files?: AttachmentsService;

  constructor(
    private readonly messages: MessageStore,
    private readonly members: MemberStore,
    private readonly events: EventStore,
  ) {}

  /** Late-bound so a plain Bus stays constructible without an attachment store. */
  useAttachments(files: AttachmentsService): void {
    this.files = files;
  }

  send(options: SendOptions): Message {
    const subject = options.subject.trim();
    if (subject === '') throw invalid('A message needs a subject');

    // The log is a record of who said what, so a sender has to be someone: a
    // real member, or the workspace itself. Inventing a name would let anything
    // with access to the API put words in an agent's mouth.
    if (options.from !== WORKSPACE_SENDER && !this.members.findByHandle(options.from)) {
      throw invalid(`No member called ${options.from} — a message needs a real sender`, {
        from: options.from,
      });
    }

    if (options.to && options.channel) {
      throw invalid('A message is either direct or to a channel, not both');
    }

    const id = newId('msg');
    const parent = options.replyTo ? this.messages.find(options.replyTo) : undefined;
    if (options.replyTo && !parent) {
      throw invalid(`Cannot reply to unknown message ${options.replyTo}`, { replyTo: options.replyTo });
    }

    const { kind, to, recipients } = this.resolveAudience(options);

    const message: Message = {
      id,
      kind,
      from: options.from,
      to,
      subject,
      body: options.body ?? '',
      priority: options.priority ?? 'normal',
      threadId: parent?.threadId ?? id,
      createdAt: nowIso(),
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      ...(options.taskId ? { taskId: options.taskId } : {}),
    };

    // The body has to name the files before it is stored, and the files cannot
    // point at a message that does not exist yet, so the order is: look them
    // up, write the message, then bind them to it. An id that is unknown, or
    // already sent with something else, simply drops out.
    const files = this.files && options.attachments?.length ? this.files.peek(options.attachments) : [];

    if (files.length > 0) {
      const note = AttachmentsClass.note(files);
      message.body = message.body === '' ? note : `${message.body}

${note}`;
      message.attachments = files;
    }

    this.messages.insert(message, recipients);
    if (files.length > 0 && this.files) this.files.bind(files.map((file) => file.id), id);
    this.events.append('message.sent', options.from, {
      messageId: message.id,
      kind: message.kind,
      to: message.to,
      subject: message.subject,
      priority: message.priority,
      threadId: message.threadId,
    });

    return message;
  }

  /** Work out who hears this message, and under which kind it is filed. */
  private resolveAudience(options: SendOptions): {
    kind: Message['kind'];
    to: string[];
    recipients: string[];
  } {
    if (options.channel) {
      const channel = options.channel.replace(/^#/, '');
      const subscribers = this.messages.subscribers(channel);
      return { kind: 'channel', to: [channel], recipients: subscribers };
    }

    if (options.to && options.to.length > 0) {
      // A message to a handle nobody answers to is a silent dead letter; catch
      // the typo here instead.
      const unknown = options.to.filter((handle) => !this.members.findByHandle(handle));
      if (unknown.length > 0) {
        throw invalid(`Unknown recipients: ${unknown.join(', ')}`, { unknown });
      }
      return { kind: 'direct', to: options.to, recipients: options.to };
    }

    const everyone = this.members.activeHandles().filter((handle) => handle !== options.from);
    return { kind: 'broadcast', to: [], recipients: everyone };
  }

  /** A system announcement — used for joins, exits, and lease conflicts. */
  announce(subject: string, body: string, priority: MessagePriority = 'normal'): Message {
    return this.send({ from: WORKSPACE_SENDER, subject, body, priority });
  }

  inbox(handle: string, options: { unreadOnly?: boolean; limit?: number } = {}): InboxItem[] {
    return this.withFiles(this.messages.inbox(handle, options));
  }

  unreadCount(handle: string): number {
    return this.messages.unreadCount(handle);
  }

  /**
   * Read an inbox and mark what it returned as read, in that order — an agent
   * that crashes mid-turn has still consumed the mail, which is the same
   * trade-off any mail client makes.
   */
  readInbox(handle: string, limit = 20): InboxItem[] {
    const items = this.messages.inbox(handle, { unreadOnly: true, limit });
    if (items.length > 0) {
      this.messages.markRead(handle, items.map((item) => item.id));
      this.events.append('message.read', handle, { count: items.length });
    }
    return this.withFiles(items);
  }

  acknowledge(handle: string, messageIds: string[]): number {
    return this.messages.markAcked(handle, messageIds);
  }

  thread(threadId: string): Message[] {
    return this.withFiles(this.messages.thread(threadId));
  }

  recent(limit = 100): Message[] {
    return this.withFiles(this.messages.recent(limit));
  }

  /** Fill in attachment rows, when this bus has somewhere to look them up. */
  private withFiles<T extends Message>(messages: T[]): T[] {
    return this.files ? this.files.decorate(messages) : messages;
  }

  join(channel: string, handle: string): void {
    this.messages.subscribe(channel.replace(/^#/, ''), handle);
  }

  leave(channel: string, handle: string): void {
    this.messages.unsubscribe(channel.replace(/^#/, ''), handle);
  }

  channels(): Array<{ channel: string; members: number }> {
    return this.messages.channels();
  }

  /** Who is on the bus right now, with how much unread mail each. */
  roster(): Array<{ handle: string; agentId: string; status: string; mission: string; unread: number }> {
    return this.members.list().map((member) => ({
      handle: member.handle,
      agentId: member.agentId,
      status: member.status,
      mission: member.mission,
      unread: this.messages.unreadCount(member.handle),
    }));
  }
}
