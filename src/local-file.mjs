// The one reader for files of a candidate's repository (enrichment and stack
// detection). A name like README.md may be a link to anything, so it opens only
// a regular file whose real path stays inside the repository and is not a
// dotfile: .env and its kin are never opened, linked or not.

import { realpathSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { relative, isAbsolute, basename } from "node:path";

export function readLocal(root, path, cap = 64 * 1024) {
  let real, top;
  try {
    real = realpathSync(path);
    top = realpathSync(root);
  } catch {
    return null;
  }
  const rel = relative(top, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  if (basename(real).startsWith(".") || basename(path).startsWith(".")) return null;
  let fd;
  try {
    if (!statSync(real).isFile()) return null;
    fd = openSync(real, "r");
    const buf = Buffer.alloc(cap);
    const n = readSync(fd, buf, 0, cap, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
