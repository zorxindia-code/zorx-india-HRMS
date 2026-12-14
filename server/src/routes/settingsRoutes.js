import { Router } from 'express';
import * as settingsController from '../controllers/settingsController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { validateBody } from '../middleware/validate.js';
import { updateOfficeSettingsSchema, attendancePolicySchema } from '../validators/settingsValidators.js';
import { ROLES } from '../utils/constants.js';

const router = Router();

router.use(requireAuth);

router.get('/office', settingsController.getOfficeSettings);
router.get(
  '/attendance-network/diagnostics',
  requireRole(ROLES.SUPER_ADMIN, ROLES.ADMIN),
  settingsController.getAttendanceNetworkDiagnostics
);
router.post('/mail/test', requireRole(ROLES.SUPER_ADMIN, ROLES.ADMIN), settingsController.testEmailDelivery);
router.patch(
  '/office',
  requireRole(ROLES.SUPER_ADMIN, ROLES.ADMIN),
  validateBody(updateOfficeSettingsSchema),
  settingsController.updateOfficeSettings
);
router.patch(
  '/attendance-policy',
  requireRole(ROLES.SUPER_ADMIN),
  validateBody(attendancePolicySchema),
  settingsController.updateAttendancePolicy
);

export default router;
