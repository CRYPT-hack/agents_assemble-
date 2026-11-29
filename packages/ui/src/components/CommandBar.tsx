import { useEffect, useRef, useState } from 'react';
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react';

import { COMMAND_HELP, parseCommand, type Command } from '@assemble/core/command';

import type { Attachment } from '../types';
import { Tray } from './Attach';

interface Props {
  focused?: string;
  handles: string[];
  onRun(command: Command): void;
  notice?: string;
  /** Uploaded and waiting to go out with the next message. */
  attached: Attachment[];
  onAttach(files: FileList | File[]): void;
  onDiscard(id: string): void;
  uploading?: boolean;
}

/**
 * One line to drive the whole crew.
 *
 * History on the arrow keys, tab completion for handles, and a hint strip that
 * shows the grammar until you know it. `/` and `@` both open the completion
 * list, so the operator never has to remember which agents are called what.
 */
export function CommandBar({
  focused,
  handles,
  onRun,
  notice,
  attached,
  onAttach,
  onDiscard,
  uploading,
}: Props): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1);
  const [showHelp, setShowHelp] = useState(false);

  // A single keystroke should reach the command line from anywhere on the page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typingElsewhere =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.classList.contains('xterm-helper-textarea');

      if (typingElsewhere) return;

      if (event.key === '/' || event.key === '@') {
        event.preventDefault();
        setValue((current) => current + event.key);
        input.current?.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A screenshot pasted anywhere on the page is meant for the crew. Dropping a
  // file is the same intent with a mouse.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length > 0) {
        event.preventDefault();
        onAttach(files);
      }
    };

    const onDrop = (event: DragEvent): void => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      onAttach(files);
    };

    const swallow = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };

    window.addEventListener('paste', onPaste);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragover', swallow);

    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragover', swallow);
    };
  }, [onAttach]);

  const suggestions =
    value.startsWith('@') && !value.includes(' ')
      ? handles.filter((handle) => handle.startsWith(value.slice(1)))
      : [];

  /** Where the attached files land if enter is pressed now. */
  const destination = value.startsWith('@')
    ? value.slice(1).split(' ')[0] || 'nobody yet'
    : value.startsWith('/all') || value.startsWith('/say')
      ? 'everyone'
      : (focused ?? 'everyone');

  const submit = (): void => {
    const text = value.trim();
    const carrying = attached.length > 0;

    if (!text) {
      // Files and nothing said still have to be addressed, and a subject on
      // its own is a perfectly good message.
      if (carrying) onRun(parseCommand(focused ? `@${focused} have a look` : '/all have a look', focused));
      return;
    }

    // Nobody can type a picture into a terminal. With files waiting, plain
    // text becomes a message to the focused agent rather than keystrokes.
    const addressed =
      carrying && !text.startsWith('@') && !text.startsWith('/')
        ? focused
          ? `@${focused} ${text}`
          : `/all ${text}`
        : text;

    const command = parseCommand(addressed, focused);
    onRun(command);

    if (command.kind === 'help') setShowHelp(true);
    else setShowHelp(false);

    setHistory((current) => [text, ...current].slice(0, 60));
    setCursor(-1);
    setValue('');
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
      return;
    }

    if (event.key === 'Tab' && suggestions[0]) {
      event.preventDefault();
      setValue(`@${suggestions[0]} `);
      return;
    }

    if (event.key === 'ArrowUp' && history.length > 0) {
      event.preventDefault();
      const next = Math.min(cursor + 1, history.length - 1);
      setCursor(next);
      setValue(history[next] ?? '');
      return;
    }

    if (event.key === 'ArrowDown' && cursor >= 0) {
      event.preventDefault();
      const next = cursor - 1;
      setCursor(next);
      setValue(next < 0 ? '' : (history[next] ?? ''));
      return;
    }

    if (event.key === 'Escape') {
      setValue('');
      setShowHelp(false);
      input.current?.blur();
    }
  };

  const target = value.startsWith('@')
    ? 'message'
    : value.startsWith('/')
      ? 'command'
      : focused
        ? focused
        : 'nowhere';

  return (
    <div className="commandbar">
      <Tray files={attached} destination={destination} onDiscard={onDiscard} />

      {showHelp ? (
        <div className="cmd-help">
          {COMMAND_HELP.map(([syntax, meaning]) => (
            <div key={syntax}>
              <code>{syntax}</code>
              <span>{meaning}</span>
            </div>
          ))}
        </div>
      ) : null}

      {suggestions.length > 0 ? (
        <div className="cmd-suggest">
          {suggestions.map((handle) => (
            <button key={handle} className="ghost" onClick={() => setValue(`@${handle} `)}>
              @{handle}
            </button>
          ))}
          <span className="hint">tab to complete</span>
        </div>
      ) : null}

      <div className="cmd-row">
        <span className={`cmd-target${target === 'nowhere' ? ' none' : ''}`}>{target}</span>

        <input
          ref={input}
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder={
            attached.length > 0
              ? `say something about the ${attached.length === 1 ? 'file' : 'files'}, then enter`
              : focused
                ? `type into ${focused}, or @handle to message, / for commands`
                : 'click a terminal to type into it, or @handle to message, / for commands'
          }
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={onKeyDown}
        />

        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            if (event.target.files) onAttach(event.target.files);
            event.target.value = '';
          }}
        />
        <button
          className="ghost"
          onClick={() => picker.current?.click()}
          title="Attach a picture or a file. Pasting or dropping one anywhere does the same."
          type="button"
        >
          {uploading ? 'uploading' : '+ file'}
        </button>

        <button className="ghost" onClick={() => setShowHelp((current) => !current)} title="Grammar">
          ?
        </button>
        <button className="primary" onClick={submit}>
          send
        </button>
      </div>

      {notice ? <div className="cmd-notice">{notice}</div> : null}
    </div>
  );
}
