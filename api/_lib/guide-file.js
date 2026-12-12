/**
 * Read a house guide Kyle uploads or pastes. PDF and DOCX are
 * turned into plain text on the server. Nothing is saved and
 * nothing is sent to the model from here.
 */

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 100_000;

export async function textFromUpload({ filename = '', data_base64 = '', text = '' } = {}) {
  if (typeof text === 'string' && text.trim()) {
    return text.replace(/\u0000/g, '').slice(0, MAX_CHARS);
  }

  if (!data_base64 || typeof data_base64 !== 'string') {
    const error = new Error('Paste the guide or choose a PDF, Word, or text file.');
    error.status = 400;
    throw error;
  }

  let buffer;
  try {
    buffer = Buffer.from(data_base64, 'base64');
  } catch {
    const error = new Error('That file could not be read.');
    error.status = 400;
    throw error;
  }

  if (!buffer.length) {
    const error = new Error('That file was empty.');
    error.status = 400;
    throw error;
  }
  if (buffer.length > MAX_BYTES) {
    const error = new Error('That file is over 2 MB. Paste the text instead, or split the guide.');
    error.status = 400;
    throw error;
  }

  const name = String(filename || '').toLowerCase();
  let extracted = '';

  if (name.endsWith('.docx')) {
    const mod = await import('mammoth');
    const mammoth = mod.default || mod;
    const result = await mammoth.extractRawText({ buffer });
    extracted = result.value || '';
  } else if (name.endsWith('.pdf')) {
    const { extractText } = await import('unpdf');
    const { text: pdfText } = await extractText(new Uint8Array(buffer), { mergePages: true });
    extracted = Array.isArray(pdfText) ? pdfText.join('\n\n') : String(pdfText || '');
  } else if (
    name.endsWith('.txt')
    || name.endsWith('.md')
    || name.endsWith('.markdown')
    || !name.includes('.')
  ) {
    extracted = buffer.toString('utf8');
  } else {
    const error = new Error('Use a PDF, DOCX, or plain text / markdown file.');
    error.status = 400;
    throw error;
  }

  extracted = extracted.replace(/\u0000/g, '').trim();
  if (!extracted) {
    const error = new Error('No text could be read from that file.');
    error.status = 400;
    throw error;
  }
  return extracted.slice(0, MAX_CHARS);
}
