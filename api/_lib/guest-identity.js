/**
 * Customer numbers and duplicate guests.
 *
 * The uuid on guests.id stays the foreign key. customer_number
 * (GG-C-0001) is the human id shown in admin. A database trigger
 * assigns it on insert, from a sequence that only moves forward,
 * so a number is never reused — including after a merge.
 *
 * Email match (real address only) reuses the existing guest.
 * The shared Airbnb inbox and a blank address are not an email.
 * The same name with a different or blank email creates a new
 * guest and files the pair for review.
 */

import { isDeliverableGuestEmail, normalizeEmail } from './airbnb.js';

/** Remove an internal customer number from text a guest might see. */
export function redactCustomerNumber(text) {
  return String(text || '')
    .replace(/GG-C-\d+/gi, '')
    .replace(/customer_number/gi, 'a private field')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function nameKey(first, last) {
  const f = String(first || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const l = String(last || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!f || !l) return null;
  return `${f} ${l}`;
}

/** Stable pair order so (A,B) and (B,A) are one review row. */
export function orderedPair(idA, idB) {
  const a = String(idA || '');
  const b = String(idB || '');
  if (!a || !b || a === b) return null;
  return a < b ? [a, b] : [b, a];
}

/**
 * What to copy onto the guest whose customer number survives.
 * Their existing portal PIN wins. The other PIN is copied only
 * when the survivor has none, so a merge does not lock everyone out.
 * Same rule for the door code and a blank phone or email.
 */
export function fieldsToKeep(kept, dropped) {
  const patch = {};
  if (!kept?.pin_code && dropped?.pin_code) {
    patch.pin_code = dropped.pin_code;
    patch.pin_set_by_guest = !!dropped.pin_set_by_guest;
    if (dropped.pin_created_at) patch.pin_created_at = dropped.pin_created_at;
    if (dropped.pin_expires_at) patch.pin_expires_at = dropped.pin_expires_at;
    if (dropped.activated_at) patch.activated_at = dropped.activated_at;
    patch.is_active = true;
  }
  if (!kept?.door_pin && dropped?.door_pin) patch.door_pin = dropped.door_pin;
  if (!kept?.phone && dropped?.phone) patch.phone = dropped.phone;
  if (!isDeliverableGuestEmail(kept?.email) && isDeliverableGuestEmail(dropped?.email)) {
    patch.email = normalizeEmail(dropped.email);
  }
  return patch;
}

const GUEST_COLS = 'id, first_name, last_name, email, phone, customer_number, merged_into_guest_id, pin_code, door_pin, pin_set_by_guest, pin_created_at, pin_expires_at, activated_at, is_active';

function missingColumn(error, column) {
  const msg = `${error?.message || ''} ${error?.details || ''}`;
  return error?.code === 'PGRST204' || error?.code === '42703' || new RegExp(column, 'i').test(msg);
}

async function followMerge(supabase, row) {
  let current = row;
  for (let i = 0; i < 5 && current?.merged_into_guest_id; i++) {
    const { data, error } = await supabase
      .from('guests')
      .select(GUEST_COLS)
      .eq('id', current.merged_into_guest_id)
      .maybeSingle();
    if (error || !data) break;
    current = data;
  }
  return current;
}

export async function findGuestByEmail(supabase, email) {
  const real = isDeliverableGuestEmail(email) ? normalizeEmail(email) : null;
  if (!real) return null;

  let { data, error } = await supabase
    .from('guests')
    .select(GUEST_COLS)
    .ilike('email', real)
    .limit(5);

  if (error && missingColumn(error, 'customer_number|merged_into')) {
    ({ data, error } = await supabase
      .from('guests')
      .select('id, first_name, last_name, email, phone, pin_code, door_pin, is_active')
      .ilike('email', real)
      .limit(5));
  }
  if (error) throw error;
  const row = (data || []).find(g => normalizeEmail(g.email) === real);
  if (!row) return null;
  return followMerge(supabase, row);
}

export async function findGuestsByName(supabase, first, last, exceptId = null) {
  const key = nameKey(first, last);
  if (!key) return [];

  let { data, error } = await supabase
    .from('guests')
    .select('id, customer_number, first_name, last_name, merged_into_guest_id')
    .eq('name_key', key)
    .is('merged_into_guest_id', null)
    .limit(20);

  if (error && missingColumn(error, 'name_key|merged_into|customer_number')) {
    ({ data, error } = await supabase
      .from('guests')
      .select('id, first_name, last_name')
      .ilike('first_name', String(first).trim())
      .ilike('last_name', String(last).trim())
      .limit(20));
  }
  if (error) throw error;

  return (data || []).filter(g => {
    if (exceptId && String(g.id) === String(exceptId)) return false;
    if (g.merged_into_guest_id) return false;
    // Fallback path has no name_key, so ignore extra internal whitespace
    // only when the column was available. When it wasn't, ilike is enough.
    return g.name_key ? g.name_key === key : nameKey(g.first_name, g.last_name) === key;
  });
}

/**
 * Reuse a guest with this real email, or insert one.
 * Name matches are queued. They are not merged here.
 *
 * @returns {Promise<{guest?: object, created?: boolean, reused?: boolean, queued?: string[], error?: object}>}
 */
export async function saveGuest(supabase, { first_name, last_name, email, phone, extra = {} }) {
  const real = isDeliverableGuestEmail(email) ? normalizeEmail(email) : null;

  if (real) {
    const existing = await findGuestByEmail(supabase, real);
    if (existing) {
      if (phone && !existing.phone) {
        await supabase.from('guests').update({ phone }).eq('id', existing.id);
        existing.phone = phone;
      }
      return { guest: existing, created: false, reused: true, queued: [] };
    }
  }

  const matches = await findGuestsByName(supabase, first_name, last_name);
  const payload = {
    first_name: String(first_name || '').trim(),
    last_name: String(last_name || '').trim(),
    email: real,
    phone: phone || null,
    ...extra,
  };

  const { data, error } = await supabase
    .from('guests')
    .insert(payload)
    .select('*')
    .single();
  if (error) return { error };

  const queued = [];
  for (const other of matches) {
    const filed = await enqueueNameDuplicate(supabase, data.id, other.id);
    if (filed) queued.push(other.id);
  }
  return { guest: data, created: true, reused: false, queued };
}

/** File a same-name pair. A dismissed or already-open pair is left alone. */
export async function enqueueNameDuplicate(supabase, idA, idB) {
  const pair = orderedPair(idA, idB);
  if (!pair) return false;
  const { error } = await supabase.from('guest_duplicate_reviews').insert({
    guest_a_id: pair[0],
    guest_b_id: pair[1],
    status: 'open',
    match_reason: 'name',
  });
  if (!error) return true;
  if (error.code === '23505') return false;
  if (error.code === '42P01' || error.code === 'PGRST205' || /guest_duplicate_reviews/i.test(error.message || '')) {
    return false;
  }
  console.warn('[guests] duplicate queue insert failed:', error.message);
  return false;
}

/**
 * Additional person on a booking.
 * Real email match: the existing customer, no new row.
 * Same name, other email: a new customer, queued for review.
 * Otherwise: not a customer. The caller still stores the party row.
 */
/**
 * Move stays, chats, portal sign-ins, and party links onto the guest
 * whose customer number survives. The other row stays so its customer
 * number is never issued again, and its PIN is cleared.
 */
export async function mergeGuests(supabase, { keepId, dropId }) {
  if (!keepId || !dropId || String(keepId) === String(dropId)) {
    return { error: 'Choose which customer number to keep.' };
  }

  const { data: rows, error } = await supabase
    .from('guests')
    .select(GUEST_COLS)
    .in('id', [keepId, dropId]);
  if (error) return { error: error.message };
  const kept = (rows || []).find(r => String(r.id) === String(keepId));
  const dropped = (rows || []).find(r => String(r.id) === String(dropId));
  if (!kept || !dropped) return { error: 'One of those guests no longer exists.' };
  if (kept.merged_into_guest_id || dropped.merged_into_guest_id) {
    return { error: 'One of those guests was already merged.' };
  }

  const patch = fieldsToKeep(kept, dropped);
  if (patch.email) {
    const { error: clearErr } = await supabase
      .from('guests').update({ email: null }).eq('id', dropId);
    if (clearErr) return { error: clearErr.message };
  }
  if (Object.keys(patch).length) {
    const { error: upErr } = await supabase.from('guests').update(patch).eq('id', keepId);
    if (upErr) return { error: upErr.message };
  }

  for (const table of ['bookings', 'chat_logs', 'reservation_requests', 'visitor_logs']) {
    const { error: mvErr } = await supabase.from(table).update({ guest_id: keepId }).eq('guest_id', dropId);
    if (mvErr && mvErr.code !== '42P01' && mvErr.code !== 'PGRST205') {
      return { error: mvErr.message };
    }
  }

  const signin = await supabase
    .from('portal_sign_in_attempts')
    .update({ guest_id: keepId, customer_number: kept.customer_number || null })
    .eq('guest_id', dropId);
  if (signin.error && /customer_number/i.test(signin.error.message || '')) {
    await supabase.from('portal_sign_in_attempts').update({ guest_id: keepId }).eq('guest_id', dropId);
  }

  await supabase.from('booking_guests').update({ guest_id: keepId }).eq('guest_id', dropId);

  const { error: retireErr } = await supabase.from('guests').update({
    merged_into_guest_id: keepId,
    is_active: false,
    pin_code: null,
    door_pin: null,
    activation_token: null,
    failed_pin_attempts: 0,
    locked_until: null,
  }).eq('id', dropId);
  if (retireErr) return { error: retireErr.message };

  await retargetOpenReviews(supabase, keepId, dropId);
  return { kept, dropped, copiedPin: !!patch.pin_code, copiedDoor: !!patch.door_pin };
}

async function retargetOpenReviews(supabase, keepId, dropId) {
  const { data } = await supabase
    .from('guest_duplicate_reviews')
    .select('id, guest_a_id, guest_b_id')
    .eq('status', 'open')
    .or(`guest_a_id.eq.${dropId},guest_b_id.eq.${dropId}`);

  for (const row of data || []) {
    const pair = orderedPair(
      String(row.guest_a_id) === String(dropId) ? keepId : row.guest_a_id,
      String(row.guest_b_id) === String(dropId) ? keepId : row.guest_b_id,
    );
    if (!pair) {
      await supabase.from('guest_duplicate_reviews')
        .update({ status: 'dismissed', resolved_at: new Date().toISOString() })
        .eq('id', row.id);
      continue;
    }
    const { error } = await supabase.from('guest_duplicate_reviews')
      .update({ guest_a_id: pair[0], guest_b_id: pair[1] })
      .eq('id', row.id);
    if (error?.code === '23505') {
      await supabase.from('guest_duplicate_reviews')
        .update({ status: 'dismissed', resolved_at: new Date().toISOString() })
        .eq('id', row.id);
    }
  }
}

export async function resolveAdditionalPerson(supabase, person) {
  const real = isDeliverableGuestEmail(person.email) ? normalizeEmail(person.email) : null;
  if (real) {
    const existing = await findGuestByEmail(supabase, real);
    if (existing) return { guest: existing, created: false, reused: true };
  }
  const matches = await findGuestsByName(supabase, person.first_name, person.last_name);
  if (!matches.length) return { guest: null, created: false, reused: false };
  return saveGuest(supabase, {
    first_name: person.first_name,
    last_name: person.last_name,
    email: real,
    phone: person.phone || null,
    extra: { is_active: false },
  });
}
