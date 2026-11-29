import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildBriefing, type BriefingInput } from '../dist/index.js';

const base: BriefingInput = {
  handle: 'claude-1',
  role: 'manager',
  mission: 'build a landing page',
  branch: 'assemble/claude-1',
  workspaceName: 'shopfront',
  speaksMcp: true,
  crew: [
    { handle: 'codex-1', agent: 'Codex CLI', role: 'builder', mission: 'write the code' },
    { handle: 'gemini-1', agent: 'Gemini CLI', role: 'reviewer', mission: 'read it back' },
  ],
};

describe('briefing', () => {
  it('tells an agent who it is and where its work goes', () => {
    const text = buildBriefing(base);

    assert.match(text, /You are claude-1/);
    assert.match(text, /assemble\/claude-1/);
    assert.match(text, /shopfront/);
  });

  it('names the rest of the crew, which is the whole point', () => {
    const text = buildBriefing(base);

    assert.match(text, /codex-1/);
    assert.match(text, /Codex CLI/);
    assert.match(text, /gemini-1/);
    assert.ok(!text.includes('You are the only member'), 'not told it is alone');
  });

  it('gives the manager delegation, not instructions to code', () => {
    const text = buildBriefing(base);

    assert.match(text, /MANAGER/);
    assert.match(text, /create_task/);
    assert.match(text, /The goal:/);
  });

  it('leaves a member out of its own crew list', () => {
    const text = buildBriefing({ ...base, handle: 'codex-1', role: 'builder' });
    assert.ok(!text.includes('  codex-1'), 'codex-1 is not listed as its own crewmate');
  });

  it('points a builder at the manager', () => {
    const text = buildBriefing({
      ...base,
      handle: 'codex-1',
      role: 'builder',
      branch: 'assemble/codex-1',
      mission: 'write the code',
      crew: [
        { handle: 'claude-1', agent: 'Claude Code', role: 'manager', mission: 'run the job' },
        { handle: 'gemini-1', agent: 'Gemini CLI', role: 'reviewer', mission: 'read it back' },
      ],
    });

    assert.match(text, /BUILDER/);
    assert.match(text, /claude-1 is the manager here/);
    assert.match(text, /claim_task/);
    assert.match(text, /Your assignment:/);
  });

  it('tells a reviewer to say what is wrong', () => {
    const text = buildBriefing({ ...base, role: 'reviewer' });

    assert.match(text, /REVIEWER/);
    assert.match(text, /claim_task/);
  });

  it('never hands bus tools to an agent that cannot speak the bus', () => {
    const text = buildBriefing({ ...base, handle: 'shell-1', role: 'builder', speaksMcp: false });

    for (const tool of ['check_inbox', 'send_message', 'claim_files', 'create_task']) {
      assert.ok(!text.includes(tool), `${tool} must not be promised to an agent without the bus`);
    }
    assert.match(text, /typed into this terminal/);
  });

  it('says so plainly when nobody else has joined', () => {
    const text = buildBriefing({ ...base, crew: [] });
    assert.match(text, /only member so far/);
  });

  it('still reads as a briefing with no mission set', () => {
    const text = buildBriefing({ ...base, mission: '' });

    assert.ok(!text.includes('The goal:'));
    assert.match(text, /You are claude-1/);
  });
});
