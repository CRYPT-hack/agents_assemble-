import type { Attachment } from '../types.js';
import type { Db } from './db.js';

interface AttachmentRow {
  id: string;
  name: string;
  media_type: string;
  bytes: number;
  path: string;
  uploaded_by: string;
  message_id: string | null;
  created_at: string;
}

function hydrate(row: AttachmentRow): Attachment {
  const attachment: Attachment = {
    id: row.id,
    name: row.name,
    mediaType: row.media_type,
    bytes: row.bytes,
    path: row.path,
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at,
  };
  if (row.message_id !== null) attachment.messageId = row.message_id;
  return attachment;
}

const SELECT = `
  SELECT id, name, media_type, bytes, path, uploaded_by, message_id, created_at
  FROM attachments
`;

/** Rows for the files the operator has uploaded. The bytes live on disk. */
export class AttachmentStore {
  constructor(private readonly db: Db) {}

  insert(attachment: Attachment): Attachment {
    this.db
      .prepare(
        `INSERT INTO attachments (id, name, media_type, bytes, path, uploaded_by, message_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attachment.id,
        attachment.name,
        attachment.mediaType,
        attachment.bytes,
        attachment.path,
        attachment.uploadedBy,
        attachment.messageId ?? null,
        attachment.createdAt,
      );
    return attachment;
  }

  find(id: string): Attachment | undefined {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id) as unknown as AttachmentRow | undefined;
    return row ? hydrate(row) : undefined;
  }

  /** Everything uploaded but not yet sent with a message. */
  unsent(uploadedBy: string): Attachment[] {
    const rows = this.db
      .prepare(`${SELECT} WHERE message_id IS NULL AND uploaded_by = ? ORDER BY id`)
      .all(uploadedBy) as unknown as AttachmentRow[];
    return rows.map(hydrate);
  }

  forMessages(messageIds: string[]): Map<string, Attachment[]> {
    const byMessage = new Map<string, Attachment[]>();
    if (messageIds.length === 0) return byMessage;

    const placeholders = messageIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`${SELECT} WHERE message_id IN (${placeholders}) ORDER BY id`)
      .all(...messageIds) as unknown as AttachmentRow[];

    for (const row of rows) {
      const list = byMessage.get(row.message_id as string) ?? [];
      list.push(hydrate(row));
      byMessage.set(row.message_id as string, list);
    }
    return byMessage;
  }

  /** Bind uploads to the message that carried them. Returns the bound rows. */
  bind(ids: string[], messageId: string): Attachment[] {
    if (ids.length === 0) return [];

    const update = this.db.prepare('UPDATE attachments SET message_id = ? WHERE id = ? AND message_id IS NULL');
    const bound: Attachment[] = [];

    for (const id of ids) {
      update.run(messageId, id);
      const row = this.find(id);
      if (row?.messageId === messageId) bound.push(row);
    }
    return bound;
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  }
}
