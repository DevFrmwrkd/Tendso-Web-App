/** Loads the editor's own catalog, schema and field filter, so the check asks the same questions the editor does. */
import path from 'node:path';
import { build } from 'esbuild';

export async function loadEditor(root) {
  const result = await build({
    stdin: {
      contents: `export { ALL_TEMPLATES } from './templateCatalog';
        export { GENERIC_CONTENT_SCHEMA, GROUP_BLOCK, isSchemaEditablePath } from './genericContentSchema';
        export { groupsForTemplate } from './templateGroups';`,
      resolveDir: path.join(root, 'components/editor'), loader: 'ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}

/** `services.items.2.title` -> `services.items.N.title`, the spelling the generated field list uses. */
export const normalizePath = value => value.replace(/\.\d+(?=\.|$)/g, '.N');

/** Every path an admin can type into for this design, link targets included, when no value is stored yet. */
export function offeredPaths(editor, code) {
  const paths = new Set();
  for (const group of editor.groupsForTemplate(code, () => false, () => false)) for (const field of group.fields) {
    if (field.kind === 'list') {
      for (const item of field.itemFields) paths.add([field.path, 'N', item.path].filter(Boolean).join('.'));
    } else {
      paths.add(field.path);
      if (field.hrefPath) paths.add(field.hrefPath);
    }
  }
  return paths;
}
