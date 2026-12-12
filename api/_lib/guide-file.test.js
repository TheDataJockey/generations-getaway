import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textFromUpload } from './guide-file.js';

test('pasted guide text is returned and a wrong file type is refused', async () => {
  const text = await textFromUpload({ text: '# Parking\nUse the driveway.' });
  assert.match(text, /driveway/);

  await assert.rejects(
    () => textFromUpload({ filename: 'guide.doc', data_base64: Buffer.from('not a word file').toString('base64') }),
    /PDF, DOCX, or plain text/
  );
});
