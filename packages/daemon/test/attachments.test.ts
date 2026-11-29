import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { startDaemon, type Daemon } from '../dist/index.js';

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'assemble-upload-'));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Assemble Test']);
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'initial']);
  return dir;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7, 7]);

describe('uploads', () => {
  let repo: string;
  let daemon: Daemon;

  const api = async (path: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
    const response = await fetch(`${daemon.url}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-assemble-token': daemon.token,
        ...(init?.headers ?? {}),
      },
    });
    return { status: response.status, body: await response.json() };
  };

  const upload = (name: string, mediaType: string, data: Buffer) =>
    api('/api/attachments', {
      method: 'POST',
      body: JSON.stringify({ name, mediaType, data: data.toString('base64') }),
    });

  before(async () => {
    repo = makeRepo();
    daemon = await startDaemon({ cwd: repo, port: 0 });
  });

  after(async () => {
    await daemon?.close();
    rmSync(repo, { recursive: true, force: true });
  });

  it('takes a picture and writes it into the workspace', async () => {
    const { status, body } = await upload('screen.png', 'image/png', PNG);

    assert.equal(status, 201);
    assert.equal(body.attachment.bytes, PNG.length);
    assert.deepEqual(readFileSync(body.attachment.path), PNG);
  });

  it('refuses a file type that is not on the list', async () => {
    const { status, body } = await upload('payload.exe', 'application/x-msdownload', PNG);

    assert.equal(status, 400);
    assert.match(body.error.message, /pictures, PDFs and text files only/);
  });

  it('serves a picture back, without letting it act like a page', async () => {
    const { body } = await upload('shot.png', 'image/png', PNG);

    const response = await fetch(
      `${daemon.url}/api/attachments/${body.attachment.id}/raw?token=${encodeURIComponent(daemon.token)}`,
    );

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
  });

  it('will not serve one without the token', async () => {
    const { body } = await upload('private.png', 'image/png', PNG);
    const response = await fetch(`${daemon.url}/api/attachments/${body.attachment.id}/raw`);

    assert.equal(response.status, 401);
  });

  it('downloads rather than renders anything that could carry script', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    const { body } = await upload('clever.svg', 'image/svg+xml', svg);

    const response = await fetch(
      `${daemon.url}/api/attachments/${body.attachment.id}/raw?token=${encodeURIComponent(daemon.token)}`,
    );

    assert.match(response.headers.get('content-disposition') ?? '', /^attachment;/);
  });

  it('sends a picture to an agent by naming the file in the message', async () => {
    await api('/api/members', {
      method: 'POST',
      body: JSON.stringify({ agentId: 'claude', handle: 'looker', mission: 'look at it', start: false }),
    });

    const { body: uploaded } = await upload('layout.png', 'image/png', PNG);
    const { status, body } = await api('/api/messages', {
      method: 'POST',
      body: JSON.stringify({
        to: ['looker'],
        subject: 'the broken header',
        body: 'This is what it looks like.',
        attachments: [uploaded.attachment.id],
      }),
    });

    assert.equal(status, 201);
    assert.equal(body.message.attachments.length, 1);
    assert.ok(
      body.message.body.includes(uploaded.attachment.path),
      'the message tells the agent where the file is',
    );

    // And the feed hands the row back, so the console can show a thumbnail.
    const { body: feed } = await api('/api/messages');
    const found = feed.messages.find((message: { id: string }) => message.id === body.message.id);
    assert.equal(found.attachments[0].name, 'layout.png');
  });

  it('lists what is uploaded but not yet sent', async () => {
    const { body: uploaded } = await upload('pending.png', 'image/png', PNG);
    const { body } = await api('/api/attachments');

    const ids = body.pending.map((item: { id: string }) => item.id);
    assert.ok(ids.includes(uploaded.attachment.id));
    assert.ok(body.accepts.includes('image/png'));
  });

  it('forgets an upload the operator changed their mind about', async () => {
    const { body: uploaded } = await upload('oops.png', 'image/png', PNG);
    const { status } = await api(`/api/attachments/${uploaded.attachment.id}`, { method: 'DELETE' });

    assert.equal(status, 200);
    const { body } = await api('/api/attachments');
    assert.ok(!body.pending.some((item: { id: string }) => item.id === uploaded.attachment.id));
  });
});
