import { useState } from 'react';

/** Where each file of an upload is: the one part of it the recorder cannot know. */
export function FilePaths({
  names,
  files,
  unresolved,
  onChange,
}: {
  names: readonly string[];
  files: readonly string[];
  /** Some file has no path yet, and holds its name in place of one. */
  unresolved: boolean;
  onChange: (files: string[]) => void;
}) {
  // Kept here until a field is left, since each update carries every path.
  const [paths, setPaths] = useState(() =>
    names.map((name, index) => {
      const file = files[index] ?? '';
      return unresolved && file === name ? '' : file;
    }),
  );
  const save = (): void => {
    if (paths.some((path, index) => path !== (files[index] ?? ''))) onChange(paths);
  };
  return names.map((name, index) => (
    <input
      // biome-ignore lint/suspicious/noArrayIndexKey: two files can share a name, and the list never reorders
      key={index}
      aria-label={`path to ${name}`}
      className="value"
      placeholder={`path to ${name}`}
      value={paths[index]}
      onChange={(e) => setPaths(paths.map((path, i) => (i === index ? e.target.value : path)))}
      onBlur={save}
    />
  ));
}
