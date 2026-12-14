import { Router } from 'express';
import * as c from '../controllers/payrollController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { validateBody } from '../middleware/validate.js';
import { blockVirtualUserWrite } from '../utils/virtualTestUser.js';
import { BACK_OFFICE_ROLES } from '../utils/constants.js';
import { prepareSchema, updateDraftSchema, publishSchema, reviseSchema } from '../validators/payrollValidators.js';

// Payroll: Super Admin and HR (Admin) only. Confidential: never cached anywhere.
const router = Router();
router.use(requireAuth, requireRole(...BACK_OFFICE_ROLES), (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});

router.get('/', c.listPayroll);
router.post('/prepare', blockVirtualUserWrite, validateBody(prepareSchema), c.prepare);
router.post('/publish', blockVirtualUserWrite, validateBody(publishSchema), c.publish);
router.patch('/:id', blockVirtualUserWrite, validateBody(updateDraftSchema), c.update);
router.post('/:id/refresh-attendance', blockVirtualUserWrite, c.refreshAttendance);
router.get('/:id/preview', c.preview);
router.post('/:id/revise', blockVirtualUserWrite, validateBody(reviseSchema), c.revise);

export default router;
