import { z } from 'zod';

const PERIOD = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const ID = z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid id');
// Amounts arrive in rupees (up to 2 decimals) and are stored as whole paise.
const line = z.object({
  label: z.string().trim().min(1, 'Enter a label').max(60),
  amount: z.number().min(0).max(1e9).refine((n) => Math.round(n * 100) === Math.round(n * 100 * 1e6) / 1e6, 'At most 2 decimals'),
});

export const prepareSchema = z.object({ period: PERIOD, employeeIds: z.array(ID).max(500).optional() });
const rupees = z.number().min(0).max(1e9).nullable();
const qty = z.number().min(0).max(1000).nullable();
export const updateDraftSchema = z.object({
  version: z.number().int().min(1).optional(), // the version the editor opened (stale saves are refused)
  earnings: z.array(line).max(10).optional(),
  deductions: z.array(line).max(10).optional(),
  // EXCEL drafts: the sheet's fields (rupees); revalidated on save, never corrected.
  excel: z
    .object({ basic: rupees, gross: rupees, otAllowance: rupees, punchingFine: rupees, otherFine: rupees, totalDeduction: rupees, net: rupees, workingDays: qty, leave: qty, otHours: qty, np: z.string().max(20) })
    .partial()
    .optional(),
  bank: z.object({ name: z.string().max(100), ifsc: z.string().max(20), branch: z.string().max(100), account: z.string().regex(/^[0-9A-Za-z ]{0,24}$/, 'Account number: letters and digits only') }).partial().optional(),
  payableDays: z.number().min(0).max(31).multipleOf(0.5).nullable().optional(),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  paymentStatus: z.enum(['PENDING', 'PAID']).optional(),
  notes: z.string().max(300).optional(),
});
export const publishSchema = z.object({ ids: z.array(ID).min(1).max(500), confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm before publishing.' }) }) });
export const reviseSchema = z.object({ reason: z.string().trim().min(5, 'Give the reason for the correction.').max(200) });

export const matchRowSchema = z.object({ employeeId: ID });
export const reviewSchema = z.object({ version: z.number().int().min(1), confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm that you have verified the employee mapping, attendance details and salary information.' }) }), adjustmentReason: z.string().max(300).optional(), applySignature: z.boolean().optional() });
export const remapSchema = z.object({ employeeId: ID });
