import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { invalid, notFound } from '../errors.js';
import { newId, nowIso } from '../ids.js';
import type { AttachmentStore } from '../store/attachments.js';
import type { EventStore } from '../store/events.js';
import type { Attachment, Message } from '../types.js';

/** Hard ceiling per file. A screenshot is a few hundred kilobytes. */
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

/**
 * What may be uploaded, and the extension it is stored under.
 *
 * An allow-list rather than a deny-list: the daemon writes these files to disk
 * inside the repository and serves them back to a browser, so the set of things
 * it will accept is worth being short and deliberate.
 */
const ALLOWED: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
};

/**
 * Types a browser may render in place.
 *
 * Deliberately narrower than the allow-list: SVG is an image that can carry
 * script, and the console is served from the same origin as the API, so an
 * uploaded SVG rendered inline would be running in the workspace's own origin.
 * Those download instead.
 */
const INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export const isInlineType = (mediaType: string): boolean => INLINE.has(mediaType);
export const attachmentTypes = (): string[] => Object.keys(ALLOWED);

/** A name safe to show and to store: no directories, no control characters. */
function cleanName(raw: string): string {
  // Split on both separators by hand: an upload is named by whoever sent it,
  // and a Windows path in a name uploaded from a Mac is still just a name.
  const parts = raw.split('/').flatMap((part) => part.split(String.fromCharCode(92)));
  const bare = Array.from(parts[parts.length - 1] ?? '')
    .filter((character) => character.charCodeAt(0) >= 0x20 && character.charCodeAt(0) !== 0x7f)
    .join('')
    .trim();

  return bare === '' || bare === '.' || bare === '..' ? 'upload' : bare.slice(0, 120);
}

export interface SaveOptions {
  name: string;
  mediaType: string;
  data: Buffer;
  /** Member handle, or `workspace` when the operator uploaded it. */
  uploadedBy: string;
}

/**
 * The files the operator hands to the crew.
 *
 * This is the one thing the browser can do that a terminal cannot: a screenshot
 * of a broken layout, a design, a PDF spec. The bytes are written into the
 * workspace state directory and the agents are told the absolute path, so a
 * picture reaches an agent through the file tools it already has rather than
 * through some new channel it would have to learn.
 */
export class Attachments {
  private readonly dir: string;

  constructor(
    repoRoot: string,
    stateDirName: string,
    private readonly store: AttachmentStore,
    private readonly events: EventStore,
  ) {
    this.dir = join(repoRoot, stateDirName, 'attachments');
  }

  /** Where the files live. Excluded from the repository with the rest of the state. */
  get root(): string {
    return this.dir;
  }

  save(options: SaveOptions): Attachment {
    const extension = ALLOWED[options.mediaType];
    if (!extension) {
      throw invalid(`Cannot take a ${options.mediaType || 'file of unknown type'} — pictures, PDFs and text files only`, {
        mediaType: options.mediaType,
        allowed: Object.keys(ALLOWED),
      });
    }

    if (options.data.length === 0) throw invalid('That file is empty');
    if (options.data.length > MAX_ATTACHMENT_BYTES) {
      throw invalid(`That file is larger than ${Math.floor(MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB`, {
        bytes: options.data.length,
      });
    }

    const id = newId('att');
    mkdirSync(this.dir, { recursive: true });

    // Stored under the id, never under the uploaded name: one less way for a
    // filename to decide where bytes land, and two uploads cannot collide.
    const path = join(this.dir, `${id}${extension}`);
    writeFileSync(path, options.data);

    const attachment = this.store.insert({
      id,
      name: cleanName(options.name),
      mediaType: options.mediaType,
      bytes: options.data.length,
      path,
      uploadedBy: options.uploadedBy,
      createdAt: nowIso(),
    });

    this.events.append('attachment.added', options.uploadedBy, {
      attachmentId: id,
      name: attachment.name,
      mediaType: attachment.mediaType,
      bytes: attachment.bytes,
    });

    return attachment;
  }

  find(id: string): Attachment | undefined {
    return this.store.find(id);
  }

  require(id: string): Attachment {
    const attachment = this.store.find(id);
    if (!attachment) throw notFound('attachment', id);
    return attachment;
  }

  /** Uploaded, not yet sent. The console shows these as pending chips. */
  pending(uploadedBy = 'workspace'): Attachment[] {
    return this.store.unsent(uploadedBy);
  }

  /**
   * The unsent rows for these ids, without claiming them.
   *
   * A message has to name its files in its own body, and the body is written
   * when the message is inserted -- before there is a message row for the
   * attachments to point at. So: look first, insert, then bind.
   */
  peek(ids: string[]): Attachment[] {
    const found: Attachment[] = [];
    for (const id of ids) {
      const row = this.store.find(id);
      if (row && row.messageId === undefined) found.push(row);
    }
    return found;
  }

  bind(ids: string[], messageId: string): Attachment[] {
    return this.store.bind(ids, messageId);
  }

  /** Fill in `attachments` on messages that have any. */
  decorate<T extends Message>(messages: T[]): T[] {
    const byMessage = this.store.forMessages(messages.map((message) => message.id));
    if (byMessage.size === 0) return messages;

    return messages.map((message) => {
      const found = byMessage.get(message.id);
      return found && found.length > 0 ? { ...message, attachments: found } : message;
    });
  }

  /**
   * The lines appended to a message body so the recipient can open the files.
   *
   * Agents read files; they do not read our database. Putting the absolute path
   * in the message is what makes a pasted screenshot usable by every agent in
   * the catalog without any of them being taught about attachments.
   */
  static note(attachments: Attachment[]): string {
    if (attachments.length === 0) return '';

    const lines = attachments.map((item) => `- ${item.name} (${item.mediaType}) ${item.path}`);
    return [
      attachments.length === 1 ? 'Attached file, open it from disk:' : 'Attached files, open them from disk:',
      ...lines,
    ].join('\n');
  }

  discard(id: string): void {
    const attachment = this.store.find(id);
    if (!attachment) return;

    this.store.remove(id);
    try {
      rmSync(attachment.path, { force: true });
    } catch {
      // The row is gone either way; a file we cannot delete is not worth a throw.
    }
  }
}
