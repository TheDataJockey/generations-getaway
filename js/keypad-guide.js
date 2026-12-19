/**
 * FILE: js/keypad-guide.js
 * Shared Yale Assure Lock 2 keypad guide — HTML preview and
 * client-side 1200×1400 PNG export. No serverless function.
 *
 * Sample values only in this file: first name "Alex", PIN "1234".
 */

export const GUIDE_WIDTH = 1200;
export const GUIDE_HEIGHT = 1400;
export const SAMPLE_PIN = '1234';
export const SAMPLE_FIRST_NAME = 'Alex';

export const PALETTE = Object.freeze({
  navyDeep: '#0D1B2E',
  navyMid: '#13243F',
  cream: '#F4F7FB',
  sky: '#A8C4E0',
  muted: '#7A90AE',
  blue: '#2E5FA3',
  blueLight: '#5B8DD9',
  gold: '#F2B233',
  goldDeep: '#C8860D',
  green: '#2E7D32',
  greenSoft: '#7ED68A',
});

export const KEYPAD = Object.freeze({
  width: 440,
  height: 640,
  keySize: 92,
  logo: Object.freeze({ left: 176, top: 48, size: 88 }),
  keys: Object.freeze({
    '1': Object.freeze({ left: 64, top: 159 }),
    '2': Object.freeze({ left: 174, top: 159 }),
    '3': Object.freeze({ left: 284, top: 159 }),
    '4': Object.freeze({ left: 64, top: 279 }),
    '5': Object.freeze({ left: 174, top: 279 }),
    '6': Object.freeze({ left: 284, top: 279 }),
    '7': Object.freeze({ left: 64, top: 399 }),
    '8': Object.freeze({ left: 174, top: 399 }),
    '9': Object.freeze({ left: 284, top: 399 }),
    gear: Object.freeze({ left: 64, top: 519 }),
    '0': Object.freeze({ left: 174, top: 519 }),
    check: Object.freeze({ left: 284, top: 519 }),
  }),
});

const PIN_RE = /^\d{4,8}$/;

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function normalizePin(pin) {
  const digits = String(pin ?? '').replace(/\D/g, '');
  return PIN_RE.test(digits) ? digits : '';
}

export function normalizeFirstName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
}

export function headingFor(firstName) {
  const name = normalizeFirstName(firstName);
  return name ? `Welcome, ${name}!` : 'Front Door Keypad Guide';
}

export function pinCaption({ sample = false } = {}) {
  return sample ? 'Sample door code' : 'Your door code';
}

export function sampleNotice() {
  return 'Sample code: 1234 — your personal door code is sent before check-in';
}

export function buildPressSequence(pin) {
  const digits = normalizePin(pin);
  if (!digits) return [];
  const steps = [{ order: 1, target: 'logo', kind: 'wake', label: 'Yale' }];
  digits.split('').forEach((digit, index) => {
    steps.push({
      order: index + 2,
      target: digit,
      kind: 'digit',
      digit,
      label: digit,
    });
  });
  steps.push({
    order: digits.length + 2,
    target: 'check',
    kind: 'confirm',
    label: '✓',
  });
  return steps;
}

export function highlightedKeys(pin) {
  return [...new Set(normalizePin(pin).split('').filter(Boolean))];
}

export function repeatHints(pin) {
  const digits = normalizePin(pin);
  if (!digits) return [];
  const hints = [];
  const seen = new Set();

  let i = 0;
  while (i < digits.length) {
    let j = i + 1;
    while (j < digits.length && digits[j] === digits[i]) j += 1;
    const run = j - i;
    if (run >= 2) {
      hints.push(run === 2 ? `Press ${digits[i]} twice` : `Press ${digits[i]} ${run} times`);
      seen.add(digits[i]);
    }
    i = j;
  }

  const counts = {};
  for (const digit of digits) counts[digit] = (counts[digit] || 0) + 1;
  for (const [digit, count] of Object.entries(counts)) {
    if (count >= 2 && !seen.has(digit)) {
      hints.push(count === 2 ? `Press ${digit} twice` : `Press ${digit} ${count} times`);
    }
  }
  return hints;
}

