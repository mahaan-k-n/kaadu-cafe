/** Bill arithmetic in whole paise. The totals are always a whole rupee, as at the till. */
export type Discount = { type: 'pct' | 'amt'; value: number };
export type BillCalc = { sub: number; discount: number; base: number; gst: number; cgst: number; sgst: number; roundOff: number; total: number; rate: number; gstMode: 'incl' | 'excl' };

export function calcBill(lines: Array<{ unit: number; qty: number }>, disc: Discount | null, rate: number, gstMode: 'incl' | 'excl'): BillCalc {
  const sub = lines.reduce((s, l) => s + l.unit * l.qty, 0);
  let discount = 0;
  if (disc && disc.value > 0) discount = disc.type === 'pct' ? Math.round((sub * Math.min(100, disc.value)) / 100 / 100) * 100 : Math.min(sub, Math.round(disc.value) * 100);
  const net = sub - discount, r = rate / 100;
  let base: number, gst: number, total: number;
  if (gstMode === 'excl') { base = net; gst = Math.round(net * r); total = net + gst; }
  else { total = net; base = Math.round(net / (1 + r)); gst = net - base; }
  const rounded = Math.round(total / 100) * 100, cgst = Math.round(gst / 2);
  return { sub, discount, base, gst, cgst, sgst: gst - cgst, roundOff: rounded - total, total: rounded, rate, gstMode };
}
