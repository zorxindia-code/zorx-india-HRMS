import { z } from 'zod';
import { ATTENDANCE_VERIFICATION_MODE } from '../utils/constants.js';

export const updateOfficeSettingsSchema = z.object({
  officeName: z.string().min(1).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  attendanceRadius: z.number().min(10).optional(),
  workingStartTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm format, e.g. 09:30')
    .optional(),
  workingEndTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm format, e.g. 18:00')
    .optional(),
  breakDurationMinutes: z.number().min(0).optional(),
  timezone: z.string().optional(),
  lateThresholdMinutes: z.number().min(0).optional(),
  halfDayThresholdMinutes: z.number().min(0).optional(),
  overtimeEnabled: z.boolean().optional(),
  attendanceVerificationMode: z.enum(Object.values(ATTENDANCE_VERIFICATION_MODE)).optional(),
});

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm format');

// Company attendance rules (attendancePolicyService). Super Admin only.
export const attendancePolicySchema = z
  .object({
    enabled: z.boolean(),
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').nullable().optional(),
    onTimeUntil: HHMM.optional(),
    lateUntil: HHMM.optional(),
    halfDayArrivalUntil: HHMM.optional(),
    halfDayCheckoutBefore: HHMM.optional(),
    boundaryAtHalfDayCheckout: z.enum(['HALF_DAY', 'EARLY_CHECKOUT']).optional(),
    lateCountFrom: z.enum(['GRACE_END', 'START']).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.enabled && !v.effectiveFrom) ctx.addIssue({ code: 'custom', path: ['effectiveFrom'], message: 'Choose the date the rules take effect.' });
  });
