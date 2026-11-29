import type { JSX } from 'react';

import { rawUrl } from '../api';
import type { Attachment } from '../types';

const IMAGE = /^image\/(png|jpeg|gif|webp)$/;

export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A square preview: the picture itself when it is one, its extension when not. */
export function Thumb({ file, onOpen }: { file: Attachment; onOpen?(): void }): JSX.Element {
  const label = file.name.includes('.') ? (file.name.split('.').pop() ?? 'file') : 'file';

  return (
    <button className="thumb" title={`${file.name} — ${size(file.bytes)}`} onClick={onOpen} type="button">
      {IMAGE.test(file.mediaType) ? (
        <img src={rawUrl(file.id)} alt={file.name} loading="lazy" />
      ) : (
        <span className="kind">{label.toUpperCase()}</span>
      )}
    </button>
  );
}

interface TrayProps {
  files: Attachment[];
  /** Where these will go when sent, so there is no surprise. */
  destination: string;
  onDiscard(id: string): void;
}

/**
 * What is attached, waiting to be sent.
 *
 * Uploads are held by the workspace the moment they are dropped, so this row is
 * the only thing that tells the operator a picture is going somewhere. It says
 * where, too, because a file goes to an agent as a path in a message and that
 * is worth seeing before it leaves.
 */
export function Tray({ files, destination, onDiscard }: TrayProps): JSX.Element | null {
  if (files.length === 0) return null;

  return (
    <div className="tray">
      <span className="tray-label">
        {files.length === 1 ? '1 file' : `${files.length} files`} <span className="arrow">→</span> {destination}
      </span>

      {files.map((file) => (
        <span className="chip" key={file.id}>
          <Thumb file={file} onOpen={() => window.open(rawUrl(file.id), '_blank', 'noopener,noreferrer')} />
          <span className="chip-name">{file.name}</span>
          <button className="chip-x" title="Remove" onClick={() => onDiscard(file.id)} type="button">
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

/** The attachments a message arrived with, under its body in the feed. */
export function Gallery({ files }: { files: Attachment[] }): JSX.Element | null {
  if (files.length === 0) return null;

  return (
    <div className="gallery">
      {files.map((file) => (
        <span className="gallery-item" key={file.id}>
          <Thumb file={file} onOpen={() => window.open(rawUrl(file.id), '_blank', 'noopener,noreferrer')} />
          <span className="gallery-name">
            {file.name}
            <em>{size(file.bytes)}</em>
          </span>
        </span>
      ))}
    </div>
  );
}
