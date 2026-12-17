import { Router } from 'express';
import * as c from '../controllers/payrollController.js';
import { requireAuth } from '../middleware/auth.js';
import { requireRole } from '../middleware/rbac.js';
import { validateBody } from '../middleware/validate.js';
import { blockVirtualUserWrite } from '../utils/virtualTestUser.js';
import { BACK_OFFICE_ROLES } from '../utils/constants.js';
import multer from 'multer';
import { prepareSchema, updateDraftSchema, publishSchema, reviseSchema, matchRowSchema, reviewSchema, remapSchema } from '../validators/payrollValidators.js';
import { ApiError } from '../utils/ApiError.js';

// The payroll Excel: in memory only (never written to disk), one file, at most 2 MB.
const excelUpload = (req, res, next) =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single('file')(req, res, (err) => {
    if (!err) return next();
    next(err.code === 'LIMIT_FILE_SIZE' ? ApiError.badRequest('The Excel file is larger than 2 MB.') : ApiError.badRequest(err.message || 'Could not read the uploaded file.'));
  });

// The caller's own signature image: in memory only, one file, at most 1 MB.
const signatureUpload = (req, res, next) =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024, files: 1, fields: 4, fieldSize: 200 } }).single('file')(req, res, (err) => {
    if (!err) return next();
    next(err.code === 'LIMIT_FILE_SIZE' ? ApiError.badRequest('The signature image is larger than 1 MB.') : ApiError.badRequest('Could not read the uploaded file.'));
  });

// Payroll: Super Admin and HR (Admin) only. Confidential: never cached anywhere.
const router = Router();
router.use(requireAuth, requireRole(...BACK_OFFICE_ROLES), (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});

router.get('/', c.listPayroll);
router.get('/template', c.template);
router.get('/imports', c.listImports);
router.post('/imports', blockVirtualUserWrite, excelUpload, c.importExcel);
router.post('/imports/:id/rows/:rowNumber/match', blockVirtualUserWrite, validateBody(matchRowSchema), c.matchRow);
router.post('/prepare', blockVirtualUserWrite, validateBody(prepareSchema), c.prepare);
router.post('/publish', blockVirtualUserWrite, validateBody(publishSchema), c.publish);
router.patch('/:id', blockVirtualUserWrite, validateBody(updateDraftSchema), c.update);
router.post('/:id/refresh-attendance', blockVirtualUserWrite, c.refreshAttendance);
// Own signature only (bound to req.user): no id in the path, so nobody can reach another's.
router.get('/signature/me', c.mySignature);
router.get('/signature/me/image', c.mySignatureImage);
router.put('/signature/me', blockVirtualUserWrite, signatureUpload, c.saveMySignature);
router.delete('/signature/me', blockVirtualUserWrite, c.deleteMySignature);
router.get('/:id/preview', c.preview);
router.post('/:id/review', blockVirtualUserWrite, validateBody(reviewSchema), c.review);
router.post('/:id/remap', blockVirtualUserWrite, validateBody(remapSchema), c.remap);
router.post('/:id/revise', blockVirtualUserWrite, validateBody(reviseSchema), c.revise);

export default router;
