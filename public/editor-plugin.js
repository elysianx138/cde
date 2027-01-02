import { createCodeMirrorEditor } from './vendor/cm6-editor.js';

export function activate({root, initialMode, changed, uploadAndInsertImages, attach, clear, own}) {
  const editor = createCodeMirrorEditor(root, {
    initialMode, onChange: changed, onImageFiles: uploadAndInsertImages,
  });
  own(() => { editor.destroy(); clear(); });
  attach(editor);
}
