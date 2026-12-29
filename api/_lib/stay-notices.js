/**
 * Server re-export of the shared stay-notice helper, plus the HTML
 * snippet used by pre-arrival emails.
 */

export {
  LAS_OLAS_BRIDGE_NOTICE,
  LAS_OLAS_BRIDGE_WINDOW_END,
  LAS_OLAS_BRIDGE_WINDOW_START,
  applyPortalTravelNotice,
  lasOlasBridgeNoticeForStay,
  stayDatesFromBooking,
  stayOverlapsDateWindow,
  stayOverlapsLasOlasBridgeClosure,
} from '../../js/stay-notices.js';

import { lasOlasBridgeNoticeForStay } from '../../js/stay-notices.js';

export function lasOlasBridgeNoticeHtml(booking) {
  const notice = lasOlasBridgeNoticeForStay(booking);
  if (!notice) return '';
  return `
    <div style="background:rgba(46,95,163,0.10);border-left:3px solid #5B8DD9;
                padding:14px 16px;margin:20px 0;border-radius:3px;">
      <p style="margin:0;font-size:14px;line-height:1.7;color:#A8C4E0;">${notice}</p>
    </div>`;
}
