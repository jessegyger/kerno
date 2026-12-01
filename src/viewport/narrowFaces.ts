import * as THREE from 'three';

/**
 * A tool raycasts the whole solid group, and three tests geometry whether or not it is
 * visible. To let a tool see exactly one face — the one picked off the face stack — the
 * other faces have to leave the group for the moment the click is delivered.
 *
 * Children are matched by identity, never by name: a kernel face often has no name, so a
 * name key would keep or drop the wrong meshes.
 */
export function keepOnlyChild(group: THREE.Object3D, keep: THREE.Object3D | null): () => void {
  if (!keep) return () => {};
  const parked: { child: THREE.Object3D; index: number }[] = [];
  const children = [...group.children];
  children.forEach((child, index) => {
    if (child !== keep) parked.push({ child, index });
  });
  for (const entry of parked) group.remove(entry.child);
  return () => {
    for (const entry of parked.sort((a, b) => a.index - b.index)) group.add(entry.child);
  };
}
