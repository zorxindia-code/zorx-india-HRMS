import { useState, useEffect } from 'react';
import { UploadCloud, X, Camera } from 'lucide-react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Input, Select, Textarea } from '../../components/Input.jsx';
import { Avatar } from '../../components/Avatar.jsx';
import * as employeeService from '../../services/employeeService.js';
import { useToast } from '../../hooks/useToast.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { prepareProfilePhoto } from '../../utils/profilePhoto.js';


export function EditEmployeeModal({ open, onClose, employee, departments, onUpdated }) {
  const toast = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreview, setPhotoPreview] = useState('');

  const [form, setForm] = useState({
    employeeCode: '',
    email: '',
    firstName: '',
    lastName: '',
    designation: '',
    departmentId: '',
    employmentType: 'FULL_TIME',
    workMode: 'OFFICE',
    workingStartTime: '',
    workingEndTime: '',
    dailyTargetHours: '',
    overtimeCutoffTime: '',
    siteMode: 'OFFICE', // OFFICE = main office location; OWN = this employee's own site
    siteName: '',
    siteLat: '',
    siteLng: '',
    siteRadius: '200',
    joiningDate: '',
    dateOfBirth: '',
    phone: '',
    address: '',
    emergencyName: '',
    emergencyPhone: '',
    emergencyRelation: '',
  });

  useEffect(() => {
    if (employee) {
      setForm({
        employeeCode: employee.employeeCode || '',
        email: employee.userId?.email || employee.email || '',
        firstName: employee.firstName || '',
        lastName: employee.lastName || '',
        designation: employee.designation || '',
        departmentId: employee.departmentId?._id || employee.departmentId || '',
        employmentType: employee.employmentType || 'FULL_TIME',
        workMode: employee.workMode || 'OFFICE',
        workingStartTime: employee.workingStartTime || '',
        workingEndTime: employee.workingEndTime || '',
        dailyTargetHours: employee.dailyTargetMinutes ? String(employee.dailyTargetMinutes / 60) : '',
        overtimeCutoffTime: employee.overtimeCutoffTime || '',
        siteMode: employee.attendanceLocation?.active === false || !employee.attendanceLocation ? 'OFFICE' : 'OWN',
        siteName: employee.attendanceLocation?.name || '',
        siteLat: employee.attendanceLocation?.latitude ?? '',
        siteLng: employee.attendanceLocation?.longitude ?? '',
        siteRadius: String(employee.attendanceLocation?.radiusMeters ?? 200),
        joiningDate: employee.joiningDate ? new Date(employee.joiningDate).toISOString().split('T')[0] : '',
        dateOfBirth: employee.dateOfBirth ? new Date(employee.dateOfBirth).toISOString().split('T')[0] : '',
        phone: employee.phone || '',
        address: employee.address || '',
        emergencyName: employee.emergencyContact?.name || '',
        emergencyPhone: employee.emergencyContact?.phone || '',
        emergencyRelation: employee.emergencyContact?.relation || '',
      });
      setPhotoFile(null);
      setPhotoPreview(employee.profileImage || employee.avatarUrl || '');
    }
  }, [employee]);

  const handleChange = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const handlePhotoChange = async (e) => {
    const selected = e.target.files?.[0];
    e.target.value = '';
    if (!selected) return;
    // Decoded, scaled down and re-encoded in the browser (phone photos exceed the 2 MB limit).
    try {
      const prepared = await prepareProfilePhoto(selected);
      setError('');
      setPhotoFile(prepared);
      setPhotoPreview(URL.createObjectURL(prepared));
    } catch (err) {
      setError(err.message);
    }
  };

  const removeSelectedPhoto = () => {
    setPhotoFile(null);
    setPhotoPreview(employee?.profileImage || employee?.avatarUrl || '');
  };

  const clearField = (field) => {
    setForm((f) => ({ ...f, [field]: '' }));
  };

  const clearEmergency = () => {
    setForm((f) => ({ ...f, emergencyName: '', emergencyPhone: '', emergencyRelation: '' }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const payload = {
        employeeCode: form.employeeCode.trim(),
        email: form.email.trim(),
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        designation: form.designation.trim(),
        departmentId: form.departmentId || null,
        employmentType: form.employmentType,
        workMode: form.workMode,
        workingStartTime: form.workingStartTime || null,
        workingEndTime: form.workingEndTime || null,
        dailyTargetMinutes: form.dailyTargetHours ? Math.round(Number(form.dailyTargetHours) * 60) : null,
        overtimeCutoffTime: form.overtimeCutoffTime || null,
        // Own attendance site (validated again on the server); null = main office.
        attendanceLocation:
          form.siteMode === 'OWN'
            ? { name: form.siteName.trim(), latitude: Number(form.siteLat), longitude: Number(form.siteLng), radiusMeters: Number(form.siteRadius), active: true }
            : employee.attendanceLocation
              ? null
              : undefined,
        joiningDate: form.joiningDate ? new Date(form.joiningDate) : undefined,
        dateOfBirth: form.dateOfBirth ? new Date(form.dateOfBirth) : null,
        phone: form.phone.trim(),
        address: form.address.trim(),
        emergencyContact: {
          name: form.emergencyName.trim(),
          phone: form.emergencyPhone.trim(),
          relation: form.emergencyRelation.trim(),
        },
      };

      let updatedRes = await employeeService.updateEmployee(employee._id, payload);
      let updatedData = updatedRes.data || updatedRes;

      if (photoFile) {
        try {
          const photoRes = await employeeService.uploadProfilePicture(employee._id, photoFile);
          if (photoRes) {
            updatedData = { ...updatedData, profileImage: photoRes.profileImage || photoRes };
          }
        } catch (photoErr) {
          toast.error(getErrorMessage(photoErr, 'Profile updated, but profile picture could not be uploaded.'));
        }
      }

      toast.success('Employee profile updated successfully.');
      onClose();
      if (onUpdated) onUpdated(updatedData);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not update employee profile.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Edit Employee Profile" size="lg">
      <form onSubmit={handleSubmit} className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
        {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">{error}</p>}

        {/* Profile Picture Upload Section */}
        <div className="flex items-center gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <Avatar src={photoPreview} firstName={form.firstName} lastName={form.lastName} size="w-16 h-16" textSize="text-xl" className="border-2 border-slate-200 shadow-sm" />
          <div className="flex-1">
            <span className="text-sm font-bold text-slate-800 block mb-1">Profile Photo</span>
            <div className="flex items-center gap-2.5">
              <label className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-white cursor-pointer transition-colors shadow-xs">
                <UploadCloud size={14} />
                {photoFile ? 'Change Selected' : 'Upload New Photo'}
                <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handlePhotoChange} />
              </label>
              {photoFile && (
                <button
                  type="button"
                  onClick={removeSelectedPhoto}
                  className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-red-600"
                >
                  <X size={14} /> Cancel Selection
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-1">JPG, PNG, or WEBP · Max 2MB</p>
          </div>
        </div>

        <div className="space-y-3">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Personal & Work Details</p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-semibold text-slate-700">Employee ID / Code</span>
                {form.employeeCode && (
                  <button type="button" onClick={() => clearField('employeeCode')} className="text-xs text-brand-700 hover:underline">
                    Mark Not Provided
                  </button>
                )}
              </div>
              <Input value={form.employeeCode} onChange={handleChange('employeeCode')} placeholder="Not Provided" />
            </div>
            <Input label="First Name" value={form.firstName} onChange={handleChange('firstName')} required />
            <Input label="Last Name" value={form.lastName} onChange={handleChange('lastName')} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input label="Email Address" type="email" value={form.email} onChange={handleChange('email')} placeholder="you@company.com" required />
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-semibold text-slate-700">Designation</span>
                {form.designation && (
                  <button type="button" onClick={() => clearField('designation')} className="text-xs text-brand-700 hover:underline">
                    Mark Not Provided
                  </button>
                )}
              </div>
              <Input value={form.designation} onChange={handleChange('designation')} placeholder="e.g. Software Engineer" />
            </div>

            <Select label="Department" value={form.departmentId} onChange={handleChange('departmentId')}>
              <option value="">Unassigned (Not Provided)</option>
              {departments.map((d) => (
                <option key={d._id} value={d._id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select label="Employment Type" value={form.employmentType} onChange={handleChange('employmentType')}>
              <option value="FULL_TIME">Full Time</option>
              <option value="PART_TIME">Part Time</option>
              <option value="CONTRACT">Contract</option>
              <option value="INTERN">Intern</option>
            </Select>
            <Input label="Joining Date" type="date" value={form.joiningDate} onChange={handleChange('joiningDate')} />
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-semibold text-slate-700">Date of Birth</span>
                {form.dateOfBirth && (
                  <button type="button" onClick={() => clearField('dateOfBirth')} className="text-xs text-brand-700 hover:underline">
                    Clear
                  </button>
                )}
              </div>
              <Input type="date" value={form.dateOfBirth} onChange={handleChange('dateOfBirth')} />
            </div>
          </div>

          <Select
            label="Work Mode"
            value={form.workMode}
            onChange={handleChange('workMode')}
            hint="Work From Home employees can check in from anywhere and don't need WFH requests."
          >
            <option value="OFFICE">Office</option>
            <option value="WFH">Work From Home (permanent)</option>
          </Select>

          <Input
            type="time"
            label="Official Check-in Time (optional)"
            value={form.workingStartTime}
            onChange={handleChange('workingStartTime')}
            hint="Leave empty to use the office start time. Late is counted after this time plus the office grace period."
          />
          <Input
            type="time"
            label="Official Check-out Time (optional)"
            value={form.workingEndTime}
            onChange={handleChange('workingEndTime')}
            hint="India time (IST). Leave empty to use the office end time."
          />
          <Input
            type="number"
            step="0.5"
            min={1}
            max={12}
            label="Daily Working Target, hours (optional)"
            value={form.dailyTargetHours}
            onChange={handleChange('dailyTargetHours')}
            hint="Net of breaks, e.g. 7. Leave empty for the office target."
          />
          <Input
            type="time"
            label="Overtime Eligible After (optional)"
            value={form.overtimeCutoffTime}
            onChange={handleChange('overtimeCutoffTime')}
            hint="India time (IST). Overtime counts only when check-out is after this time, measured from the Official Check-out Time. Leave empty for the company rule (after 7 PM, from 6 PM). 7 PM Dubai = 8:30 PM IST."
          />
        </div>

        <div className="space-y-3 pt-3 border-t border-slate-100">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Attendance Location</p>
          <Select
            label="Check-in / Check-out Location"
            value={form.siteMode}
            onChange={handleChange('siteMode')}
            hint="Own site: this employee's GPS is checked against the site below instead of the main office. Only HR/Admin can change this."
          >
            <option value="OFFICE">Main office (Office Settings)</option>
            <option value="OWN">Own site</option>
          </Select>
          {form.siteMode === 'OWN' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="Site Name" value={form.siteName} onChange={handleChange('siteName')} placeholder="e.g. Dubai office" required />
              <Input type="number" label="Allowed Radius (m)" min={20} max={5000} value={form.siteRadius} onChange={handleChange('siteRadius')} required />
              <Input type="number" step="any" label="Latitude" value={form.siteLat} onChange={handleChange('siteLat')} placeholder="e.g. 25.2241" required />
              <Input type="number" step="any" label="Longitude" value={form.siteLng} onChange={handleChange('siteLng')} placeholder="e.g. 55.2823" required />
            </div>
          )}
        </div>

        <div className="space-y-3 pt-3 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Contact Information</p>
            {(form.phone || form.address) && (
              <button
                type="button"
                onClick={() => {
                  clearField('phone');
                  clearField('address');
                }}
                className="text-xs text-brand-700 font-semibold hover:underline"
              >
                Clear Contact Info
              </button>
            )}
          </div>

          <Input label="Phone" value={form.phone} onChange={handleChange('phone')} placeholder="Not Provided" />
          <Textarea label="Address" rows={2} value={form.address} onChange={handleChange('address')} placeholder="Not Provided" />
        </div>

        <div className="space-y-3 pt-3 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Emergency Contact</p>
            {(form.emergencyName || form.emergencyPhone || form.emergencyRelation) && (
              <button type="button" onClick={clearEmergency} className="text-xs text-brand-700 font-semibold hover:underline">
                Mark Emergency Contact Not Provided
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="Emergency Contact Name" value={form.emergencyName} onChange={handleChange('emergencyName')} placeholder="Not Provided" />
            <Input label="Emergency Contact Phone" value={form.emergencyPhone} onChange={handleChange('emergencyPhone')} placeholder="Not Provided" />
          </div>
          <Input label="Relationship" value={form.emergencyRelation} onChange={handleChange('emergencyRelation')} placeholder="Not Provided" />
        </div>

        <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
          <Button variant="outline" type="button" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            Save Changes
          </Button>
        </div>
      </form>
    </Modal>
  );
}
