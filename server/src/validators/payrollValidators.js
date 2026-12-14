import { z } from 'zod';

const PERIOD = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const ID = z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid id');
// Amounts arrive in rupees (up to 2 decimals) and are stored as whole paise.
const line = z.object({
  label: z.string().trim().min(1, 'Enter a label').max(60),
  amount: z.number().min(0).max(1e9).refine((n) => Math.round(n * 100) === Math.round(n * 100 * 1e6) / 1e6, 'At most 2 decimals'),
});

export const prepareSchema = z.object({ period: PERIOD, employeeIds: z.array(ID).max(500).optional() });
export const updateDraftSchema = z.object({
  earnings: z.array(line).max(12).optional(),
  deductions: z.array(line).max(12).optional(),
  payableDays: z.number().min(0).max(31).multipleOf(0.5).nullable().optional(),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  paymentStatus: z.enum(['PENDING', 'PAID']).optional(),
  notes: z.string().max(300).optional(),
});
export const publishSchema = z.object({ ids: z.array(ID).min(1).max(500), confirm: z.literal(true, { errorMap: () => ({ message: 'Confirm before publishing.' }) }) });
export const reviseSchema = z.object({ reason: z.string().trim().min(5, 'Give the reason for the correction.').max(200) });
