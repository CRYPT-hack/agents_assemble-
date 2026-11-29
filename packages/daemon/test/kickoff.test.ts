import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { startDaemon, type Daemon } from '../dist/index.js';

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'assemble-kickoff-'));
  const git = (args: string[]): void => void execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Assemble Test']);
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  git(['add', '.']);
  git(['commit', '-m', 'initial']);
  return dir;
}

describe('starting a crew on one idea', () => {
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

  before(async () => {
    repo = makeRepo();
    daemon = await startDaemon({ cwd: repo, port: 0 });
  });

  after(async () => {
    await daemon?.close();
    rmSync(repo, { recursive: true, force: true });
  });

  it('enlists everyone, in their roles, from one idea', async () => {
    const { status, body } = await api('/api/kickoff', {
      method: 'POST',
      body: JSON.stringify({
        idea: 'build a landing page for the shop',
        start: false,
        crew: [
          { agentId: 'claude', role: 'manager', handle: 'boss' },
          { agentId: 'codex', role: 'builder', handle: 'hands' },
          { agentId: 'gemini', role: 'reviewer', handle: 'eyes' },
        ],
      }),
    });

    assert.equal(status, 201);
    assert.equal(body.members.length, 3);
    assert.equal(body.manager.handle, 'boss');
    assert.deepEqual(
      body.members.map((member: { role: string }) => member.role),
      ['manager', 'builder', 'reviewer'],
    );

    // Everyone knows the goal; the role is what differs.
    for (const member of body.members) {
      assert.equal(member.mission, 'build a landing page for the shop');
    }
  });

  it('puts the goal on the board in the manager name', async () => {
    const { body } = await api('/api/tasks');
    const goal = body.tasks.find((task: { labels: string[] }) => task.labels.includes('goal'));

    assert.ok(goal, 'the idea is on the board');
    assert.equal(goal.assignee, 'boss');
    assert.match(goal.title, /landing page/);
  });

  it('hands the idea to the manager as something it can reply to', async () => {
    const { body } = await api('/api/messages');
    const handover = body.messages.find((message: { subject: string }) => message.subject === 'you are running this one');

    assert.ok(handover, 'the manager was told');
    assert.deepEqual(handover.to, ['boss']);
    assert.equal(handover.priority, 'high');
    assert.match(handover.body, /hands \(builder\)/);
    assert.match(handover.body, /eyes \(reviewer\)/);
  });

  it('refuses a crew with two managers', async () => {
    const { status, body } = await api('/api/kickoff', {
      method: 'POST',
      body: JSON.stringify({
        idea: 'two bosses',
        start: false,
        crew: [
          { agentId: 'claude', role: 'manager' },
          { agentId: 'codex', role: 'manager' },
        ],
      }),
    });

    assert.equal(status, 400);
    assert.match(body.error.message, /one manager, or none/);
  });

  it('refuses an idea that says nothing', async () => {
    const { status } = await api('/api/kickoff', {
      method: 'POST',
      body: JSON.stringify({ idea: '   ', crew: [{ agentId: 'claude' }] }),
    });

    assert.equal(status, 400);
  });
});
