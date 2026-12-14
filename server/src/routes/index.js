import { Router } from 'express';
import authRoutes from './authRoutes.js';
import employeeRoutes from './employeeRoutes.js';
import attendanceRoutes from './attendanceRoutes.js';
import leaveRoutes from './leaveRoutes.js';
import taskRoutes from './taskRoutes.js';
import notificationRoutes from './notificationRoutes.js';
import announcementRoutes from './announcementRoutes.js';
import departmentRoutes from './departmentRoutes.js';
import settingsRoutes from './settingsRoutes.js';
import dashboardRoutes from './dashboardRoutes.js';
import reportRoutes from './reportRoutes.js';
import auditLogRoutes from './auditLogRoutes.js';
import editRequestRoutes from './editRequestRoutes.js';
import documentRoutes from './documentRoutes.js';
import payrollRoutes from './payrollRoutes.js';
import contentCalendarRoutes from './contentCalendarRoutes.js';
import clientRoutes from './clientRoutes.js';
import wfhRoutes from './wfhRoutes.js';
import holidayRoutes from './holidayRoutes.js';
import onsiteWorkRoutes from './onsiteWorkRoutes.js';
import personalManagerIntegrationRoutes from './personalManagerIntegrationRoutes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/employees', employeeRoutes);
router.use('/attendance', attendanceRoutes);
router.use('/leaves', leaveRoutes);
router.use('/tasks', taskRoutes);
router.use('/notifications', notificationRoutes);
router.use('/announcements', announcementRoutes);
router.use('/departments', departmentRoutes);
router.use('/settings', settingsRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/reports', reportRoutes);
router.use('/audit-logs', auditLogRoutes);
router.use('/edit-requests', editRequestRoutes);
router.use('/documents', documentRoutes);
router.use('/payroll', payrollRoutes);
router.use('/content-calendar', contentCalendarRoutes);
router.use('/clients', clientRoutes);
router.use('/work-from-home', wfhRoutes);
router.use('/holidays', holidayRoutes);
router.use('/onsite-work', onsiteWorkRoutes);
// Read-only, token-authenticated integration for one employee's Personal Manager app.
router.use('/integrations/personal-manager/v1', personalManagerIntegrationRoutes);

export default router;
