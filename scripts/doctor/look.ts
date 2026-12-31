// The only file of the machine doctor that touches the disk. It only reads. `text` and `bytes` open a
// file, and collect.ts never gives them the path of a key, a token or a login: for those there is
// `stat`, which says owner, mode, size and date and does not open anything.
import { accessSync, constants, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { blocked, got, type Got, type Stat } from './types.ts';

/** No file that the doctor reads is near this size. */
const MOST_BYTES = 16 * 1024 * 1024;

export interface Look {
  /** What is in a file; null when there is no such file. */
  bytes(path: string): Got<Buffer | null>;
  text(path: string): Got<string | null>;
  /** The names in a folder; null when there is no such folder. */
  names(path: string): Got<string[] | null>;
  /** About the path itself: a link is a link. */
  stat(path: string): Got<Stat>;
  /** Where the path ends after every link; null when nothing is there. */
  real(path: string): Got<string | null>;
  /** Whether this user can list or enter a folder. */
  canEnter(path: string): boolean;
}

/** Runs a read. Its error never goes further than this: only whether something was there. */
function attempt<T>(read: () => T): Got<T | null> {
  try {
    return got(read());
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? got(null) : blocked('file');
  }
}

function bytes(path: string): Got<Buffer | null> {
  return attempt(() => {
    // Opening a pipe would wait for ever, and a device can do anything.
    const s = statSync(path);
    if (!s.isFile() || s.size > MOST_BYTES) throw new Error('not a file that the doctor reads');
    return readFileSync(path);
  });
}

export const disk: Look = {
  bytes,
  text: (path) => {
    const b = bytes(path);
    return b.got ? got(b.value === null ? null : b.value.toString('utf8')) : b;
  },
  names: (path) => attempt(() => readdirSync(path).sort()),
  stat: (path) => attempt(() => {
    const s = lstatSync(path);
    const kind = s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : s.isFile() ? 'file' : 'other';
    return { kind, uid: s.uid, gid: s.gid, mode: s.mode & 0o7777, changed: s.mtimeMs };
  }),
  // The system's own: the other one takes a link to a name that is not valid text for a dead link.
  real: (path) => attempt(() => realpathSync.native(path)),
  canEnter: (path) => [constants.R_OK, constants.X_OK].some((how) => {
    try {
      accessSync(path, how);
      return true;
    } catch {
      return false;
    }
  }),
};
