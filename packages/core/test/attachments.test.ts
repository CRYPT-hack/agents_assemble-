import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { Attachments, AttachmentStore, EventStore, migrate, openDatabase, type Db } from '../dist/index.js';

describe('attachments', () => {
  let root: string;
  let db: Db;
  let files: Attachments;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'assemble-att-'));
    db = openDatabase(join(root, 'workspace.db'));
    migrate(db);
    files = new Attachments(root, '.assemble', new AttachmentStore(db), new EventStore(db));
  });

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  const png = (): Buffer => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it('writes the bytes and records where they went', () => {
    const saved = files.save({ name: 'screen.png', mediaType: 'image/png', data: png(), uploadedBy: 'workspace' });

    assert.equal(saved.bytes, png().length);
    assert.deepEqual(readFileSync(saved.path), png());
    assert.ok(saved.path.startsWith(files.root), 'stored inside the attachment directory');
  });

  it('stores under its own id, so a name cannot pick the path', () => {
    const saved = files.save({
      name: '../../escape.png',
      mediaType: 'image/png',
      data: png(),
      uploadedBy: 'workspace',
    });

    assert.equal(saved.name, 'escape.png');
    assert.equal(saved.path, join(files.root, `${saved.id}.png`));
  });

  it('refuses a type that is not on the list', () => {
    assert.throws(
      () => files.save({ name: 'run.exe', mediaType: 'application/x-msdownload', data: png(), uploadedBy: 'workspace' }),
      /pictures, PDFs and text files only/,
    );
  });

  it('refuses an empty file', () => {
    assert.throws(
      () => files.save({ name: 'none.png', mediaType: 'image/png', data: Buffer.alloc(0), uploadedBy: 'workspace' }),
      /empty/,
    );
  });

  it('keeps uploads pending until a message carries them', () => {
    const saved = files.save({ name: 'a.png', mediaType: 'image/png', data: png(), uploadedBy: 'workspace' });
    assert.deepEqual(files.pending().map((item) => item.id), [saved.id]);

    assert.deepEqual(files.peek([saved.id]).map((item) => item.id), [saved.id]);
  });

  it('names the files it sends, so an agent can open them', () => {
    const saved = files.save({ name: 'layout.png', mediaType: 'image/png', data: png(), uploadedBy: 'workspace' });
    const note = Attachments.note([saved]);

    assert.match(note, /Attached file/);
    assert.ok(note.includes(saved.path), 'the absolute path is in the note');
  });

  it('forgets a discarded upload and deletes its bytes', () => {
    const saved = files.save({ name: 'a.png', mediaType: 'image/png', data: png(), uploadedBy: 'workspace' });
    files.discard(saved.id);

    assert.equal(files.find(saved.id), undefined);
    assert.throws(() => readFileSync(saved.path));
  });
});