function targetBox(target) {
  if (target === 'logo') {
    return { left: KEYPAD.logo.left, top: KEYPAD.logo.top, size: KEYPAD.logo.size };
  }
  const key = KEYPAD.keys[target];
  if (!key) return null;
  return { left: key.left, top: key.top, size: KEYPAD.keySize };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function slotsForTarget(target, count) {
  const box = targetBox(target);
  if (!box || count < 1) return [];
  const size = target === 'logo' ? 54 : 46;
  const gap = 6;
  const slots = [];

  if (count === 1) {
    if (target === 'logo') {
      slots.push({
        left: box.left + box.size / 2 - size / 2,
        top: box.top - size - 1,
        size,
      });
    } else {
      let left = box.left + box.size - size + 10;
      let top = box.top - Math.round(size * 0.48);
      left = clamp(left, 0, KEYPAD.width - size);
      top = clamp(top, -8, KEYPAD.height - size);
      slots.push({ left, top, size });
    }
    return slots;
  }

  const perRow = Math.min(count, 3);
  const rows = Math.ceil(count / perRow);
  for (let i = 0; i < count; i += 1) {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const rowCount = row === rows - 1 ? count - row * perRow : perRow;
    const rowWidth = rowCount * size + (rowCount - 1) * gap;
    const startLeft = box.left + box.size / 2 - rowWidth / 2;
    const top = box.top - Math.round(size * 0.42) - (rows - 1 - row) * (size + gap);
    slots.push({
      left: clamp(startLeft + col * (size + gap), 0, KEYPAD.width - size),
      top: clamp(top, -8, KEYPAD.height - size),
      size,
    });
  }
  return slots;
}

export function badgesOverlap(a, b) {
  return !(
    a.left + a.size <= b.left ||
    b.left + b.size <= a.left ||
    a.top + a.size <= b.top ||
    b.top + b.size <= a.top
  );
}

export function placeBadges(pin) {
  const sequence = buildPressSequence(pin);
  if (!sequence.length) return [];

  const grouped = new Map();
  for (const step of sequence) {
    if (!grouped.has(step.target)) grouped.set(step.target, []);
    grouped.get(step.target).push(step);
  }

  const badges = [];
  for (const [target, steps] of grouped) {
    const slots = slotsForTarget(target, steps.length);
    steps.forEach((step, index) => {
      const slot = slots[index];
      const tone = step.kind === 'wake' ? 'wake' : step.kind === 'confirm' ? 'confirm' : 'digit';
      badges.push({
        order: step.order,
        target,
        kind: step.kind,
        tone,
        left: slot.left,
        top: slot.top,
        size: slot.size,
        color: tone === 'wake' ? PALETTE.blue : tone === 'confirm' ? PALETTE.green : PALETTE.goldDeep,
      });
    });
  }

  return badges.sort((a, b) => a.order - b.order);
}

export function anyBadgesOverlap(badges) {
  for (let i = 0; i < badges.length; i += 1) {
    for (let j = i + 1; j < badges.length; j += 1) {
      if (badgesOverlap(badges[i], badges[j])) return true;
    }
  }
  return false;
}

export function filenameFor({ firstName } = {}) {
  const name = normalizeFirstName(firstName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return name ? `generations-getaway-keypad-${name}.png` : 'generations-getaway-keypad-guide.png';
}

function keyMarkup(digit, highlighted) {
  const pos = KEYPAD.keys[digit];
  const cls = highlighted ? 'kg-key kg-hl' : 'kg-key kg-dim';
  let inner = digit;
  if (digit === 'gear') {
    inner = '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="#E6EBF2" stroke-width="1.7" stroke-linejoin="round"><circle cx="12" cy="12" r="3.1"/><path d="M12 2.6l1.3 2.3 2.6-.5.6 2.6 2.5 1-.9 2.5 1.8 2-1.8 2 .9 2.5-2.5 1-.6 2.6-2.6-.5L12 21.4l-1.3-2.3-2.6.5-.6-2.6-2.5-1 .9-2.5-1.8-2 1.8-2-.9-2.5 2.5-1 .6-2.6 2.6.5z"/></svg>';
  } else if (digit === 'check') {
    inner = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="#E6EBF2" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>';
  }
  return `<div class="${cls}" style="left:${pos.left}px;top:${pos.top}px">${inner}</div>`;
}

export function keypadGuideMarkup(options = {}) {
  const sample = !!options.sample;
  const pin = normalizePin(sample ? SAMPLE_PIN : options.pin);
  if (!pin) return '';
  const firstName = sample ? '' : normalizeFirstName(options.firstName);
  const heading = sample ? 'Front Door Keypad Guide' : headingFor(firstName);
  const digits = pin.split('');
  const highlighted = new Set(highlightedKeys(pin));
  highlighted.add('check');
  const badges = placeBadges(pin);
  const hints = repeatHints(pin);
  const sequence = buildPressSequence(pin).filter((step) => step.kind === 'digit');
  const pinBoxes = digits.map((digit) => `<span>${escapeHtml(digit)}</span>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'gear', '0', 'check']
    .map((digit) => keyMarkup(digit, highlighted.has(digit)))
    .join('');
  const badgeHtml = badges.map((badge) => (
    `<div class="kg-badge kg-${badge.tone}" style="left:${badge.left}px;top:${badge.top}px;width:${badge.size}px;height:${badge.size}px;background:${badge.color};font-size:${badge.size > 50 ? 28 : 24}px">${badge.order}</div>`
  )).join('');
  const seqHtml = sequence.map((step, index) => (
    `${index ? '<div class="kg-ar">›</div>' : ''}<div class="kg-g"><div class="kg-o">${step.order}</div><div class="kg-k">${escapeHtml(step.digit)}</div></div>`
  )).join('');
  const hintHtml = hints.length ? `<div class="kg-twice">${hints.map(escapeHtml).join(' · ')}</div>` : '';
  const notice = sample
    ? `<p class="kg-sample-note">${escapeHtml(sampleNotice())}</p>`
    : '';

  return `
    <div class="kg-guide" data-pin-length="${digits.length}">
      <div class="kg-hdr">
        <div class="kg-brand">
          <img src="/assets/logo.png" alt="Generations Getaway"/>
          <div class="kg-bn">Generations Getaway</div>
        </div>
        <h1>${escapeHtml(heading)}</h1>
        <div class="kg-sub">How to unlock the front door · Yale Assure Lock 2</div>
        <div class="kg-pinrow">
          <div class="kg-pinlbl">${escapeHtml(pinCaption({ sample }))}</div>
          <div class="kg-pin">${pinBoxes}</div>
        </div>
        ${notice}
      </div>
      <div class="kg-main">
        <div class="kg-padwrap">
          <div class="kg-pad"></div>
          <div class="kg-logo">Yale</div>
          ${keys}
          ${badgeHtml}
        </div>
        <div class="kg-steps">
          <div class="kg-step">
            <div class="kg-sn" style="background:${PALETTE.blue}">1</div>
            <div>
              <div class="kg-st">Press the <span style="color:${PALETTE.sky}">Yale</span> logo</div>
              <div class="kg-sd">It’s the round button at the top. The keypad lights up.</div>
            </div>
          </div>
          <div class="kg-step">
            <div class="kg-sn" style="background:${PALETTE.goldDeep}">2</div>
            <div>
              <div class="kg-st">Enter ${sample ? 'the sample code' : 'your code'}: ${digits.map(escapeHtml).join(' · ')}</div>
              <div class="kg-seq">${seqHtml}</div>
              ${hintHtml}
            </div>
          </div>
          <div class="kg-step">
            <div class="kg-sn" style="background:${PALETTE.green}">3</div>
            <div>
              <div class="kg-st">Press the <svg style="vertical-align:-6px" viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="${PALETTE.greenSoft}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg> checkmark</div>
              <div class="kg-sd">It’s the bottom-right button. The door unlocks.</div>
            </div>
          </div>
        </div>
      </div>
      <div class="kg-foot">
        <div class="kg-f"><span class="kg-t">Locking up</span><b>To lock the door from outside,</b> press the Yale logo at the top.</div>
        <div class="kg-f"><span class="kg-t">Guest guide</span><b>generationsgetawayfl.com/welcome.html</b><br>Sign in with the last name and portal PIN from your confirmation email.</div>
      </div>
    </div>
  `;
}

export function mountKeypadGuide(container, options = {}) {
  if (!container) return () => {};
  const markup = keypadGuideMarkup(options);
  if (!markup) {
    container.innerHTML = '<p class="kg-empty">Enter a 4 to 8 digit door code to preview the guide.</p>';
    return () => {};
  }
  container.innerHTML = `<div class="kg-scale-wrap">${markup}</div>`;
  const wrap = container.querySelector('.kg-scale-wrap');
  const guide = container.querySelector('.kg-guide');
  const fit = () => {
    if (options.nativeSize) {
      wrap.style.width = `${GUIDE_WIDTH}px`;
      wrap.style.height = `${GUIDE_HEIGHT}px`;
      guide.style.transform = 'none';
      return;
    }
    const width = wrap.clientWidth || GUIDE_WIDTH;
    const scale = Math.min(1, width / GUIDE_WIDTH);
    guide.style.transform = `scale(${scale})`;
    wrap.style.height = `${GUIDE_HEIGHT * scale}px`;
  };
  fit();
  let observer = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(fit);
    observer.observe(wrap);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', fit);
  }
  return () => {
    observer?.disconnect();
    if (!observer && typeof window !== 'undefined') window.removeEventListener('resize', fit);
  };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load the logo.'));
    img.src = src;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCircle(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.closePath();
}

async function ensureFonts() {
  if (typeof document === 'undefined' || !document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load('500 76px "Cormorant Garamond"'),
      document.fonts.load('600 40px "Cormorant Garamond"'),
      document.fonts.load('500 24px Montserrat'),
      document.fonts.load('600 30px Montserrat'),
      document.fonts.load('700 28px Montserrat'),
    ]);
    await document.fonts.ready;
  } catch {
    /* Fall back to the fonts already available. */
  }
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) current = next;
    else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function renderKeypadGuideCanvas(options = {}) {
  const sample = !!options.sample;
  const pin = normalizePin(sample ? SAMPLE_PIN : options.pin);
  if (!pin) throw new Error('Enter a 4 to 8 digit door code.');
  const firstName = sample ? '' : normalizeFirstName(options.firstName);
  const heading = sample ? 'Front Door Keypad Guide' : headingFor(firstName);
  const digits = pin.split('');
  const highlighted = new Set(highlightedKeys(pin));
  highlighted.add('check');
  const badges = placeBadges(pin);
  const hints = repeatHints(pin);
  const sequence = buildPressSequence(pin).filter((step) => step.kind === 'digit');

  await ensureFonts();

  const canvas = document.createElement('canvas');
  canvas.width = GUIDE_WIDTH;
  canvas.height = GUIDE_HEIGHT;
  const ctx = canvas.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, 0, GUIDE_HEIGHT);
  bg.addColorStop(0, PALETTE.navyDeep);
  bg.addColorStop(0.55, PALETTE.navyMid);
  bg.addColorStop(1, PALETTE.navyDeep);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, GUIDE_WIDTH, GUIDE_HEIGHT);

  try {
    const logo = await loadImage('/assets/logo.png');
    ctx.drawImage(logo, 478, 50, 92, 92);
  } catch {
    /* Logo is decorative; the rest of the guide still exports. */
  }

  ctx.fillStyle = PALETTE.sky;
  ctx.font = '400 40px "Cormorant Garamond", serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('GENERATIONS GETAWAY', 588, 96);

  ctx.fillStyle = PALETTE.cream;
  ctx.font = '500 76px "Cormorant Garamond", serif';
  ctx.textAlign = 'center';
  ctx.fillText(heading, GUIDE_WIDTH / 2, 196);

  ctx.fillStyle = PALETTE.sky;
  ctx.font = '400 24px Montserrat, sans-serif';
  ctx.fillText('How to unlock the front door · Yale Assure Lock 2', GUIDE_WIDTH / 2, 248);

  ctx.fillStyle = PALETTE.muted;
  ctx.font = '500 20px Montserrat, sans-serif';
  ctx.fillText(pinCaption({ sample }).toUpperCase(), GUIDE_WIDTH / 2, 292);

  const boxW = digits.length > 6 ? 58 : digits.length > 4 ? 66 : 74;
  const boxH = digits.length > 4 ? 78 : 88;
  const gap = 14;
  const rowW = digits.length * boxW + (digits.length - 1) * gap;
  let boxX = (GUIDE_WIDTH - rowW) / 2;
  const boxY = 312;
  digits.forEach((digit) => {
    roundRect(ctx, boxX, boxY, boxW, boxH, 12);
    ctx.fillStyle = 'rgba(46,95,163,0.22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(91,141,217,0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = PALETTE.cream;
    ctx.font = `500 ${digits.length > 4 ? 52 : 62}px "Cormorant Garamond", serif`;
    ctx.fillText(digit, boxX + boxW / 2, boxY + boxH / 2 + 2);
    boxX += boxW + gap;
  });

  if (sample) {
    ctx.fillStyle = PALETTE.gold;
    ctx.font = '600 20px Montserrat, sans-serif';
    ctx.fillText(sampleNotice(), GUIDE_WIDTH / 2, 424);
  }

  const padX = 70;
  const padY = sample ? 456 : 448;
  ctx.save();
  ctx.translate(padX, padY);

  const padGrad = ctx.createLinearGradient(0, 0, 440, 640);
  padGrad.addColorStop(0, '#2b2e33');
  padGrad.addColorStop(0.45, '#15171a');
  padGrad.addColorStop(1, '#0c0d0f');
  roundRect(ctx, 0, 0, 440, 640, 64);
  ctx.fillStyle = padGrad;
  ctx.fill();
  ctx.strokeStyle = '#3a3e45';
  ctx.lineWidth = 3;
  ctx.stroke();
  roundRect(ctx, 14, 14, 412, 612, 52);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const logoCx = KEYPAD.logo.left + KEYPAD.logo.size / 2;
  const logoCy = KEYPAD.logo.top + KEYPAD.logo.size / 2;
  drawCircle(ctx, logoCx, logoCy, KEYPAD.logo.size / 2 + 12);
  ctx.fillStyle = 'rgba(91,141,217,0.18)';
  ctx.fill();
  drawCircle(ctx, logoCx, logoCy, KEYPAD.logo.size / 2);
  ctx.fillStyle = '#141619';
  ctx.fill();
  ctx.strokeStyle = '#d7dde6';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.strokeStyle = PALETTE.blueLight;
  ctx.lineWidth = 4;
  drawCircle(ctx, logoCx, logoCy, KEYPAD.logo.size / 2 + 8);
  ctx.stroke();
  ctx.fillStyle = PALETTE.cream;
  ctx.font = '600 27px "Cormorant Garamond", serif';
  ctx.fillText('Yale', logoCx, logoCy + 1);

  const drawKey = (id) => {
    const pos = KEYPAD.keys[id];
    const cx = pos.left + KEYPAD.keySize / 2;
    const cy = pos.top + KEYPAD.keySize / 2;
    const on = highlighted.has(id);
    ctx.globalAlpha = on || id === 'gear' ? (on ? 1 : 0.5) : 0.5;
    if (on) {
      drawCircle(ctx, cx, cy, KEYPAD.keySize / 2 + 10);
      ctx.fillStyle = 'rgba(242,178,51,0.22)';
      ctx.fill();
    }
    const keyGrad = ctx.createRadialGradient(cx - 12, cy - 16, 8, cx, cy, 50);
    if (on) {
      keyGrad.addColorStop(0, '#4a3a16');
      keyGrad.addColorStop(1, '#241c0a');
    } else {
      keyGrad.addColorStop(0, '#2c3036');
      keyGrad.addColorStop(1, '#15171a');
    }
    drawCircle(ctx, cx, cy, KEYPAD.keySize / 2);
    ctx.fillStyle = keyGrad;
    ctx.fill();
    ctx.strokeStyle = on ? PALETTE.gold : '#c9d0da';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = on ? '#fff' : '#E6EBF2';
    ctx.font = '400 42px Montserrat, sans-serif';
    if (id === 'gear') {
      ctx.strokeStyle = '#E6EBF2';
      ctx.lineWidth = 2;
      drawCircle(ctx, cx, cy, 8);
      ctx.stroke();
    } else if (id === 'check') {
      ctx.strokeStyle = '#E6EBF2';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 16, cy + 1);
      ctx.lineTo(cx - 5, cy + 13);
      ctx.lineTo(cx + 18, cy - 14);
      ctx.stroke();
    } else {
      ctx.fillText(id, cx, cy + 1);
    }
    ctx.globalAlpha = 1;
  };

  ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'gear', '0', 'check'].forEach(drawKey);

  badges.forEach((badge) => {
    const cx = badge.left + badge.size / 2;
    const cy = badge.top + badge.size / 2;
    drawCircle(ctx, cx, cy, badge.size / 2);
    ctx.fillStyle = badge.color;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${badge.size > 50 ? 28 : 24}px Montserrat, sans-serif`;
    ctx.fillText(String(badge.order), cx, cy + 1);
  });
  ctx.restore();

  const stepsX = 566;
  let stepsY = padY + 4;
  const stepW = 564;
  const drawStep = (num, color, title, bodyLines, extraHeight = 0) => {
    const height = 118 + extraHeight;
    roundRect(ctx, stepsX, stepsY, stepW, height, 18);
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(91,141,217,0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    drawCircle(ctx, stepsX + 51, stepsY + 51, 29);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '700 30px Montserrat, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(num), stepsX + 51, stepsY + 52);
    ctx.textAlign = 'left';
    ctx.fillStyle = PALETTE.cream;
    ctx.font = '600 28px Montserrat, sans-serif';
    ctx.fillText(title, stepsX + 96, stepsY + 42);
    ctx.fillStyle = PALETTE.sky;
    ctx.font = '400 20px Montserrat, sans-serif';
    bodyLines.forEach((line, i) => ctx.fillText(line, stepsX + 96, stepsY + 78 + i * 26));
    stepsY += height + 22;
    return height;
  };

  drawStep(1, PALETTE.blue, 'Press the Yale logo', ['It’s the round button at the top.', 'The keypad lights up.']);

  const seqTop = stepsY;
  const seqHeight = 168 + (hints.length ? 28 : 0) + (digits.length > 4 ? 70 : 0);
  roundRect(ctx, stepsX, seqTop, stepW, seqHeight, 18);
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(91,141,217,0.28)';
  ctx.stroke();
  drawCircle(ctx, stepsX + 51, seqTop + 51, 29);
  ctx.fillStyle = PALETTE.goldDeep;
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = '700 30px Montserrat, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('2', stepsX + 51, seqTop + 52);
  ctx.textAlign = 'left';
  ctx.fillStyle = PALETTE.cream;
  ctx.font = '600 26px Montserrat, sans-serif';
  ctx.fillText(`Enter ${sample ? 'the sample code' : 'your code'}: ${digits.join(' · ')}`, stepsX + 96, seqTop + 42);

  let seqX = stepsX + 96;
  let seqY = seqTop + 78;
  sequence.forEach((step, index) => {
    if (index && seqX + 110 > stepsX + stepW - 24) {
      seqX = stepsX + 96;
      seqY += 78;
    }
    drawCircle(ctx, seqX + 21, seqY + 8, 16);
    ctx.fillStyle = PALETTE.goldDeep;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '700 16px Montserrat, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(step.order), seqX + 21, seqY + 9);
    drawCircle(ctx, seqX + 30, seqY + 48, 24);
    ctx.fillStyle = '#241c0a';
    ctx.fill();
    ctx.strokeStyle = PALETTE.gold;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = PALETTE.cream;
    ctx.font = '400 26px Montserrat, sans-serif';
    ctx.fillText(step.digit, seqX + 30, seqY + 49);
    ctx.textAlign = 'left';
    seqX += 70;
    if (index < sequence.length - 1) {
      ctx.fillStyle = PALETTE.muted;
      ctx.font = '400 28px Montserrat, sans-serif';
      ctx.fillText('›', seqX - 18, seqY + 50);
    }
  });
  if (hints.length) {
    ctx.fillStyle = PALETTE.gold;
    ctx.font = '600 20px Montserrat, sans-serif';
    ctx.fillText(hints.join(' · '), stepsX + 96, seqTop + seqHeight - 22);
  }
  stepsY = seqTop + seqHeight + 22;

  drawStep(3, PALETTE.green, 'Press the checkmark', ['It’s the bottom-right button.', 'The door unlocks.']);

  ctx.strokeStyle = 'rgba(91,141,217,0.3)';
  ctx.beginPath();
  ctx.moveTo(70, 1236);
  ctx.lineTo(1130, 1236);
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = PALETTE.blueLight;
  ctx.font = '500 17px Montserrat, sans-serif';
  ctx.fillText('LOCKING UP', 70, 1266);
  ctx.fillText('GUEST GUIDE', 640, 1266);
  ctx.fillStyle = PALETTE.sky;
  ctx.font = '400 20px Montserrat, sans-serif';
  wrapText(ctx, 'To lock the door from outside, press the Yale logo at the top.', 520)
    .forEach((line, i) => ctx.fillText(line, 70, 1296 + i * 24));
  ctx.fillStyle = PALETTE.cream;
  ctx.font = '600 20px Montserrat, sans-serif';
  ctx.fillText('generationsgetawayfl.com/welcome.html', 640, 1296);
  ctx.fillStyle = PALETTE.sky;
  ctx.font = '400 18px Montserrat, sans-serif';
  wrapText(ctx, 'Sign in with the last name and portal PIN from your confirmation email.', 500)
    .forEach((line, i) => ctx.fillText(line, 640, 1324 + i * 22));

  return canvas;
}

export async function keypadGuideBlob(options = {}) {
  const canvas = await renderKeypadGuideCanvas(options);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not create the PNG.');
  return blob;
}

export async function downloadKeypadGuidePng(options = {}) {
  const blob = await keypadGuideBlob(options);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filenameFor(options);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return blob;
}

export function canCopyImage() {
  return typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
}

export async function copyKeypadGuidePng(options = {}) {
  if (!canCopyImage()) throw new Error('This browser cannot copy images.');
  const blob = await keypadGuideBlob(options);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return blob;
}
