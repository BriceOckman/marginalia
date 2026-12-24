import path from 'node:path';

/**
 * Path containment for values that arrive from the renderer (or from files
 * on disk the renderer could have influenced). Every library/folder/cache
 * path is built by joining an id onto a root; without a check, an id like
 * `../../settings` walks straight out of the root.
 */

/**
 * Resolve `target` and require it to be `root` itself or inside it.
 * Returns the resolved absolute path; throws otherwise. Uses
 * path.relative rather than startsWith, which a sibling like
 * `build-evil/` would slip past.
 */
export function assertInside(root, target) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  const rel = path.relative(resolvedRoot, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Path escapes its root: ${target}`);
  }
  return resolved;
}
