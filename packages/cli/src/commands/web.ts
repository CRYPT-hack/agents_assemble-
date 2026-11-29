import { spawn } from 'node:child_process';

import { startDaemon } from '@assemble/daemon';

import { flagBool, flagNumber, flagString, type Parsed } from '../args.js';
import { DEFAULT_PORT } from '../client.js';
import { bold, dim, exitNow, green, print, warn } from '../output.js';
import { resolveMcpLauncher } from './up.js';

/**
 * Show the console in whatever browser the operator already uses.
 *
 * Detached and with its output thrown away: the browser outliving this process
 * is the point, and a browser that writes to our stdout would scribble over
 * the workspace's own output.
 */
function openBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];

  try {
    const child = spawn(command, args as string[], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // No browser we know how to launch. The URL is printed either way.
  }
}

/**
 * `assemble web` — the workspace in a browser tab.
 *
 * The same workspace `assemble up` runs, minus the terminal takeover. Worth
 * its own command rather than a flag on `up` because it is what you want when
 * the job involves a screenshot, a design, or anything else that has to be
 * looked at: the console takes pictures, and a terminal cannot.
 */
export async function webCommand(parsed: Parsed): Promise<number> {
  const launcher = resolveMcpLauncher();
  const port = flagNumber(parsed.flags, 'port', 'p') ?? DEFAULT_PORT;

  const daemon = await startDaemon({
    cwd: process.cwd(),
    port,
    ...(flagString(parsed.flags, 'host') ? { host: flagString(parsed.flags, 'host') as string } : {}),
    ...(flagString(parsed.flags, 'ui') ? { uiRoot: flagString(parsed.flags, 'ui') as string } : {}),
    mcpCommand: launcher.command,
    mcpArgs: launcher.args,
  });

  if (launcher.command === 'assemble-mcp') {
    warn('Could not locate @assemble/mcp; agents will look for `assemble-mcp` on PATH.');
  }

  const members = daemon.workspace.crew.list();

  print(`${green('console')} ${bold(daemon.url)}`);
  print(`  ${dim('workspace')}  ${daemon.workspace.config.name}`);
  print(`  ${dim('crew')}       ${members.length === 0 ? 'nobody yet — enlist one in the browser' : members.map((m) => m.handle).join(', ')}`);
  print();
  print(dim('Drop or paste a picture into the page to hand it to an agent.'));
  print(dim('Ctrl-C stops the workspace and every agent in it.'));

  if (flagBool(parsed.flags, 'open', true)) openBrowser(daemon.url);

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      print();
      print(dim('stopping the crew…'));
      void daemon.close().then(resolve);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });

  return exitNow(0);
}
